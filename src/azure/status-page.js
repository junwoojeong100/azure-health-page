import * as cheerio from 'cheerio';
import { collapse, slugify } from '../lib/text.js';
import { sanitizeHtml } from '../lib/sanitize.js';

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
 * widespread events listed in the "Current Impact" tab.
 *
 * Returns:
 *  - zones: [{ id, name, regions: [{ key, name }] }]  (non-regional columns excluded)
 *  - categories: [{ name, products: [{ name, cells: { [regionKey]: 'g'|'i'|'w'|'c'|'n' } }] }]
 *  - events: [{ text, html }]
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

    let category = 'Other';
    for (const tr of $(table).find('tbody tr').toArray()) {
      if (hasClass(tr, 'status-category')) {
        category = cleanName($(tr).text());
        continue;
      }
      const cols = childTags(tr).filter((c) => c.name === 'td');
      const statusCells = cols.filter((td) => hasClass(td, 'status-cell'));
      if (!statusCells.length) continue;

      const name = cleanName($(cols[0]).text());
      if (!name) continue;

      if (!categories.has(category)) categories.set(category, new Map());
      const products = categories.get(category);
      if (!products.has(name)) products.set(name, { name, cells: {} });
      const { cells } = products.get(name);

      statusCells.forEach((td, index) => {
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

function parseCurrentEvents($) {
  const events = [];
  const seen = new Set();
  const push = (text, html) => {
    if (!text || /no active events/i.test(text) || seen.has(text)) return;
    seen.add(text);
    events.push({ text, html });
  };

  // Rows under "Current Impact": one per event, possibly split across several cells.
  $('table[data-zone-name="current-impact"] tbody tr').each((_, tr) => {
    const cells = $(tr).children('td, th').toArray();
    const text = cells.map((c) => collapse($(c).text())).filter(Boolean).join(' — ');
    push(text, cells.map((c) => `<p>${sanitizeHtml($(c).html() ?? '')}</p>`).join(''));
  });
  $('.incidents-alignment .col-12').each((_, el) => {
    push(collapse($(el).text()), sanitizeHtml($(el).html() ?? ''));
  });
  return events;
}
