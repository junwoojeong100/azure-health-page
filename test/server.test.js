import assert from 'node:assert/strict';
import net from 'node:net';
import { after, before, test } from 'node:test';
import { DemoStore } from '../src/model/demo.js';
import { startServer } from '../src/server/app.js';

const NOW = Date.UTC(2026, 10, 25, 12, 0);
let server;
let base;
let loading;
let loadingBase;

before(async () => {
  server = await startServer({ store: new DemoStore({ now: () => NOW }), port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${server.address().port}`;
  loading = await startServer({ store: { ready: false }, port: 0, host: '127.0.0.1' });
  loadingBase = `http://127.0.0.1:${loading.address().port}`;
});
after(() => Promise.all([server, loading].map((s) => new Promise((resolve) => s.close(resolve)))));

const getJson = async (path, init) => {
  const res = await fetch(base + path, init);
  return { res, body: await res.json() };
};

test('GET /api/summary returns status, groups with bars, active and past incidents', async () => {
  const { res, body } = await getJson('/api/summary');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(body.meta.demo, true);
  assert.equal(body.window.days, 90);
  assert.equal(body.status.level, 'partial_outage');
  assert.equal(body.past.length, 15);
  assert.deepEqual(body.active.map((i) => i.id), ['demo-aoai-sweden', 'demo-monitor-westeurope'], 'most severe first');

  const ai = body.groups.find((g) => g.id === 'ai-machine-learning');
  assert.equal(ai.status, 'partial_outage');
  assert.ok(Object.keys(ai.days).length > 0);
  assert.ok(ai.components.every((c) => typeof c.uptime === 'number'));
  assert.ok(body.zones.length > 0);
});

test('summary honours the region filter and falls back to all regions for unknown values', async () => {
  const eu = await getJson('/api/summary?region=sweden-central');
  assert.equal(eu.body.region, 'sweden-central');
  const asia = await getJson('/api/summary?region=east-asia');
  const aoai = (r) => r.body.groups.find((g) => g.id === 'ai-machine-learning').components.find((c) => c.id === 'azure-openai-service');
  assert.equal(aoai(eu).status, 'partial_outage');
  assert.equal(aoai(asia).status, 'operational', 'the Sweden Central warning does not leak into East Asia');

  const bogus = await getJson('/api/summary?region=mars');
  assert.equal(bogus.body.region, 'all');
});

test('incident list, detail and 404', async () => {
  const list = await getJson('/api/incidents');
  assert.ok(list.body.incidents.length >= 10);
  assert.ok(list.body.filters.products.length > 10);
  assert.equal(list.body.incidents[0].updates, undefined, 'list payload stays light');

  const detail = await getJson('/api/incidents/DEMO-7K2P-W91');
  assert.equal(detail.res.status, 200);
  assert.equal(detail.body.sections[0].title, 'What happened?');
  assert.ok(detail.body.products.some((p) => p.name === 'ExpressRoute'));

  const missing = await getJson('/api/incidents/nope');
  assert.equal(missing.res.status, 404);
});

test('a malformed %-escape in an incident id is a 404, not a server error', async () => {
  const { res, body } = await getJson('/api/incidents/%E0%A4%A');
  assert.equal(res.status, 404);
  assert.equal(body.error, 'not_found');
  assert.equal((await getJson('/api/incidents/DEMO-7K2P-W91')).res.status, 200, 'real ids still resolve');
});

test('a request target that is not a valid URL is a 400, not a server error', async () => {
  const statusLine = await new Promise((resolve, reject) => {
    const socket = net.connect(server.address().port, '127.0.0.1', () => socket.write('GET http://[::1 HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'));
    let received = '';
    socket.on('data', (chunk) => (received += chunk));
    socket.on('close', () => resolve(received.split('\r\n')[0]));
    socket.on('error', reject);
  });
  assert.match(statusLine, /^HTTP\/1\.1 400 /);
});

test('GET /api/uptime returns twelve monthly values per component', async () => {
  const { body } = await getJson('/api/uptime?year=2026');
  assert.equal(body.year, 2026);
  assert.ok(body.groups.every((g) => g.values.length === 12 && g.components.every((c) => c.values.length === 12)));
  assert.ok(body.years.includes(2026));
});

test('serves RSS, Atom and Statuspage-compatible JSON', async () => {
  const rss = await (await fetch(`${base}/history.rss`)).text();
  assert.match(rss, /<rss version="2.0">/);
  assert.match(rss, /<item>/);
  const atom = await (await fetch(`${base}/history.atom`)).text();
  assert.match(atom, /<feed xmlns="http:\/\/www.w3.org\/2005\/Atom">/);

  const status = await getJson('/api/v2/status.json');
  assert.deepEqual(Object.keys(status.body), ['page', 'status']);
  assert.equal(status.body.status.indicator, 'major');
  const summary = await getJson('/api/v2/summary.json');
  assert.ok(summary.body.components.some((c) => c.group === true));
  assert.equal(summary.body.incidents.length, 2);
  assert.ok(summary.body.incidents[0].incident_updates.length > 0);
});

test('page routes fall back to the SPA shell; assets are served; unknown files 404', async () => {
  for (const route of ['/', '/history', '/uptime', '/incidents/DEMO-7K2P-W91']) {
    const res = await fetch(base + route);
    assert.equal(res.status, 200, route);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.match(await res.text(), /<div id="app"/);
  }
  const css = await fetch(`${base}/css/status.css`);
  assert.match(css.headers.get('content-type'), /text\/css/);
  assert.equal((await fetch(`${base}/nope.js`)).status, 404);
});

test('path traversal cannot escape the public directory', async () => {
  for (const evil of ['/../package.json', '/%2e%2e/package.json', '/css/../../package.json']) {
    const res = await fetch(base + evil);
    assert.notEqual(res.status, 200, evil);
    assert.ok(!(await res.text()).includes('azure-health-page'), evil);
  }
});

test('responses are cacheable via ETag and compressed when asked', async () => {
  const first = await fetch(`${base}/api/summary`);
  const etag = first.headers.get('etag');
  assert.ok(etag);
  await first.arrayBuffer();
  const again = await fetch(`${base}/api/summary`, { headers: { 'if-none-match': etag } });
  assert.equal(again.status, 304);

  // fetch() transparently decodes gzip, so check the raw header via a manual request.
  const res = await fetch(`${base}/api/incidents`, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(res.headers.get('content-encoding'), 'gzip');
  assert.ok((await res.json()).incidents.length > 0);
});

test('sets security headers and rejects non-GET methods', async () => {
  const res = await fetch(`${base}/`);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const post = await fetch(`${base}/api/summary`, { method: 'POST' });
  assert.equal(post.status, 405);
});

test('the shell uses a <base> so nested routes load assets, and the CSP lets it through', async () => {
  const res = await fetch(`${base}/incidents/DEMO-7K2P-W91`);
  const html = await res.text();
  assert.match(html, /<base href="\/" \/>/);
  assert.match(res.headers.get('content-security-policy'), /base-uri 'self'/);
  assert.ok(!/(?:href|src)="\/(?!\/)/.test(html.replace(/<base[^>]*>/, '')), 'asset URLs are relative to the base, never root-absolute');
});

test('API answers 503 with Retry-After until the first snapshot exists', async () => {
  const res = await fetch(`${loadingBase}/api/summary`);
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('retry-after'), '3');
  assert.equal((await res.json()).error, 'loading');
  const health = await (await fetch(`${loadingBase}/healthz`)).json();
  assert.deepEqual(health, { ok: true, ready: false });
});
