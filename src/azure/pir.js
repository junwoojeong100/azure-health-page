import * as cheerio from 'cheerio';
import { collapse, truncate } from '../lib/text.js';
import { sanitizeHtml, htmlToText } from '../lib/sanitize.js';
import { HOUR, DAY } from '../lib/time.js';

const MONTH_INDEX = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5,
  jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9,
  nov: 10, november: 10, dec: 11, december: 11,
};

/** Hours to add to a local clock time to get UTC. */
const TZ_OFFSET_HOURS = { UTC: 0, GMT: 0, EST: 5, EDT: 4, CDT: 5, PST: 8, PDT: 7 };

const DEFAULT_DURATION = 3 * HOUR;
const MAX_WINDOW = 10 * DAY;

export function cleanTitle(raw) {
  const original = collapse(raw);
  const title = original
    .replace(/\s*\(Tracking ID [^)]+\)\s*$/i, '')
    .replace(/^(?:Preliminary\s+)?Post[\s-]*Incident\s+Review\s*\(PIR\)\s*[–—-]*\s*/i, '')
    .replace(/^RCA\s*[–—-]\s*/i, '')
    .trim();
  return title || original;
}

// --- time window ------------------------------------------------------------------------

const TIME_RX = /(\d{1,2}):(\d{2})(?:\s*(UTC|GMT|EST|EDT|CST|CDT|PST|PDT)\b)?/g;
const DMY_RX = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?(?:,?\s+(\d{4}))?/;
const MDY_RX = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/;

function parseDateAt(text) {
  const dmy = text.match(DMY_RX);
  if (dmy && MONTH_INDEX[dmy[2].toLowerCase()] !== undefined) {
    return { day: Number(dmy[1]), month: MONTH_INDEX[dmy[2].toLowerCase()], year: dmy[3] ? Number(dmy[3]) : null };
  }
  const mdy = text.match(MDY_RX);
  if (mdy && MONTH_INDEX[mdy[1].toLowerCase()] !== undefined) {
    return { day: Number(mdy[2]), month: MONTH_INDEX[mdy[1].toLowerCase()], year: mdy[3] ? Number(mdy[3]) : null };
  }
  return null;
}

/** Date written right after a time, e.g. " on 30 September 2026". */
const dateAfter = (text) => {
  const m = text.match(/^\s*(?:\([^)]*\)\s*)?on\s+/i);
  return m ? parseDateAt(text.slice(m[0].length)) : null;
};

function parseSegment(segment, { fallbackYear, china }) {
  const times = [...segment.matchAll(TIME_RX)].slice(0, 2).map((m) => ({
    hh: Number(m[1]),
    mm: Number(m[2]),
    tz: m[3] ?? null,
    start: m.index,
    end: m.index + m[0].length,
  }));
  if (!times.length || times.some((t) => t.hh > 23 || t.mm > 59)) return null;

  const [t1, t2] = times;
  const d1 = dateAfter(segment.slice(t1.end, t2 ? t2.start : undefined));
  const d2 = t2 ? dateAfter(segment.slice(t2.end)) : null;
  const anchor = d2 ?? d1;
  if (!anchor) return null;

  const tzName = t1.tz ?? t2?.tz ?? 'UTC';
  const offset = tzName === 'CST' ? (china ? -8 : 6) : TZ_OFFSET_HOURS[tzName] ?? 0;
  const toMs = (date, t, year) => Date.UTC(year, date.month, date.day, t.hh, t.mm) + offset * HOUR;

  const endDate = d2 ?? d1;
  const startDate = d1 ?? d2;
  // The history date is the incident's start date, so it anchors the year when the text leaves it out; the
  // end then falls on or after the start, which makes a window from December into January cross New Year.
  const wraps = endDate.month < startDate.month;
  const startYear = startDate.year ?? (endDate.year == null ? fallbackYear : endDate.year - (wraps ? 1 : 0));
  const endYear = endDate.year ?? startYear + (wraps ? 1 : 0);

  const start = toMs(startDate, t1, startYear);
  if (!t2) return { start, end: null };

  let end = toMs(endDate, t2, endYear);
  if (end < start && !d1) end += DAY; // "22:00 and 02:00 UTC on 5 June": crosses midnight
  return end >= start ? { start, end } : null;
}

/** The impact windows written in the sentence that starts at `from` (several when it says "and again between"). */
function windowsFrom(lead, from, context) {
  const clause = lead.slice(from, from + 600);
  const sentence = clause.split(/(?<=[a-zA-Z0-9)])\.\s+(?=[A-Z])/)[0];
  return sentence
    .split(/\band\s+(?:again\s+)?between\b/i)
    .map((segment) => parseSegment(segment, context))
    .filter(Boolean);
}

/**
 * Find the impact window in the opening sentence of a PIR ("Between 20:30 UTC on 30 September
 * 2026 and 02:15 UTC on 1 October 2026, ..."). Falls back to a default window on the incident
 * date and flags it as approximate.
 */
export function extractWindow(text, { date, title = '' } = {}) {
  const fallbackYear = Number(String(date).slice(0, 4)) || new Date().getUTCFullYear();
  const context = { fallbackYear, china: /china/i.test(`${title} ${text.slice(0, 600)}`) };
  const lead = collapse(text);

  const opener = lead.search(/\b(?:Between|Starting at|Starting|From)\b/);
  let windows = opener >= 0 ? windowsFrom(lead, opener, context) : [];
  if (!windows.length) {
    // Some PIRs put the window at the end of the sentence: "..., between 00:55 UTC and 06:28 UTC on 12 July 2024."
    for (const match of lead.slice(0, 1500).matchAll(/\bbetween\b/gi)) {
      windows = windowsFrom(lead, match.index, context).filter((w) => w.end !== null);
      if (windows.length) break;
    }
  }
  if (windows.length) {
    const start = Math.min(...windows.map((w) => w.start));
    const known = windows.filter((w) => w.end !== null);
    const end = known.length ? Math.max(...known.map((w) => w.end)) : null;
    if (end === null) return { start, end: start + DEFAULT_DURATION, approximate: true };
    if (end - start <= MAX_WINDOW) return { start, end, approximate: false };
  }

  const start = Date.parse(`${date}T00:00:00Z`);
  return { start, end: start + 2 * HOUR, approximate: true };
}

// --- sections ---------------------------------------------------------------------------

const INLINE_LABELS = /^(?:summary of impact|impact statement|root cause|preliminary root cause|mitigation|next steps|workaround|what happened|what went wrong and why)\s*:?$/i;

/** A paragraph that is entirely bold reads as a section heading in Azure PIRs. */
function headingOf($, node) {
  if (!['p', 'h3', 'h4', 'h5'].includes(node.tagName)) return null;
  const text = collapse($(node).text());
  if (!text || text.length > 160) return null;
  const bold = collapse($(node).children('strong, b').first().text());
  if (!bold) return null;
  if (bold === text) return text.replace(/[:\s]+$/, '');
  return null;
}

/** "Summary of Impact: Between ..." style (older RCAs): bold label followed by body text. */
function inlineLabelOf($, node) {
  if (node.tagName !== 'p') return null;
  const strong = $(node).children('strong, b').first();
  const label = collapse(strong.text()).replace(/[:\s]+$/, '');
  if (!label || !INLINE_LABELS.test(label)) return null;
  const first = $(node).contents().first()[0];
  return first === strong[0] ? { label, rest: strong } : null;
}

/**
 * Split a PIR body into an intro and titled sections.
 * Returns { intro, sections: [{ title, html }] } with sanitised HTML.
 */
export function parsePirBody(bodyHtml) {
  const $ = cheerio.load(`<div data-root>${bodyHtml}</div>`, null, false);
  const nodes = $('[data-root]').children().toArray();

  const sections = [];
  const intro = [];
  let current = null;

  for (const node of nodes) {
    const heading = headingOf($, node);
    if (heading) {
      current = { title: heading, nodes: [] };
      sections.push(current);
      continue;
    }
    const inline = inlineLabelOf($, node);
    if (inline) {
      inline.rest.remove();
      current = { title: inline.label, nodes: [node] };
      sections.push(current);
      continue;
    }
    (current ? current.nodes : intro).push(node);
  }

  const toHtml = (list) => sanitizeHtml(list.map((n) => $.html(n)).join(''));
  return {
    intro: toHtml(intro),
    sections: sections
      .map((s) => ({ title: s.title, html: toHtml(s.nodes) }))
      .filter((s) => s.html),
  };
}

/** First meaningful paragraph of the opening section, as plain text. */
export function summarize({ intro, sections }) {
  const source = sections[0]?.html || intro;
  const paragraphs = htmlToText(source)
    .split('\n')
    .filter((line) => line.length > 30 && !/^watch our/i.test(line));
  return truncate(paragraphs[0] ?? '', 520);
}

/** Everything derivable from the PIR text alone (tags and severity are added later). */
export function analyzePir({ id, title, date, bodyHtml }) {
  const parsed = parsePirBody(bodyHtml);
  const summary = summarize(parsed);
  const window = extractWindow(htmlToText(parsed.sections[0]?.html || parsed.intro), { date, title });
  return {
    id,
    title: cleanTitle(title),
    date,
    preliminary: /^preliminary/i.test(collapse(title)),
    intro: parsed.intro,
    sections: parsed.sections,
    summary,
    ...window,
  };
}

// --- severity ---------------------------------------------------------------------------

const GLOBAL_TAGS = new Set(['global', 'non-regional']);
const STRONG = /\b(unavailab\w*|outage|unable to|inaccessible|unreachable)\b/i;
const FAILURE = /\b(failures?|errors?|timeouts?|down)\b/i;
const SOFT = /\b(latency|degrad\w*|throttl\w*|delays?|slow\w*)\b/i;

/**
 * Map a PIR to an impact level, loosely following Azure's own status icons
 * ("Critical: widespread issues affecting multiple regions", "Warning: potential service issues in a region"):
 *  - major_outage:         three or more regions, or a global service with outage wording
 *  - partial_outage:       one or two regions, or a global service with failures
 *  - degraded_performance: one region described only with latency/throttling wording
 * The thresholds live here so they are easy to tune.
 */
export function classifyImpact({ regions = [], text = '' }) {
  const scoped = regions.filter((r) => !GLOBAL_TAGS.has(r)).length;
  const global = regions.some((r) => GLOBAL_TAGS.has(r));
  if (scoped >= 3 || (global && STRONG.test(text))) return 'major_outage';
  if (global || scoped >= 2) return 'partial_outage';
  return SOFT.test(text) && !STRONG.test(text) && !FAILURE.test(text) ? 'degraded_performance' : 'partial_outage';
}
