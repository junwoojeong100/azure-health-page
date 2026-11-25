import * as cheerio from 'cheerio';
import { collapse } from './text.js';

const ALLOWED_TAGS = new Set([
  'p', 'br', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'u', 'code', 'pre', 'blockquote', 'a',
  'h3', 'h4', 'h5', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span', 'div', 'sup', 'sub', 'hr',
]);
const DROP_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'img', 'svg', 'form', 'input', 'button', 'link',
  'meta', 'video', 'audio', 'source', 'canvas', 'noscript', 'template',
]);

const isSafeHref = (href) => /^(https?:\/\/|mailto:)/i.test(href.trim());

/**
 * Reduce untrusted Azure-provided HTML to a small, inert subset.
 * Unknown tags are unwrapped, dangerous ones removed, and every attribute is dropped
 * except safe links and table spans.
 */
export function sanitizeHtml(html) {
  if (!html) return '';
  const $ = cheerio.load(`<div data-root>${html}</div>`, null, false);
  const root = $('[data-root]');
  const elements = root.find('*').toArray().reverse();

  for (const el of elements) {
    const tag = el.tagName?.toLowerCase();
    const node = $(el);
    if (DROP_TAGS.has(tag)) {
      node.remove();
    } else if (!ALLOWED_TAGS.has(tag)) {
      node.replaceWith(node.contents());
    } else {
      const href = tag === 'a' ? node.attr('href') : undefined;
      const span = ['td', 'th'].includes(tag) ? { colspan: node.attr('colspan'), rowspan: node.attr('rowspan') } : {};
      for (const name of Object.keys(el.attribs ?? {})) node.removeAttr(name);
      if (tag === 'a') {
        if (href && isSafeHref(href)) node.attr({ href: href.trim(), target: '_blank', rel: 'noopener noreferrer' });
        else node.replaceWith(node.contents());
      }
      for (const [name, value] of Object.entries(span)) {
        if (/^\d{1,2}$/.test(value ?? '')) node.attr(name, value);
      }
    }
  }
  return root.html().replace(/&nbsp;|\u00a0/g, ' ').trim();
}

/** Plain text with paragraph/list breaks preserved as newlines. */
export function htmlToText(html) {
  if (!html) return '';
  const $ = cheerio.load(`<div data-root>${html}</div>`, null, false);
  const root = $('[data-root]');
  root.find('br').replaceWith('\n');
  root.find('p, li, h3, h4, h5, tr, div').each((_, el) => {
    $(el).append('\n');
  });
  return root
    .text()
    .split('\n')
    .map(collapse)
    .filter(Boolean)
    .join('\n');
}
