import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildAtom, buildRss } from './feeds.js';
import { buildCompat, buildIncidentList, buildSummary, buildUptime, incidentDetail } from '../model/summary.js';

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
};

const PAGE_ROUTES = [/^\/$/, /^\/history\/?$/, /^\/uptime\/?$/, /^\/incidents\/[^/]+\/?$/];

/** A path segment as typed; a malformed %-escape is kept as is, so it simply matches nothing. */
function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function send(req, res, status, body, headers = {}) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const out = { ...SECURITY_HEADERS, ...headers };
  const etag = `"${createHash('sha1').update(buffer).digest('base64url').slice(0, 20)}"`;
  if (status === 200) {
    out.etag = etag;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, out);
      res.end();
      return;
    }
  }
  const compressible = /^(text|application\/json|application\/(rss|atom)|image\/svg)/.test(out['content-type'] ?? '');
  if (compressible && buffer.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
    const zipped = gzipSync(buffer);
    res.writeHead(status, { ...out, 'content-encoding': 'gzip', vary: 'accept-encoding', 'content-length': zipped.length });
    res.end(req.method === 'HEAD' ? undefined : zipped);
    return;
  }
  res.writeHead(status, { ...out, 'content-length': buffer.length });
  res.end(req.method === 'HEAD' ? undefined : buffer);
}

const sendJson = (req, res, status, data, headers = {}) =>
  send(req, res, status, JSON.stringify(data), { 'content-type': MIME['.json'], 'cache-control': 'no-cache', ...headers });

async function sendFile(req, res, file) {
  const info = await stat(file);
  const body = await readFile(file);
  send(req, res, 200, body, {
    'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
    'cache-control': 'no-cache',
    'last-modified': info.mtime.toUTCString(),
  });
}

/**
 * HTTP handler factory. `store` provides { ready, derive(), meta(), now() }; it is injected so
 * the same app serves live data or the demo dataset.
 */
export function createApp({ store, publicUrl } = {}) {
  const origin = (req) => publicUrl ?? `http://${req.headers.host ?? 'localhost'}`;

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

  function handleData(req, res, url) {
    const { pathname } = url;
    const derived = store.derive();
    const now = store.now();
    const meta = store.meta();
    const region = url.searchParams.get('region') ?? 'all';

    if (pathname === '/api/summary') return sendJson(req, res, 200, buildSummary({ derived, meta, region, now }));
    if (pathname === '/api/incidents') return sendJson(req, res, 200, { ...buildIncidentList({ derived }), meta });
    if (pathname === '/api/uptime') {
      const uptime = buildUptime({ derived, region, year: url.searchParams.get('year'), now });
      return sendJson(req, res, 200, { ...uptime, meta });
    }

    const match = pathname.match(/^\/api\/incidents\/([^/]+)$/);
    if (match) {
      const id = decodeSegment(match[1]);
      const incident = derived.incidents.find((i) => i.id === id);
      if (!incident) return sendJson(req, res, 404, { error: 'not_found', message: `No incident ${id}` });
      return sendJson(req, res, 200, { ...incidentDetail(incident, derived.catalog), meta });
    }

    const compat = buildCompat({ derived, meta, now, origin: origin(req) });
    if (pathname === '/api/v2/status.json') return sendJson(req, res, 200, compat.status);
    if (pathname === '/api/v2/summary.json') return sendJson(req, res, 200, compat.summary);
    if (pathname === '/api/v2/incidents.json') return sendJson(req, res, 200, compat.incidents);

    const feedArgs = { incidents: derived.incidents, origin: origin(req), now };
    if (pathname === '/history.rss') {
      return send(req, res, 200, buildRss(feedArgs), { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'no-cache' });
    }
    if (pathname === '/history.atom') {
      return send(req, res, 200, buildAtom(feedArgs), { 'content-type': 'application/atom+xml; charset=utf-8', 'cache-control': 'no-cache' });
    }
    return sendJson(req, res, 404, { error: 'not_found', message: 'Unknown API route' });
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
