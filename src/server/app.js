import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildAtom, buildRss } from './feeds.js';
import { resolveRegion } from '../model/catalog.js';
import { buildCompat, buildIncidentList, buildSummary, buildUptime, incidentDetail, uptimeYear } from '../model/summary.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; " +
    "frame-ancestors 'none'; base-uri 'self'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};

/** Only sent when the request came in over HTTPS (the Container Apps ingress sets x-forwarded-proto). */
const HSTS = 'max-age=31536000';

/** Data responses are shared for this long (the sources only change every minute or so), up to this many at once. */
const CACHE_MS = 5_000;
const CACHE_MAX = 300;

const PAGE_ROUTES = [/^\/$/, /^\/history\/?$/, /^\/uptime\/?$/, /^\/incidents\/[^/]+\/?$/];

/** A path segment as typed; a malformed %-escape is kept as is, so it simply matches nothing. */
function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** A response ready to send: body, headers and ETag computed once, the gzip form on first use. */
function prepare(status, body, headers = {}) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const out = { ...SECURITY_HEADERS, ...headers };
  const compressible = buffer.length > 1024 && /^(text|application\/json|application\/(rss|atom)|image\/svg)/.test(out['content-type'] ?? '');
  if (compressible) out.vary = 'accept-encoding';
  const etag = status === 200 ? `"${createHash('sha1').update(buffer).digest('base64url').slice(0, 20)}"` : null;
  if (etag) out.etag = etag;
  return { status, headers: out, buffer, etag, compressible, gzip: null };
}

function respond(req, res, prepared) {
  const { status, buffer, etag, compressible } = prepared;
  const headers = req.headers['x-forwarded-proto'] === 'https' ? { ...prepared.headers, 'strict-transport-security': HSTS } : prepared.headers;
  if (etag && req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  if (compressible && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
    prepared.gzip ??= gzipSync(buffer);
    res.writeHead(status, { ...headers, 'content-encoding': 'gzip', 'content-length': prepared.gzip.length });
    res.end(req.method === 'HEAD' ? undefined : prepared.gzip);
    return;
  }
  res.writeHead(status, { ...headers, 'content-length': buffer.length });
  res.end(req.method === 'HEAD' ? undefined : buffer);
}

const send = (req, res, status, body, headers = {}) => respond(req, res, prepare(status, body, headers));

const jsonResponse = (status, data, headers = {}) =>
  prepare(status, JSON.stringify(data), { 'content-type': MIME['.json'], 'cache-control': 'no-cache', ...headers });

const sendJson = (req, res, status, data, headers = {}) => respond(req, res, jsonResponse(status, data, headers));

/**
 * HTTP handler factory. `store` provides { ready, derive(), meta(), now() }; it is injected so
 * the same app serves live data or the demo dataset. `cacheMs` is how long a data response is reused.
 */
export function createApp({ store, publicUrl, cacheMs = CACHE_MS } = {}) {
  const origin = (req) => publicUrl ?? `http://${req.headers.host ?? 'localhost'}`;
  const responses = new Map();
  const files = new Map();

  /** Static files are read and compressed once; a changed mtime or size reloads them. */
  async function sendFile(req, res, file) {
    const info = await stat(file);
    let entry = files.get(file);
    if (!entry || entry.mtimeMs !== info.mtimeMs || entry.size !== info.size) {
      const prepared = prepare(200, await readFile(file), {
        'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
        'cache-control': 'no-cache',
        'last-modified': info.mtime.toUTCString(),
      });
      entry = { mtimeMs: info.mtimeMs, size: info.size, prepared };
      files.set(file, entry);
    }
    respond(req, res, entry.prepared);
  }

  async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return send(req, res, 400, 'Bad request', { 'content-type': MIME['.txt'] });
    }
    const { pathname } = url;

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(req, res, 405, 'Method not allowed', { 'content-type': MIME['.txt'], allow: 'GET, HEAD' });
    }

    if (pathname === '/healthz') {
      return sendJson(req, res, 200, { ok: true, ready: store.ready });
    }

    if (pathname.startsWith('/api/') || pathname === '/history.rss' || pathname === '/history.atom') {
      if (!store.ready) {
        return sendJson(req, res, 503, { error: 'loading', message: 'Waiting for the first Azure status snapshot.' }, { 'retry-after': '3' });
      }
      return handleData(req, res, url);
    }

    if (PAGE_ROUTES.some((rx) => rx.test(pathname))) {
      return sendFile(req, res, path.join(PUBLIC_DIR, 'index.html'));
    }

    const file = path.normalize(path.join(PUBLIC_DIR, pathname));
    if (file.startsWith(PUBLIC_DIR + path.sep)) {
      try {
        return await sendFile(req, res, file);
      } catch {
        /* fall through to 404 */
      }
    }
    return send(req, res, 404, 'Not found', { 'content-type': MIME['.txt'] });
  }

  /** The response for one data route (a 404 for an unknown one). Only 200s are reused. */
  function dataResponse(req, url, derived, region) {
    const { pathname } = url;
    const now = store.now();
    const meta = store.meta();

    if (pathname === '/api/summary') return jsonResponse(200, buildSummary({ derived, meta, region, now }));
    if (pathname === '/api/incidents') return jsonResponse(200, { ...buildIncidentList({ derived }), meta });
    if (pathname === '/api/uptime') {
      return jsonResponse(200, { ...buildUptime({ derived, region, year: url.searchParams.get('year'), now }), meta });
    }

    const match = pathname.match(/^\/api\/incidents\/([^/]+)$/);
    if (match) {
      const id = decodeSegment(match[1]);
      const incident = derived.incidents.find((i) => i.id === id);
      if (!incident) return jsonResponse(404, { error: 'not_found', message: `No incident ${id}` });
      return jsonResponse(200, { ...incidentDetail(incident, derived.catalog), meta });
    }

    const compat = { '/api/v2/status.json': 'status', '/api/v2/summary.json': 'summary', '/api/v2/incidents.json': 'incidents' }[pathname];
    if (compat) return jsonResponse(200, buildCompat({ derived, meta, now, origin: origin(req) })[compat]);

    const feedArgs = { incidents: derived.incidents, origin: origin(req), now };
    if (pathname === '/history.rss') {
      return prepare(200, buildRss(feedArgs), { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'no-cache' });
    }
    if (pathname === '/history.atom') {
      return prepare(200, buildAtom(feedArgs), { 'content-type': 'application/atom+xml; charset=utf-8', 'cache-control': 'no-cache' });
    }
    return jsonResponse(404, { error: 'not_found', message: 'Unknown API route' });
  }

  /**
   * Everyone sees the same data, and a status page is hit hardest during an incident, so a built response (JSON,
   * ETag, gzip) is reused for a few seconds instead of being rebuilt for every request on a 0.25 vCPU replica.
   * The key leaves out what a route ignores (only the summary and uptime read the region, only uptime the year) and
   * uses the year as it is resolved, so the number of distinct entries stays small whatever the query string says.
   */
  function handleData(req, res, url) {
    const derived = store.derive();
    const { pathname } = url;
    const region = resolveRegion(derived.catalog, url.searchParams.get('region'));
    const regional = pathname === '/api/summary' || pathname === '/api/uptime';
    const year = pathname === '/api/uptime' ? uptimeYear({ derived, year: url.searchParams.get('year'), now: store.now() }).selected : '';
    const key = `${origin(req)}|${pathname}|${regional ? region : ''}|${year}`;

    const hit = responses.get(key);
    if (hit && Date.now() - hit.at < cacheMs) return respond(req, res, hit.prepared);

    const prepared = dataResponse(req, url, derived, region);
    if (cacheMs > 0 && prepared.status === 200) {
      responses.delete(key);
      responses.set(key, { at: Date.now(), prepared });
      if (responses.size > CACHE_MAX) responses.delete(responses.keys().next().value);
    }
    return respond(req, res, prepared);
  }

  return (req, res) => {
    handle(req, res).catch((error) => {
      console.error(`request failed: ${req.method} ${req.url}`, error);
      if (!res.headersSent) sendJson(req, res, 500, { error: 'internal', message: 'Something went wrong.' });
      else res.end();
    });
  };
}

export function startServer({ store, port, host, publicUrl }) {
  const server = createServer(createApp({ store, publicUrl }));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}
