import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzePir } from '../src/azure/pir.js';
import { parseRss, inferStatus } from '../src/azure/rss.js';
import { buildCatalog } from '../src/model/catalog.js';
import { buildIncidents } from '../src/model/incidents.js';
import { incidentDetail } from '../src/model/summary.js';
import { MINUTE } from '../src/lib/time.js';
import { emptyRss, sampleRss } from './helpers.js';

const NOW = Date.UTC(2026, 10, 25, 12, 0);

const snapshot = {
  zones: [
    { id: 'europe', name: 'Europe', regions: [{ key: 'sweden-central', name: 'Sweden Central' }, { key: 'west-europe', name: 'West Europe' }] },
  ],
  categories: [
    {
      name: 'AI + Machine Learning',
      products: [
        { name: 'Azure OpenAI Service', cells: { 'sweden-central': 'g', 'west-europe': 'g' } },
        { name: 'Azure AI Search', cells: { 'sweden-central': 'g', 'west-europe': 'g' } },
      ],
    },
  ],
  events: [],
};
const filters = {
  products: [
    { slug: 'azure-openai-service', name: 'Azure OpenAI Service' },
    { slug: 'search', name: 'Azure AI Search' },
  ],
  regions: [
    { slug: 'sweden-central', name: 'Sweden Central' },
    { slug: 'europe-west', name: 'West Europe' },
    { slug: 'global', name: 'Global' },
  ],
};
const catalog = buildCatalog({ snapshot, filters });

const pir = analyzePir({
  id: 'PIR-1',
  date: '2026-11-20',
  title: 'Post Incident Review (PIR) – Azure OpenAI Service – Errors in Sweden Central',
  bodyHtml:
    '<p><strong>What happened?</strong></p><p>Between 10:00 UTC and 12:00 UTC on 20 November 2026, customers saw intermittent request failures.</p>',
});

test('a PIR becomes a resolved incident with products and regions from its tags', () => {
  const { incidents, intervals } = buildIncidents({
    catalog,
    pirs: [pir],
    tags: { 'PIR-1': { products: ['azure-openai-service'], regions: ['sweden-central'] } },
    now: NOW,
  });
  assert.equal(incidents.length, 1);
  const [incident] = incidents;
  assert.equal(incident.id, 'PIR-1');
  assert.equal(incident.status, 'resolved');
  assert.equal(incident.impact, 'partial_outage', 'single region -> partial');
  assert.deepEqual(incident.products, ['azure-openai-service']);
  assert.deepEqual(incident.regions, ['sweden-central']);
  assert.deepEqual(
    intervals.map((i) => [i.product, i.regions, i.level, i.end - i.start]),
    [['azure-openai-service', ['sweden-central'], 'partial_outage', 120 * MINUTE]],
  );
});

test('multi-region and global PIRs are classified by breadth and wording', () => {
  const wide = { 'PIR-1': { products: ['azure-openai-service'], regions: ['sweden-central', 'europe-west', 'global'] } };
  assert.equal(buildIncidents({ catalog, pirs: [pir], tags: wide, now: NOW }).incidents[0].impact, 'partial_outage', 'two regions + global, no outage wording');
  const outagePir = analyzePir({
    id: 'PIR-2',
    date: '2026-11-20',
    title: 'Post Incident Review (PIR) – Microsoft Entra ID – Sign-in outage',
    bodyHtml: '<p><strong>What happened?</strong></p><p>Between 10:00 UTC and 12:00 UTC on 20 November 2026, users were unable to sign in.</p>',
  });
  const global = { 'PIR-2': { products: ['azure-openai-service'], regions: ['global'] } };
  assert.equal(buildIncidents({ catalog, pirs: [outagePir], tags: global, now: NOW }).incidents[0].impact, 'major_outage');
});

test('before tags exist, products and regions are guessed from the PIR text', () => {
  const { incidents } = buildIncidents({ catalog, pirs: [pir], tags: {}, now: NOW });
  assert.deepEqual(incidents[0].products, ['azure-openai-service']);
  assert.deepEqual(incidents[0].regions, ['sweden-central']);
});

test('an observed outage becomes an incident, active while still open', () => {
  const start = NOW - 90 * MINUTE;
  const { incidents, intervals } = buildIncidents({
    catalog,
    pirs: [],
    observedIntervals: [{ product: 'azure-openai-service', region: 'sweden-central', level: 'partial_outage', start, end: null }],
    now: NOW,
  });
  assert.equal(incidents.length, 1);
  assert.equal(incidents[0].source, 'observed');
  assert.equal(incidents[0].status, 'investigating');
  assert.match(incidents[0].title, /Warning status for Azure OpenAI Service in Sweden Central/);
  assert.equal(intervals[0].end, null);
});

test('an observed outage is folded into a PIR that covers it, but its bar impact is kept', () => {
  const { incidents, intervals } = buildIncidents({
    catalog,
    pirs: [pir],
    tags: { 'PIR-1': { products: ['azure-openai-service'], regions: ['sweden-central'] } },
    observedIntervals: [
      {
        product: 'azure-openai-service',
        region: 'sweden-central',
        level: 'partial_outage',
        start: Date.UTC(2026, 10, 20, 10, 5),
        end: Date.UTC(2026, 10, 20, 11, 30),
      },
    ],
    now: NOW,
  });
  assert.deepEqual(incidents.map((i) => i.id), ['PIR-1'], 'no duplicate observed incident');
  const observed = intervals.find((i) => i.start === Date.UTC(2026, 10, 20, 10, 5));
  assert.equal(observed.incidentId, 'PIR-1', 'tooltip links resolve to the PIR');
});

test('RSS items become official incidents; unresolved ones are active', () => {
  const rssItems = parseRss(sampleRss).items.map((i) => ({ ...i, firstSeen: NOW, lastSeen: NOW, gone: false }));
  const { incidents } = buildIncidents({ catalog, pirs: [], rssItems, now: NOW });
  const active = incidents.filter((i) => i.status !== 'resolved');
  assert.equal(active.length, 1);
  assert.equal(active[0].source, 'azure');
  assert.equal(active[0].title, 'Azure Front Door - Investigating');
  assert.ok(!active[0].updates[0].body.includes('script'), 'description html is sanitised');
});

test('official events on the status page without RSS items still show up, titled and timed by the event', () => {
  const updatedAt = Date.UTC(2026, 10, 25, 11, 40);
  const { incidents } = buildIncidents({
    catalog,
    pirs: [],
    pageEvents: [
      {
        trackingId: 'ABCD-123',
        code: 'c',
        title: 'Investigating connectivity issues in West Europe',
        text: 'What happened\nCustomers in West Europe cannot connect to some services.',
        html: '<p><strong>What happened</strong></p><p>Customers in West Europe cannot connect to some services.</p>',
        updatedAt,
      },
    ],
    now: NOW,
  });
  assert.equal(incidents.length, 1);
  const [incident] = incidents;
  assert.equal(incident.title, 'Investigating connectivity issues in West Europe');
  assert.equal(incident.status, 'investigating');
  assert.equal(incident.impact, 'major_outage', 'taken from the Critical icon');
  assert.equal(incident.startedAt, updatedAt, 'stable between polls, not "now"');
  assert.equal(incident.summary, 'Customers in West Europe cannot connect to some services.', 'skips the "What happened" heading');
  assert.equal(incident.updates[0].at, updatedAt);
});

test('an event on the status page and in the RSS feed is one incident, with the page severity and update time', () => {
  const rssItems = parseRss(sampleRss).items.map((i) => ({ ...i, firstSeen: NOW, lastSeen: NOW, gone: false }));
  const updatedAt = Date.UTC(2026, 10, 25, 11, 55);
  const { incidents } = buildIncidents({
    catalog,
    pirs: [],
    rssItems,
    pageEvents: [{ trackingId: 'ABCD-123', code: 'c', title: 'Azure Front Door - Investigating', text: 'x', html: '<p>x</p>', updatedAt }],
    now: NOW,
  });
  const active = incidents.filter((i) => i.status !== 'resolved');
  assert.equal(active.length, 1, 'no second, page-only copy');
  assert.equal(active[0].id, rssItems[0].id);
  assert.equal(active[0].impact, 'major_outage');
  assert.equal(active[0].startedAt, rssItems[0].publishedAt, 'the RSS publish time stays the start');
  assert.equal(active[0].updates[0].at, updatedAt);
});

test('the same event is matched by its opening text when the titles differ', () => {
  const opening = 'Starting at approximately 17:30 UTC on 13 December 2026 we identified an issue affecting Azure Storage.';
  const rssItems = [
    { id: 'az-1', guid: 'g', title: 'Storage incident', text: `What happened\n${opening} More.`, html: '', status: 'investigating', publishedAt: NOW, firstSeen: NOW, lastSeen: NOW, gone: false },
  ];
  const { incidents } = buildIncidents({
    catalog,
    pirs: [],
    rssItems,
    pageEvents: [{ title: 'Azure Storage experiencing issues', text: `What happened ${opening}`, html: '', code: 'w', updatedAt: null }],
    now: NOW,
  });
  assert.deepEqual(incidents.map((i) => i.id), ['az-1']);
});

// An official post for an event that has since left the status page, as the store archives it.
const officialPost = (extra = {}) => ({
  id: 'az-post',
  guid: 'azure-openai-incident',
  title: 'Azure OpenAI Service experiencing issues in Sweden Central',
  text: 'We are investigating.',
  html: '<p>We are investigating.</p>',
  status: 'investigating',
  publishedAt: Date.UTC(2026, 10, 20, 9, 30),
  firstSeen: Date.UTC(2026, 10, 20, 9, 35),
  lastSeen: Date.UTC(2026, 10, 20, 13, 0),
  gone: true,
  ...extra,
});

test('a resolved official post is listed once, as the PIR that carries its Tracking ID', () => {
  const tags = { 'PIR-1': { products: ['azure-openai-service'], regions: ['sweden-central'] } };
  const { incidents } = buildIncidents({ catalog, pirs: [pir], tags, rssItems: [officialPost({ trackingId: 'PIR-1' })], now: NOW });
  assert.deepEqual(incidents.map((i) => [i.id, i.source]), [['PIR-1', 'pir']]);

  // Posts with another (or no) Tracking ID are different incidents and stay.
  const others = buildIncidents({ catalog, pirs: [pir], tags, rssItems: [officialPost({ trackingId: 'OTHER-2' }), officialPost({ id: 'az-post-2' })], now: NOW });
  assert.deepEqual(others.incidents.map((i) => i.id).sort(), ['PIR-1', 'az-post', 'az-post-2']);
});

test('an official post that is still active stays listed even when a PIR with its Tracking ID exists', () => {
  const { incidents } = buildIncidents({
    catalog,
    pirs: [pir],
    rssItems: [officialPost({ trackingId: 'PIR-1', gone: false, lastSeen: NOW })],
    now: NOW,
  });
  assert.deepEqual(incidents.map((i) => i.id).sort(), ['PIR-1', 'az-post']);
});

test('an observed outage covered by a superseded official post points at the PIR instead', () => {
  const { incidents, intervals } = buildIncidents({
    catalog,
    pirs: [pir],
    tags: { 'PIR-1': { products: ['azure-openai-service'], regions: ['sweden-central'] } },
    rssItems: [officialPost({ trackingId: 'PIR-1' })],
    // Azure AI Search is not among the PIR's products, so only the official post covered this observation.
    observedIntervals: [
      { product: 'azure-ai-search', region: 'west-europe', level: 'partial_outage', start: Date.UTC(2026, 10, 20, 10, 10), end: Date.UTC(2026, 10, 20, 11, 0) },
    ],
    now: NOW,
  });
  assert.deepEqual(incidents.map((i) => i.id), ['PIR-1'], 'no separate observed incident appears');
  assert.equal(intervals.find((i) => i.product === 'azure-ai-search').incidentId, 'PIR-1', 'the bar tooltip links to the PIR');
});

test('a resolved official post keeps the severity the status page gave it', () => {
  const [critical] = buildIncidents({ catalog, pirs: [], rssItems: [officialPost({ code: 'c' })], now: NOW }).incidents;
  assert.equal(critical.status, 'resolved');
  assert.equal(critical.impact, 'major_outage');
  const [unknown] = buildIncidents({ catalog, pirs: [], rssItems: [officialPost()], now: NOW }).incidents;
  assert.equal(unknown.impact, 'partial_outage', 'without a recorded severity: the default');
});

test('an official post names the products and regions listed in its RSS categories', () => {
  const categories = ['Azure OpenAI Service', 'AI Search', 'Sweden Central', 'West Europe', 'Public Non-Regional', 'Something Else'];
  const [incident] = buildIncidents({ catalog, pirs: [], rssItems: [officialPost({ categories })], now: NOW }).incidents;
  assert.deepEqual(incident.products, ['azure-openai-service', 'azure-ai-search'], '"AI Search" is the feed’s name for "Azure AI Search"');
  assert.deepEqual(incident.regions, ['sweden-central', 'west-europe', 'global']);

  const detail = incidentDetail(incident, catalog);
  assert.deepEqual(detail.products.map((p) => p.name), ['Azure OpenAI Service', 'Azure AI Search']);
  assert.deepEqual(detail.regions.map((r) => r.name), ['Sweden Central', 'West Europe', 'Global (non-regional)']);
});

test('incident detail carries the Tracking ID of a PIR and of an official post', () => {
  const [official] = buildIncidents({ catalog, pirs: [], rssItems: [officialPost({ trackingId: 'YG6T-SK8' })], now: NOW }).incidents;
  assert.equal(incidentDetail(official, catalog).trackingId, 'YG6T-SK8');
  const [fromPir] = buildIncidents({ catalog, pirs: [pir], now: NOW }).incidents;
  assert.equal(incidentDetail(fromPir, catalog).trackingId, 'PIR-1');
  const [unknown] = buildIncidents({ catalog, pirs: [], rssItems: [officialPost()], now: NOW }).incidents;
  assert.equal(incidentDetail(unknown, catalog).trackingId, null);
});

test('RSS parser copes with an empty feed and the feed’s unusual date format', () => {
  assert.deepEqual(parseRss(emptyRss).items, []);
  const [first] = parseRss(sampleRss).items;
  assert.equal(first.publishedAt, Date.UTC(2026, 10, 25, 1, 30));
  assert.equal(first.status, 'investigating');
  assert.equal(parseRss(sampleRss).items[1].status, 'resolved');
});

test('a long update about an ongoing incident is not "resolved" just because it mentions recovered servers', () => {
  const ongoing = [
    'What happened',
    'We identified an issue affecting Azure Storage across multiple regions.',
    'Mitigation and recovery',
    'We validated a recovery procedure and confirmed that recovered servers remain healthy. The issue is not yet resolved; we will keep monitoring.',
  ].join('\n');
  assert.equal(inferStatus(ongoing, 'Azure Storage experiencing issues across multiple regions'), 'monitoring');

  assert.equal(inferStatus('The issue has been resolved.', 'Azure Storage'), 'resolved');
  assert.equal(inferStatus('Details follow.', 'Azure Storage - Resolved'), 'resolved');
  assert.equal(inferStatus('This incident is now mitigated.\nMore detail.', 'Azure Storage'), 'resolved');
  assert.equal(inferStatus('We will update you once the issue is fully resolved.', 'Azure Storage'), 'investigating');
});
