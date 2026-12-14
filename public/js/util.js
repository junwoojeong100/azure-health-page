export const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n) => String(n).padStart(2, '0');

/** Nov 24, 2026 - 01:31 UTC */
export function fmtStamp(ms) {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()} - ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/** Nov 24, 17:50 UTC */
export function fmtShort(ms) {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/** "2026-11-25" -> "Nov 25, 2026" */
export function fmtDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

export const fmtMonth = (year, month) => `${MONTHS_LONG[month]} ${year}`;
export const fmtDayShort = (iso) => {
  const [, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}`;
};

export const LABEL = {
  operational: 'Operational',
  information: 'Information',
  degraded_performance: 'Degraded Performance',
  partial_outage: 'Partial Outage',
  major_outage: 'Major Outage',
};

export const UPDATE_LABEL = {
  investigating: 'Investigating',
  identified: 'Identified',
  monitoring: 'Monitoring',
  resolved: 'Resolved',
  update: 'Update',
  postmortem: 'Post Incident Review',
};

export function formatMinutes(minutes) {
  const total = Math.max(0, Math.round(minutes));
  const hrs = Math.floor(total / 60);
  const mins = total % 60;
  const parts = [];
  if (hrs) parts.push(`${hrs} ${hrs === 1 ? 'hr' : 'hrs'}`);
  if (mins || !hrs) parts.push(`${mins} ${mins === 1 ? 'min' : 'mins'}`);
  return parts.join(' ');
}

export const fmtUptime = (value) => `${value === 100 ? '100' : value}`;

export const todayIso = () => new Date().toISOString().slice(0, 10);

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function truncate(text, max) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '')}…`;
}

/** Selector that finds `el` again after its container is re-rendered, by the attribute that identifies it. */
function focusSelector(el) {
  for (const attr of ['data-toggle', 'data-page', 'data-key', 'id']) {
    const value = el.getAttribute?.(attr);
    if (value) return `[${attr}="${CSS.escape(value)}"]`;
  }
  return null;
}

const rendered = new WeakMap();

/**
 * Replace a container's HTML without dropping the user's place: identical HTML is left alone (the periodic
 * refresh would otherwise reset focus and hover state every minute), and keyboard focus returns to the same
 * control (an expander, a pager button, a bar, a select) after a real change.
 */
export function setHtml(container, html) {
  if (rendered.get(container) === html) return;
  const active = document.activeElement;
  const selector = active && container.contains(active) ? focusSelector(active) : null;
  container.innerHTML = html;
  rendered.set(container, html);
  if (selector) container.querySelector(selector)?.focus({ preventScroll: true });
}

export function storage(kind) {
  const target = kind === 'session' ? window.sessionStorage : window.localStorage;
  return {
    get(key, fallback = null) {
      try {
        const raw = target.getItem(key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      try {
        target.setItem(key, JSON.stringify(value));
      } catch {
        /* storage unavailable (private mode): preferences just won't persist */
      }
    },
  };
}
