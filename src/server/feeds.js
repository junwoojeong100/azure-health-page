import { escapeXml, truncate } from '../lib/text.js';
import { LABEL } from '../model/status.js';

const rfc822 = (ms) => new Date(ms).toUTCString();

const itemTitle = (i) => `[${i.status === 'resolved' ? 'Resolved' : 'Active'}] ${i.title}`;

const itemBody = (i) => {
  const lines = [i.summary ? truncate(i.summary, 400) : '', `Impact: ${LABEL[i.impact] ?? i.impact}`].filter(Boolean);
  return lines.join(' — ');
};

export function buildRss({ incidents, origin, now }) {
  const items = incidents
    .slice(0, 50)
    .map(
      (i) => `    <item>
      <title>${escapeXml(itemTitle(i))}</title>
      <link>${escapeXml(`${origin}/incidents/${encodeURIComponent(i.id)}`)}</link>
      <guid isPermaLink="false">${escapeXml(i.id)}</guid>
      <pubDate>${rfc822(i.startedAt)}</pubDate>
      <description>${escapeXml(itemBody(i))}</description>
    </item>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Azure Status - Incident History</title>
    <link>${escapeXml(origin)}</link>
    <description>Widespread Azure incidents, from the public Azure status page and post incident reviews.</description>
    <lastBuildDate>${rfc822(now)}</lastBuildDate>
${items}
  </channel>
</rss>
`;
}

export function buildAtom({ incidents, origin, now }) {
  const entries = incidents
    .slice(0, 50)
    .map(
      (i) => `  <entry>
    <id>${escapeXml(`${origin}/incidents/${encodeURIComponent(i.id)}`)}</id>
    <title>${escapeXml(itemTitle(i))}</title>
    <link rel="alternate" href="${escapeXml(`${origin}/incidents/${encodeURIComponent(i.id)}`)}"/>
    <published>${new Date(i.startedAt).toISOString()}</published>
    <updated>${new Date(i.resolvedAt ?? i.startedAt).toISOString()}</updated>
    <summary>${escapeXml(itemBody(i))}</summary>
  </entry>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>${escapeXml(origin)}/</id>
  <title>Azure Status - Incident History</title>
  <link rel="self" href="${escapeXml(origin)}/history.atom"/>
  <link rel="alternate" href="${escapeXml(origin)}"/>
  <updated>${new Date(now).toISOString()}</updated>
${entries}
</feed>
`;
}
