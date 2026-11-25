/**
 * Status vocabulary shared by the whole app. Names follow Atlassian Statuspage so the UI and the
 * compatibility API read the same, plus an extra `information` level that Azure's own status page
 * uses for "no current availability issue, but potential risk".
 */
export const LEVELS = ['operational', 'information', 'degraded_performance', 'partial_outage', 'major_outage'];

export const RANK = Object.fromEntries(LEVELS.map((level, index) => [level, index]));

export const LABEL = {
  operational: 'Operational',
  information: 'Information',
  degraded_performance: 'Degraded Performance',
  partial_outage: 'Partial Outage',
  major_outage: 'Major Outage',
};

/** Share of an outage that counts against uptime (same weights Statuspage documents). */
export const UPTIME_WEIGHT = { major_outage: 1, partial_outage: 0.3, degraded_performance: 0, information: 0, operational: 0 };

export const worst = (a = 'operational', b = 'operational') => (RANK[b] > RANK[a] ? b : a);

/** Azure status-page cell code -> level. `n` (not available) carries no status. */
export const LEVEL_FROM_CELL = { g: 'operational', i: 'information', w: 'partial_outage', c: 'major_outage' };

/** Atlassian "indicator" values for the compatibility API. */
export const INDICATOR = {
  operational: 'none',
  information: 'none',
  degraded_performance: 'minor',
  partial_outage: 'major',
  major_outage: 'critical',
};

export const PAGE_DESCRIPTION = {
  operational: 'All Systems Operational',
  information: 'All Systems Operational',
  degraded_performance: 'Degraded Performance',
  partial_outage: 'Partial System Outage',
  major_outage: 'Major System Outage',
};
