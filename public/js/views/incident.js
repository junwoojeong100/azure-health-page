import { getIncident } from '../data.js';
import { footer, masthead } from '../layout.js';
import { esc, fmtStamp, LABEL, UPDATE_LABEL } from '../util.js';

const nameList = (items, key = 'name') => items.map((i) => esc(i[key])).join(', ');

function timelineHtml(incident) {
  const updates = [...incident.updates].sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity));
  const blocks = updates
    .filter((u) => u.status !== 'postmortem')
    .map((u) => {
      const body = u.html ? u.body : `<p>${esc(u.body)}</p>`;
      const posted = u.at ? `<div class="ts">Posted ${esc(fmtStamp(u.at))}</div>` : '';
      return `<div class="update ${esc(u.status)}"><h3>${esc(UPDATE_LABEL[u.status] ?? 'Update')}</h3><div class="body">${body}</div>${posted}</div>`;
    });

  const sections = incident.sections.map(
    (s) => `<div class="update"><h3>${esc(s.title)}</h3><div class="body">${s.html}</div></div>`,
  );
  return `<div class="timeline">${[...blocks, ...sections].join('')}</div>`;
}

export function incidentView(app, ctx, { params }) {
  let id = params[0];
  try {
    id = decodeURIComponent(id);
  } catch {
    /* malformed %-escape: look it up as typed, which ends in the "not found" view */
  }
  app.innerHTML = `${masthead()}<div id="detail"><div class="skeleton"></div></div><div id="foot"></div>`;
  const $ = (sel) => app.querySelector(sel);
  const controller = new AbortController();

  getIncident(id, { signal: controller.signal })
    .then((incident) => {
    if (incident.meta) ctx.setMeta(incident.meta);
      document.title = `${incident.title} - Azure Status`;
      const isPir = incident.source === 'pir';
      const sub = [
        'Incident Report for Azure',
        incident.trackingId ? `Tracking ID ${esc(incident.trackingId)}` : '',
        incident.approximate ? 'Impact window is approximate' : '',
        incident.preliminary ? 'Preliminary review' : '',
      ]
        .filter(Boolean)
        .join(' · ');

      const affected = [
        incident.products.length
          ? `<div class="affected"><strong>This incident affected:</strong> ${nameList(incident.products)}.</div>`
          : '',
        incident.regions.length
          ? `<div class="affected"><strong>Regions:</strong> ${nameList(incident.regions)}.</div>`
          : '',
        `<div class="affected"><strong>Severity on this page:</strong> ${esc(LABEL[incident.impact])}${
          isPir ? ' — inferred from the review: three or more regions, or a global outage, counts as major; one or two regions as partial.' : '.'
        }</div>`,
      ].join('');

      $('#detail').innerHTML = `<a class="back" href="./" data-link>← Current Status</a>
        <h1 class="detail-title impact-${esc(incident.impact)}">${esc(incident.title)}</h1>
        <div class="detail-sub">${sub}</div>
        ${incident.intro ? `<div class="update"><div class="body">${incident.intro}</div></div><br>` : ''}
        ${timelineHtml(incident)}
        ${affected}`;
      $('#foot').innerHTML = footer({ back: 'current' });
    })
    .catch((error) => {
      if (error.name === 'AbortError') return;
      $('#detail').innerHTML =
        error.status === 404
          ? `<a class="back" href="./" data-link>← Current Status</a><h1 class="detail-title">Incident not found</h1><p class="none">We have no incident with the id “${esc(id)}”. It may have aged out of the history.</p>`
          : `<div class="notice warn">Couldn't load this incident (${esc(error.message)}).</div>`;
      $('#foot').innerHTML = footer({ back: 'current' });
    });

  return () => controller.abort();
}
