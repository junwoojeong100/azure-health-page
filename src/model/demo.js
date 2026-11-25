import { DAY, MINUTE, isoDay } from '../lib/time.js';
import { slugify } from '../lib/text.js';
import { buildCatalog } from './catalog.js';

/**
 * A self-contained, clearly simulated dataset so every UI state (active incidents, impact colours,
 * group tooltips, PIR detail pages) can be seen without waiting for a real Azure incident.
 * Nothing here is real Azure history.
 */

const ZONES = [
  { id: 'americas', name: 'Americas', regions: ['East US', 'East US 2', 'Central US', 'West US 2'] },
  { id: 'europe', name: 'Europe', regions: ['North Europe', 'West Europe', 'Sweden Central', 'UK South'] },
  { id: 'asia', name: 'Asia Pacific', regions: ['East Asia', 'Southeast Asia', 'Japan East', 'Korea Central'] },
];

const CATEGORIES = {
  Compute: ['Virtual Machines', 'Virtual Machine Scale Sets', 'Azure Kubernetes Service (AKS)', 'App Service', 'Azure Functions'],
  Networking: ['Virtual Network', 'ExpressRoute', 'Application Gateway', 'Azure Firewall', 'Azure Front Door'],
  Storage: ['Storage Accounts', 'Azure Files', 'Azure Backup'],
  Databases: ['Azure SQL Database', 'Azure Cosmos DB', 'Azure Database for PostgreSQL'],
  'AI + Machine Learning': ['Azure OpenAI Service', 'Foundry Models', 'Azure AI Search', 'Azure Machine Learning'],
  Identity: ['Microsoft Entra ID'],
  'Management and governance': ['Azure Resource Manager', 'Azure Monitor', 'Azure Portal'],
};

const GLOBAL_PRODUCTS = new Set(['Microsoft Entra ID', 'Azure Resource Manager', 'Azure Portal', 'Azure Front Door']);
const id = (name) => slugify(name);

function snapshot(flags) {
  const regions = ZONES.flatMap((z) => z.regions.map((r) => slugify(r)));
  return {
    zones: ZONES.map((z) => ({ id: z.id, name: z.name, regions: z.regions.map((r) => ({ key: slugify(r), name: r })) })),
    categories: Object.entries(CATEGORIES).map(([name, products]) => ({
      name,
      products: products.map((p) => ({
        name: p,
        cells: {
          'non-regional': GLOBAL_PRODUCTS.has(p) ? 'g' : 'n',
          ...Object.fromEntries(regions.map((r) => [r, flags[`${id(p)}|${r}`] ?? 'g'])),
        },
      })),
    })),
    events: [],
  };
}

const MIN = MINUTE;

function updates(now, start, steps) {
  const labels = ['investigating', 'identified', 'monitoring', 'resolved'];
  return steps
    .map(([status, minutesAfter, body], i) => ({ status: status ?? labels[i], body, at: start + minutesAfter * MIN }))
    .filter((u) => u.at <= now)
    .reverse();
}

function pir(now, { key, daysAgo, minutes, impact, title, products, regions, summary }) {
  const start = now - daysAgo * DAY;
  const end = start + minutes * MIN;
  return {
    id: key,
    source: 'pir',
    title,
    impact,
    status: 'resolved',
    date: isoDay(start),
    startedAt: start,
    resolvedAt: end,
    preliminary: false,
    products: products.map(id),
    regions,
    summary,
    intro: '',
    sections: [
      { title: 'What happened?', html: `<p>${summary}</p><p>This is simulated demo content, not a real Azure post incident review.</p>` },
      { title: 'What went wrong and why?', html: '<p>A configuration change reached production before its safety checks had finished, overloading a shared control-plane dependency.</p>' },
      { title: 'How did we respond?', html: '<ul><li>Detected elevated error rates through automated monitoring.</li><li>Rolled back the change and drained the backlog of queued requests.</li><li>Confirmed full recovery before closing the incident.</li></ul>' },
      { title: 'How are we making incidents like this less likely or less impactful?', html: '<ul><li>Block the rollout until health checks report green.</li><li>Add load shedding to the affected dependency.</li></ul>' },
    ],
    updates: [
      { status: 'resolved', body: `Impact lasted ${minutes} minutes.`, at: end },
      { status: 'postmortem', body: summary, at: null },
    ],
  };
}

function live(now, { key, minutesAgo, impact, title, products, regions, steps, resolvedAfter }) {
  const start = now - minutesAgo * MIN;
  const resolvedAt = resolvedAfter === undefined ? null : start + resolvedAfter * MIN;
  const list = updates(now, start, steps);
  return {
    id: key,
    source: 'azure',
    title,
    impact,
    status: resolvedAt ? 'resolved' : list[0].status,
    date: isoDay(start),
    startedAt: start,
    resolvedAt,
    products: products.map(id),
    regions,
    summary: steps[0][2],
    sections: [],
    updates: list,
  };
}

export class DemoStore {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.ready = true;
  }

  stop() {}

  meta() {
    return { updatedAt: this.now() - 20_000, stale: false, historyUpdatedAt: this.now(), warmingUp: false, errors: {}, demo: true };
  }

  derive() {
    const now = this.now();
    const incidents = [
      live(now, {
        key: 'demo-aoai-sweden',
        minutesAgo: 190,
        impact: 'partial_outage',
        title: 'Elevated error rates for Azure OpenAI Service in Sweden Central',
        products: ['Azure OpenAI Service', 'Foundry Models'],
        regions: ['sweden-central'],
        steps: [
          [null, 0, 'We are investigating elevated error rates and latency for inference requests in Sweden Central. We will provide an update as soon as possible.'],
          [null, 70, 'We have identified a capacity imbalance in one deployment cluster and are redirecting traffic while we add capacity.'],
          [null, 150, 'Traffic has been redirected and error rates are recovering. We are monitoring the region before closing the incident.'],
        ],
      }),
      live(now, {
        key: 'demo-monitor-westeurope',
        minutesAgo: 55,
        impact: 'information',
        title: 'Delayed metric ingestion for Azure Monitor in West Europe',
        products: ['Azure Monitor'],
        regions: ['west-europe'],
        steps: [[null, 0, 'Some customers may see metrics arrive up to 15 minutes late in West Europe. Alert rules are not affected.']],
      }),
      live(now, {
        key: 'demo-aks-eastus2',
        minutesAgo: 33 * 60,
        impact: 'partial_outage',
        title: 'Intermittent failures creating AKS clusters in East US 2',
        products: ['Azure Kubernetes Service (AKS)', 'Virtual Machine Scale Sets'],
        regions: ['east-us-2'],
        resolvedAfter: 105,
        steps: [
          [null, 0, 'We are investigating failures when creating or scaling AKS clusters in East US 2.'],
          [null, 40, 'The cause has been identified as a node image publishing delay. A fix is being rolled out.'],
          [null, 85, 'The fix has been deployed and we are monitoring for recovery.'],
          [null, 105, 'The issue has been resolved. Impact occurred for about 105 minutes.'],
        ],
      }),
      live(now, {
        key: 'demo-arm-global',
        minutesAgo: 3 * 24 * 60 + 5 * 60,
        impact: 'major_outage',
        title: 'Azure Resource Manager service management failures in multiple regions',
        products: ['Azure Resource Manager', 'Azure Portal'],
        regions: ['global'],
        resolvedAfter: 140,
        steps: [
          [null, 0, 'We are investigating failures when creating, updating or deleting resources through the portal, CLI and API.'],
          [null, 55, 'We identified an overloaded front-end tier and are scaling it out.'],
          [null, 120, 'Scale-out has completed and we are monitoring recovery.'],
          [null, 140, 'Service management operations have recovered.'],
        ],
      }),
      live(now, {
        key: 'demo-cosmos-northeurope',
        minutesAgo: 6 * 24 * 60 + 3 * 60,
        impact: 'degraded_performance',
        title: 'Increased latency for Azure Cosmos DB in North Europe',
        products: ['Azure Cosmos DB'],
        regions: ['north-europe'],
        resolvedAfter: 55,
        steps: [
          [null, 0, 'We are investigating increased request latency for Azure Cosmos DB accounts in North Europe.'],
          [null, 30, 'A fix has been deployed and latency is returning to normal.'],
          [null, 40, 'We are monitoring for recovery.'],
          [null, 55, 'Latency is back to normal. The incident is resolved.'],
        ],
      }),
      live(now, {
        key: 'demo-sql-westus2',
        minutesAgo: 9 * 24 * 60 + 6 * 60,
        impact: 'partial_outage',
        title: 'Connectivity errors for Azure SQL Database in West US 2',
        products: ['Azure SQL Database', 'Azure Database for PostgreSQL'],
        regions: ['west-us-2'],
        resolvedAfter: 210,
        steps: [
          [null, 0, 'We are investigating intermittent connection errors for databases in West US 2.'],
          [null, 90, 'A gateway fault has been identified and affected nodes are being replaced.'],
          [null, 170, 'Replacement is complete; we are monitoring connection success rates.'],
          [null, 210, 'Connectivity has been restored.'],
        ],
      }),
      pir(now, {
        key: 'DEMO-7K2P-W91',
        daysAgo: 17.3,
        minutes: 410,
        impact: 'major_outage',
        title: 'Network Connectivity – ExpressRoute and VPN gateway management failures in multiple regions',
        products: ['ExpressRoute', 'Virtual Network', 'Azure Firewall'],
        regions: ['east-us', 'west-europe', 'southeast-asia', 'japan-east'],
        summary: 'Between 08:10 and 15:00 UTC, customers using gateway services in several regions experienced failures when performing management operations.',
      }),
      pir(now, {
        key: 'DEMO-3H8D-Q44',
        daysAgo: 26.6,
        minutes: 120,
        impact: 'partial_outage',
        title: 'Storage Accounts – Throttling and request failures in Central US',
        products: ['Storage Accounts', 'Azure Files', 'Azure Backup'],
        regions: ['central-us'],
        summary: 'Between 14:05 and 16:05 UTC, a subset of customers in Central US experienced request failures and throttling for storage accounts.',
      }),
      pir(now, {
        key: 'DEMO-9B1M-L02',
        daysAgo: 33.2,
        minutes: 25,
        impact: 'degraded_performance',
        title: 'Azure Front Door – Increased latency for some requests',
        products: ['Azure Front Door'],
        regions: ['east-asia'],
        summary: 'For 25 minutes, some requests served from East Asia edge locations saw higher than normal latency.',
      }),
      pir(now, {
        key: 'DEMO-5C6T-X77',
        daysAgo: 41.5,
        minutes: 600,
        impact: 'major_outage',
        title: 'Microsoft Entra ID – Sign-in failures affecting multiple services',
        products: ['Microsoft Entra ID', 'Azure Portal'],
        regions: ['global'],
        summary: 'Between 09:30 and 19:30 UTC, some users could not sign in to Azure and dependent services.',
      }),
      pir(now, {
        key: 'DEMO-2F4R-N58',
        daysAgo: 52.1,
        minutes: 80,
        impact: 'partial_outage',
        title: 'App Service and Azure Functions – Deployment failures in UK South',
        products: ['App Service', 'Azure Functions'],
        regions: ['uk-south'],
        summary: 'For about 80 minutes, new deployments to App Service and Functions in UK South failed intermittently.',
      }),
      pir(now, {
        key: 'DEMO-8J3V-B15',
        daysAgo: 64.4,
        minutes: 45,
        impact: 'degraded_performance',
        title: 'Azure AI Search – Elevated query latency in Japan East',
        products: ['Azure AI Search'],
        regions: ['japan-east'],
        summary: 'For 45 minutes, query latency for Azure AI Search services in Japan East was above normal.',
      }),
      pir(now, {
        key: 'DEMO-6D9Z-K30',
        daysAgo: 77.2,
        minutes: 300,
        impact: 'partial_outage',
        title: 'Virtual Machines – Allocation failures in West Europe',
        products: ['Virtual Machines', 'Virtual Machine Scale Sets'],
        regions: ['west-europe'],
        summary: 'Between 10:00 and 15:00 UTC, some VM allocation requests in West Europe failed with capacity errors.',
      }),
    ].sort((a, b) => b.startedAt - a.startedAt);

    // Cells the status page would flag right now.
    const flags = {};
    for (const incident of incidents.filter((i) => i.status !== 'resolved')) {
      const code = incident.impact === 'information' ? 'i' : incident.impact === 'major_outage' ? 'c' : 'w';
      for (const product of incident.products) for (const region of incident.regions) flags[`${product}|${region}`] = code;
    }
    const catalog = buildCatalog({ snapshot: snapshot(flags), filters: null });

    const intervals = incidents.flatMap((incident) =>
      incident.products.map((product) => ({
        incidentId: incident.id,
        product,
        regions: incident.regions,
        level: incident.impact,
        start: incident.startedAt,
        end: incident.resolvedAt,
      })),
    );
    return { catalog, incidents, intervals, now };
  }
}
