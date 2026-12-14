import { isoDay, startOfUtcDay, DAY } from '../lib/time.js';
import { resolveRegion } from './catalog.js';
import { computeComponents, computeYearUptime } from './compute.js';
import { INDICATOR, LABEL, PAGE_DESCRIPTION, RANK } from './status.js';

const PAST_DAYS = 15;

const regionLabel = (catalog, key) => (key === 'global' ? 'Global (non-regional)' : catalog.regionsByKey[key]?.name ?? key);

/** An incident as shown in lists and timelines. */
export function incidentView(incident) {
  return {
    id: incident.id,
    title: incident.title,
    impact: incident.impact,
    status: incident.status,
    source: incident.source,
    startedAt: incident.startedAt,
    resolvedAt: incident.resolvedAt,
    approximate: incident.approximate ?? false,
    updates: incident.updates,
  };
}

/** Full detail, including the PIR sections and the names of affected products/regions. */
export function incidentDetail(incident, catalog) {
  return {
    ...incidentView(incident),
    // A PIR is filed under its Tracking ID; an official post carries the one the status page gave its event.
    trackingId: incident.trackingId ?? (incident.source === 'pir' ? incident.id : null),
    preliminary: incident.preliminary ?? false,
    summary: incident.summary,
    intro: incident.intro ?? '',
    sections: incident.sections ?? [],
    products: incident.products.map((id) => ({ id, name: catalog.productsById[id]?.name ?? id })),
    regions: incident.regions.map((key) => ({ key, name: regionLabel(catalog, key) })),
    azureUrl: incident.source === 'pir' ? 'https://azure.status.microsoft/en-us/status/history/' : null,
  };
}

const pageStatus = (level) => ({
  level,
  label: LABEL[level],
  description: PAGE_DESCRIPTION[level],
  indicator: INDICATOR[level],
});

/** Everything the home page needs in a single request. */
export function buildSummary({ derived, meta, region = 'all', now }) {
  const { catalog, incidents, intervals } = derived;
  const validRegion = resolveRegion(catalog, region);
  const computed = computeComponents({ catalog, intervals, now, region: validRegion });

  const active = incidents
    .filter((i) => i.status !== 'resolved')
    .sort((a, b) => RANK[b.impact] - RANK[a.impact] || b.startedAt - a.startedAt);
  const todayStart = startOfUtcDay(now);
  const past = [];
  for (let n = 0; n < PAST_DAYS; n += 1) {
    const day = isoDay(todayStart - n * DAY);
    past.push({
      date: day,
      incidents: incidents
        .filter((i) => i.status === 'resolved' && isoDay(i.resolvedAt ?? i.startedAt) === day)
        .sort((a, b) => (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0))
        .map(incidentView),
    });
  }

  // Bar tooltips link to incidents by id; ship just the ones the bars reference.
  const referenced = new Set();
  for (const group of computed.groups) {
    for (const series of [group, ...group.components]) {
      for (const entry of Object.values(series.days)) entry.ids.forEach((id) => referenced.add(id));
    }
  }
  const incidentIndex = {};
  for (const incident of incidents) {
    if (referenced.has(incident.id)) incidentIndex[incident.id] = { id: incident.id, title: incident.title, impact: incident.impact };
  }

  const status = pageStatus(computed.overall);
  if (active.length && RANK[computed.overall] < RANK.degraded_performance) {
    Object.assign(status, pageStatus(active.reduce((acc, i) => (RANK[i.impact] > RANK[acc] ? i.impact : acc), 'degraded_performance')));
  }

  return {
    generatedAt: now,
    meta,
    status,
    region: validRegion,
    zones: catalog.zones.map((z) => ({ id: z.id, name: z.name, regions: z.regions.map((r) => ({ key: r.key, name: r.name })) })),
    window: computed.window,
    groups: computed.groups,
    incidentIndex,
    active: active.map(incidentView),
    past,
  };
}

/** Every incident, lightly summarised, for the history page and its filters. */
export function buildIncidentList({ derived }) {
  const { catalog, incidents } = derived;
  return {
    incidents: incidents.map((incident) => ({
      ...incidentView(incident),
      updates: undefined,
      date: incident.date,
      summary: incident.summary,
      productIds: incident.products,
      regionKeys: incident.regions,
    })),
    filters: {
      products: catalog.groups.flatMap((g) => g.products.map((p) => ({ id: p.id, name: p.name }))).sort((a, b) => a.name.localeCompare(b.name)),
      regions: catalog.regions.map((r) => ({ key: r.key, name: r.name })),
    },
  };
}

/** The year the uptime page shows for a requested one: a whole year between the first year with data and this one. */
export function uptimeYear({ derived, year, now }) {
  const currentYear = new Date(now).getUTCFullYear();
  const firstYear = Math.min(currentYear, ...derived.incidents.map((i) => new Date(i.startedAt).getUTCFullYear()));
  const selected = Math.min(Math.max(Math.trunc(Number(year)) || currentYear, firstYear), currentYear);
  return { currentYear, firstYear, selected };
}

export function buildUptime({ derived, region = 'all', year, now }) {
  const { catalog, intervals } = derived;
  const validRegion = resolveRegion(catalog, region);
  const { currentYear, firstYear, selected } = uptimeYear({ derived, year, now });
  return {
    ...computeYearUptime({ catalog, intervals, now, region: validRegion, year: selected }),
    region: validRegion,
    years: Array.from({ length: currentYear - firstYear + 1 }, (_, i) => currentYear - i),
  };
}

/** Atlassian Statuspage-compatible payloads (status.json / summary.json / incidents.json). */
export function buildCompat({ derived, meta, now, origin }) {
  const summary = buildSummary({ derived, meta, now });
  const page = {
    id: 'azure-health-page',
    name: 'Azure Status',
    url: origin,
    time_zone: 'Etc/UTC',
    updated_at: new Date(meta.updatedAt ?? now).toISOString(),
  };
  const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
  const impact = (i) => (i.impact === 'major_outage' ? 'critical' : i.impact === 'partial_outage' ? 'major' : 'minor');
  const incident = (i) => ({
    id: i.id,
    name: i.title,
    status: i.status,
    created_at: iso(i.startedAt),
    updated_at: iso(i.resolvedAt ?? i.startedAt),
    resolved_at: iso(i.resolvedAt),
    impact: impact(i),
    shortlink: `${origin}/incidents/${encodeURIComponent(i.id)}`,
    incident_updates: i.updates.map((u, index) => ({
      id: `${i.id}-${index}`,
      status: u.status,
      body: u.html ? u.body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : u.body,
      created_at: iso(u.at ?? i.resolvedAt ?? i.startedAt),
    })),
  });
  const components = summary.groups.flatMap((g) => [
    { id: g.id, name: g.name, status: g.status, group: true, position: 0 },
    ...g.components.map((c, index) => ({ id: c.id, name: c.name, status: c.status, group_id: g.id, position: index + 1 })),
  ]);
  return {
    status: { page, status: { indicator: summary.status.indicator, description: summary.status.description } },
    summary: {
      page,
      status: { indicator: summary.status.indicator, description: summary.status.description },
      components,
      incidents: summary.active.map(incident),
    },
    incidents: { page, incidents: derived.incidents.slice(0, 50).map(incident) },
  };
}
