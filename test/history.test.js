import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  extractHistoryIds,
  fetchAllHistory,
  fetchTaggedIds,
  historyUrl,
  mapPool,
  parseHistoryFilters,
  parseHistoryPage,
} from '../src/azure/history.js';

const fixture = (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

test('parses the accordion layout (real response for the Foundry Models filter)', async () => {
  const { total, items } = parseHistoryPage(await fixture('history-a-format.html'));
  assert.equal(total, 1);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, '7QL5-Z50');
  assert.equal(items[0].date, '2026-09-29');
  assert.match(items[0].title, /^Post Incident Review \(PIR\)/);
  assert.match(items[0].bodyHtml, /What happened\?/);
});

test('parses the older heading layout, taking the year from the month heading', async () => {
  const { total, items } = parseHistoryPage(await fixture('history-b-format.html'));
  assert.equal(total, 79);
  assert.deepEqual(
    items.map((i) => [i.id, i.date]),
    [
      ['TMS9-J_8', '2025-02-25'],
      ['HVZN-VB0', '2024-09-05'],
      ['1VT1-LX0', '2024-07-19'],
    ],
  );
  assert.ok(!items[0].title.includes('Tracking ID'), 'tracking id is split out of the title');
  assert.match(items[0].bodyHtml, /What went wrong and why\?/);
  assert.equal(items[2].title, 'Virtual Machines startup failures due to CrowdStrike Falcon Agent update issue');
});

test('reads product and region filters', async () => {
  const { products, regions } = parseHistoryFilters(await fixture('history-filters.html'));
  assert.deepEqual(products.map((p) => p.slug), ['virtual-machines', 'cognitive-services\\personalizer', 'azure-openai-service']);
  assert.equal(products[1].name, 'Azure AI Personalizer');
  assert.deepEqual(regions.map((r) => r.slug), ['global', 'public-non-regional', 'us-east', 'sweden-central']);
});

test('extracts tracking ids from both layouts without a DOM parse', async () => {
  assert.deepEqual(extractHistoryIds(await fixture('history-a-format.html')), ['7QL5-Z50']);
  assert.deepEqual(extractHistoryIds(await fixture('history-b-format.html')), ['TMS9-J_8', 'HVZN-VB0', '1VT1-LX0']);
});

test('historyUrl percent-encodes slugs containing backslashes', () => {
  const url = historyUrl({ service: 'cognitive-services\\personalizer', page: 2 });
  assert.match(url, /serviceSlug=cognitive-services%5Cpersonalizer/);
  assert.match(url, /page=2/);
});

/** Fake history API: `ids` are split into pages of `size`, mirroring the real endpoint. */
function fakeApi(ids, { size = 3, total = ids.length } = {}) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    const page = Number(new URL(url).searchParams.get('page'));
    const slice = ids.slice((page - 1) * size, page * size);
    const items = slice
      .map(
        (id) => `<div class="row"><h2 class="col-sm-1 incident-history-day">1</h2><div class="col-sm-11 incident-history-item">
          <button class="incident-history-header"><span class="hide-text">01/01/2026</span>
          <div class="incident-history-title">Incident ${id}</div>
          <div class="incident-history-tracking-id">Tracking ID: ${id}</div></button>
          <div class="card-body"><p>Body ${id}</p></div></div></div>`,
      )
      .join('');
    return `${items}<input type="hidden" class="wa-historyResult-count" value="${total}" />`;
  };
  return { fetch, calls };
}

test('fetchAllHistory walks every page and de-duplicates', async () => {
  const { fetch, calls } = fakeApi(['A', 'B', 'C', 'D', 'E', 'A'], { total: 5 });
  const items = await fetchAllHistory({ fetch });
  assert.deepEqual(items.map((i) => i.id).sort(), ['A', 'B', 'C', 'D', 'E']);
  assert.equal(calls.length, 2);
});

test('fetchTaggedIds collects ids across pages', async () => {
  const { fetch } = fakeApi(['A', 'B', 'C', 'D', 'E'], { size: 2 });
  const ids = await fetchTaggedIds({ param: 'service', slug: 'virtual-machines', fetch });
  assert.deepEqual([...ids].sort(), ['A', 'B', 'C', 'D', 'E']);
});

test('fetchTaggedIds ignores an unknown slug that echoes the unfiltered list', async () => {
  const { fetch } = fakeApi(['A', 'B', 'C'], { size: 5 });
  const ids = await fetchTaggedIds({ param: 'service', slug: 'nope', allTotal: 3, fetch });
  assert.equal(ids.size, 0);
});

test('mapPool bounds concurrency and keeps result order', async () => {
  let running = 0;
  let peak = 0;
  const results = await mapPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 5));
    running -= 1;
    return n * 2;
  });
  assert.deepEqual(results, [2, 4, 6, 8, 10, 12, 14]);
  assert.equal(peak, 3);
});
