import { sleep } from './text.js';

const USER_AGENT = 'azure-health-page/1.0 (unofficial status page mirror)';

/**
 * GET a URL as text with a timeout and a small retry budget for transient failures.
 */
export async function fetchText(url, { timeoutMs = 30_000, retries = 2, headers = {} } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': USER_AGENT, accept: '*/*', ...headers },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'follow',
      });
      if (res.ok) return await res.text();
      const error = new Error(`HTTP ${res.status} for ${url}`);
      error.fatal = res.status < 500 && res.status !== 429;
      throw error;
    } catch (error) {
      lastError = error;
      if (error.fatal || attempt === retries) break;
      await sleep(400 * 2 ** attempt);
    }
  }
  throw lastError;
}
