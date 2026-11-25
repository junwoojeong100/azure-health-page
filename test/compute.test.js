import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCatalog } from '../src/model/catalog.js';
import { computeComponents, computeSeries, computeYearUptime, matchesRegion } from '../src/model/compute.js';
import { DAY, HOUR } from '../src/lib/time.js';

const NOW = Date.UTC(2026, 10, 25, 12, 0);
const at = (day, hour, minute = 0) => Date.UTC(2026, 10, day, hour, minute);
const window = { windowStart: Date.UTC(2026, 10, 1), windowEnd: Date.UTC(2026, 10, 26), now: NOW };
const iv = (level, start, end, extra = {}) => ({ incidentId: 'i', product: 'p', regions: null, level, start, end, ...extra });

test('splits an interval that crosses midnight into per-day minutes', () => {
  const { days } = computeSeries([iv('major_outage', at(20, 22), at(21, 2))], window);
  assert.equal(days['2026-11-20'].m, 120);
  assert.equal(days['2026-11-21'].m, 120);
});

test('overlapping outages are counted once, at the worst severity', () => {
  const { days } = computeSeries(
    [iv('partial_outage', at(10, 10), at(10, 14)), iv('major_outage', at(10, 12), at(10, 13)), iv('partial_outage', at(10, 13), at(10, 15))],
    window,
  );
  assert.equal(days['2026-11-10'].m, 60);
  assert.equal(days['2026-11-10'].p, 240);
});

test('an open interval runs until now', () => {
  const { days } = computeSeries([iv('partial_outage', at(25, 9), null)], window);
  assert.equal(days['2026-11-25'].p, 180);
});

test('uptime counts a major outage in full and a partial outage at 30%', () => {
  const start = Date.UTC(2026, 10, 1);
  const tenDays = { windowStart: start, windowEnd: start + 10 * DAY, now: start + 10 * DAY };
  // 2.4h of 240h
  assert.equal(computeSeries([iv('major_outage', start, start + 2.4 * HOUR)], tenDays).uptime, 99);
  assert.equal(computeSeries([iv('partial_outage', start, start + 8 * HOUR)], tenDays).uptime, 99);
  assert.equal(computeSeries([iv('degraded_performance', start, start + 8 * HOUR)], tenDays).uptime, 100);
  assert.equal(computeSeries([], tenDays).uptime, 100);
});

test('tiny outages never round up to 100% uptime', () => {
  const { uptime } = computeSeries([iv('major_outage', at(10, 10), at(10, 10, 1))], window);
  assert.ok(uptime < 100);
});

test('a zero-length observation still registers as one minute', () => {
  const { days } = computeSeries([iv('partial_outage', at(10, 10), at(10, 10))], window);
  assert.equal(days['2026-11-10'].p, 1);
});

test('matchesRegion lets global and unscoped outages through everywhere', () => {
  assert.equal(matchesRegion({ regions: ['east-us'] }, 'east-us'), true);
  assert.equal(matchesRegion({ regions: ['east-us'] }, 'west-europe'), false);
  assert.equal(matchesRegion({ regions: ['global'] }, 'west-europe'), true);
  assert.equal(matchesRegion({ regions: null }, 'west-europe'), true);
  assert.equal(matchesRegion({ regions: ['east-us'] }, 'all'), true);
});

const snapshot = {
  zones: [
    { id: 'americas', name: 'Americas', regions: [{ key: 'east-us', name: 'East US' }] },
    { id: 'europe', name: 'Europe', regions: [{ key: 'west-europe', name: 'West Europe' }] },
  ],
  categories: [
    {
      name: 'Compute',
      products: [
        { name: 'Alpha', cells: { 'non-regional': 'n', 'east-us': 'g', 'west-europe': 'g' } },
        { name: 'Beta', cells: { 'non-regional': 'n', 'east-us': 'n', 'west-europe': 'w' } },
      ],
    },
    { name: 'Identity', products: [{ name: 'Gamma', cells: { 'non-regional': 'g', 'east-us': 'n', 'west-europe': 'n' } }] },
  ],
  events: [],
};
const catalog = buildCatalog({ snapshot, filters: null });
const compute = (intervals, region = 'all') => computeComponents({ catalog, intervals, now: NOW, region });

test('computeComponents reports current status and 90 days of window', () => {
  const result = compute([]);
  assert.equal(result.window.days, 90);
  assert.equal(result.window.to, '2026-11-25');
  assert.equal(result.window.from, '2026-08-28');
  assert.equal(result.overall, 'partial_outage');
  const compute_ = result.groups.find((g) => g.id === 'compute');
  assert.equal(compute_.status, 'partial_outage');
  assert.equal(compute_.components.find((c) => c.name === 'Beta').status, 'partial_outage');
  assert.equal(compute_.components.find((c) => c.name === 'Alpha').status, 'operational');
});

test('region filter hides products that are not offered and ignores other regions’ incidents', () => {
  const intervals = [iv('major_outage', at(20, 10), at(20, 11), { product: 'alpha', regions: ['east-us'] })];

  const eastUs = compute(intervals, 'east-us');
  const names = eastUs.groups.flatMap((g) => g.components.map((c) => c.name));
  assert.deepEqual(names, ['Alpha', 'Gamma'], 'Beta is not offered in East US; Gamma is non-regional');
  assert.equal(eastUs.groups[0].components[0].days['2026-11-20'].m, 60);

  const europe = compute(intervals, 'west-europe');
  assert.equal(Object.keys(europe.groups[0].components.find((c) => c.name === 'Alpha').days).length, 0);
});

test('group days count how many products were affected', () => {
  const intervals = [
    iv('major_outage', at(20, 10), at(20, 11), { product: 'alpha', incidentId: 'a' }),
    iv('partial_outage', at(20, 10), at(20, 12), { product: 'beta', incidentId: 'b' }),
  ];
  const day = compute(intervals).groups[0].days['2026-11-20'];
  assert.equal(day.cm, 1);
  assert.equal(day.cp, 1);
  assert.equal(day.m, 60);
  assert.equal(day.p, 60, 'only the 10:00-11:00 overlap is major; the rest is partial');
  assert.deepEqual(day.ids.sort(), ['a', 'b']);
});

test('computeYearUptime gives one value per month and null for future months', () => {
  const intervals = [iv('major_outage', at(10, 0), at(10, 12), { product: 'alpha' })];
  const { groups } = computeYearUptime({ catalog, intervals, now: NOW, year: 2026 });
  const alpha = groups[0].components.find((c) => c.name === 'Alpha');
  assert.equal(alpha.values.length, 12);
  assert.equal(alpha.values[0], 100);
  assert.ok(alpha.values[10] < 100, 'November has the outage');
  assert.equal(alpha.values[11], null, 'December has not happened yet');
});
