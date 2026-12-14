import { getIncidentList } from '../data.js';
import { footer, masthead } from '../layout.js';
import { esc, fmtDayShort, fmtMonth, LABEL, plural, setHtml, truncate } from '../util.js';

const MONTHS_PER_PAGE = 6;

/** Every calendar month from `now` back to the oldest incident, newest first. */
function monthList(incidents) {
  const now = new Date();
  const oldest = incidents.reduce((min, i) => (i.date < min ? i.date : min), now.toISOString().slice(0, 10));
  const months = [];
  let y = now.getUTCFullYear();
  let m = now.getUTCMonth();
  const [oy, om] = oldest.split('-').map(Number);
  while (y > oy || (y === oy && m >= om - 1)) {
    months.push({ year: y, month: m, key: `${y}-${String(m + 1).padStart(2, '0')}` });
    m -= 1;
    if (m < 0) {
      m = 11;
      y -= 1;
    }
  }
  return months;
}

function rowHtml(incident, names) {
  const products = incident.productIds.map((id) => names.products.get(id)).filter(Boolean);
  const scoped = incident.regionKeys.filter((key) => key !== 'global');
  const where = incident.regionKeys.includes('global')
    ? scoped.length ? `${plural(scoped.length, 'region')} + global` : 'Global'
    : scoped.length ? plural(scoped.length, 'region') : '';
  const meta = [
    incident.status === 'resolved' ? '' : '<span class="chip ongoing">Ongoing</span>',
    `<span class="chip impact-${incident.impact}">${esc(LABEL[incident.impact])}</span>`,
    incident.source === 'pir' ? `<span>Tracking ID ${esc(incident.id)}</span>` : '',
    products.length ? `<span>${esc(plural(products.length, 'service'))}</span>` : '',
    where ? `<span>${esc(where)}</span>` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return `<div class="row">
      <div class="when">${esc(fmtDayShort(incident.date))}</div>
      <div class="what">
        <div class="incident-name impact-${incident.impact}"><a href="incidents/${encodeURIComponent(incident.id)}" data-link>${esc(incident.title)}</a></div>
        <p>${esc(truncate(incident.summary, 230))}</p>
        <div class="meta">${meta}</div>
      </div>
    </div>`;
}

export function historyView(app, ctx) {
  app.innerHTML = `${masthead({ tab: 'history' })}
    <h1 class="page-title">Incident History</h1>
    <div class="controls spaced"><div class="filters">
      <input type="search" id="q" class="wide" placeholder="Search incidents, services, regions…" aria-label="Search incidents">
    </div><p class="components-uptime-link" id="count"></p></div>
    <div id="list"><div class="skeleton"></div></div>
    <div id="foot"></div>`;

  const $ = (id) => app.querySelector(`#${id}`);
  const state = { data: null, page: 0, query: '', months: [], names: null, controller: new AbortController() };

  function matches(incident) {
    if (!state.query) return true;
    const hay = [
      incident.title,
      incident.summary,
      incident.id,
      ...incident.productIds.map((id) => state.names.products.get(id) ?? ''),
      ...incident.regionKeys.map((k) => state.names.regions.get(k) ?? k),
    ]
      .join(' ')
      .toLowerCase();
    return state.query.split(/\s+/).every((word) => hay.includes(word));
  }

  function render() {
    const { data } = state;
    const filtered = data.incidents.filter(matches);
    const byMonth = new Map();
    for (const incident of filtered) {
      const key = incident.date.slice(0, 7);
      if (!byMonth.has(key)) byMonth.set(key, []);
      byMonth.get(key).push(incident);
    }

    // While searching, only months with hits are interesting.
    const months = state.query ? state.months.filter((m) => byMonth.has(m.key)) : state.months;
    const pages = Math.max(1, Math.ceil(months.length / MONTHS_PER_PAGE));
    state.page = Math.min(state.page, pages - 1);
    const visible = months.slice(state.page * MONTHS_PER_PAGE, (state.page + 1) * MONTHS_PER_PAGE);

    const oldest = state.months.at(-1);
    $('count').textContent = state.query
      ? `${plural(filtered.length, 'incident')} found`
      : `${plural(data.incidents.length, 'incident')} since ${fmtMonth(oldest.year, oldest.month)}`;

    const body = visible.length
      ? visible
          .map((m) => {
            const list = byMonth.get(m.key) ?? [];
            return `<section class="month"><h3>${esc(fmtMonth(m.year, m.month))}</h3>${
              list.length ? list.map((i) => rowHtml(i, state.names)).join('') : '<p class="none">No incidents reported for this month.</p>'
            }</section>`;
          })
          .join('')
      : '<div class="empty">No incidents match your search.</div>';

    setHtml($('list'), `${body}<div class="pager">
        <button type="button" data-page="-1" ${state.page === 0 ? 'disabled' : ''}>← Newer</button>
        <span class="none">Page ${state.page + 1} of ${pages}</span>
        <button type="button" data-page="1" ${state.page >= pages - 1 ? 'disabled' : ''}>Older →</button>
      </div>`);
    setHtml($('foot'), footer({ back: 'current' }));
  }

  getIncidentList({ signal: state.controller.signal })
    .then((data) => {
      if (data.meta) ctx.setMeta(data.meta);
      state.data = data;
      state.names = {
        products: new Map(data.filters.products.map((p) => [p.id, p.name])),
        regions: new Map(data.filters.regions.map((r) => [r.key, r.name])),
      };
      state.months = monthList(data.incidents);
      render();
    })
    .catch((error) => {
      if (error.name === 'AbortError') return;
      $('list').innerHTML = `<div class="notice warn">${error.loading ? 'Azure status data is still loading — try again in a few seconds.' : `Couldn't load incidents (${esc(error.message)}).`}</div>`;
    });

  const onClick = (e) => {
    const page = e.target.closest('[data-page]');
    if (!page || !state.data) return;
    state.page += Number(page.dataset.page);
    render();
    window.scrollTo({ top: 0 });
  };
  const onInput = (e) => {
    if (e.target.id !== 'q' || !state.data) return;
    state.query = e.target.value.trim().toLowerCase();
    state.page = 0;
    render();
  };
  app.addEventListener('click', onClick);
  app.addEventListener('input', onInput);
  return () => {
    state.controller.abort();
    app.removeEventListener('click', onClick);
    app.removeEventListener('input', onInput);
  };
}
