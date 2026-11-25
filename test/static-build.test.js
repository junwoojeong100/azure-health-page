import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { DemoStore } from '../src/model/demo.js';
import { Store } from '../src/model/store.js';
import { buildIncidentList, buildSummary, buildUptime } from '../src/model/summary.js';
import { buildStaticSite, normalizeBasePath } from '../src/static/build.js';
import { fakeAzure } from './helpers.js';

const NOW = Date.UTC(2026, 10, 25, 12, 0);
const ORIGIN = 'https://example.github.io/azure-health-page';

const dirs = [];
const tempDir = async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'azure-static-'));
  dirs.push(dir);
  return dir;
};
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

const read = (dir, file) => readFile(path.join(dir, file), 'utf8');
const exists = (dir, file) => stat(path.join(dir, file)).then(() => true, () => false);

async function build(store) {
  const outDir = await tempDir();
  const derived = store.derive();
  const meta = store.meta();
  await buildStaticSite({ derived, meta, now: NOW, outDir, basePath: 'azure-health-page', publicUrl: `${ORIGIN}/` });
  return { outDir, derived, meta };
}

test('normalizeBasePath always gives a leading and trailing slash', () => {
  assert.equal(normalizeBasePath('azure-health-page'), '/azure-health-page/');
  assert.equal(normalizeBasePath('/azure-health-page'), '/azure-health-page/');
  assert.equal(normalizeBasePath('/a/b/'), '/a/b/');
  assert.equal(normalizeBasePath(''), '/');
  assert.equal(normalizeBasePath(undefined), '/');
});

test('writes the front end, per-route shells, data, feeds and the Pages markers', async () => {
  const { outDir } = await build(new DemoStore({ now: () => NOW }));

  const index = await read(outDir, 'index.html');
  assert.match(index, /<base href="\/azure-health-page\/" \/>/);
  assert.match(index, /<meta name="azure-status-mode" content="static" \/>/);
  assert.match(index, /Content-Security-Policy" content="[^"]*base-uri 'self'/);

  // Deep links work without a server: every route has its own copy of the shell, and 404.html too.
  for (const route of ['404.html', 'history/index.html', 'uptime/index.html', 'incidents/DEMO-7K2P-W91/index.html']) {
    assert.equal(await read(outDir, route), index, route);
  }
  for (const file of ['.nojekyll', 'css/status.css', 'js/main.js', 'js/data.js', 'favicon.svg', 'data/dataset.json', 'data/incidents/DEMO-7K2P-W91.json']) {
    assert.ok(await exists(outDir, file), file);
  }

  // Feeds and the compatibility API carry absolute links under the public URL.
  assert.match(await read(outDir, 'history.rss'), new RegExp(`<link>${ORIGIN}/incidents/DEMO-7K2P-W91</link>`));
  assert.match(await read(outDir, 'history.atom'), new RegExp(`href="${ORIGIN}/incidents/DEMO-7K2P-W91"`));
  const status = JSON.parse(await read(outDir, 'api/v2/status.json'));
  assert.equal(status.page.url, ORIGIN);
});

test('the dataset is light; each incident has its own detail file with the full review', async () => {
  const { outDir, derived } = await build(new DemoStore({ now: () => NOW }));

  const dataset = JSON.parse(await read(outDir, 'data/dataset.json'));
  assert.equal(dataset.generatedAt, NOW);
  assert.equal(dataset.incidents.length, derived.incidents.length);
  assert.ok(dataset.incidents.every((i) => !('sections' in i) && !('intro' in i)), 'review bodies are not in the dataset');
  assert.ok(dataset.intervals.length > 0);

  const detail = JSON.parse(await read(outDir, 'data/incidents/DEMO-7K2P-W91.json'));
  assert.equal(detail.sections[0].title, 'What happened?');
  assert.ok(detail.products.some((p) => p.name === 'ExpressRoute'));
  assert.equal(detail.meta.demo, true);
});

test('only dependency-free modules are shared with the browser', async () => {
  const { outDir } = await build(new DemoStore({ now: () => NOW }));
  for (const file of ['shared/model/summary.js', 'shared/model/compute.js', 'shared/model/catalog.js', 'shared/model/status.js', 'shared/lib/time.js', 'shared/lib/text.js']) {
    assert.ok(await exists(outDir, file), file);
  }
  // Nothing that needs cheerio, fs or fetch may leak into the browser bundle.
  for (const file of ['shared/lib/sanitize.js', 'shared/lib/fetch.js', 'shared/model/store.js', 'shared/model/incidents.js']) {
    assert.equal(await exists(outDir, file), false, file);
  }
});

/**
 * The browser rebuilds the catalog from the dataset and runs the copied modules. It must give exactly
 * what the server computes from the original data, for every view and region.
 */
async function assertBrowserMatchesServer({ outDir, derived, meta }) {
  const shared = await import(pathToFileURL(path.join(outDir, 'shared/model/summary.js')));
  const { buildCatalog } = await import(pathToFileURL(path.join(outDir, 'shared/model/catalog.js')));
  const dataset = JSON.parse(await read(outDir, 'data/dataset.json'));
  const browser = {
    catalog: buildCatalog({ snapshot: dataset.snapshot, filters: null }),
    incidents: dataset.incidents,
    intervals: dataset.intervals,
  };

  const regions = ['all', ...derived.catalog.regions.map((r) => r.key).slice(0, 6)];
  for (const region of regions) {
    assert.deepEqual(shared.buildSummary({ derived: browser, meta, region, now: NOW }), buildSummary({ derived, meta, region, now: NOW }), `summary ${region}`);
    assert.deepEqual(shared.buildUptime({ derived: browser, region, year: 2026, now: NOW }), buildUptime({ derived, region, year: 2026, now: NOW }), `uptime ${region}`);
  }
  assert.deepEqual(shared.buildIncidentList({ derived: browser }), buildIncidentList({ derived }), 'incident list');
}

test('browser-side summary, uptime and incident list equal the server’s (demo data)', async () => {
  await assertBrowserMatchesServer(await build(new DemoStore({ now: () => NOW })));
});

test('browser-side results equal the server’s for data that went through the real pipeline', async () => {
  const dir = await tempDir();
  const store = new Store({ dataDir: dir, fetch: fakeAzure().fetch, now: () => NOW });
  await store.refreshStatus();
  await store.refreshHistory();
  const built = await build(store);
  await assertBrowserMatchesServer(built);

  const summary = buildSummary({ derived: built.derived, meta: built.meta, region: 'all', now: NOW });
  assert.ok(summary.groups.some((g) => Object.keys(g.days).length > 0), 'the PIR shows up in the bars');
});
