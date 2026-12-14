/**
 * Builders for HTML that mirrors the real azure.status.microsoft markup, so parser tests stay small.
 * (The real page is ~7 MB; structure and class names below are copied from it.)
 */
import { readFile } from 'node:fs/promises';
import { HISTORY_PAGE_URL } from '../src/azure/history.js';
import { RSS_URL } from '../src/azure/rss.js';
import { STATUS_PAGE_URL } from '../src/azure/status-page.js';

const REGIONS = {
  americas: ['*Non-Regional', 'East US', '‡West US 3'],
  europe: ['*Non-Regional', 'West Europe'],
};

const PRODUCTS = [
  { category: 'Compute', name: 'Virtual Machines', zones: ['americas', 'europe'] },
  { category: 'Compute', name: 'Azure Kubernetes Service (AKS)', zones: ['americas', 'europe'] },
  { category: 'Databases', name: 'Azure Cosmos DB', zones: ['americas'] },
];

const cell = (label) => `
    <td class="status-cell">    <span class="icon status-icon icon-palette05" data-label="${label}"><svg style="display:none"><defs><symbol id="x"></symbol></defs></svg></span>
    <span class="hide-text">${label}</span>
</td>`;

const headerCell = (name) => {
  const m = name.match(/^([‡†§])(.*)$/);
  return `<th><span>${m ? `<span class="superscript">${m[1]}</span>${m[2]}` : name}</span></th>`;
};

const EVENT_BACKGROUND = { Information: 'bg-blue', Warning: 'bg-yellow', Critical: 'bg-red' };

/** An active event as azure.status.microsoft renders it above the tables, nested <p> and all. */
const eventBlock = ({ title, trackingId = 'ABCD-123', label = 'Warning', body = '', updated }) => `
        <div class="row incidents incidents-alignment ${EVENT_BACKGROUND[label]}">
            <div class="row">
                <div class="incident-icon-alignment">
                    <p class="text-semibold">
                            <span class="icon status-icon " data-label="${label}"></span>
    <span class="hide-text">${label}</span>

                    </p>
                </div>
                <div class="col-11 incident-paragraph-alignment">
                    <meta name="Tracking ID" content="${trackingId}" />
                    <p class="incident-semibold">
                        ${title}
                    </p>
                        <p>
                            ${body}
                        </p>
                    ${updated ? `<p>\n                            This message was last updated at ${updated}\n                        </p>` : ''}
                </div>
            </div>
        </div>`;

const IMPACT_REGIONS = ['East US', 'West US 3', 'West Europe'];

/** While an event is active, the Current Impact tab is a products x regions matrix of the affected services. */
const impactMatrix = (products) => `<thead><tr class="status-table-head"><th><span>Products and services</span></th>${IMPACT_REGIONS.map(headerCell).join('')}</tr></thead>
          <tbody>${products.map((name) => `<tr class=""><td>\n  <span>${name}</span>\n</td>${IMPACT_REGIONS.map(() => cell('Warning')).join('')}</tr>`).join('\n')}</tbody>`;

/**
 * @param overrides { [zoneId]: { [productName]: { [regionKey|'non-regional']: label } } }
 * @param events active events: [{ title, body, label, trackingId, updated }] (none = "no active events")
 * @param impacted products listed as affected while an event is active: in the Current Impact matrix and in an
 *   "Impacted services" block at the top of each zone table that offers them
 */
export function statusPageHtml({ overrides = {}, events = [], impacted = ['Virtual Machines', 'Azure Cosmos DB'] } = {}) {
  const tabs = ['current-impact', 'americas', 'europe']
    .map((id) => `<li role="presentation" class="zone" data-zone-name="${id}"><a role="tab" href="#">${{ 'current-impact': 'Current Impact', americas: 'Americas', europe: 'Europe' }[id]}</a></li>`)
    .join('');

  const current = events.length
    ? impactMatrix(impacted)
    : `<thead></thead><tbody><tr class="current-incident"><td class="bg-green"><span>There are currently no active events. Use <a href="https://portal.azure.com/">Azure Service Health</a> to view other issues that may be impacting your services.</span></td></tr></tbody>`;

  const tables = Object.entries(REGIONS)
    .map(([zone, regions]) => {
      const keyOf = (name) => name.replace(/^[*‡†§]/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const rows = [];
      let category = null;
      for (const product of PRODUCTS.filter((p) => p.zones.includes(zone))) {
        if (product.category !== category) {
          category = product.category;
          rows.push(`<tr class="status-category"><td colspan="${regions.length + 1}">${category}</td></tr>`);
        }
        const cells = regions
          .map((region) => {
            const key = keyOf(region);
            const override = overrides[zone]?.[product.name]?.[key];
            return cell(override ?? (key === 'non-regional' ? 'Not available' : 'Good'));
          })
          .join('');
        rows.push(`<tr><td>\n  ${product.name}\n</td>${cells}</tr>`);
      }

      // While an event is active, each zone table starts with the affected products again, before any category.
      const affected = events.length ? PRODUCTS.filter((p) => impacted.includes(p.name) && p.zones.includes(zone)) : [];
      if (affected.length) {
        const copies = affected.map((product) => {
          const cells = regions.map((region) => cell(keyOf(region) === 'non-regional' ? '' : 'Warning')).join('');
          return `<tr class=""><td>\n  <span>${product.name}</span>\n</td>${cells}</tr>`;
        });
        rows.unshift(`<tr class="status-incident"><td colspan="${regions.length + 1}">Impacted services</td></tr>`, ...copies);
      }
      return `<table data-zone-name="${zone}" class="table status-table table-bordered table-striped region-status-table default">
        <thead><tr class="status-table-head"><th><span>Products and services</span></th>${regions.map(headerCell).join('')}</tr></thead>
        <tbody>${rows.join('\n')}</tbody></table>`;
    })
    .join('\n');

  return `<!doctype html><html><body><main>
    <div class="row incidents-alignment"><div class="col-12">${events.map(eventBlock).join('')}</div></div>
    <div id="status-content" class="row table-alignment"><div class="col-12">
      <div class="zones-tabs"><ul class="nav nav-tabs" role="tablist">${tabs}</ul></div>
      <div class="status-table-container">
        <table data-zone-name="current-impact" class="table status-table table-bordered table-striped region-status-table">
          ${current}
        </table>
        ${tables}
      </div>
    </div></div></main></body></html>`;
}

export const emptyRss = `<?xml version="1.0" encoding="utf-8"?>
<rss xmlns:a10="http://www.w3.org/2005/Atom" version="2.0">
  <channel>
    <title>Azure Status</title>
    <link>https://azure.status.microsoft/en-us/status/</link>
    <description>Azure Status</description>
    <language>en-us</language>
    <lastBuildDate>Wed, 25 Nov 2026 02:08:00 Z</lastBuildDate>
  </channel>
</rss>`;

export const sampleRss = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <title>Azure Status</title>
  <lastBuildDate>Wed, 25 Nov 2026 02:08:00 Z</lastBuildDate>
  <item>
    <guid isPermaLink="false">evt-1</guid>
    <title>Azure Front Door - Investigating</title>
    <link>https://azure.status.microsoft/en-us/status/</link>
    <pubDate>Wed, 25 Nov 2026 01:30:00 Z</pubDate>
    <description>&lt;p&gt;We are investigating &lt;strong&gt;connectivity issues&lt;/strong&gt;.&lt;/p&gt;&lt;script&gt;alert(1)&lt;/script&gt;</description>
  </item>
  <item>
    <guid isPermaLink="false">evt-0</guid>
    <title>RESOLVED: Azure Storage</title>
    <pubDate>Tue, 24 Nov 2026 10:00:00 Z</pubDate>
    <description>The issue has been resolved.</description>
  </item>
</channel></rss>`;

// --- a fake Azure: status page, RSS feed and a history API that filters by slug -------------------

const filtersHtml = await readFile(new URL('./fixtures/history-filters.html', import.meta.url), 'utf8');

const PIRS = {
  'AAAA-111': {
    date: '11/10/2026',
    title: 'Post Incident Review (PIR) – Virtual Machines – Failures in East US',
    body: '<p><strong>What happened?</strong></p><p>Between 10:00 UTC and 12:00 UTC on 10 November 2026, customers using Virtual Machines in East US experienced failures.</p>',
  },
  'BBBB-222': {
    date: '01/05/2026',
    title: 'Post Incident Review (PIR) – Virtual Machines – Older issue',
    body: '<p><strong>What happened?</strong></p><p>Between 01:00 UTC and 02:00 UTC on 5 January 2026, customers experienced failures.</p>',
  },
};

function historyPage(ids) {
  const items = ids
    .map(
      (id) => `<div class="row"><h2 class="col-sm-1 incident-history-day">1</h2><div class="col-sm-11 incident-history-item">
        <button class="incident-history-header"><span class="hide-text">${PIRS[id].date}</span>
        <div class="incident-history-title">${PIRS[id].title}</div>
        <div class="incident-history-tracking-id">Tracking ID: ${id}</div></button>
        <div class="card-body">${PIRS[id].body}</div></div></div>`,
    )
    .join('');
  return `${items}<input type="hidden" class="wa-historyResult-count" value="${ids.length}" />`;
}

/**
 * A `fetch` replacement for Store: the status page (with a Warning on Virtual Machines in East US, plus the
 * given active `events`), the given RSS feed, and a history API with two PIRs where only AAAA-111 is tagged
 * (product virtual-machines, region us-east).
 */
export function fakeAzure({ failStatus = false, rss = emptyRss, events = [] } = {}) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    if (url === HISTORY_PAGE_URL) return filtersHtml;
    if (url === STATUS_PAGE_URL) {
      if (failStatus) throw new Error('boom');
      return statusPageHtml({ events, overrides: { americas: { 'Virtual Machines': { 'east-us': 'Warning' } } } });
    }
    if (url === RSS_URL) return rss;
    const params = new URL(url).searchParams;
    const service = params.get('serviceSlug');
    const region = params.get('regionSlug');
    if (service === 'all' && region === 'all') return historyPage(Object.keys(PIRS));
    if (service === 'virtual-machines' || region === 'us-east') return historyPage(['AAAA-111']);
    return historyPage([]);
  };
  return { fetch, calls };
}
