/**
 * Where the app is running, so the same code works from server.js and from a static host.
 *
 * - STATIC_MODE: the build wrote <meta name="azure-status-mode" content="static">; data comes from
 *   pre-built JSON files and the page computes bars/uptime itself (see data.js).
 * - BASE_PATH: the path the site is served under, taken from <base href> ("/" or "/azure-health-page/").
 */
export const STATIC_MODE = document.querySelector('meta[name="azure-status-mode"]')?.content === 'static';

export const BASE_PATH = (() => {
  const href = document.querySelector('base')?.getAttribute('href') ?? '/';
  const { pathname } = new URL(href, window.location.origin);
  return pathname.endsWith('/') ? pathname : `${pathname}/`;
})();

/** "/azure-health-page/incidents/X" -> "/incidents/X", whatever the base path is. */
export function routePath(pathname = window.location.pathname) {
  if (pathname === BASE_PATH.slice(0, -1)) return '/';
  return pathname.startsWith(BASE_PATH) ? `/${pathname.slice(BASE_PATH.length)}` : pathname;
}
