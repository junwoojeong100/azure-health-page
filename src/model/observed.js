import { MINUTE, DAY } from '../lib/time.js';

const LEVEL_BY_CODE = { i: 'information', w: 'partial_outage', c: 'major_outage' };

/** An observation older than this without a refresh is closed rather than extended. */
const DEFAULT_STALE_GAP = 30 * MINUTE;
const KEEP = 400 * DAY;
const MAX_CLOSED = 20_000;
/** Cells seen within this gap of each other belong to the same event. */
const CLUSTER_GAP = 30 * MINUTE;

/**
 * Turns successive status-page snapshots into outage intervals. The Azure status page only shows
 * the present, so this is what lets bars and uptime include incidents before their PIR exists.
 *
 * `staleGap` is how long observations may be apart and still count as continuous: the default suits a
 * server polling every few minutes, a scheduled build (GitHub Actions cron) needs a larger one.
 */
export class ObservedTracker {
  constructor(saved = {}, { staleGap = DEFAULT_STALE_GAP } = {}) {
    this.open = saved.open ?? {};
    this.closed = saved.closed ?? [];
    this.staleGap = staleGap;
  }

  /** @param flagged [{ product, region, code }] cells currently not Good @param now ms */
  observe(flagged, now) {
    const seen = new Set();
    for (const { product, region, code } of flagged) {
      const level = LEVEL_BY_CODE[code];
      if (!level) continue;
      const key = `${product}|${region}`;
      seen.add(key);
      const current = this.open[key];
      const stale = current && now - current.lastSeen > this.staleGap;
      if (current && !stale && current.level === level) {
        current.lastSeen = now;
        continue;
      }
      // A level change takes effect now; a stale sighting ended when it was last seen.
      if (current) this.#close(key, stale ? current.lastSeen : now);
      this.open[key] = { product, region, level, start: now, lastSeen: now };
    }
    for (const key of Object.keys(this.open)) {
      if (seen.has(key)) continue;
      const { lastSeen } = this.open[key];
      // After a long gap all we know is that it ended somewhere in between: assume halfway.
      this.#close(key, now - lastSeen > this.staleGap ? Math.round((lastSeen + now) / 2) : now);
    }
    this.#prune(now);
  }

  #close(key, end) {
    const { product, region, level, start } = this.open[key];
    delete this.open[key];
    this.closed.push({ product, region, level, start, end: Math.max(end, start) });
  }

  #prune(now) {
    this.closed = this.closed.filter((iv) => now - iv.end <= KEEP).slice(-MAX_CLOSED);
  }

  /** Closed intervals plus open ones (end = null). */
  intervals() {
    const open = Object.values(this.open).map(({ product, region, level, start }) => ({ product, region, level, start, end: null }));
    return [...this.closed, ...open];
  }

  toJSON() {
    return { open: this.open, closed: this.closed };
  }
}

/** Group intervals that overlap (or nearly) into events: [{ start, end|null, items }]. */
export function clusterIntervals(intervals, now) {
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const events = [];
  for (const iv of sorted) {
    const end = iv.end ?? now;
    const last = events.at(-1);
    if (last && iv.start <= last.lastEnd + CLUSTER_GAP) {
      last.items.push(iv);
      last.lastEnd = Math.max(last.lastEnd, end);
      last.open ||= iv.end === null;
    } else {
      events.push({ items: [iv], lastEnd: end, open: iv.end === null });
    }
  }
  return events.map((e) => ({
    start: e.items[0].start,
    end: e.open ? null : e.lastEnd,
    items: e.items,
  }));
}
