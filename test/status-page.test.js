import { statusPageHtml } from './helpers.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cellCode, parseLastUpdated, parseStatusPage } from '../src/azure/status-page.js';

test('cellCode maps Azure status labels', () => {
  assert.equal(cellCode('Good'), 'g');
  assert.equal(cellCode('Information'), 'i');
  assert.equal(cellCode('Warning'), 'w');
  assert.equal(cellCode('Critical'), 'c');
  assert.equal(cellCode('Not available'), 'n');
  assert.equal(cellCode(''), 'n');
});

test('parses zones, categories, products and per-region cells', () => {
  const page = parseStatusPage(statusPageHtml());

  assert.deepEqual(
    page.zones.map((z) => [z.id, z.name, z.regions.map((r) => r.key)]),
    [
      ['americas', 'Americas', ['east-us', 'west-us-3']],
      ['europe', 'Europe', ['west-europe']],
    ],
  );

  assert.deepEqual(
    page.categories.map((c) => [c.name, c.products.map((p) => p.name)]),
    [
      ['Compute', ['Virtual Machines', 'Azure Kubernetes Service (AKS)']],
      ['Databases', ['Azure Cosmos DB']],
    ],
  );

  const vms = page.categories[0].products[0];
  assert.deepEqual(vms.cells, { 'non-regional': 'n', 'east-us': 'g', 'west-us-3': 'g', 'west-europe': 'g' });
});

test('keeps Information, Warning and Critical cells and merges non-regional columns by severity', () => {
  const page = parseStatusPage(
    statusPageHtml({
      overrides: {
        americas: { 'Azure Kubernetes Service (AKS)': { 'east-us': 'Warning', 'non-regional': 'Good' } },
        europe: { 'Azure Kubernetes Service (AKS)': { 'west-europe': 'Critical', 'non-regional': 'Information' } },
      },
    }),
  );
  const aks = page.categories[0].products[1];
  assert.equal(aks.cells['east-us'], 'w');
  assert.equal(aks.cells['west-europe'], 'c');
  assert.equal(aks.cells['non-regional'], 'i', 'the worse of Good and Information wins');
});

test('footnote symbols are stripped from region names', () => {
  const page = parseStatusPage(statusPageHtml());
  const americas = page.zones.find((z) => z.id === 'americas');
  assert.ok(americas.regions.some((r) => r.name === 'West US 3'));
});

test('reports no events when the page says there are no active events', () => {
  assert.deepEqual(parseStatusPage(statusPageHtml()).events, []);
});

const STORAGE_EVENT = {
  title: 'Azure Storage experiencing issues across multiple regions',
  trackingId: 'YG6T-SK8',
  body: '<p><strong>What happened</strong></p><p>Starting at approximately 17:30 UTC on 13 December 2026, we identified an issue affecting <a href="https://example.com/x" onclick="evil()">Azure Storage</a>.</p><script>alert(1)</script><p><strong>Next steps</strong></p><p>We will update within 30 minutes.</p>',
  updated: '00:07 UTC on 14 December 2026',
};

test('reports an active event from its block: title, tracking id, severity, sanitised body and last update', () => {
  const { events } = parseStatusPage(statusPageHtml({ events: [STORAGE_EVENT] }));
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.title, 'Azure Storage experiencing issues across multiple regions');
  assert.equal(event.trackingId, 'YG6T-SK8');
  assert.equal(event.code, 'w');
  assert.equal(event.updatedAt, Date.UTC(2026, 11, 14, 0, 7));
  assert.match(event.text, /^What happened\nStarting at approximately 17:30 UTC/);
  assert.ok(!/last updated|Warning|alert/.test(event.text), 'icon label, timestamp line and scripts are not part of the text');
  assert.ok(!event.html.includes('onclick') && !event.html.includes('<script'));
  assert.ok(!/<p>\s*<\/p>/.test(event.html), 'no empty paragraphs left by the nested <p> markup');
  assert.match(event.html, /rel="noopener noreferrer"/);
});

test('the Current Impact matrix of affected services is not read as events', () => {
  const { events } = parseStatusPage(
    statusPageHtml({ events: [STORAGE_EVENT], impacted: ['Virtual Machines', 'Azure Cosmos DB', 'Key Vault'] }),
  );
  assert.deepEqual(events.map((e) => e.title), ['Azure Storage experiencing issues across multiple regions']);
});

test('the "Impacted services" block shown during an event does not create an "Other" category of duplicates', () => {
  const page = parseStatusPage(statusPageHtml({ events: [STORAGE_EVENT] }));
  assert.deepEqual(
    page.categories.map((c) => [c.name, c.products.map((p) => p.name)]),
    [
      ['Compute', ['Virtual Machines', 'Azure Kubernetes Service (AKS)']],
      ['Databases', ['Azure Cosmos DB']],
    ],
  );
  assert.equal(page.categories[0].products[0].cells['east-us'], 'g', 'the row under its category is the one that counts');
});

test('a product that is only in the "Impacted services" block is kept rather than lost', () => {
  const cells = '<td class="status-cell"><span class="icon status-icon" data-label="Warning"></span></td>'.repeat(3);
  const html = statusPageHtml().replace(
    '<tbody><tr class="status-category">',
    `<tbody><tr class="status-incident"><td colspan="4">Impacted services</td></tr><tr><td><span>Brand New Service</span></td>${cells}</tr><tr class="status-category">`,
  );
  const page = parseStatusPage(html);
  assert.deepEqual(page.categories.map((c) => c.name), ['Other', 'Compute', 'Databases']);
  assert.deepEqual(page.categories[0].products.map((p) => [p.name, p.cells['east-us']]), [['Brand New Service', 'w']]);
});

test('each event block is its own event, with the severity of its icon', () => {
  const { events } = parseStatusPage(
    statusPageHtml({
      events: [
        { title: 'Azure Front Door connectivity issues', trackingId: 'AAAA-111', label: 'Critical', body: '<p>Customers cannot connect.</p>' },
        { title: 'Planned maintenance notice', trackingId: 'BBBB-222', label: 'Information', body: '<p>Heads up.</p>' },
      ],
    }),
  );
  assert.deepEqual(
    events.map((e) => [e.trackingId, e.code, e.title, e.updatedAt]),
    [
      ['AAAA-111', 'c', 'Azure Front Door connectivity issues', null],
      ['BBBB-222', 'i', 'Planned maintenance notice', null],
    ],
  );
});

test('unfamiliar event markup falls back to the text of the events container', () => {
  const html = statusPageHtml().replace(
    '<div class="row incidents-alignment"><div class="col-12"></div></div>',
    '<div class="row incidents-alignment"><div class="col-12"><div class="notice"><p>Investigating connectivity issues in West Europe. Next update in 30 minutes.</p></div></div></div>',
  );
  const { events } = parseStatusPage(html);
  assert.equal(events.length, 1);
  assert.equal(events[0].title, 'Investigating connectivity issues in West Europe.');
  assert.equal(events[0].code, 'w');
});

test('parseLastUpdated reads the post timestamp and nothing else', () => {
  assert.equal(parseLastUpdated('This message was last updated at 00:07 UTC on 14 December 2026'), Date.UTC(2026, 11, 14, 0, 7));
  assert.equal(parseLastUpdated('We will provide an update at 09:00 UTC on 14 December 2026'), null);
});
