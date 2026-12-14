import { getSummary, getUptime } from '../data.js';
import { footer, masthead } from '../layout.js';
import { esc, fmtUptime, setHtml, storage } from '../util.js';

const prefs = storage('local');
const MONTH_HEADS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function cell(value) {
  if (value === null) return '<td class="v-none">–</td>';
  const cls = value >= 99.9 ? 'v-good' : value >= 99 ? 'v-warn' : 'v-bad';
  return `<td class="${cls}">${fmtUptime(value)}%</td>`;
}

export function uptimeView(app, ctx) {
  app.innerHTML = `${masthead({ tab: 'uptime' })}
    <h1 class="page-title">Uptime history</h1>
    <div class="uptime-controls" id="controls"></div>
    <div id="table"><div class="skeleton"></div></div>
    <div id="foot"></div>`;

  const $ = (id) => app.querySelector(`#${id}`);
  const state = { year: null, region: prefs.get('region', 'all'), expanded: new Set(), data: null, zones: null };
  let controller = new AbortController();

  function tableHtml() {
    const { groups } = state.data;
    const rows = groups
      .map((g) => {
        const open = state.expanded.has(g.id);
        const head = `<tr><td><span class="name-cell"><button type="button" class="expander" data-toggle="${esc(g.id)}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(g.name)}"></button>${esc(g.name)}</span></td>${g.values.map(cell).join('')}</tr>`;
        const children = open
          ? g.components.map((c) => `<tr class="child"><td><span class="name-cell">${esc(c.name)}</span></td>${c.values.map(cell).join('')}</tr>`).join('')
          : '';
        return head + children;
      })
      .join('');
    return `<div class="table-wrap"><table class="uptime"><thead><tr><th>Service</th>${MONTH_HEADS.map((m) => `<th>${m}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function renderControls(zones) {
    const years = state.data.years.map((y) => `<option value="${y}" ${y === state.data.year ? 'selected' : ''}>${y}</option>`).join('');
    const regionOptions = (zones ?? [])
      .map((z) => `<optgroup label="${esc(z.name)}">${z.regions.map((r) => `<option value="${esc(r.key)}" ${r.key === state.region ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</optgroup>`)
      .join('');
    setHtml($('controls'), `<select id="year" aria-label="Year">${years}</select>
      <select id="region" aria-label="Region"><option value="all">All regions</option>${regionOptions}</select>
      <span class="none">Monthly uptime. A major outage counts in full, a partial outage at 30%.</span>`);
  }

  async function load() {
    controller.abort();
    controller = new AbortController();
    try {
      const [data, summary] = await Promise.all([
        getUptime({ region: state.region, year: state.year }, { signal: controller.signal }),
        state.zones ? null : getSummary('all'),
      ]);
      state.data = data;
      state.year = data.year;
      state.region = data.region;
      if (summary) state.zones = summary.zones;
      if (data.meta) ctx.setMeta(data.meta);
      renderControls(state.zones);
      setHtml($('table'), tableHtml());
      setHtml($('foot'), footer({ back: 'current', meta: summary?.meta }));
    } catch (error) {
      if (error.name === 'AbortError') return;
      $('table').innerHTML = `<div class="notice warn">${error.loading ? 'Azure status data is still loading — try again in a few seconds.' : `Couldn't load uptime (${esc(error.message)}).`}</div>`;
    }
  }
  load();

  const onClick = (e) => {
    const toggle = e.target.closest('[data-toggle]');
    if (!toggle || !state.data) return;
    const id = toggle.dataset.toggle;
    if (state.expanded.has(id)) state.expanded.delete(id);
    else state.expanded.add(id);
    setHtml($('table'), tableHtml());
  };
  const onChange = (e) => {
    if (e.target.id === 'year') state.year = Number(e.target.value);
    else if (e.target.id === 'region') {
      state.region = e.target.value;
      prefs.set('region', state.region);
    } else return;
    load();
  };
  app.addEventListener('click', onClick);
  app.addEventListener('change', onChange);
  return () => {
    controller.abort();
    app.removeEventListener('click', onClick);
    app.removeEventListener('change', onChange);
  };
}
