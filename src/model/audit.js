/**
 * One-line log entries for what changed between two refreshes. The container's console output is all that reaches
 * Log Analytics, so these lines are the only durable record of when Azure opened, updated and closed an event.
 */

const SEVERITY = { i: 'information', w: 'warning', c: 'critical' };
const HISTORY_LINES = 10;

// Titles come from Azure's pages: quoting keeps a stray quote or control character from splitting a log line.
const quote = (text) => JSON.stringify(String(text ?? '').slice(0, 160));
const severity = (code) => SEVERITY[code] ?? code;
const eventKey = (event) => event.trackingId || event.title || event.text;
const label = (event) => `${event.trackingId || 'no-tracking-id'} [${severity(event.code)}] ${quote(event.title)}`;

/**
 * Changes in the status page's active events. `before` is null when there was no earlier snapshot (a fresh start):
 * events that are already open are then reported once as active instead of as a burst of new ones.
 */
export function describeEventChanges(before, after) {
  const known = new Map((before ?? []).map((event) => [eventKey(event), event]));
  const current = new Map(after.map((event) => [eventKey(event), event]));
  const lines = [];

  for (const [key, event] of current) {
    const old = known.get(key);
    if (!old) {
      lines.push(`event ${before ? 'started' : 'active'}: ${label(event)}`);
      continue;
    }
    if (old.code !== event.code) lines.push(`event severity changed: ${label(event)} (was ${severity(old.code)})`);
    if (event.updatedAt && event.updatedAt !== old.updatedAt) {
      lines.push(`event updated: ${label(event)} (last update ${new Date(event.updatedAt).toISOString()})`);
    }
  }
  for (const [key, event] of known) {
    if (!current.has(key)) lines.push(`event cleared: ${label(event)}`);
  }
  return lines;
}

/** Posts that entered or left the RSS feed. `primed` is false for the very first refresh of a fresh install. */
export function describeFeedChanges({ added, left, primed }) {
  if (!primed) return added.length ? [`rss feed: ${added.length} active post(s) at startup`] : [];
  return [
    ...added.map((post) => `rss post added: ${quote(post.title)} (${post.status})`),
    ...left.map((post) => `rss post left the feed: ${quote(post.title)}`),
  ];
}

/** Newly published post-incident reviews. `knownIds` is empty on a fresh install, where everything would be new. */
export function describeHistoryChanges(knownIds, items) {
  if (!knownIds.size) return items.length ? [`history loaded: ${items.length} post-incident reviews`] : [];
  const added = items.filter((item) => !knownIds.has(item.id));
  const lines = added.slice(0, HISTORY_LINES).map((pir) => `post-incident review published: ${pir.id} ${quote(pir.title)}`);
  if (added.length > HISTORY_LINES) lines.push(`... and ${added.length - HISTORY_LINES} more post-incident reviews`);
  return lines;
}
