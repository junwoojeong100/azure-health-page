import { slugify, normalizeName } from '../lib/text.js';
import { LEVEL_FROM_CELL, worst } from './status.js';

/** Non-regional columns that apply to every region of a zone. */
const ZONE_GLOBAL_KEYS = {
  'azure-government': ['non-regional', 'us-gov-non-regional'],
  'azure-china': ['non-regional', 'china-non-regional'],
};

/**
 * Join the status page snapshot (products x regions) with the history filters (slugs used to
 * query incident history). Everything is looked up by name, which matches 243/243 products.
 */
export function buildCatalog({ snapshot, filters }) {
  const slugByProduct = new Map((filters?.products ?? []).map((p) => [normalizeName(p.name), p.slug]));
  const slugByRegion = new Map((filters?.regions ?? []).map((r) => [slugify(r.name), r.slug]));

  const usedIds = new Set();
  const productsById = {};
  const productIdsBySlug = {};

  const groups = snapshot.categories.map((category) => {
    const groupId = slugify(category.name) || 'other';
    const products = category.products.map((p) => {
      let id = slugify(p.name) || 'product';
      if (usedIds.has(id)) id = `${groupId}-${id}`;
      usedIds.add(id);
      const historySlug = slugByProduct.get(normalizeName(p.name)) ?? null;
      const product = { id, name: p.name, groupId, historySlug, cells: p.cells };
      productsById[id] = product;
      if (historySlug) (productIdsBySlug[historySlug] ??= []).push(id);
      return product;
    });
    return { id: groupId, name: category.name, products };
  });

  const zones = snapshot.zones.map((z) => ({ id: z.id, name: z.name, regions: z.regions }));
  const regions = snapshot.zones.flatMap((z) =>
    z.regions.map((r) => ({
      key: r.key,
      name: r.name,
      zoneId: z.id,
      historySlug: slugByRegion.get(r.key) ?? null,
      globalKeys: ZONE_GLOBAL_KEYS[z.id] ?? ['non-regional'],
    })),
  );

  const regionKeyBySlug = { global: 'global', 'public-non-regional': 'global' };
  for (const r of regions) if (r.historySlug) regionKeyBySlug[r.historySlug] = r.key;

  return {
    groups,
    productsById,
    productIdsBySlug,
    zones,
    regions,
    regionsByKey: Object.fromEntries(regions.map((r) => [r.key, r])),
    regionKeyBySlug,
  };
}

/** The region asked for if the catalog has it, else 'all'. Own keys only: "constructor" is not a region. */
export const resolveRegion = (catalog, region) => (typeof region === 'string' && Object.hasOwn(catalog.regionsByKey, region) ? region : 'all');

/** Current level of a product, in one region or across all of them. `null` = not offered there. */
export function cellLevel(catalog, product, region = 'all') {
  let codes;
  if (region === 'all') {
    codes = Object.values(product.cells);
  } else {
    const keys = catalog.regionsByKey[region]?.globalKeys ?? ['non-regional'];
    codes = [product.cells[region], ...keys.map((k) => product.cells[k])];
  }
  let level = null;
  for (const code of codes) {
    const mapped = LEVEL_FROM_CELL[code];
    if (mapped) level = worst(level ?? 'operational', mapped);
  }
  return level;
}

/** Cells that currently show an issue (anything other than Good / Not available). */
export function flaggedCells(catalog) {
  const flagged = [];
  for (const product of Object.values(catalog.productsById)) {
    for (const [region, code] of Object.entries(product.cells)) {
      if (code === 'i' || code === 'w' || code === 'c') flagged.push({ product: product.id, region, code });
    }
  }
  return flagged;
}
