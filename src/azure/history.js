import * as cheerio from 'cheerio';
import { fetchText } from '../lib/fetch.js';
import { collapse } from '../lib/text.js';

export const HISTORY_PAGE_URL = 'https://azure.status.microsoft/en-us/status/history/';
const HISTORY_API = 'https://azure.status.microsoft/en-us/statushistoryapi/';
const MAX_PAGES = 40;

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

export function historyUrl({ service = 'all', region = 'all', startDate = 'all', page = 1 } = {}) {
  const url = new URL(HISTORY_API);
  url.search = new URLSearchParams({
    serviceSlug: service,
    regionSlug: region,
    startDate,
    page: String(page),
    shdrefreshflag: 'true',
  }).toString();
  return url.toString();
}

const pad = (n) => String(n).padStart(2, '0');

function parseMonthHeading(text) {
  const m = collapse(text).match(/^([A-Za-z]+)\s+(\d{4})$/);
  const month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  return month >= 0 ? { month: month + 1, year: Number(m[2]) } : null;
}

const extractTotal = (html) => {
  const m = html.match(/wa-historyResult-count"[^>]*value="(\d+)"/);
  return m ? Number(m[1]) : null;
};

/**
 * Parse one page of the Azure status history API. The endpoint is inconsistent: some pages use
 * an accordion layout (".incident-history-item"), others an older "h3 + paragraphs" layout.
 * Both are supported and returned in document order.
 */
export function parseHistoryPage(html) {
  const $ = cheerio.load(html);
  const items = [];
  let heading = null;

  $('.month-title-container h2, .row.column > h2, .incident-history-item, .column.small-11').each((_, el) => {
    const node = $(el);

    if (el.tagName === 'h2') {
      heading = parseMonthHeading(node.text()) ?? heading;
      return;
    }

    if (node.hasClass('incident-history-item')) {
      const title = collapse(node.find('.incident-history-title').first().text());
      const id = collapse(node.find('.incident-history-tracking-id').first().text()).match(/Tracking ID:?\s*(\S+)/i)?.[1];
      const iso = collapse(node.find('.hide-text').first().text()).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      let date = iso ? `${iso[3]}-${pad(iso[1])}-${pad(iso[2])}` : null;
      if (!date && heading) {
        const day = Number(collapse(node.parent().find('.incident-history-day').first().text()));
        if (day) date = `${heading.year}-${pad(heading.month)}-${pad(day)}`;
      }
      if (id && date) items.push({ id, title, date, bodyHtml: node.find('.card-body').first().html()?.trim() ?? '' });
      return;
    }

    const h3 = node.children('h3').first();
    if (!h3.length) return;
    const raw = collapse(h3.text());
    const m = raw.match(/^(.*?)\s*\(Tracking ID\s+([^)\s]+)\)\s*$/i);
    const dm = collapse(node.prev('.column.small-1').text()).match(/^(\d{1,2})\/(\d{1,2})$/);
    if (!m || !dm || !heading) return;
    items.push({
      id: m[2],
      title: collapse(m[1]),
      date: `${heading.year}-${pad(dm[1])}-${pad(dm[2])}`,
      bodyHtml: h3
        .nextAll()
        .toArray()
        .map((n) => $.html(n))
        .join('')
        .trim(),
    });
  });

  return { total: extractTotal(html), items };
}

/** Product and region dropdown options from the history page (used to build tag queries). */
export function parseHistoryFilters(html) {
  const $ = cheerio.load(html);
  const read = (selector) =>
    $(`${selector} option`)
      .map((_, o) => ({ slug: $(o).attr('value') ?? '', name: collapse($(o).text()) }))
      .get()
      .filter((o) => o.slug && o.slug !== 'all');
  return { products: read('#wa-dropdown-service'), regions: read('#wa-dropdown-history-region') };
}

/** Cheap id extraction for tag queries (avoids a full DOM parse of large PIR bodies). */
export function extractHistoryIds(html) {
  const ids = [];
  for (const m of html.matchAll(/incident-history-tracking-id">\s*Tracking ID:?\s*([^\s<]+)/g)) ids.push(m[1]);
  for (const m of html.matchAll(/\(Tracking ID\s+([^)\s]+)\)\s*<\/h3>/g)) ids.push(m[1]);
  return ids;
}

/** Fetch every history page and return de-duplicated items, newest first. */
export async function fetchAllHistory({ fetch = fetchText, onPage } = {}) {
  const byId = new Map();
  let total = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const result = parseHistoryPage(await fetch(historyUrl({ page })));
    if (page === 1) total = result.total ?? result.items.length;
    const before = byId.size;
    for (const item of result.items) if (!byId.has(item.id)) byId.set(item.id, item);
    onPage?.(page, byId.size, total);
    if (byId.size >= total || byId.size === before) break;
  }
  return [...byId.values()].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** Run `fn` over `items` with bounded concurrency. */
export async function mapPool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Ids of every history item tagged with a product or region slug.
 * An unknown slug makes the API silently return the unfiltered list. For `startDate: 'all'`
 * runs pass `allTotal` (the unfiltered total) so such a result is treated as "no match";
 * windowed runs can legitimately match everything in the window, so omit it there.
 */
export async function fetchTaggedIds({ param, slug, startDate = 'all', allTotal, fetch = fetchText }) {
  const ids = new Set();
  let total = Infinity;
  for (let page = 1; page <= MAX_PAGES && ids.size < total; page += 1) {
    const html = await fetch(historyUrl({ [param]: slug, startDate, page }));
    if (page === 1) {
      total = extractTotal(html) ?? 0;
      if (allTotal && total >= allTotal) return ids;
    }
    const found = extractHistoryIds(html);
    const before = ids.size;
    for (const id of found) ids.add(id);
    if (ids.size === before) break;
  }
  return ids;
}
