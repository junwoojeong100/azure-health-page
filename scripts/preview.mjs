#!/usr/bin/env node
/**
 * Serve a static build the way GitHub Pages does, to check it locally:
 * under a base path, directories redirect to a trailing slash, unknown paths get 404.html with a 404.
 *
 *   npm run build:static -- --base /azure-health-page/
 *   BASE_PATH=/azure-health-page/ npm run preview      -> http://localhost:4173/azure-health-page/
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { normalizeBasePath } from '../src/static/build.js';

const dir = path.resolve(process.argv[2] ?? process.env.OUT_DIR ?? 'dist');
const base = normalizeBasePath(process.env.BASE_PATH ?? '/');
const port = Number(process.env.PORT ?? 4173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.rss': 'application/rss+xml; charset=utf-8',
  '.atom': 'application/atom+xml; charset=utf-8',
};

async function resolveFile(pathname) {
  if (!pathname.startsWith(base)) return null;
  let relative;
  try {
    relative = decodeURIComponent(pathname.slice(base.length));
  } catch {
    return null; // malformed %-escape: a 404, not a crashed server
  }
  const target = path.normalize(path.join(dir, relative));
  if (target !== dir && !target.startsWith(dir + path.sep)) return null;
  try {
    const info = await stat(target);
    if (info.isDirectory()) return pathname.endsWith('/') ? path.join(target, 'index.html') : { redirect: `${pathname}/` };
    return target;
  } catch {
    return null;
  }
}

createServer(async (req, res) => {
  const { pathname, search } = new URL(req.url, 'http://localhost');
  if (pathname === base.slice(0, -1)) {
    res.writeHead(301, { location: base }).end();
    return;
  }
  const file = await resolveFile(pathname);
  if (file?.redirect) {
    res.writeHead(301, { location: file.redirect + search }).end();
    return;
  }
  try {
    const body = await readFile(file ?? path.join(dir, '404.html'));
    res.writeHead(file ? 200 : 404, { 'content-type': MIME[path.extname(file ?? '404.html')] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(port, () => console.log(`Serving ${path.relative(process.cwd(), dir) || '.'} at http://localhost:${port}${base}`));
