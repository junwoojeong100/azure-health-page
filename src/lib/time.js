export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const startOfUtcDay = (ms) => Math.floor(ms / DAY) * DAY;

/** YYYY-MM-DD in UTC. */
export const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

export const parseIsoDay = (day) => Date.parse(`${day}T00:00:00.000Z`);

export const addDays = (ms, days) => ms + days * DAY;

/** Inclusive list of UTC day strings between two timestamps. */
export function dayRange(fromMs, toMs) {
  const out = [];
  for (let t = startOfUtcDay(fromMs); t <= toMs; t += DAY) out.push(isoDay(t));
  return out;
}

/** 90 → "1 hr 30 mins", 60 → "1 hr", 5 → "5 mins". */
export function formatMinutes(minutes) {
  const total = Math.max(0, Math.round(minutes));
  const hrs = Math.floor(total / 60);
  const mins = total % 60;
  const parts = [];
  if (hrs) parts.push(`${hrs} ${hrs === 1 ? 'hr' : 'hrs'}`);
  if (mins || !hrs) parts.push(`${mins} ${mins === 1 ? 'min' : 'mins'}`);
  return parts.join(' ');
}
