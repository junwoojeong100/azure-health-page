import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { Store } from '../src/model/store.js';
import { buildSummary } from '../src/model/summary.js';
import { fakeAzure, sampleRss } from './helpers.js';

const NOW = Date.UTC(2026, 10, 25, 12, 0);

const dirs = [];
const tempDir = async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'azure-health-'));
  dirs.push(dir);
  return dir;
};
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

test('refreshes status, RSS and history, tags incidents, and derives bars inputs', async () => {
  const { fetch } = fakeAzure();
  const store = new Store({ dataDir: await tempDir(), fetch, now: () => NOW });
  assert.equal(store.ready, false);

  await store.refreshStatus();
  await store.refreshRss();
  await store.refreshHistory();

  assert.equal(store.ready, true);
  assert.deepEqual(store.errors, {});
  assert.equal(store.state.history.items.length, 2);
  assert.deepEqual(store.state.tags.byId['AAAA-111'], { products: ['virtual-machines'], regions: ['us-east'] });
  assert.deepEqual([...store.state.tags.done].sort(), ['AAAA-111', 'BBBB-222']);

  const derived = store.derive();
  const incident = derived.incidents.find((i) => i.id === 'AAAA-111');
  assert.deepEqual(incident.products, ['virtual-machines']);
  assert.deepEqual(incident.regions, ['east-us']);
  assert.ok(derived.intervals.some((iv) => iv.product === 'virtual-machines' && iv.incidentId === 'AAAA-111'));

  // The Warning cell on the status page is being tracked as an open outage.
  assert.ok(derived.intervals.some((iv) => iv.product === 'virtual-machines' && iv.end === null && iv.level === 'partial_outage'));
  assert.equal(store.meta().warmingUp, false);
});

test('a second history refresh does not re-run the tag queries', async () => {
  const { fetch, calls } = fakeAzure();
  const store = new Store({ dataDir: await tempDir(), fetch, now: () => NOW });
  await store.refreshStatus();
  await store.refreshHistory();
  const tagQueries = () => calls.filter((u) => u.includes('statushistoryapi') && !u.includes('serviceSlug=all&regionSlug=all')).length;
  const before = tagQueries();
  assert.ok(before > 0);

  await store.refreshHistory();
  assert.equal(tagQueries(), before);
});

test('state is persisted and restored', async () => {
  const dataDir = await tempDir();
  const { fetch } = fakeAzure();
  const first = new Store({ dataDir, fetch, now: () => NOW });
  await first.refreshStatus();
  await first.refreshHistory();

  const second = new Store({ dataDir, fetch: async () => { throw new Error('offline'); }, now: () => NOW });
  await second.load();
  assert.equal(second.ready, true, 'serves the saved snapshot immediately');
  assert.equal(second.state.history.items.length, 2);
  assert.ok(second.derive().incidents.length >= 2);
});

test('a live warning plus an official RSS post shows up as an active incident on the summary', async () => {
  const { fetch } = fakeAzure({ rss: sampleRss });
  const store = new Store({ dataDir: await tempDir(), fetch, now: () => NOW });
  await store.refreshStatus();
  await store.refreshRss();
  await store.refreshHistory();

  const summary = buildSummary({ derived: store.derive(), meta: store.meta(), region: 'all', now: NOW });
  assert.equal(summary.status.level, 'partial_outage');
  assert.equal(summary.status.indicator, 'major');
  assert.deepEqual(summary.active.map((i) => i.title), ['Azure Front Door - Investigating']);

  const vms = summary.groups.find((g) => g.id === 'compute').components.find((c) => c.id === 'virtual-machines');
  assert.equal(vms.status, 'partial_outage');
  assert.ok(vms.days['2026-11-25'].p >= 1, 'today already shows the outage observed since the first poll');
});

test('a failed refresh is recorded without throwing and keeps the last good data', async () => {
  const good = fakeAzure();
  const store = new Store({ dataDir: await tempDir(), fetch: good.fetch, now: () => NOW });
  await store.refreshStatus();
  assert.equal(store.ready, true);

  store.fetch = fakeAzure({ failStatus: true }).fetch;
  await store.refreshStatus();
  assert.match(store.errors.status.message, /boom/);
  assert.equal(store.ready, true);
  assert.equal(store.derive().catalog.groups.length, 2);
});

test('a status page without products is rejected as a layout change', async () => {
  const store = new Store({ dataDir: await tempDir(), fetch: async () => '<html><body>maintenance</body></html>', now: () => NOW });
  await store.refreshStatus();
  assert.match(store.errors.status.message, /layout changed/);
  assert.equal(store.ready, false);
});
