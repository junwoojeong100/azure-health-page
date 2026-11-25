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

export function inferStatus(text) {
  const t = text.toLowerCase();
  if (/\b(resolved|mitigated|restored|recovered)\b/.test(t)) return 'resolved';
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
        status: inferStatus(`${title} ${text}`),
      };
    })
    .get();
  return { lastBuildDate: parseDate($('channel > lastBuildDate').first().text()), items };
}
