import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fetchText } from '../lib/fetch.js';
import { DAY, HOUR, isoDay } from '../lib/time.js';
import { STATUS_PAGE_URL, parseStatusPage } from '../azure/status-page.js';
import { RSS_URL, parseRss } from '../azure/rss.js';
import {
  HISTORY_PAGE_URL,
  fetchAllHistory,
  fetchTaggedIds,
  mapPool,
  parseHistoryFilters,
} from '../azure/history.js';
import { analyzePir } from '../azure/pir.js';
import { describeEventChanges, describeFeedChanges, describeHistoryChanges } from './audit.js';
import { buildCatalog, flaggedCells } from './catalog.js';
import { ObservedTracker } from './observed.js';
import { buildIncidents, sameEvent } from './incidents.js';

const STATE_VERSION = 1;
const RSS_KEEP = 120 * DAY;
const TAG_CONCURRENCY = 6;
const DERIVED_TTL = 15_000;

const emptyState = () => ({
  version: STATE_VERSION,
  snapshot: null,
  filters: null,
  history: { fetchedAt: null, items: [] },
  tags: { byId: {}, done: [] },
  rss: { fetchedAt: null, archive: {} },
  observed: { open: {}, closed: [] },
});

const hashOf = (text) => createHash('sha1').update(text).digest('hex').slice(0, 12);

/**
 * Owns all mutable state: the latest Azure snapshot, PIR history (+ product/region tags), the RSS
 * archive and the observed-outage tracker. Refreshes run in the background and persist to disk so
 * a restart serves immediately.
 */
export class Store {
  #saving = Promise.resolve();
  #writes = 0;

  constructor({
    dataDir = 'data',
    fetch = fetchText,
    now = () => Date.now(),
    log = () => {},
    intervals = {},
    observedStaleGap,
  } = {}) {
    this.dataDir = dataDir;
    this.fetch = fetch;
    this.now = now;
    this.log = log;
    this.intervals = { status: 5 * 60_000, rss: 60_000, history: 6 * HOUR, ...intervals };
    this.state = emptyState();
    this.trackerOptions = observedStaleGap ? { staleGap: observedStaleGap } : {};
    this.tracker = new ObservedTracker({}, this.trackerOptions);
    this.errors = {};
    this.inFlight = new Set();
    this.timers = [];
    this.tagging = false;
    this.version = 0;
    this.derived = null;
  }

  get statePath() {
    return path.join(this.dataDir, 'state.json');
  }

  async load() {
    try {
      const saved = JSON.parse(await readFile(this.statePath, 'utf8'));
      if (saved.version === STATE_VERSION) {
        this.state = { ...emptyState(), ...saved };
        this.tracker = new ObservedTracker(this.state.observed, this.trackerOptions);
        this.version += 1;
        this.log(`loaded state from ${this.statePath}`);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') this.log(`could not read saved state: ${error.message}`);
    }
  }

  /**
   * Persist the state. Status, history and tagging refreshes all save, and in a container the pid is always 1, so
   * overlapping writes shared one temp file and the second rename failed with ENOENT. Writes are queued instead.
   */
  save() {
    const write = this.#saving.then(() => this.#write());
    this.#saving = write.catch(() => {});
    return write;
  }

  async #write() {
    this.state.observed = this.tracker.toJSON();
    await mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.statePath}.${process.pid}.${(this.#writes += 1)}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(this.state));
      await rename(tmp, this.statePath);
    } catch (error) {
      await rm(tmp, { force: true });
      throw error;
    }
  }

  /** Run a refresh task once at a time, recording (not throwing) failures. */
  async #run(name, task) {
    if (this.inFlight.has(name)) return;
    this.inFlight.add(name);
    try {
      await task();
      if (this.errors[name]) this.log(`${name} refresh recovered (failing since ${new Date(this.errors[name].at).toISOString()})`);
      delete this.errors[name];
    } catch (error) {
      this.errors[name] = { at: this.now(), message: error.message };
      this.log(`${name} refresh failed: ${error.message}`);
    } finally {
      this.inFlight.delete(name);
      this.version += 1;
    }
  }

  /**
   * The RSS post for an event has neither its Tracking ID nor its severity; the status page does. Keep both on the
   * archived post while the event is listed, so they survive after it is gone (a PIR later carries the same id).
   */
  #linkEvents() {
    const events = this.state.snapshot?.data.events ?? [];
    for (const item of Object.values(this.state.rss.archive)) {
      if (item.gone) continue;
      const event = events.find((e) => sameEvent(e, item));
      if (!event) continue;
      if (event.trackingId) item.trackingId = event.trackingId;
      if (event.code) item.code = event.code;
    }
  }

  refreshStatus() {
    return this.#run('status', async () => {
      const data = parseStatusPage(await this.fetch(STATUS_PAGE_URL, { timeoutMs: 60_000 }));
      if (!data.categories.length) throw new Error('Azure status page layout changed: no products found');
      const now = this.now();
      const before = this.state.snapshot?.data.events ?? null;
      this.state.snapshot = { fetchedAt: now, data };
      for (const line of describeEventChanges(before, data.events)) this.log(line);
      this.#linkEvents();
      const catalog = buildCatalog({ snapshot: data, filters: this.state.filters });
      this.tracker.observe(flaggedCells(catalog), now);
      await this.save();
    });
  }

  refreshRss() {
    return this.#run('rss', async () => {
      const { items } = parseRss(await this.fetch(RSS_URL));
      const now = this.now();
      const { archive } = this.state.rss;
      const current = new Set(items.map((i) => i.id));
      const added = items.filter((item) => !archive[item.id] || archive[item.id].gone);
      const left = Object.values(archive).filter((item) => !item.gone && !current.has(item.id));
      for (const line of describeFeedChanges({ added, left, primed: this.state.rss.fetchedAt !== null })) this.log(line);
      for (const item of items) {
        const known = archive[item.id];
        archive[item.id] = { ...item, trackingId: known?.trackingId, code: known?.code, firstSeen: known?.firstSeen ?? now, lastSeen: now, gone: false };
      }
      for (const [id, item] of Object.entries(archive)) {
        if (!current.has(id)) item.gone = true;
        if (now - item.lastSeen > RSS_KEEP) delete archive[id];
      }
      this.#linkEvents();
      this.state.rss.fetchedAt = now;
    });
  }

  refreshHistory() {
    return this.#run('history', async () => {
      const filters = parseHistoryFilters(await this.fetch(HISTORY_PAGE_URL));
      if (filters.products.length) this.state.filters = { fetchedAt: this.now(), ...filters };

      const fetched = await fetchAllHistory({ fetch: this.fetch });
      if (!fetched.length) throw new Error('history returned no incidents');

      const previous = new Map(this.state.history.items.map((p) => [p.id, p]));
      this.state.history = {
        fetchedAt: this.now(),
        items: fetched.map((raw) => {
          const hash = hashOf(raw.bodyHtml + raw.title);
          const old = previous.get(raw.id);
          return old?.hash === hash ? old : { ...analyzePir(raw), hash };
        }),
      };
      for (const line of describeHistoryChanges(new Set(previous.keys()), this.state.history.items)) this.log(line);
      this.version += 1;
      await this.save();
    }).then(() => this.refreshTags());
  }

  /**
   * Tag incidents with the products and regions Azure files them under, by querying the history
   * API once per product/region filter. A fresh install first covers the last 90 days (fast, so
   * the bars fill in quickly) and then the full archive.
   */
  async refreshTags() {
    if (this.tagging || !this.state.filters) return;
    const { items } = this.state.history;
    const done = new Set(this.state.tags.done);
    const pending = items.filter((i) => !done.has(i.id));
    if (!pending.length) return;

    this.tagging = true;
    try {
      const windowStart = isoDay(this.now() - 89 * DAY);
      const earliest = pending.map((i) => i.date).sort()[0];
      let plan;
      if (done.size === 0) plan = [windowStart, 'all'];
      else if (earliest >= windowStart) plan = [earliest];
      else plan = ['all'];
      for (const since of plan) await this.#tagPass(since);
    } catch (error) {
      this.errors.tags = { at: this.now(), message: error.message };
      this.log(`tagging failed: ${error.message}`);
    } finally {
      this.tagging = false;
      this.version += 1;
    }
  }

  /** @param since 'all' or a YYYY-MM-DD date (must be within the API's 90-day window) */
  async #tagPass(since) {
    const { filters } = this.state;
    const all = since === 'all';
    const startDate = all ? 'all' : since.replaceAll('-', '');
    const allTotal = all ? this.state.history.items.length : undefined;
    const jobs = [
      ...filters.products.map((p) => ({ param: 'service', field: 'products', slug: p.slug })),
      ...filters.regions.map((r) => ({ param: 'region', field: 'regions', slug: r.slug })),
    ];
    const found = await mapPool(jobs, TAG_CONCURRENCY, async (job) => {
      try {
        return { job, ids: await fetchTaggedIds({ param: job.param, slug: job.slug, startDate, allTotal, fetch: this.fetch }) };
      } catch (error) {
        this.log(`tag query ${job.param}=${job.slug} failed: ${error.message}`);
        throw error;
      }
    });

    const { byId } = this.state.tags;
    for (const { job, ids } of found) {
      for (const id of ids) {
        const entry = (byId[id] ??= { products: [], regions: [] });
        if (!entry[job.field].includes(job.slug)) entry[job.field].push(job.slug);
      }
    }
    const covers = all ? () => true : (item) => item.date >= since;
    const done = new Set(this.state.tags.done);
    for (const item of this.state.history.items) if (covers(item)) done.add(item.id);
    this.state.tags.done = [...done];
    this.version += 1;
    await this.save();
    this.log(`tagged incidents (since ${startDate}): ${done.size}/${this.state.history.items.length}`);
  }

  start() {
    const every = (name, ms, fn) => {
      const timer = setInterval(fn, ms);
      timer.unref();
      this.timers.push(timer);
      this.log(`${name} refresh every ${Math.round(ms / 1000)}s`);
    };
    this.refreshStatus();
    this.refreshRss();
    const historyAge = this.now() - (this.state.history.fetchedAt ?? 0);
    if (historyAge > this.intervals.history || !this.state.filters) this.refreshHistory();
    else this.refreshTags();
    every('status', this.intervals.status, () => this.refreshStatus());
    every('rss', this.intervals.rss, () => this.refreshRss());
    every('history', this.intervals.history, () => this.refreshHistory());
  }

  stop() {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
  }

  get ready() {
    return Boolean(this.state.snapshot);
  }

  /** Catalog, incidents and outage intervals derived from current state (briefly cached). */
  derive() {
    const now = this.now();
    if (this.derived && this.derived.version === this.version && now - this.derived.at < DERIVED_TTL) return this.derived;
    const { snapshot, filters, history, tags, rss } = this.state;
    const catalog = buildCatalog({ snapshot: snapshot.data, filters });
    const { incidents, intervals } = buildIncidents({
      catalog,
      pirs: history.items,
      tags: tags.byId,
      observedIntervals: this.tracker.intervals(),
      rssItems: Object.values(rss.archive),
      pageEvents: snapshot.data.events,
      now,
    });
    this.derived = { version: this.version, at: now, now, catalog, incidents, intervals };
    return this.derived;
  }

  meta() {
    const { snapshot, history, tags } = this.state;
    const now = this.now();
    return {
      updatedAt: snapshot?.fetchedAt ?? null,
      stale: snapshot ? now - snapshot.fetchedAt > 3 * this.intervals.status : true,
      historyUpdatedAt: history.fetchedAt,
      warmingUp: this.tagging || (history.items.length > 0 && tags.done.length === 0),
      errors: this.errors,
    };
  }
}
