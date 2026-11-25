import { esc, fmtStamp } from './util.js';

const LOGO = `<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#0078d4"/><path d="M4 17h5.5l3-7 5 13 3.5-9H28" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export function masthead({ tab } = {}) {
  const tabs = tab
    ? `<nav class="tabs" aria-label="Status sections">
        <a href="history" data-link ${tab === 'history' ? 'aria-current="page"' : ''}>Incidents</a>
        <a href="uptime" data-link ${tab === 'uptime' ? 'aria-current="page"' : ''}>Uptime</a>
      </nav>`
    : '';
  return `<header class="masthead">
      <a class="logo" href="./" data-link aria-label="Azure Status home">${LOGO}<span>Azure Status</span></a>
      <button type="button" class="btn-subscribe" data-subscribe>Subscribe<span class="long"> to updates</span></button>
    </header>${tabs}`;
}

export function footer({ back = 'history', meta } = {}) {
  const left =
    back === 'history'
      ? '<a href="history" data-link>← Incident History</a>'
      : '<a href="./" data-link>← Current Status</a>';
  const updated = meta?.updatedAt ? `Data refreshed ${esc(fmtStamp(meta.updatedAt))}. ` : '';
  // The static build adds this when it also publishes the simulated demo under /demo/.
  const demoUrl = document.querySelector('meta[name="azure-status-demo"]')?.content;
  const demo = demoUrl ? ` · <a href="${esc(demoUrl)}">Simulated-incident demo</a>` : '';
  return `<footer class="page-footer">
      <span>${left}</span>
      <span class="right">Unofficial · not affiliated with Microsoft · <a href="https://azure.status.microsoft/" target="_blank" rel="noopener noreferrer">Official Azure status</a>${demo}</span>
      <p class="about">${updated}Azure only posts widespread incidents here, so bars and uptime reflect those (live status snapshots plus post incident reviews), not an SLA measurement.
        A day's color shows its worst impact; uptime counts a major outage in full and a partial outage at 30%.</p>
    </footer>`;
}

const FEEDS = [
  {
    title: 'This page: RSS',
    text: 'Incident history as an RSS feed.',
    path: 'history.rss',
  },
  {
    title: 'This page: Atom',
    text: 'Incident history as an Atom feed.',
    path: 'history.atom',
  },
  {
    title: 'This page: JSON',
    text: 'Atlassian Statuspage-compatible summary, for tools that already read status.json.',
    path: 'api/v2/summary.json',
  },
  {
    title: 'Official Azure status feed',
    text: 'The RSS feed published by Microsoft for the Azure status page.',
    url: 'https://rssfeed.azure.status.microsoft/en-us/status/feed/',
  },
];

export function installSubscribe() {
  if (document.getElementById('subscribe-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'subscribe-dialog';
  dialog.className = 'subscribe';
  dialog.setAttribute('aria-labelledby', 'subscribe-title');
  dialog.innerHTML = `
    <div class="dlg-head"><h2 id="subscribe-title">Subscribe to updates</h2><button type="button" class="dlg-close" aria-label="Close" data-close>×</button></div>
    <div class="dlg-body">
      ${FEEDS.map((f, i) => {
        const url = f.url ?? new URL(f.path, document.baseURI).href;
        return `<div class="feed"><h3>${esc(f.title)}</h3><p>${esc(f.text)}</p>
          <div class="url"><input readonly value="${esc(url)}" aria-label="${esc(f.title)} URL" id="feed-${i}"><button type="button" class="copy" data-copy="feed-${i}">Copy</button></div></div>`;
      }).join('')}
      <div class="feed"><h3>Alerts for your own subscriptions</h3>
        <p>This page shows widespread incidents only. For issues affecting your resources, set up Azure Service Health alerts.</p>
        <a class="ext" href="https://learn.microsoft.com/azure/service-health/alerts-activity-log-service-notifications-portal" target="_blank" rel="noopener noreferrer">Create Service Health alerts →</a></div>
    </div>`;
  document.body.append(dialog);

  dialog.addEventListener('click', async (e) => {
    if (e.target === dialog || e.target.closest('[data-close]')) dialog.close();
    const copy = e.target.closest('[data-copy]');
    if (copy) {
      const input = dialog.querySelector(`#${copy.dataset.copy}`);
      try {
        await navigator.clipboard.writeText(input.value);
        copy.textContent = 'Copied';
      } catch {
        input.select();
        copy.textContent = 'Press ⌘/Ctrl+C';
      }
      setTimeout(() => (copy.textContent = 'Copy'), 1800);
    }
  });

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-subscribe]')) dialog.showModal();
  });
}
