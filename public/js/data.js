import { getJson } from './api.js';
import { STATIC_MODE } from './env.js';

/**
 * The one place that knows where data comes from.
 *
 * - Served by server.js: the JSON API computes everything.
 * - Static site (GitHub Pages): there is no server, so the build publishes one dataset (the
 *   Azure snapshot, light incidents and outage intervals) and this module runs the very same
 *   summary/uptime code in the browser. Those modules are copied next to the site as /shared.
 *
 * Views call these functions and never build API URLs themselves.
 */

const DATASET_URL = 'data/dataset.json';
const REFRESH_MS = 5 * 60_000;
/** The build runs every ~10 minutes; warn if the dataset is much older than that. */
const STALE_MS = 90 * 60_000;

let loaded = null;
let shared = null;

async function loadShared() {
  const [summary, catalog] = await Promise.all([import('../shared/model/summary.js'), import('../shared/model/catalog.js')]);
  return { ...summary, buildCatalog: catalog.buildCatalog };
}

async function loadStatic() {
  if (loaded && Date.now() - loaded.fetchedAt < REFRESH_MS) return loaded;
  const [dataset, modules] = await Promise.all([getJson(DATASET_URL, { cache: 'no-cache' }), shared ?? loadShared()]);
  shared = modules;
  const catalog = modules.buildCatalog({ snapshot: dataset.snapshot, filters: null });
  loaded = {
    dataset,
    derived: { catalog, incidents: dataset.incidents, intervals: dataset.intervals },
    fetchedAt: Date.now(),
  };
  return loaded;
}

const metaOf = (dataset) => ({
  ...dataset.meta,
  stale: Date.now() - (dataset.meta.updatedAt ?? 0) > STALE_MS,
});

export async function getSummary(region = 'all') {
  if (!STATIC_MODE) return getJson(`api/summary?region=${encodeURIComponent(region)}`);
  const { dataset, derived } = await loadStatic();
  return shared.buildSummary({ derived, meta: metaOf(dataset), region, now: dataset.generatedAt });
}

export async function getIncidentList({ signal } = {}) {
  if (!STATIC_MODE) return getJson('api/incidents', { signal });
  const { dataset, derived } = await loadStatic();
  return { ...shared.buildIncidentList({ derived }), meta: metaOf(dataset) };
}

export function getIncident(id, { signal } = {}) {
  const key = encodeURIComponent(id);
  return getJson(STATIC_MODE ? `data/incidents/${key}.json` : `api/incidents/${key}`, { signal });
}

export async function getUptime({ region = 'all', year } = {}, { signal } = {}) {
  if (!STATIC_MODE) {
    const params = new URLSearchParams({ region });
    if (year) params.set('year', year);
    return getJson(`api/uptime?${params}`, { signal });
  }
  const { dataset, derived } = await loadStatic();
  return { ...shared.buildUptime({ derived, region, year, now: dataset.generatedAt }), meta: metaOf(dataset) };
}
