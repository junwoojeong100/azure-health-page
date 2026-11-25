import { DAY, MINUTE, isoDay, startOfUtcDay } from '../lib/time.js';
import { cellLevel } from './catalog.js';
import { RANK, UPTIME_WEIGHT, worst } from './status.js';

const DAY_KEY = { major_outage: 'm', partial_outage: 'p', degraded_performance: 'd', information: 'i' };

/** Does an outage interval count for the selected region? Unscoped/global ones count everywhere. */
export function matchesRegion(interval, region) {
  if (region === 'all' || !interval.regions || interval.regions.includes('global')) return true;
  return interval.regions.includes(region);
}

const round2 = (n) => Math.round(n * 100) / 100;

/** Minutes spent at each severity rank within [dayStart, dayEnd), counting overlaps once. */
function sweep(spans, dayStart, dayEnd) {
  const points = new Set([dayStart, dayEnd]);
  for (const s of spans) {
    points.add(s.start);
    points.add(s.end);
  }
  const sorted = [...points].sort((a, b) => a - b);
  const minutes = [0, 0, 0, 0, 0];
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const mid = (sorted[i] + sorted[i + 1]) / 2;
    let rank = 0;
    for (const s of spans) if (s.start <= mid && mid < s.end && s.rank > rank) rank = s.rank;
    if (rank) minutes[rank] += (sorted[i + 1] - sorted[i]) / MINUTE;
  }
  return minutes;
}

/**
 * Per-day impact minutes and uptime for one component.
 * @returns {{ days: Record<string, {m,p,d,i,ids}>, uptime: number }}
 */
export function computeSeries(intervals, { windowStart, windowEnd, now }) {
  const perDay = new Map();

  for (const iv of intervals) {
    const rank = RANK[iv.level];
    if (!rank) continue;
    let end = iv.end ?? now;
    if (end <= iv.start) end = iv.start + MINUTE;
    const start = Math.max(iv.start, windowStart);
    end = Math.min(end, windowEnd);
    if (end <= start) continue;
    for (let day = startOfUtcDay(start); day < end; day += DAY) {
      if (!perDay.has(day)) perDay.set(day, []);
      perDay.get(day).push({ start: Math.max(start, day), end: Math.min(end, day + DAY), rank, id: iv.incidentId });
    }
  }

  const days = {};
  let weighted = 0;
  for (const [day, spans] of perDay) {
    const minutes = sweep(spans, day, day + DAY);
    const entry = { m: 0, p: 0, d: 0, i: 0, ids: [...new Set(spans.map((s) => s.id).filter(Boolean))] };
    for (const [level, key] of Object.entries(DAY_KEY)) {
      const value = minutes[RANK[level]];
      entry[key] = value > 0 ? Math.max(1, Math.round(value)) : 0;
      weighted += minutes[RANK[level]] * UPTIME_WEIGHT[level];
    }
    if (entry.m || entry.p || entry.d || entry.i) days[isoDay(day)] = entry;
  }

  const total = Math.max(MINUTE, Math.min(now, windowEnd) - windowStart) / MINUTE;
  const uptime = weighted > 0 ? Math.min(99.99, round2(100 - (weighted / total) * 100)) : 100;
  return { days, uptime: Math.max(0, uptime) };
}

const groupBy = (items, key) => {
  const map = new Map();
  for (const item of items) {
    if (!map.has(item[key])) map.set(item[key], []);
    map.get(item[key]).push(item);
  }
  return map;
};

/**
 * Current status, 90-day bars and uptime for every group and product, for one region (or all).
 * Products that are not offered in the selected region are omitted.
 */
export function computeComponents({ catalog, intervals, now, region = 'all', days = 90 }) {
  const windowEnd = startOfUtcDay(now) + DAY;
  const windowStart = startOfUtcDay(now) - (days - 1) * DAY;
  const byProduct = groupBy(intervals.filter((iv) => matchesRegion(iv, region)), 'product');
  const options = { windowStart, windowEnd, now };

  const groups = [];
  for (const group of catalog.groups) {
    const components = [];
    for (const product of group.products) {
      const level = cellLevel(catalog, product, region);
      if (level === null) continue;
      const series = computeSeries(byProduct.get(product.id) ?? [], options);
      components.push({ id: product.id, name: product.name, status: level, ...series });
    }
    if (!components.length) continue;

    const memberIntervals = components.flatMap((c) => byProduct.get(c.id) ?? []);
    const series = computeSeries(memberIntervals, options);
    for (const [iso, entry] of Object.entries(series.days)) {
      const members = components.map((c) => c.days[iso]).filter(Boolean);
      entry.cm = members.filter((d) => d.m).length;
      entry.cp = members.filter((d) => d.p).length;
      entry.cd = members.filter((d) => d.d).length;
    }
    groups.push({
      id: group.id,
      name: group.name,
      status: components.reduce((acc, c) => worst(acc, c.status), 'operational'),
      ...series,
      components,
    });
  }

  return {
    window: { from: isoDay(windowStart), to: isoDay(startOfUtcDay(now)), days },
    groups,
    overall: groups.reduce((acc, g) => worst(acc, g.status), 'operational'),
  };
}

/** Month-by-month uptime for a calendar year (months in the future are null). */
export function computeYearUptime({ catalog, intervals, now, region = 'all', year }) {
  const byProduct = groupBy(intervals.filter((iv) => matchesRegion(iv, region)), 'product');
  const months = Array.from({ length: 12 }, (_, m) => {
    const windowStart = Date.UTC(year, m, 1);
    return { windowStart, windowEnd: Date.UTC(year, m + 1, 1) };
  });
  const uptimeFor = (list) =>
    months.map((w) => (w.windowStart > now ? null : computeSeries(list, { ...w, now }).uptime));

  const groups = [];
  for (const group of catalog.groups) {
    const components = group.products
      .filter((p) => cellLevel(catalog, p, region) !== null)
      .map((p) => ({ id: p.id, name: p.name, values: uptimeFor(byProduct.get(p.id) ?? []) }));
    if (!components.length) continue;
    groups.push({
      id: group.id,
      name: group.name,
      values: uptimeFor(components.flatMap((c) => byProduct.get(c.id) ?? [])),
      components,
    });
  }
  return { year, groups };
}
