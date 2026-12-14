import * as cheerio from 'cheerio';
import { createHash } from 'node:crypto';
import { collapse } from '../lib/text.js';
import { sanitizeHtml, htmlToText } from '../lib/sanitize.js';

export const RSS_URL = 'https://rssfeed.azure.status.microsoft/en-us/status/feed/';

// The feed writes dates as "Wed, 25 Nov 2026 02:08:00 Z", which Date.parse rejects.
const parseDate = (raw) => {
  const ms = Date.parse(collapse(raw).replace(/\sZ$/, ' GMT'));
  return Number.isNaN(ms) ? null : ms;
};

const RESOLVED_TITLE = /^\W*(?:resolved|mitigated)\b|\b(?:resolved|mitigated)\W*$/i;
const RESOLVED_LEAD =
  /^\W*(?:resolved|mitigated)\b|^(?:this|the)\s+(?:issue|incident|event|outage|impact)\b[^.]*?\b(?:has\s+been|have\s+been|is\s+now|was)\s+(?:fully\s+|now\s+)*(?:resolved|mitigated)\b/i;

/**
 * Status of a post in the feed. Only the title and the opening line can say "resolved": a long update about
 * an ongoing incident routinely mentions "recovered" servers or "mitigation", and an item that is still
 * listed is active (an item that drops out of the feed is marked resolved by the store).
 */
export function inferStatus(text, title = '') {
  const lead = text.split('\n').find(Boolean) ?? '';
  if (RESOLVED_TITLE.test(title) || RESOLVED_LEAD.test(lead)) return 'resolved';
  const t = `${title} ${text}`.toLowerCase();
  if (/\bmonitoring\b/.test(t)) return 'monitoring';
  if (/\b(identified|root cause)\b/.test(t)) return 'identified';
  return 'investigating';
}

/** Parse the Azure status RSS feed. An empty channel (no active events) yields no items. */
export function parseRss(xml) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const items = $('item')
    .map((_, el) => {
      const item = $(el);
      const title = collapse(item.children('title').text());
      const html = sanitizeHtml(item.children('description').text());
      const text = htmlToText(html);
      const guid = collapse(item.children('guid').text()) || title;
      const publishedAt = parseDate(item.children('pubDate').text());
      return {
        id: `az-${createHash('sha1').update(guid).digest('hex').slice(0, 10)}`,
        guid,
        title,
        link: collapse(item.children('link').text()) || null,
        publishedAt,
        html,
        text,
        categories: item.children('category').map((__, c) => collapse($(c).text())).get(),
        status: inferStatus(text, title),
      };
    })
    .get();
  return { lastBuildDate: parseDate($('channel > lastBuildDate').first().text()), items };
}
