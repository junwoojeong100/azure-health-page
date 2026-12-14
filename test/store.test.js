import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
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

test('saves started at the same time all succeed and leave one valid state file', async () => {
  const dataDir = await tempDir();
  const store = new Store({ dataDir, now: () => NOW });
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => store.save()));
  assert.deepEqual(results.filter((r) => r.status === 'rejected').map((r) => r.reason.message), []);
  assert.deepEqual(await readdir(dataDir), ['state.json'], 'no temp files left behind');
  assert.equal(JSON.parse(await readFile(path.join(dataDir, 'state.json'), 'utf8')).version, 1);
});

test('an active event listed on the status page and in the RSS feed shows once, as an active incident', async () => {
  const title = 'Azure Storage experiencing issues across multiple regions';
  const rss = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel><title>Azure Status</title>
  <item>
    <guid isPermaLink="false">azure-storage-experiencing-issues-across-multiple-regions</guid>
    <title>${title}</title>
    <pubDate>Wed, 25 Nov 2026 10:00:00 Z</pubDate>
    <description>&lt;p&gt;&lt;strong&gt;What happened&lt;/strong&gt;&lt;/p&gt;&lt;p&gt;We identified an issue affecting Azure Storage. We confirmed that recovered servers remain healthy.&lt;/p&gt;</description>
  </item>
</channel></rss>`;
  const events = [
    {
      title,
      trackingId: 'YG6T-SK8',
      body: '<p><strong>What happened</strong></p><p>We identified an issue affecting Azure Storage. We confirmed that recovered servers remain healthy.</p>',
      updated: '11:30 UTC on 25 November 2026',
    },
  ];
  const store = new Store({ dataDir: await tempDir(), fetch: fakeAzure({ rss, events }).fetch, now: () => NOW });
  await store.refreshStatus();
  await store.refreshRss();
  await store.refreshHistory();

  const summary = buildSummary({ derived: store.derive(), meta: store.meta(), region: 'all', now: NOW });
  assert.deepEqual(summary.active.map((i) => [i.title, i.status, i.impact]), [[title, 'identified', 'partial_outage']]);
  assert.equal(summary.active[0].updates[0].at, Date.UTC(2026, 10, 25, 11, 30), 'timestamp of the latest post, from the status page');
  assert.ok(!summary.past.some((day) => day.incidents.some((i) => i.title === title)), 'not listed as resolved');

  // The "Impacted services" copies Azure shows during an event must not add a group or change product ids.
  assert.deepEqual(summary.groups.map((g) => g.id), ['compute', 'databases']);
  assert.ok(summary.groups[0].components.some((c) => c.id === 'virtual-machines'));
});

test('an event keeps its Tracking ID and severity after it leaves the status page, and a PIR then replaces its post', async () => {
  const title = 'Azure Cosmos DB failures in East US';
  const rss = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel><title>Azure Status</title>
  <item>
    <guid isPermaLink="false">azure-cosmos-db-failures-in-east-us</guid>
    <title>${title}</title>
    <pubDate>Wed, 25 Nov 2026 10:00:00 Z</pubDate>
    <description>&lt;p&gt;We are investigating failures for Cosmos DB customers in East US.&lt;/p&gt;</description>
  </item>
</channel></rss>`;
  const events = (trackingId) => [
    {
      title,
      trackingId,
      label: 'Critical',
      body: '<p><strong>What happened</strong></p><p>We are investigating failures for Cosmos DB customers in East US.</p>',
      updated: '11:30 UTC on 25 November 2026',
    },
  ];

  // AAAA-111 is the id of a PIR in the fake history; ZZZZ-999 has none.
  for (const [trackingId, hasPir] of [['AAAA-111', true], ['ZZZZ-999', false]]) {
    const store = new Store({ dataDir: await tempDir(), fetch: fakeAzure({ rss, events: events(trackingId) }).fetch, now: () => NOW });
    await store.refreshStatus();
    await store.refreshRss();
    await store.refreshHistory();
    assert.deepEqual(Object.values(store.state.rss.archive).map((i) => [i.trackingId, i.code]), [[trackingId, 'c']]);

    // The event is resolved: gone from the status page and from the feed.
    store.fetch = fakeAzure().fetch;
    await store.refreshStatus();
    await store.refreshRss();
    const official = store.derive().incidents.filter((i) => i.source === 'azure');
    if (hasPir) assert.deepEqual(official, [], `${trackingId}: listed once, as the PIR`);
    else assert.deepEqual(official.map((i) => [i.status, i.impact]), [['resolved', 'major_outage']], `${trackingId}: keeps its Critical severity`);
  }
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

test('the log keeps a trail of an event opening, updating and clearing, of RSS posts, and of a refresh failing and recovering', async () => {
  const lines = [];
  const logged = () => lines.splice(0);
  const store = new Store({ dataDir: await tempDir(), fetch: fakeAzure().fetch, now: () => NOW, log: (line) => lines.push(line) });
  const title = 'Azure Cosmos DB failures in East US';
  const openEvent = (updated) => [{ title, trackingId: 'AAAA-111', label: 'Critical', body: '<p>We are investigating.</p>', updated }];

  await store.refreshStatus();
  assert.deepEqual(logged(), [], 'no event, no entry');

  store.fetch = fakeAzure({ events: openEvent('10:00 UTC on 25 November 2026') }).fetch;
  await store.refreshStatus();
  assert.deepEqual(logged(), [`event started: AAAA-111 [critical] "${title}"`]);

  store.fetch = fakeAzure({ events: openEvent('11:30 UTC on 25 November 2026') }).fetch;
  await store.refreshStatus();
  assert.deepEqual(logged(), [`event updated: AAAA-111 [critical] "${title}" (last update 2026-11-25T11:30:00.000Z)`]);

  store.fetch = fakeAzure({ failStatus: true }).fetch;
  await store.refreshStatus();
  assert.deepEqual(logged(), ['status refresh failed: boom']);

  store.fetch = fakeAzure().fetch;
  await store.refreshStatus();
  assert.deepEqual(logged(), [`event cleared: AAAA-111 [critical] "${title}"`, 'status refresh recovered (failing since 2026-11-25T12:00:00.000Z)']);

  store.fetch = fakeAzure({ rss: sampleRss }).fetch;
  await store.refreshRss();
  assert.deepEqual(logged(), ['rss feed: 2 active post(s) at startup']);
  await store.refreshRss();
  assert.deepEqual(logged(), [], 'an unchanged feed is not logged again');

  store.fetch = fakeAzure().fetch;
  await store.refreshRss();
  assert.deepEqual(logged(), ['rss post left the feed: "Azure Front Door - Investigating"', 'rss post left the feed: "RESOLVED: Azure Storage"']);

  store.fetch = fakeAzure({ rss: sampleRss }).fetch;
  await store.refreshRss();
  assert.deepEqual(logged(), [
    'rss post added: "Azure Front Door - Investigating" (investigating)',
    'rss post added: "RESOLVED: Azure Storage" (resolved)',
  ]);
});
