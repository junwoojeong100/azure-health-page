import { collapse, normalizeName, truncate } from '../lib/text.js';
import { isoDay } from '../lib/time.js';
import { classifyImpact } from '../azure/pir.js';
import { inferStatus } from '../azure/rss.js';
import { clusterIntervals } from './observed.js';
import { LEVEL_FROM_CELL, worst } from './status.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "20:30 UTC on Sep 30" */
export function stamp(ms) {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} UTC on ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

const uniq = (list) => [...new Set(list)];
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Region keys mentioned in free text; used only until the history tags have been fetched. */
export function guessRegions(text, catalog) {
  let rest = text;
  const keys = [];
  for (const region of [...catalog.regions].sort((a, b) => b.name.length - a.name.length)) {
    const rx = new RegExp(`\\b${escapeRegex(region.name)}\\b`, 'i');
    if (rx.test(rest)) {
      keys.push(region.key);
      rest = rest.replace(rx, ' ');
    }
  }
  if (keys.length < 2 && /\b(?:multiple|several|many|all) regions\b|\bglobal(?:ly)?\b|\bworldwide\b/i.test(text)) keys.push('global');
  return keys;
}

/** Product ids whose names appear in free text; fallback while history tags are missing. */
export function guessProducts(text, catalog) {
  const haystack = normalizeName(text);
  return Object.values(catalog.productsById)
    .filter((p) => normalizeName(p.name).length >= 6 && haystack.includes(normalizeName(p.name)))
    .map((p) => p.id);
}

const LEVEL_WORD = {
  major_outage: 'Critical status',
  partial_outage: 'Warning status',
  degraded_performance: 'Degraded status',
  information: 'Informational notice',
};

function listNames(names, noun, limit = 3) {
  if (names.length <= limit) return names.join(', ').replace(/, ([^,]*)$/, names.length > 1 ? ' and $1' : ', $1');
  return `${names.slice(0, limit - 1).join(', ')} and ${names.length - (limit - 1)} more ${noun}`;
}

function pirIncident(pir, catalog, tags) {
  const tag = tags[pir.id];
  const text = `${pir.title} ${pir.summary}`;
  const products = tag
    ? uniq(tag.products.flatMap((slug) => catalog.productIdsBySlug[slug] ?? []))
    : guessProducts(text, catalog);
  const regions = tag
    ? uniq(tag.regions.map((slug) => catalog.regionKeyBySlug[slug]).filter(Boolean))
    : guessRegions(text, catalog);

  return {
    id: pir.id,
    source: 'pir',
    title: pir.title,
    impact: classifyImpact({ regions, text }),
    status: 'resolved',
    date: isoDay(pir.start),
    startedAt: pir.start,
    resolvedAt: pir.end,
    approximate: Boolean(pir.approximate),
    preliminary: Boolean(pir.preliminary),
    products,
    regions,
    tagged: Boolean(tag),
    summary: pir.summary,
    intro: pir.intro,
    sections: pir.sections,
    updates: [
      {
        status: 'resolved',
        body: `Impact occurred from ${stamp(pir.start)} to ${stamp(pir.end)}.`,
        at: pir.end,
      },
      { status: 'postmortem', body: pir.summary, at: null },
    ],
  };
}

function observedIncidents(events, catalog, now) {
  return events.map((event) => {
    const productIds = uniq(event.items.map((i) => i.product));
    const regionKeys = uniq(event.items.map((i) => (/non-regional$/.test(i.region) ? 'global' : i.region)));
    const level = event.items.reduce((acc, i) => worst(acc, i.level), 'operational');
    const productNames = productIds.map((id) => catalog.productsById[id]?.name ?? id);
    const regionNames = regionKeys.map((k) => (k === 'global' ? 'all regions' : catalog.regionsByKey[k]?.name ?? k));
    const where = regionNames.length <= 2 ? ` in ${regionNames.join(' and ')}` : ` in ${regionNames.length} regions`;
    const what = listNames(productNames, 'services');
    const resolved = event.end !== null;

    return {
      id: `obs-${new Date(event.start).toISOString().replace(/[-:]/g, '').slice(0, 13)}`,
      source: 'observed',
      title: `${LEVEL_WORD[level] ?? 'Status change'} for ${what}${where}`,
      impact: level,
      status: resolved ? 'resolved' : 'investigating',
      date: isoDay(event.start),
      startedAt: event.start,
      resolvedAt: event.end,
      products: productIds,
      regions: regionKeys,
      summary: `Azure's status page flagged ${what}${where}.`,
      sections: [],
      updates: [
        ...(resolved
          ? [{ status: 'resolved', body: 'Azure status no longer reports an issue for these services.', at: event.end }]
          : []),
        {
          status: 'investigating',
          body: `Azure's status page began reporting issues for ${what}${where}. Use Azure Service Health for impact that applies to your subscriptions.`,
          at: event.start,
        },
      ],
    };
  });
}

const headline = (text) => truncate(String(text ?? '').split(/(?<=[.!?])\s/)[0], 140);

/** Headings such as "What happened" are no summary; use the first line that reads like a sentence. */
function leadLine(text) {
  const lines = String(text ?? '').split('\n').filter(Boolean);
  return lines.find((line) => line.length > 40 || /[.!?]$/.test(line)) ?? lines[0] ?? '';
}

/** Impact of an event listed on the status page: its Information / Warning / Critical icon. */
const eventImpact = (event) => LEVEL_FROM_CELL[event.code] ?? 'partial_outage';

/** One event seen on both the status page and in the RSS feed: same title, else the same opening text. */
export function sameEvent(event, item) {
  const title = normalizeName(event.title);
  if (title && title === normalizeName(item.title)) return true;
  const opening = normalizeName(event.text).slice(0, 60);
  return opening.length >= 40 && normalizeName(item.text).includes(opening);
}

/** Products and regions named by an RSS post's categories (the feed lists both kinds, undistinguished). */
function scopeOf(categories, catalog) {
  const productIds = new Map(Object.values(catalog.productsById).map((p) => [normalizeName(p.name), p.id]));
  const regionKeys = new Map(catalog.regions.map((r) => [normalizeName(r.name), r.key]));
  const products = [];
  const regions = [];
  for (const category of categories ?? []) {
    const key = normalizeName(category);
    const product = productIds.get(key) ?? productIds.get(`azure${key}`); // the feed says "Container Registry" for "Azure Container Registry"
    if (product) products.push(product);
    else if (regionKeys.has(key)) regions.push(regionKeys.get(key));
    else if (key === 'publicnonregional') regions.push('global');
  }
  return { products: uniq(products), regions: uniq(regions) };
}

function officialIncidents(rssItems, pageEvents, catalog, now) {
  return rssItems.map((item) => {
    const event = pageEvents.find((e) => sameEvent(e, item));
    const resolved = item.status === 'resolved' || item.gone;
    const at = item.publishedAt ?? item.firstSeen ?? now;
    const { products, regions } = scopeOf(item.categories, catalog);
    return {
      id: item.id,
      source: 'azure',
      // The status page gives the severity and Tracking ID; the store keeps them on the post for when the event leaves it.
      trackingId: event?.trackingId || item.trackingId || null,
      title: collapse(item.title) || 'Azure status update',
      impact: event ? eventImpact(event) : LEVEL_FROM_CELL[item.code] ?? 'partial_outage',
      status: item.gone && item.status !== 'resolved' ? 'resolved' : item.status,
      date: isoDay(at),
      startedAt: at,
      resolvedAt: resolved ? item.lastSeen ?? at : null,
      products,
      regions,
      summary: leadLine(item.text),
      sections: [],
      updates: [{ status: item.status, body: item.html || item.text, html: true, at: event?.updatedAt ?? at }],
    };
  });
}

/** Active events shown on the status page that the RSS feed does not describe. */
function pageEventIncidents(events, rssItems, now) {
  return events
    .filter((e) => !rssItems.some((r) => sameEvent(e, r)))
    .map((e) => {
      const title = e.title || headline(e.text);
      const status = inferStatus(e.text, title);
      // The page only says when the post was last updated; unlike `now`, that stays put between polls.
      const at = e.updatedAt ?? now;
      return {
        id: `az-page-${normalizeName(e.trackingId || title).slice(0, 24)}`,
        source: 'azure',
        trackingId: e.trackingId || null,
        title,
        impact: eventImpact(e),
        status,
        date: isoDay(at),
        startedAt: at,
        resolvedAt: status === 'resolved' ? at : null,
        products: [],
        regions: [],
        summary: leadLine(e.text) || title,
        sections: [],
        updates: [{ status, body: e.html || e.text, html: true, at }],
      };
    });
}

const overlaps = (a, b, now) => a.startedAt <= (b.resolvedAt ?? now) && b.startedAt <= (a.resolvedAt ?? now);

/**
 * Merge every source into one incident list (newest first) and the flat outage intervals the
 * uptime maths runs on.
 *
 * - PIRs (resolved, authoritative, tagged with products/regions)
 * - observed events from status-page snapshots (cover the gap before a PIR is published)
 * - official RSS items / page events (text only)
 */
export function buildIncidents({ catalog, pirs, tags = {}, observedIntervals = [], rssItems = [], pageEvents = [], now }) {
  const pirList = pirs.map((p) => pirIncident(p, catalog, tags));
  const official = [...officialIncidents(rssItems, pageEvents, catalog, now), ...pageEventIncidents(pageEvents, rssItems, now)];
  const observedAll = observedIncidents(clusterIntervals(observedIntervals, now), catalog, now);

  // The Tracking ID on the status page is the id of the post incident review that follows, so once the PIR
  // exists its resolved official post is the same incident and is listed only once, as the PIR.
  const pirIds = new Set(pirs.map((p) => p.id));
  const supersededBy = (incident) => (incident.status === 'resolved' && incident.trackingId && pirIds.has(incident.trackingId) ? incident.trackingId : null);

  // An observed event is redundant once a PIR or an official post covers the same time window.
  const redirect = {};
  const observed = [];
  for (const obs of observedAll) {
    const cover =
      pirList.find((p) => overlaps(p, obs, now) && p.products.some((id) => obs.products.includes(id))) ??
      official.find((o) => overlaps(o, obs, now));
    if (cover) redirect[obs.id] = supersededBy(cover) ?? cover.id;
    else observed.push(obs);
  }

  const incidents = [...official.filter((o) => !supersededBy(o)), ...observed, ...pirList].sort((a, b) => b.startedAt - a.startedAt);

  const intervals = [];
  for (const incident of pirList) {
    for (const product of incident.products) {
      intervals.push({
        incidentId: incident.id,
        product,
        regions: incident.regions.length ? incident.regions : null,
        level: incident.impact,
        start: incident.startedAt,
        end: incident.resolvedAt,
      });
    }
  }
  for (const iv of observedIntervals) {
    const owner = observedAll.find((o) => o.products.includes(iv.product) && o.startedAt <= iv.start && iv.start <= (o.resolvedAt ?? now));
    intervals.push({
      incidentId: owner ? redirect[owner.id] ?? owner.id : null,
      product: iv.product,
      regions: [/non-regional$/.test(iv.region) ? 'global' : iv.region],
      level: iv.level,
      start: iv.start,
      end: iv.end,
    });
  }
  return { incidents, intervals };
}
