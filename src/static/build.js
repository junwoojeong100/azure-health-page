import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAtom, buildRss } from '../server/feeds.js';
import { buildCompat, incidentDetail } from '../model/summary.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const SRC_DIR = path.join(ROOT, 'src');

/**
 * Modules the browser runs itself on a static host (see public/js/data.js). Their whole import
 * closure is copied to /shared, so server and browser compute bars and uptime with the same code.
 */
const SHARED_ENTRIES = ['model/summary.js', 'model/catalog.js'];

/** GitHub Pages cannot set headers, so the same policy the server sends goes in a <meta> tag. */
const CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'none'";

/** "azure-health-page", "/azure-health-page" or "" -> "/azure-health-page/" or "/". */
export function normalizeBasePath(value = '/') {
  const trimmed = String(value ?? '').trim().replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}/` : '/';
}

/** File-system safe name for an incident id (ids look like "7Q30-010" or "_SVS-5_G"). */
export const incidentKey = (id) => encodeURIComponent(id);

const writeText = async (file, text) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return Buffer.byteLength(text);
};

/** Every relative module `file` imports, transitively. Throws on anything a browser could not load. */
async function importClosure(entries) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length) {
    const rel = queue.pop();
    if (seen.has(rel)) continue;
    seen.add(rel);
    const source = await readFile(path.join(SRC_DIR, rel), 'utf8');
    for (const match of source.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'";]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g)) {
      const specifier = match[1] ?? match[2];
      if (!specifier.startsWith('.')) {
        throw new Error(`src/${rel} imports "${specifier}", which the browser cannot load; shared modules must stay dependency-free.`);
      }
      queue.push(path.normalize(path.join(path.dirname(rel), specifier)).split(path.sep).join('/'));
    }
  }
  return [...seen];
}

function renderShell(template, { basePath, demoUrl }) {
  if (!template.includes('<base href="/" />')) throw new Error('public/index.html must contain <base href="/" />');
  const tags = [
    '<meta name="azure-status-mode" content="static" />',
    demoUrl ? `<meta name="azure-status-demo" content="${demoUrl}" />` : '',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
  ].filter(Boolean);
  return template
    .replace('<base href="/" />', `<base href="${basePath}" />`)
    .replace('<meta charset="utf-8" />', `<meta charset="utf-8" />\n    ${tags.join('\n    ')}`);
}

/** The incidents without their (large) post-incident-review bodies; those are loaded per incident. */
const lightIncident = ({ sections, intro, ...rest }) => rest;

/**
 * Write a complete static copy of the site: the front end, one dataset the browser computes bars and
 * uptime from, a JSON file per incident, feeds, and an index.html for every route so deep links work.
 *
 * @param derived { catalog, incidents, intervals } as returned by Store#derive
 * @returns { files, bytes }
 */
export async function buildStaticSite({ derived, meta, now, outDir, basePath = '/', publicUrl, demoUrl }) {
  const { catalog, incidents, intervals } = derived;
  const base = normalizeBasePath(basePath);
  const origin = String(publicUrl ?? '').replace(/\/+$/, '');
  if (!origin) throw new Error('publicUrl is required (feeds need absolute links)');

  let files = 0;
  let bytes = 0;
  const put = async (relative, text) => {
    bytes += await writeText(path.join(outDir, relative), text);
    files += 1;
  };

  // Front end, copied as-is except for the HTML shell.
  await mkdir(outDir, { recursive: true });
  await cp(PUBLIC_DIR, outDir, { recursive: true, filter: (source) => path.basename(source) !== 'index.html' });
  const shell = renderShell(await readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8'), { basePath: base, demoUrl });
  const shellRoutes = ['index.html', '404.html', 'history/index.html', 'uptime/index.html', ...incidents.map((i) => `incidents/${incidentKey(i.id)}/index.html`)];
  for (const route of shellRoutes) await put(route, shell);
  await put('.nojekyll', '');

  // Modules the browser shares with the server.
  for (const rel of await importClosure(SHARED_ENTRIES)) {
    await put(`shared/${rel}`, await readFile(path.join(SRC_DIR, rel), 'utf8'));
  }

  // Data. The catalog is rebuilt in the browser from its source form (zones + products with cells).
  const snapshot = {
    zones: catalog.zones,
    categories: catalog.groups.map((group) => ({
      name: group.name,
      products: group.products.map((product) => ({ name: product.name, cells: product.cells })),
    })),
  };
  await put('data/dataset.json', JSON.stringify({ version: 1, generatedAt: now, meta, snapshot, incidents: incidents.map(lightIncident), intervals }));
  for (const incident of incidents) {
    await put(`data/incidents/${incidentKey(incident.id)}.json`, JSON.stringify({ ...incidentDetail(incident, catalog), meta }));
  }

  // Feeds and the Statuspage-compatible API.
  const compat = buildCompat({ derived, meta, now, origin });
  await put('api/v2/status.json', JSON.stringify(compat.status));
  await put('api/v2/summary.json', JSON.stringify(compat.summary));
  await put('api/v2/incidents.json', JSON.stringify(compat.incidents));
  await put('history.rss', buildRss({ incidents, origin, now }));
  await put('history.atom', buildAtom({ incidents, origin, now }));

  return { files, bytes };
}
