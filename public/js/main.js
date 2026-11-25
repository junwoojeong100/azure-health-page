import { routePath } from './env.js';
import { installSubscribe } from './layout.js';
import { homeView } from './views/home.js';
import { historyView } from './views/history.js';
import { incidentView } from './views/incident.js';
import { uptimeView } from './views/uptime.js';

const routes = [
  { rx: /^\/$/, view: homeView, title: 'Azure Status' },
  { rx: /^\/history\/?$/, view: historyView, title: 'Incident History - Azure Status' },
  { rx: /^\/uptime\/?$/, view: uptimeView, title: 'Uptime History - Azure Status' },
  { rx: /^\/incidents\/([^/]+)\/?$/, view: incidentView, title: 'Incident - Azure Status' },
];

const app = document.getElementById('app');
const ribbon = document.getElementById('ribbon');
let dispose = null;

const ctx = {
  setMeta(meta) {
    ribbon.innerHTML = meta?.demo
      ? '<div class="ribbon">Demo data — the incidents and uptime on this page are simulated, not real Azure events.</div>'
      : '';
  },
};

function render() {
  dispose?.();
  dispose = null;
  const path = routePath();
  const match = routes.map((route) => ({ route, m: path.match(route.rx) })).find((r) => r.m);
  if (!match) {
    document.title = 'Not found - Azure Status';
    app.innerHTML = `<header class="masthead"><a class="logo" href="./" data-link>Azure Status</a></header>
      <h1 class="page-title">Page not found</h1><p class="none">That page doesn't exist. <a href="./" data-link>Back to current status</a>.</p>`;
    return;
  }
  document.title = match.route.title;
  window.scrollTo({ top: 0 });
  dispose = match.route.view(app, ctx, { params: match.m.slice(1) });
}

document.addEventListener('click', (e) => {
  const link = e.target.closest('a[data-link]');
  if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const url = new URL(link.href, window.location.href);
  if (url.origin !== window.location.origin) return;
  e.preventDefault();
  if (url.pathname !== window.location.pathname) window.history.pushState({}, '', url.pathname);
  render();
});
window.addEventListener('popstate', render);

installSubscribe();
render();
