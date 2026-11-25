import { Store } from './src/model/store.js';
import { startServer } from './src/server/app.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const demo = /^(1|true|yes)$/i.test(process.env.DEMO ?? '');
const log = (message) => console.log(`[${new Date().toISOString()}] ${message}`);

let store;
if (demo) {
  const { DemoStore } = await import('./src/model/demo.js');
  store = new DemoStore();
  log('DEMO mode: serving simulated incidents, no Azure requests are made');
} else {
  store = new Store({
    dataDir: process.env.DATA_DIR ?? 'data',
    log,
    intervals: {
      ...(process.env.STATUS_REFRESH_MS && { status: Number(process.env.STATUS_REFRESH_MS) }),
      ...(process.env.RSS_REFRESH_MS && { rss: Number(process.env.RSS_REFRESH_MS) }),
      ...(process.env.HISTORY_REFRESH_MS && { history: Number(process.env.HISTORY_REFRESH_MS) }),
    },
  });
  await store.load();
  store.start();
}

const server = await startServer({ store, port, host, publicUrl: process.env.PUBLIC_URL });
log(`Azure status page listening on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    log(`${signal} received, shutting down`);
    store.stop?.();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
