import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzePir } from '../src/azure/pir.js';
import { parseRss } from '../src/azure/rss.js';
import { buildCatalog } from '../src/model/catalog.js';
import { buildIncidents } from '../src/model/incidents.js';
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

test('official events on the status page without RSS items still show up', () => {
  const { incidents } = buildIncidents({
    catalog,
    pirs: [],
    pageEvents: [{ text: 'Investigating connectivity issues in West Europe. Next update in 30 minutes.', html: '<p>Investigating connectivity issues in West Europe.</p>' }],
    now: NOW,
  });
  assert.equal(incidents.length, 1);
  assert.equal(incidents[0].status, 'investigating');
});

test('RSS parser copes with an empty feed and the feed’s unusual date format', () => {
  assert.deepEqual(parseRss(emptyRss).items, []);
  const [first] = parseRss(sampleRss).items;
  assert.equal(first.publishedAt, Date.UTC(2026, 10, 25, 1, 30));
  assert.equal(first.status, 'investigating');
  assert.equal(parseRss(sampleRss).items[1].status, 'resolved');
});
