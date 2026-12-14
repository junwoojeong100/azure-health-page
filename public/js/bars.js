import { esc, fmtDay, formatMinutes } from './util.js';

const GREEN = '#76ad2a';
const STEP = 5;

const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
function mix(a, b, t) {
  const [x, y] = [hex(a), hex(b)];
  const k = Math.min(1, Math.max(0, t));
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, '0')).join('')}`;
}

/** Bar colour for one day: hue follows the worst severity, depth follows how long it lasted. */
export function dayColor(entry) {
  if (!entry) return GREEN;
  if (entry.m) return mix('#eb6f33', '#e14841', entry.m / 180);
  if (entry.p) return mix('#f9a72a', '#eb6f33', entry.p / 480);
  if (entry.d) return mix('#bfaa2a', '#d2a92a', entry.d / 120);
  if (entry.i) return '#4b8bc5';
  return GREEN;
}

/** ISO days from `window.from` to `window.to`, inclusive. */
export function windowDays({ from, to }) {
  const out = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/** 90-day uptime strip as an SVG, same geometry as Statuspage (3px bars on a 5px pitch). */
export function barsSvg(series, days, key, label) {
  const rects = days
    .map((iso, i) => `<rect x="${i * STEP}" width="3" height="34" fill="${dayColor(series.days[iso])}"/>`)
    .join('');
  const width = days.length * STEP - 2;
  return `<svg class="uptime-bars" viewBox="0 0 ${width} 34" preserveAspectRatio="none" role="img" tabindex="0" data-key="${esc(key)}" data-n="${days.length}" aria-label="${esc(label)}: uptime over the past ${days.length} days">${rects}</svg>`;
}

export function legendHtml(uptime, count) {
  return `<div class="legend"><span>${count} days ago</span><span class="spacer"></span><span>${uptime === 100 ? '100' : uptime} % uptime</span><span class="spacer"></span><span>Today</span></div>`;
}

const IMPACT_ROWS = [
  ['m', 'major_outage', 'Major outage'],
  ['p', 'partial_outage', 'Partial outage'],
  ['d', 'degraded_performance', 'Degraded performance'],
  ['i', 'information', 'Information'],
];

function tooltipHtml(series, iso, incidentIndex) {
  const entry = series.days[iso];
  const head = `<div class="tt-date">${esc(fmtDay(iso))}</div>`;
  if (!entry) return `${head}<div class="tt-none">No downtime recorded on this day.</div>`;

  const rows = IMPACT_ROWS.filter(([k]) => entry[k])
    .map(
      ([k, level, label]) =>
        `<div class="tt-field"><span class="tt-label"><i class="dot ${level}"></i>${label}</span><span class="tt-val">${formatMinutes(entry[k])}</span></div>`,
    )
    .join('');

  const counts = [
    ['cm', 'major_outage', 'had a major outage'],
    ['cp', 'partial_outage', 'had a partial outage'],
    ['cd', 'degraded_performance', 'had degraded performance'],
  ]
    .filter(([k]) => entry[k])
    .map(
      ([k, level, text]) =>
        `<div class="tt-count"><i class="dot ${level}"></i> <b>${entry[k]}</b> ${entry[k] === 1 ? 'component' : 'components'} ${text}.</div>`,
    )
    .join('');

  const related = entry.ids
    .map((id) => incidentIndex[id])
    .filter(Boolean)
    .map((i) => `<li><a href="incidents/${encodeURIComponent(i.id)}" data-link>${esc(i.title)}</a></li>`)
    .join('');

  return `${head}${rows}${counts}${
    related ? `<div class="tt-related"><h3>Related</h3><ul>${related}</ul></div>` : ''
  }`;
}

/**
 * One shared tooltip for every uptime strip under `root`. `lookup(key)` returns
 * { series, days, incidentIndex } for the strip's data-key.
 */
export function installTooltips(root, lookup) {
  let tip = document.getElementById('uptime-tooltip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'uptime-tooltip';
    tip.setAttribute('role', 'tooltip');
    tip.innerHTML = '<div class="tt-box"></div>';
    document.body.append(tip);
  }
  const box = tip.firstElementChild;
  let active = null;
  let hideTimer;

  const clearHover = () => active?.svg.querySelector('rect.hover')?.classList.remove('hover');

  function hide() {
    clearHover();
    tip.classList.remove('show');
    active = null;
  }
  const scheduleHide = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, 180);
  };

  function show(svg, index) {
    const data = lookup(svg.dataset.key);
    if (!data) return;
    clearTimeout(hideTimer);
    if (active?.svg === svg && active.index === index) return;
    clearHover();
    active = { svg, index };

    const iso = data.days[index];
    svg.children[index]?.classList.add('hover');
    box.innerHTML = tooltipHtml(data.series, iso, data.incidentIndex);
    tip.classList.add('show');

    const bounds = svg.getBoundingClientRect();
    const total = svg.children.length;
    const centerX = bounds.left + ((index + 0.5) / total) * bounds.width + window.scrollX;
    const width = tip.offsetWidth;
    const left = Math.min(Math.max(8 + window.scrollX, centerX - width / 2), window.scrollX + document.documentElement.clientWidth - width - 8);
    const above = bounds.top - tip.offsetHeight - 12 > 8;
    tip.classList.toggle('below', !above);
    tip.style.left = `${left}px`;
    tip.style.top = `${(above ? bounds.top - tip.offsetHeight - 10 : bounds.bottom + 10) + window.scrollY}px`;
    tip.style.setProperty('--arrow', `${centerX - left}px`);
  }

  const indexAt = (svg, clientX) => {
    const { left, width } = svg.getBoundingClientRect();
    const n = Number(svg.dataset.n);
    return Math.min(n - 1, Math.max(0, Math.floor(((clientX - left) / width) * n)));
  };

  // `root` outlives the view (it is the app container), so its listeners must go when the view does.
  const listeners = new AbortController();
  const { signal } = listeners;
  root.addEventListener(
    'pointermove',
    (e) => {
      const svg = e.target.closest?.('svg.uptime-bars');
      if (svg && e.pointerType !== 'touch') show(svg, indexAt(svg, e.clientX));
    },
    { signal },
  );
  root.addEventListener(
    'pointerout',
    (e) => {
      if (!e.target.closest?.('svg.uptime-bars')) return;
      if (e.relatedTarget?.closest?.('svg.uptime-bars, #uptime-tooltip')) return;
      scheduleHide();
    },
    { signal },
  );
  root.addEventListener(
    'click',
    (e) => {
      const svg = e.target.closest?.('svg.uptime-bars');
      if (svg) show(svg, indexAt(svg, e.clientX));
    },
    { signal },
  );
  root.addEventListener(
    'keydown',
    (e) => {
      const svg = e.target.closest?.('svg.uptime-bars');
      if (!svg || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const n = Number(svg.dataset.n);
      const current = active?.svg === svg ? active.index : n - 1;
      const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: n - 1 }[e.key];
      show(svg, Math.min(n - 1, Math.max(0, next)));
    },
    { signal },
  );
  root.addEventListener(
    'focusout',
    (e) => {
      if (e.target.closest?.('svg.uptime-bars')) scheduleHide();
    },
    { signal },
  );
  const onTipEnter = () => clearTimeout(hideTimer);
  const onTipClick = (e) => {
    if (e.target.closest('a')) hide();
  };
  const onDocClick = (e) => {
    if (!e.target.closest?.('svg.uptime-bars, #uptime-tooltip')) hide();
  };
  tip.addEventListener('pointerenter', onTipEnter);
  tip.addEventListener('pointerleave', scheduleHide);
  tip.addEventListener('click', onTipClick);
  document.addEventListener('click', onDocClick);

  return () => {
    listeners.abort();
    tip.removeEventListener('pointerenter', onTipEnter);
    tip.removeEventListener('pointerleave', scheduleHide);
    tip.removeEventListener('click', onTipClick);
    document.removeEventListener('click', onDocClick);
    clearTimeout(hideTimer);
    hide();
  };
}
