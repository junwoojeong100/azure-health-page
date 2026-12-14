import { poll } from '../api.js';
import { getSummary } from '../data.js';
import { barsSvg, installTooltips, legendHtml, windowDays } from '../bars.js';
import { footer, masthead } from '../layout.js';
import { esc, fmtShort, fmtStamp, fmtDay, LABEL, UPDATE_LABEL, setHtml, storage, todayIso } from '../util.js';

const prefs = storage('local');
const session = storage('session');

/** Official posts can run to several screens; past this many characters the rest folds away. */
const FOLD_AFTER = 700;

/** A long HTML body as its opening paragraphs plus the remainder in a native <details> (short ones unchanged). */
function foldLong(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const nodes = [...template.content.childNodes];
  let shown = 0;
  let cut = 0;
  while (cut < nodes.length && shown < FOLD_AFTER) shown += nodes[cut++].textContent.length;
  const rest = nodes.slice(cut);
  if (rest.reduce((sum, node) => sum + node.textContent.length, 0) < FOLD_AFTER / 2) return html;

  const markup = (list) => {
    const holder = document.createElement('div');
    holder.append(...list);
    return holder.innerHTML;
  };
  return `${markup(nodes.slice(0, cut))}<details class="more"><summary>Show the rest of this update</summary>${markup(rest)}</details>`;
}

/** One update line: "**Resolved** - text" plus a timestamp, as on Statuspage. */
export function updateHtml(update, incident, { stamp = fmtShort } = {}) {
  const label = UPDATE_LABEL[update.status] ?? 'Update';
  const body = update.html ? `<div class="body">${foldLong(update.body)}</div>` : esc(update.body);
  const more =
    update.status === 'postmortem'
      ? ` <a href="incidents/${encodeURIComponent(incident.id)}" data-link>Read the full review →</a>`
      : '';
  const ts = update.at ? `<div class="ts">${esc(stamp(update.at))}</div>` : '';
  return `<div class="update"><strong>${esc(label)}</strong> - ${update.html ? '' : body}${more}${update.html ? body : ''}${ts}</div>`;
}

export const sortedUpdates = (incident) =>
  [...incident.updates].sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity));

function bannersHtml(data) {
  if (data.active.length) {
    return data.active
      .map(
        (incident) => `<div class="banner impact-${incident.impact}">
          <div class="banner-title"><a href="incidents/${encodeURIComponent(incident.id)}" data-link>${esc(incident.title)}</a>
            <button type="button" class="sub" data-subscribe>Subscribe</button></div>
          <div class="banner-body">${sortedUpdates(incident).map((u) => updateHtml(u, incident, { stamp: fmtStamp })).join('')}</div>
        </div>`,
      )
      .join('');
  }
  const ok = data.status.level === 'operational' || data.status.level === 'information';
  if (ok) {
    return `<div class="banner impact-operational"><div class="banner-title"><span>All Systems Operational</span></div></div>`;
  }
  return `<div class="banner impact-${data.status.level}"><div class="banner-title"><span>${esc(data.status.description)}</span></div>
    <div class="banner-body">Azure's status page is reporting issues for some services. See the affected components below.</div></div>`;
}

function pastHtml(data) {
  const today = todayIso();
  const days = data.past
    .map((day) => {
      const body = day.incidents.length
        ? day.incidents
            .map(
              (incident) => `<div class="incident">
                <div class="incident-name impact-${incident.impact}"><a href="incidents/${encodeURIComponent(incident.id)}" data-link>${esc(incident.title)}</a></div>
                ${sortedUpdates(incident).map((u) => updateHtml(u, incident)).join('')}
              </div>`,
            )
            .join('')
        : `<p class="none">${day.date === today ? 'No incidents reported today.' : 'No incidents reported.'}</p>`;
      return `<div class="day"><h3>${esc(fmtDay(day.date))}</h3>${body}</div>`;
    })
    .join('');
  return `<h2>Past Incidents</h2>${days}`;
}

function regionSelect(data) {
  const zones = data.zones
    .map(
      (z) => `<optgroup label="${esc(z.name)}">${z.regions
        .map((r) => `<option value="${esc(r.key)}" ${r.key === data.region ? 'selected' : ''}>${esc(r.name)}</option>`)
        .join('')}</optgroup>`,
    )
    .join('');
  return `<select id="region" aria-label="Region"><option value="all" ${data.region === 'all' ? 'selected' : ''}>All regions</option>${zones}</select>`;
}

export function homeView(app, ctx) {
  const state = {
    region: prefs.get('region', 'all'),
    filter: '',
    expanded: new Set(session.get('expanded', [])),
    data: null,
    days: [],
    index: new Map(),
  };

  app.innerHTML = `${masthead()}
    <div id="notices"></div>
    <section class="banners" id="banners"></section>
    <div class="controls" id="controls"></div>
    <div class="components-section" id="components"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>
    <section class="past" id="past"></section>
    <div id="foot"></div>`;

  const $ = (id) => app.querySelector(`#${id}`);
  let controlsFor = null;

  const lookup = (key) => {
    const series = state.index.get(key);
    return series ? { series, days: state.days, incidentIndex: state.data.incidentIndex } : null;
  };

  function statusLine(series) {
    return `<span class="component-status ${series.status}" title="${esc(LABEL[series.status])}">${esc(LABEL[series.status])}</span>`;
  }

  function rowHtml(series, key, { toggle = false, open = false } = {}) {
    const expander = toggle
      ? `<button type="button" class="expander" data-toggle="${esc(series.id)}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(series.name)}"></button>`
      : '';
    return `<div class="component-inner">
        <div class="component-head"><span class="name">${expander}${esc(series.name)}</span>${statusLine(series)}</div>
        ${barsSvg(series, state.days, key, series.name)}
        ${legendHtml(series.uptime, state.days.length)}
      </div>`;
  }

  function componentsHtml() {
    const needle = state.filter;
    const groups = state.data.groups
      .map((group) => {
        const groupMatch = !needle || group.name.toLowerCase().includes(needle);
        const children = groupMatch ? group.components : group.components.filter((c) => c.name.toLowerCase().includes(needle));
        return children.length ? { group, children } : null;
      })
      .filter(Boolean);

    if (!groups.length) return `<div class="empty">No services match “${esc(state.filter)}”.</div>`;

    return groups
      .map(({ group, children }) => {
        const open = Boolean(needle) || state.expanded.has(group.id);
        const rows = open
          ? children.map((c) => `<div class="child">${rowHtml(c, `p:${c.id}`)}</div>`).join('')
          : '';
        return `<div class="component-container" data-group="${esc(group.id)}">
            ${rowHtml(group, `g:${group.id}`, { toggle: true, open })}
            <div class="children" ${open ? '' : 'hidden'}>${rows}</div>
          </div>`;
      })
      .join('');
  }

  function renderControls() {
    const { data } = state;
    const note = `<p class="components-uptime-link">Uptime over the past ${state.days.length} days. <a href="uptime" data-link>View historical uptime.</a></p>`;
    setHtml($('controls'), `<div class="filters">${regionSelect(data)}<input type="search" id="filter" placeholder="Filter services…" aria-label="Filter services" value="${esc(state.filter)}"></div>${note}`);
    controlsFor = data.zones.length;
  }

  function renderNotices(meta) {
    const notes = [];
    if (meta.warmingUp) notes.push('<div class="notice">Loading historical incident data from Azure… bars and uptime will fill in shortly.</div>');
    if (meta.stale && meta.updatedAt) {
      notes.push(`<div class="notice warn">Azure status data hasn't refreshed since ${esc(fmtStamp(meta.updatedAt))}. Showing the last known state.</div>`);
    }
    $('notices').innerHTML = notes.join('');
  }

  function render() {
    const { data } = state;
    state.days = windowDays(data.window);
    state.index = new Map(data.groups.flatMap((g) => [[`g:${g.id}`, g], ...g.components.map((c) => [`p:${c.id}`, c])]));

    renderNotices(data.meta);
    setHtml($('banners'), bannersHtml(data));
    if (controlsFor === null) renderControls();
    setHtml($('components'), componentsHtml());
    setHtml($('past'), pastHtml(data));
    setHtml($('foot'), footer({ back: 'history', meta: data.meta }));
    ctx.setMeta(data.meta);
  }

  async function load() {
    state.data = await getSummary(state.region);
    state.region = state.data.region;
    render();
  }

  const stopTooltips = installTooltips(app, lookup);
  const stopPolling = poll(load, {
    intervalMs: () => (state.data?.meta.warmingUp ? 5_000 : 60_000),
    onError: (error) => {
      if (!state.data) {
        $('notices').innerHTML = error.loading
          ? '<div class="notice">Fetching the latest Azure status for the first time…</div>'
          : `<div class="notice warn">Couldn't reach the status service (${esc(error.message)}). Retrying…</div>`;
      }
    },
  });

  const onClick = (e) => {
    const toggle = e.target.closest('[data-toggle]');
    if (!toggle) return;
    const id = toggle.dataset.toggle;
    if (state.expanded.has(id)) state.expanded.delete(id);
    else state.expanded.add(id);
    session.set('expanded', [...state.expanded]);
    setHtml($('components'), componentsHtml());
  };
  const onInput = (e) => {
    if (e.target.id !== 'filter') return;
    state.filter = e.target.value.trim().toLowerCase();
    setHtml($('components'), componentsHtml());
  };
  const onChange = (e) => {
    if (e.target.id !== 'region') return;
    state.region = e.target.value;
    prefs.set('region', state.region);
    controlsFor = null;
    load().catch(() => {});
  };
  app.addEventListener('click', onClick);
  app.addEventListener('input', onInput);
  app.addEventListener('change', onChange);

  return () => {
    stopPolling();
    stopTooltips();
    app.removeEventListener('click', onClick);
    app.removeEventListener('input', onInput);
    app.removeEventListener('change', onChange);
  };
}
