#!/usr/bin/env node
/**
 * Build the static site (for GitHub Pages or any static host).
 *
 *   node scripts/build-static.mjs                       live Azure data -> dist/
 *   node scripts/build-static.mjs --demo                simulated incidents instead of Azure data
 *   node scripts/build-static.mjs --with-demo           also publish the simulated demo under /demo/
 *   node scripts/build-static.mjs --base /my-repo/ --url https://me.github.io/my-repo
 *
 * Options can also come from OUT_DIR, BASE_PATH, PUBLIC_URL, DATA_DIR and WITH_DEMO.
 */
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { MINUTE } from '../src/lib/time.js';
import { DemoStore } from '../src/model/demo.js';
import { Store } from '../src/model/store.js';
import { buildStaticSite, normalizeBasePath } from '../src/static/build.js';

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    base: { type: 'string' },
    url: { type: 'string' },
    'data-dir': { type: 'string' },
    demo: { type: 'boolean', default: false },
    'with-demo': { type: 'boolean', default: false },
  },
});

const log = (message) => console.log(`[build] ${message}`);
const fail = (message) => {
  console.error(`[build] ${message}`);
  process.exit(1);
};

const outDir = path.resolve(values.out ?? process.env.OUT_DIR ?? 'dist');
const basePath = normalizeBasePath(values.base ?? process.env.BASE_PATH ?? '/');
const publicUrl = (values.url ?? process.env.PUBLIC_URL ?? `http://localhost:4173${basePath.slice(0, -1)}`).replace(/\/+$/, '');
const withDemo = values['with-demo'] || /^(1|true|yes)$/i.test(process.env.WITH_DEMO ?? '');

let store;
if (values.demo) {
  store = new DemoStore();
  log('using the simulated demo dataset');
} else {
  store = new Store({
    dataDir: values['data-dir'] ?? process.env.DATA_DIR ?? 'data',
    log,
    // Builds run every ~10 minutes (and cron can be late), so observations that far apart are still one event.
    observedStaleGap: 45 * MINUTE,
  });
  await store.load();
  await Promise.all([store.refreshStatus(), store.refreshRss()]);
  await store.refreshHistory();

  if (!store.ready) fail('The Azure status page could not be fetched and nothing is cached; not publishing an empty site.');
  if (!store.state.history.items.length) fail('No incident history is available; not publishing a site without it.');
  for (const [task, error] of Object.entries(store.errors)) log(`warning: ${task} refresh failed (${error.message}); keeping the last good data`);
  await store.save();
}

await rm(outDir, { recursive: true, force: true });
const stats = await buildStaticSite({
  derived: store.derive(),
  meta: store.meta(),
  now: Date.now(),
  outDir,
  basePath,
  publicUrl,
  demoUrl: withDemo && !values.demo ? 'demo/' : undefined,
});
log(`wrote ${stats.files} files (${(stats.bytes / 1024).toFixed(0)} KiB) to ${path.relative(process.cwd(), outDir) || '.'} for ${publicUrl}/`);

if (withDemo && !values.demo) {
  const demo = new DemoStore();
  const demoStats = await buildStaticSite({
    derived: demo.derive(),
    meta: demo.meta(),
    now: Date.now(),
    outDir: path.join(outDir, 'demo'),
    basePath: `${basePath}demo/`,
    publicUrl: `${publicUrl}/demo`,
  });
  log(`wrote ${demoStats.files} files for the demo at ${publicUrl}/demo/`);
}
