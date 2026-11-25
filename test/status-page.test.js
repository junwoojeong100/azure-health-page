import { statusPageHtml } from './helpers.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cellCode, parseStatusPage } from '../src/azure/status-page.js';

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

test('reports events listed under Current Impact (text and sanitised html)', () => {
  const { events } = parseStatusPage(
    statusPageHtml({
      event: '<span>Investigating - <a href="https://example.com/x" onclick="evil()">Azure Front Door</a> connectivity issues<script>alert(1)</script></span>',
    }),
  );
  assert.equal(events.length, 1);
  assert.match(events[0].text, /Azure Front Door connectivity issues/);
  assert.ok(!events[0].text.includes('alert'));
  assert.ok(!events[0].html.includes('onclick'));
  assert.ok(!events[0].html.includes('<script'));
  assert.match(events[0].html, /rel="noopener noreferrer"/);
});

test('an event row split across several cells is joined into one event', () => {
  const { events } = parseStatusPage(
    statusPageHtml({ event: 'Azure Cosmos DB</td><td>West Europe</td><td>Investigating connectivity failures' }),
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].text, 'Azure Cosmos DB — West Europe — Investigating connectivity failures');
  assert.equal((events[0].html.match(/<p>/g) ?? []).length, 3);
});
