export async function getJson(url, { signal, cache } = {}) {
  const res = await fetch(url, { signal, cache, headers: { accept: 'application/json' } });
  if (res.status === 503) {
    const error = new Error('Azure status data is still loading');
    error.loading = true;
    throw error;
  }
  if (!res.ok) {
    const error = new Error(`Request failed (${res.status})`);
    error.status = res.status;
    throw error;
  }
  return res.json();
}

/**
 * Call `load` now and then every `intervalMs()` until disposed. Errors are passed to `onError`
 * and polling continues (the server may simply be warming up).
 */
export function poll(load, { intervalMs, onError }) {
  let timer;
  let stopped = false;
  const tick = async () => {
    let next = 60_000;
    try {
      await load();
      next = intervalMs();
    } catch (error) {
      next = error.loading ? 2_000 : 15_000;
      onError?.(error);
    }
    if (!stopped) timer = setTimeout(tick, next);
  };
  tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
