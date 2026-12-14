import * as cheerio from 'cheerio';
import { collapse, slugify, truncate } from '../lib/text.js';
import { htmlToText, sanitizeHtml } from '../lib/sanitize.js';

export const STATUS_PAGE_URL = 'https://azure.status.microsoft/en-us/status/';

/** Cell codes used on the Azure status page, ordered by severity. */
export const CELL_RANK = { n: 0, g: 1, i: 2, w: 3, c: 4 };
export const worseCell = (a = 'n', b = 'n') => (CELL_RANK[b] > CELL_RANK[a] ? b : a);

export function cellCode(label) {
  const l = collapse(label).toLowerCase();
  if (!l || /not available|not applicable|n\/a/.test(l)) return 'n';
  if (l.includes('critical')) return 'c';
  if (l.includes('warn')) return 'w';
  if (l.includes('good')) return 'g';
  return 'i';
}

const cleanName = (text) => collapse(text).replace(/^[*‡†§]+|[*‡†§]+$/g, '').trim();

const childTags = (node) => node.children.filter((c) => c.type === 'tag');
const hasClass = (el, name) => (el.attribs?.class ?? '').split(/\s+/).includes(name);

/**
 * Parse the main Azure status page: every zone table (products x regions), plus any
 * widespread events Azure lists above the tables.
 *
 * Returns:
 *  - zones: [{ id, name, regions: [{ key, name }] }]  (non-regional columns excluded)
 *  - categories: [{ name, products: [{ name, cells: { [regionKey]: 'g'|'i'|'w'|'c'|'n' } }] }]
 *  - events: [{ trackingId, code, title, text, html, updatedAt }]  (see parseCurrentEvents)
 */
export function parseStatusPage(html) {
  // The page is ~7 MB, mostly inline SVG icons; strip them and use the fast htmlparser2 mode
  // (a full parse5 parse takes ~2 s and would stall the event loop).
  const slim = html.replace(/<svg\b[\s\S]*?<\/svg>/g, '').replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '');
  const $ = cheerio.load(slim, { xml: { xmlMode: false, decodeEntities: true } });

  const zoneNames = {};
  $('.zones-tabs li.zone').each((_, li) => {
    zoneNames[$(li).attr('data-zone-name')] = cleanName($(li).find('a').first().text());
  });

  const zones = [];
  const categories = new Map();

  $('table.region-status-table').each((_, table) => {
    const zoneId = $(table).attr('data-zone-name');
    if (!zoneId || zoneId === 'current-impact') return;

    const regions = $(table)
      .find('thead th')
      .slice(1)
      .map((__, th) => {
        $(th).find('.superscript, .icon').remove();
        const name = cleanName($(th).text());
        return { key: slugify(name), name };
      })
      .get();

    zones.push({
      id: zoneId,
      name: zoneNames[zoneId] ?? zoneId,
      regions: regions.filter((r) => !/non-regional/.test(r.key)),
    });

    // While an event is active, Azure lists the affected products a second time in an "Impacted services" block
    // (tr.status-incident) before the first category. Those rows repeat ones listed under their category, so
    // they are dropped; reading them as a category produced a bogus "Other" group of duplicates.
    const rows = [];
    let category = 'Other';
    let impacted = false;
    for (const tr of $(table).find('tbody tr').toArray()) {
      if (hasClass(tr, 'status-incident')) {
        impacted = true;
        continue;
      }
      if (hasClass(tr, 'status-category')) {
        category = cleanName($(tr).text());
        impacted = false;
        continue;
      }
      const cols = childTags(tr).filter((c) => c.name === 'td');
      const statusCells = cols.filter((td) => hasClass(td, 'status-cell'));
      const name = statusCells.length ? cleanName($(cols[0]).text()) : '';
      if (name) rows.push({ category, name, statusCells, impacted });
    }

    const listed = new Set(rows.filter((row) => !row.impacted).map((row) => row.name));
    for (const row of rows) {
      if (row.impacted && listed.has(row.name)) continue;

      if (!categories.has(row.category)) categories.set(row.category, new Map());
      const products = categories.get(row.category);
      if (!products.has(row.name)) products.set(row.name, { name: row.name, cells: {} });
      const { cells } = products.get(row.name);

      row.statusCells.forEach((td, index) => {
        const region = regions[index];
        if (!region) return;
        const icon = childTags(td).find((c) => c.attribs?.['data-label']);
        const label = icon ? icon.attribs['data-label'] : $(td).text();
        cells[region.key] = worseCell(cells[region.key], cellCode(label));
      });
    }
  });

  return {
    zones,
    categories: [...categories].map(([name, products]) => ({ name, products: [...products.values()] })),
    events: parseCurrentEvents($),
  };
}

const EVENT_BG_CODE = { 'bg-red': 'c', 'bg-yellow': 'w', 'bg-blue': 'i' };
const LAST_UPDATED = /^this message was last updated at\s+(\d{1,2}):(\d{2})\s+UTC\s+on\s+(\d{1,2}\s+[a-z]+\s+\d{4})/i;

/** "This message was last updated at 00:07 UTC on 14 December 2026" -> epoch ms, or null if it is not that sentence. */
export function parseLastUpdated(text) {
  const match = collapse(text).match(LAST_UPDATED);
  const ms = match ? Date.parse(`${match[3]} ${match[1].padStart(2, '0')}:${match[2]} UTC`) : Number.NaN;
  return Number.isNaN(ms) ? null : ms;
}

/** Severity of an event block: the icon's label (Information/Warning/Critical), else its background colour. */
function eventCode(root, block) {
  const code = cellCode(root.find('[data-label]').first().attr('data-label'));
  if (code === 'i' || code === 'w' || code === 'c') return code;
  const background = Object.keys(EVENT_BG_CODE).find((name) => hasClass(block, name));
  return background ? EVENT_BG_CODE[background] : 'w';
}

/** One event block (or, as a fallback, the whole events container) -> event, or null when it has no content. */
function readEvent($, block) {
  const root = $(block);
  const content = root.find('.incident-paragraph-alignment').first();
  const body = (content.length ? content : root).clone();
  body.find('meta, .incident-semibold, .incident-icon-alignment, .hide-text').remove();

  let updatedAt = null;
  body.find('p').each((_, p) => {
    const text = collapse($(p).text());
    const stamp = parseLastUpdated(text);
    if (stamp !== null) updatedAt = stamp;
    // Azure nests <p> inside <p>; parsing leaves empty paragraphs behind.
    if (stamp !== null || !text) $(p).remove();
  });

  const html = sanitizeHtml(body.html() ?? '');
  const text = htmlToText(html);
  const title = collapse(root.find('.incident-semibold').first().text()) || truncate(text.split(/(?<=[.!?])\s/)[0], 140);
  if (!title && !text) return null;

  return {
    trackingId: collapse(root.find('meta[name="Tracking ID"]').first().attr('content')),
    code: eventCode(root, block),
    title,
    text,
    html,
    updatedAt,
  };
}

/**
 * Widespread events, one `.incidents` block each above the tables:
 *
 *   <div class="row incidents incidents-alignment bg-yellow">
 *     <p class="text-semibold"><span class="icon status-icon" data-label="Warning"></span>…</p>
 *     <div class="col-11 incident-paragraph-alignment">
 *       <meta name="Tracking ID" content="YG6T-SK8" />
 *       <p class="incident-semibold">Azure Storage experiencing issues across multiple regions</p>
 *       <p><p><strong>What happened</strong></p>…</p>
 *       <p>This message was last updated at 00:07 UTC on 14 December 2026</p>
 *
 * The "Current Impact" tab beside them is a products x regions matrix of the affected services (the same cells as
 * the zone tables), not a list of events, so its rows must not be read as events.
 */
function parseCurrentEvents($) {
  const events = [];
  const seen = new Set();
  const add = (block) => {
    const event = readEvent($, block);
    if (!event || /no active events/i.test(event.text)) return;
    const key = event.trackingId || event.title || event.text;
    if (seen.has(key)) return;
    seen.add(key);
    events.push(event);
  };

  $('.incidents').each((_, block) => add(block));
  // Unfamiliar markup: keep the container's text as one event rather than silently showing nothing.
  if (!events.length) $('.incidents-alignment > .col-12').each((_, container) => add(container));
  return events;
}
