# Azure Status

English | [한국어](README.ko.md)

A [status.claude.com](https://status.claude.com/)-style status page for Microsoft Azure, built from the
public Azure status data. Same layout and interactions as an Atlassian Statuspage (incident banners with
update timelines, expandable service groups with 90‑day uptime bars and hover tooltips, past incidents,
incident history, uptime history, feeds) with Azure branding.

![Live data](docs/screenshots/status-live.png)

> Unofficial. Not affiliated with Microsoft. For the official page see
> [azure.status.microsoft](https://azure.status.microsoft/).

**Live:** https://ca-web-24o3p67osi2hg.lemonflower-e9d14ce9.koreacentral.azurecontainerapps.io (Azure Container Apps, always on)

## Quick start

```bash
npm install
npm start            # http://localhost:3000  (live Azure data)
npm run demo         # http://localhost:3001  (simulated incidents, no network)
npm test
```

Requires Node.js 20+. The first start takes ~40 s to tag the full incident archive in the background; the page is
usable after a few seconds and fills in as data arrives. State is cached in `data/state.json`, so restarts are
instant. A GitHub Actions workflow (`.github/workflows/ci.yml`) runs the tests on Node 20 and 22, builds the container
image and starts it in demo mode, and compiles the Bicep.

`npm run demo` is the quickest way to see every UI state (active incidents, impact colors, group tooltips,
post‑incident‑review pages), because real Azure incidents are rare:

![Demo with active incidents](docs/screenshots/status-demo-incidents.png)

## What you get

| Page | What it shows |
| --- | --- |
| `/` | Overall status, active incident banners with timelines, services grouped by Azure category with 90‑day bars, uptime %, region and text filters, past 15 days of incidents |
| `/incidents/:id` | One incident: timeline or the full post incident review (what happened, why, response, prevention), affected services and regions |
| `/history` | All incidents by month, searchable (title, service, region, tracking id) |
| `/uptime` | Monthly uptime per service group and service for any year, region filter |
| `/history.rss`, `/history.atom` | Incident feeds |
| `/api/v2/status.json`, `summary.json`, `incidents.json` | Atlassian Statuspage‑compatible JSON |
| `/api/summary`, `/api/incidents`, `/api/incidents/:id`, `/api/uptime` | The JSON the UI uses |
| `/healthz` | Liveness and readiness |

## Where the data comes from

All of it is public and fetched server‑side (the browser never talks to Azure):

| Source | Used for | Refresh |
| --- | --- | --- |
| `azure.status.microsoft/en-us/status/` (the ~7 MB products × regions table) | Current status of every service in every region, and any active event posted above the tables (title, tracking ID, severity, text) | 5 min |
| `rssfeed.azure.status.microsoft/en-us/status/feed/` | Official posts for active events, with the products and regions Azure lists for them | 1 min |
| `azure.status.microsoft/en-us/status/history/` and its history API | Post incident reviews (PIRs), with the products and regions Azure files each under | 6 h |

### How bars, uptime and severity are derived

Azure does not publish per‑service uptime, and its status page only covers *widespread* incidents, so this is a
reconstruction, not an SLA measurement:

- **Outage intervals** come from two places: each PIR (start/end parsed from its opening sentence, e.g.
  "Between 20:30 UTC on 30 September and 02:15 UTC on 1 October"), and the status page itself — every poll
  records which service/region cells are not *Good*, so an incident shows up in the bars before its PIR exists and
  is folded into the PIR once one covers it.
- **Severity of a PIR** (see `classifyImpact` in `src/azure/pir.js`, easy to tune): three or more regions, or a
  global service with outage wording → *major*; one or two regions → *partial*; one region described only with
  latency/throttling wording → *degraded*. Live status cells map Critical → major, Warning → partial,
  Information → information.
- **Uptime** over a window is `100 − (major minutes + 0.3 × partial minutes) / total minutes`, the weighting
  Statuspage documents. Overlapping outages are counted once at their worst severity; a group counts a minute if
  any of its services was affected.
- **Bar color** follows the day's worst severity and deepens with duration. Days are UTC.

## Update cadence

The server polls Azure in the background, and the browser polls the server.

| Step | Interval |
| --- | --- |
| Server → Azure status page (current status of every service and region, active events) | 5 min |
| Server → Azure RSS feed (official posts for active events) | 1 min |
| Server → Azure incident history (post incident reviews) | 6 h |
| Browser → server, home page | 60 s (5 s while the server is warming up) |

A change on Azure's status page therefore shows up here within about 6 minutes (5 min server + 60 s browser), and an RSS
post within about 2 minutes. The history, uptime and incident pages load when you open them. If the status page data has not
been refreshed for 15 minutes (3 × its interval), the home page shows a "hasn't refreshed" notice and keeps the last known
state. Change the server intervals with `STATUS_REFRESH_MS`, `RSS_REFRESH_MS` and `HISTORY_REFRESH_MS` (see
[Configuration](#configuration)); on Container Apps, add them to the container `env` in `infra/main.bicep`.

The server builds each API response (JSON, ETag, gzip) at most once every 5 seconds and shares it between all visitors,
so a burst of visitors during an incident costs about as much as one. That adds at most 5 seconds to the delays above.

## Why "Past Incidents" can be empty

The home page lists the last 15 days, one block per day, and prints "No incidents reported" for a day without an incident.
An empty list is normal, not a loading problem: Azure only publishes *widespread* incidents, and they are rare. For example,
on 2026-11-25 Azure's own history listed 79 post incident reviews since November 2021, the newest from 30 September 2026,
and its status page showed *All Systems Operational*.

It fills in by itself, from two sources:

1. **Live observation.** Every status poll records which service/region cells are not *Good*. An issue that appears on
   Azure's status page while the server is running shows up in the banner and bars right away, and moves to Past Incidents
   once it is resolved. This only covers the time since the server last (re)started.
2. **Post incident reviews.** Azure usually publishes a PIR days to two weeks after an incident. The history poll (every
   6 h) picks it up and places it on the incident's start date, even if the page was not watching at the time. The PIR
   replaces the official post of the same incident: its id is the Tracking ID the status page showed for the event.

Older incidents are always on `/history` (all 79 in the example above), and `npm run demo` shows what the home page looks
like with incidents.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `3000` | |
| `HOST` | `127.0.0.1` | Use `0.0.0.0` in a container |
| `PUBLIC_URL` | from `Host` header | Base URL used in feeds and the compatibility API |
| `DATA_DIR` | `data` | Where `state.json` is cached |
| `STATUS_REFRESH_MS` / `RSS_REFRESH_MS` / `HISTORY_REFRESH_MS` | 300000 / 60000 / 21600000 | How often the server polls Azure, in ms (see [Update cadence](#update-cadence)) |
| `DEMO` | unset | `1` serves the simulated dataset |

## Deploy to Azure Container Apps

`azure.yaml`, `Dockerfile` and `infra/` (Bicep built from [Azure Verified Modules](https://azure.github.io/Azure-Verified-Modules/))
deploy the server with the [Azure Developer CLI](https://learn.microsoft.com/azure/developer/azure-developer-cli/). No local Docker is
needed: the image is built in Azure Container Registry.

```bash
azd auth login
azd env new azure-health-page --location koreacentral
azd up
azd show        # prints the endpoint
```

| Resource | Notes |
| --- | --- |
| Container App | 0.25 vCPU / 0.5 GiB, **always on: min = max = 1 replica** (no cold start), HTTPS-only ingress, HTTP probes on `/healthz` |
| Container Apps environment | Consumption workload profile; console and system logs go to Log Analytics through a diagnostic setting (see [Logs](#logs)) |
| Container Registry (Basic) | Image pulled with a user-assigned managed identity (`AcrPull`); admin user disabled, no secrets anywhere |
| Log Analytics workspace | 30-day retention, 0.1 GB/day cap |

That is roughly US$10–12 per month (container app about US$4–6, registry about US$5).

Keep it at **one replica**: the outage tracker writes a single state file.

`DATA_DIR` (`/app/data`) is an `EmptyDir` volume. It survives container restarts but is reset when the replica is replaced
(new revision, platform maintenance). The archive is rebuilt from Azure in about 40 s; only the locally observed outage
timeline starts over. To keep `state.json` across replicas, set `enablePersistentState` to `true` (change the default in
`infra/main.bicep` or add it to `infra/main.parameters.json`), which mounts an Azure Files share. That needs storage account
key access and public network access; in subscriptions where Azure Policy forces them off, the mount fails with
`mount error(13): Permission denied`. A failed attempt leaves its storage account and the environment's `state` storage
entry behind, and they are not in the template while `enablePersistentState` is `false`, so `azd provision` keeps them.
Remove them by hand, the environment entry first: `az containerapp env storage remove -g <resource-group> -n <environment>
--storage-name state --yes`, then `az storage account delete -g <resource-group> -n <storage-account> --yes`.

### Logs

Besides its start-up lines, the server logs one line for each change it sees: an event starting, being updated or
clearing, an RSS post appearing or leaving the feed, a new post incident review, and a refresh failing or recovering.
Together they are a record of what Azure announced and when (kept for the workspace's 30 days), which the page itself
does not keep across deployments. Examples:

```
event started: YG6T-SK8 [warning] "Azure Storage experiencing issues across multiple regions"
event updated: YG6T-SK8 [warning] "Azure Storage experiencing issues across multiple regions" (last update 2026-12-14T00:07:00.000Z)
event cleared: YG6T-SK8 [warning] "Azure Storage experiencing issues across multiple regions"
rss post added: "Azure Front Door - Investigating" (investigating)
post-incident review published: YG6T-SK8 "Post Incident Review (PIR) – Azure Storage – …"
status refresh failed: Azure status page layout changed: no products found
status refresh recovered (failing since 2026-12-14T03:10:00.000Z)
```

The environment sends these console logs and its system logs to the Log Analytics workspace with a diagnostic setting
(`diagnosticSettings` in `infra/main.bicep`, resource-specific tables). It does not use the environment's built-in
`log-analytics` destination, because that one authenticates with the workspace key: in a subscription where Azure Policy
turns key authentication off (`disableLocalAuth`), it is rejected without any error and nothing is ever stored. HTTP
request logs are left out on purpose, so they cannot use up the workspace's daily cap. Query the logs in the portal
(Log Analytics workspace → Logs) or with `az monitor log-analytics query`:

```kusto
ContainerAppConsoleLogs
| where Log matches regex @"\] (event |rss (post|feed)|post-incident review published|\.\.\. and \d+ more|history loaded|\w+ refresh (failed|recovered))"
| project TimeGenerated, Log
| order by TimeGenerated desc
```

Drop the `where` line to see everything the server printed.

Without the workspace you can still read the live output: `az containerapp logs show -g <resource-group> -n <app> --tail 50`.
A line reaches the workspace about five minutes after it is written, and the first lines after the diagnostic setting is
created can take 10 to 15 minutes, so an empty table right after a change does not mean logging is broken.

## Static build (GitHub Pages or any static host)

```bash
npm run build:static                  # live Azure data -> dist/
node scripts/build-static.mjs --demo  # simulated incidents instead
node scripts/build-static.mjs --base /azure-health-page/ --url https://<user>.github.io/azure-health-page
npm run preview                       # serve dist/ locally
```

The browser computes bars and uptime itself from the published data, with the same modules the server uses
(`public/js/data.js`), so a static site is only as fresh as its last build. The Container Apps deployment above is the live one.

## Layout

```
server.js                 entry point (live or DEMO)
src/azure/                parsers for the status page, RSS, history API and PIR text
src/model/                catalog, outage tracker, incidents, uptime maths, store (refresh + persistence), change log lines, demo data
src/server/               HTTP app (with a short-lived response cache), feeds
public/                   no-build front end (ES modules + one stylesheet)
test/                     node:test suites and fixtures
scripts/, src/static/     static-site build and preview
Dockerfile, azure.yaml    container image and azd service definition
infra/                    Bicep (Azure Verified Modules) for Azure Container Apps
.github/                  CI workflow and Dependabot configuration
```

## Known limits

- Active events were checked against three real examples: Azure Storage (Warning, 13–14 December 2026) and Wayback
  Machine captures of the status page from 10 January 2026 (Critical) and 7–8 February 2026 (Information). The page
  lists each event in a block above the tables. While one is active, its *Current Impact* tab is a products × regions
  matrix of the affected services, and every zone table repeats those services in an *Impacted services* block, so
  neither is read as events or as extra products. A post counts as resolved only when its title or opening line says
  so, or when it drops out of the RSS feed. If event parsing finds nothing, observed status cells still drive the
  banner and bars.
- Recent PIRs are published days to weeks after an incident, so the last couple of weeks rely on live observations.
  Observations only exist from the moment the server first ran.
- The status page parse is synchronous (~0.8 s every 5 min); API responses pause briefly during it.
- `package.json` overrides cheerio's transitive `css-what` with `^8.1.0`, the line `npm audit` reports clean. Parsing the
  live status page, RSS feed, history and PIRs gives identical results with it and with cheerio's own 6.x. Remove the
  override once cheerio's own range resolves to a clean version.
- This shows what Azure announces publicly. Issues affecting *your* subscriptions are only in
  [Azure Service Health](https://portal.azure.com/#view/Microsoft_Azure_Health/AzureHealthBrowseBlade).
