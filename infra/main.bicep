targetScope = 'subscription'

@minLength(1)
@maxLength(64)
@description('Name of the azd environment. Used for the resource group name and the azd-env-name tag.')
param environmentName string

@minLength(1)
@description('Primary Azure region for all resources.')
param location string

@description('Container image of the web service. Empty on the first provision (a placeholder is used); azd deploy then replaces it with the image built in ACR.')
param webImageName string = ''

@description('Persist the observed-outage state on an Azure Files share mounted at /app/data. Needs storage account key access and public network access; some subscriptions force both off with Azure Policy, and the SMB mount then fails with "mount error(13): Permission denied". When false, the state lives on an ephemeral EmptyDir volume (it survives container restarts, not replica replacement).')
param enablePersistentState bool = false

var resourceToken = toLower(uniqueString(subscription().id, environmentName, location))
var tags = {
  'azd-env-name': environmentName
  app: 'azure-health-page'
}

var webAppName = 'ca-web-${resourceToken}'
var webPort = 3000
var stateShareName = 'state'
var placeholderImage = 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest'

resource rg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: 'rg-${environmentName}'
  location: location
  tags: tags
}

module logAnalytics 'br/public:avm/res/operational-insights/workspace:0.16.2' = {
  scope: rg
  name: 'log-analytics'
  params: {
    name: 'log-${resourceToken}'
    location: location
    tags: tags
    skuName: 'PerGB2018'
    dataRetention: 30
    dailyQuotaGb: '0.1'
  }
}

module identity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  scope: rg
  name: 'identity'
  params: {
    name: 'id-${resourceToken}'
    location: location
    tags: tags
  }
}

module registry 'br/public:avm/res/container-registry/registry:0.13.2' = {
  scope: rg
  name: 'registry'
  params: {
    name: 'cr${resourceToken}'
    location: location
    tags: tags
    acrSku: 'Basic'
    acrAdminUserEnabled: false
    publicNetworkAccess: 'Enabled'
    // IP/VNet network rule sets are Premium-only; 'Allow' stops the module from sending one on the Basic SKU.
    networkRuleSetDefaultAction: 'Allow'
    azureADAuthenticationAsArmPolicyStatus: 'enabled'
    roleAssignments: [
      {
        principalId: identity.outputs.principalId
        principalType: 'ServicePrincipal'
        roleDefinitionIdOrName: 'AcrPull'
      }
    ]
  }
}

module storage 'br/public:avm/res/storage/storage-account:0.33.2' = if (enablePersistentState) {
  scope: rg
  name: 'storage'
  params: {
    name: 'st${resourceToken}'
    location: location
    tags: tags
    kind: 'StorageV2'
    skuName: 'Standard_LRS'
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    allowBlobPublicAccess: false
    // Container Apps mounts Azure Files over SMB with the storage account key.
    allowSharedKeyAccess: true
    publicNetworkAccess: 'Enabled'
    networkAcls: {
      defaultAction: 'Allow'
      bypass: 'AzureServices'
    }
    fileServices: {
      shares: [
        {
          name: stateShareName
          accessTier: 'TransactionOptimized'
          shareQuota: 1
        }
      ]
    }
  }
}

module environment 'br/public:avm/res/app/managed-environment:0.17.0' = {
  scope: rg
  name: 'container-apps-environment'
  params: {
    name: 'cae-${resourceToken}'
    location: location
    tags: tags
    zoneRedundant: false
    publicNetworkAccess: 'Enabled'
    // The workspace has local (shared key) authentication disabled by policy, so the legacy 'log-analytics'
    // destination is rejected and no log was ever stored. Diagnostic settings ship the logs through Azure Monitor.
    appLogsConfiguration: {
      destination: 'azure-monitor'
    }
    diagnosticSettings: [
      {
        name: 'to-log-analytics'
        workspaceResourceId: logAnalytics.outputs.resourceId
        // Azure Monitor does not return this for Container Apps environments, so what-if always lists it as a change.
        // The two categories below are written to the resource-specific tables either way.
        logAnalyticsDestinationType: 'Dedicated'
        // Not ContainerAppHTTPLogs: request logs could use up the workspace's small daily cap and cut off the console logs.
        logCategoriesAndGroups: [
          { category: 'ContainerAppConsoleLogs' }
          { category: 'ContainerAppSystemLogs' }
        ]
      }
    ]
    workloadProfiles: [
      {
        name: 'Consumption'
        workloadProfileType: 'Consumption'
      }
    ]
    storages: enablePersistentState
      ? [
          {
            name: stateShareName
            kind: 'SMB'
            accessMode: 'ReadWrite'
            storageAccountName: storage.?outputs.name ?? ''
          }
        ]
      : []
  }
}

module web 'br/public:avm/res/app/container-app:0.23.1' = {
  scope: rg
  name: 'web'
  params: {
    name: webAppName
    location: location
    tags: union(tags, { 'azd-service-name': 'web' })
    environmentResourceId: environment.outputs.resourceId
    workloadProfileName: 'Consumption'
    activeRevisionsMode: 'Single'
    managedIdentities: {
      userAssignedResourceIds: [identity.outputs.resourceId]
    }
    registries: [
      {
        server: registry.outputs.loginServer
        identity: identity.outputs.resourceId
      }
    ]
    // Always on: one replica, never scaled to zero (the observed-outage state file has a single writer).
    scaleSettings: {
      minReplicas: 1
      maxReplicas: 1
    }
    ingressExternal: true
    ingressTargetPort: webPort
    ingressTransport: 'auto'
    ingressAllowInsecure: false
    containers: [
      {
        name: 'web'
        image: !empty(webImageName) ? webImageName : placeholderImage
        resources: {
          cpu: json('0.25')
          memory: '0.5Gi'
        }
        env: [
          { name: 'NODE_ENV', value: 'production' }
          { name: 'HOST', value: '0.0.0.0' }
          { name: 'PORT', value: string(webPort) }
          { name: 'DATA_DIR', value: '/app/data' }
          { name: 'PUBLIC_URL', value: 'https://${webAppName}.${environment.outputs.defaultDomain}' }
        ]
        // Generous timeouts: at 0.25 vCPU the synchronous status-page parse blocks the event loop for a few seconds.
        probes: [
          {
            type: 'Startup'
            httpGet: { path: '/healthz', port: webPort }
            initialDelaySeconds: 2
            periodSeconds: 5
            timeoutSeconds: 10
            failureThreshold: 10
          }
          {
            type: 'Liveness'
            httpGet: { path: '/healthz', port: webPort }
            initialDelaySeconds: 10
            periodSeconds: 30
            timeoutSeconds: 10
            failureThreshold: 4
          }
          {
            type: 'Readiness'
            httpGet: { path: '/healthz', port: webPort }
            periodSeconds: 10
            timeoutSeconds: 10
            failureThreshold: 6
          }
        ]
        volumeMounts: [
          {
            volumeName: 'state'
            mountPath: '/app/data'
          }
        ]
      }
    ]
    volumes: [
      enablePersistentState
        ? {
            name: 'state'
            storageType: 'AzureFile'
            storageName: stateShareName
            // uid/gid of the non-root "node" user in the image.
            mountOptions: 'uid=1000,gid=1000,file_mode=0660,dir_mode=0770,nobrl'
          }
        : {
            name: 'state'
            storageType: 'EmptyDir'
          }
    ]
  }
}

output AZURE_LOCATION string = location
output AZURE_RESOURCE_GROUP string = rg.name
output AZURE_CONTAINER_REGISTRY_ENDPOINT string = registry.outputs.loginServer
output AZURE_CONTAINER_REGISTRY_NAME string = registry.outputs.name
output AZURE_LOG_ANALYTICS_WORKSPACE_ID string = logAnalytics.outputs.resourceId
output AZURE_CONTAINER_APPS_ENVIRONMENT_NAME string = environment.outputs.name
output WEB_NAME string = web.outputs.name
output WEB_URL string = 'https://${web.outputs.fqdn}'
