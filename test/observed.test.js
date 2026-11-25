import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MINUTE } from '../src/lib/time.js';
import { ObservedTracker, clusterIntervals } from '../src/model/observed.js';

const T0 = Date.UTC(2026, 10, 25, 9, 0);
const m = (n) => T0 + n * MINUTE;
const cell = (code = 'w', product = 'aoai', region = 'sweden-central') => ({ product, region, code });

test('an issue that appears and clears becomes a closed interval', () => {
  const tracker = new ObservedTracker();
  tracker.observe([cell()], m(0));
  tracker.observe([cell()], m(5));
  assert.deepEqual(tracker.intervals(), [{ product: 'aoai', region: 'sweden-central', level: 'partial_outage', start: m(0), end: null }]);

  tracker.observe([], m(10));
  assert.deepEqual(tracker.intervals(), [{ product: 'aoai', region: 'sweden-central', level: 'partial_outage', start: m(0), end: m(10) }]);
});

test('Good and Not available cells are ignored', () => {
  const tracker = new ObservedTracker();
  tracker.observe([cell('g'), cell('n', 'b')], m(0));
  assert.deepEqual(tracker.intervals(), []);
});

test('a change of severity closes the old interval and opens a new one', () => {
  const tracker = new ObservedTracker();
  tracker.observe([cell('w')], m(0));
  tracker.observe([cell('c')], m(5));
  assert.deepEqual(
    tracker.intervals().map((i) => [i.level, i.start, i.end]),
    [
      ['partial_outage', m(0), m(5)],
      ['major_outage', m(5), null],
    ],
  );
});

test('after a long gap the stale interval is closed at its last sighting', () => {
  const tracker = new ObservedTracker();
  tracker.observe([cell()], m(0));
  tracker.observe([cell()], m(5));
  tracker.observe([cell()], m(200)); // app was off in between
  assert.deepEqual(
    tracker.intervals().map((i) => [i.start, i.end]),
    [
      [m(0), m(5)],
      [m(200), null],
    ],
  );
});

test('after a long gap an issue that is no longer flagged is assumed to have ended halfway', () => {
  const tracker = new ObservedTracker();
  tracker.observe([cell()], m(0));
  tracker.observe([], m(120)); // no observation for two hours, then it is gone
  assert.deepEqual(tracker.intervals().map((i) => [i.start, i.end]), [[m(0), m(60)]]);
});

test('a longer stale gap keeps sparse observations (scheduled builds) continuous', () => {
  const tracker = new ObservedTracker({}, { staleGap: 45 * MINUTE });
  tracker.observe([cell()], m(0));
  tracker.observe([cell()], m(40));
  tracker.observe([], m(50));
  assert.deepEqual(tracker.intervals().map((i) => [i.start, i.end]), [[m(0), m(50)]]);
});

test('state survives a JSON round trip', () => {
  const tracker = new ObservedTracker();
  tracker.observe([cell()], m(0));
  const restored = new ObservedTracker(JSON.parse(JSON.stringify(tracker)));
  restored.observe([], m(10));
  assert.equal(restored.intervals()[0].end, m(10));
});

test('clusterIntervals merges nearby issues into one event and keeps distant ones apart', () => {
  const intervals = [
    { product: 'a', region: 'r', level: 'partial_outage', start: m(0), end: m(20) },
    { product: 'b', region: 'r', level: 'partial_outage', start: m(10), end: m(40) },
    { product: 'c', region: 'r', level: 'partial_outage', start: m(60), end: m(90) }, // 20 min after the last -> same event
    { product: 'd', region: 'r', level: 'partial_outage', start: m(300), end: null },
  ];
  const events = clusterIntervals(intervals, m(310));
  assert.equal(events.length, 2);
  assert.equal(events[0].start, m(0));
  assert.equal(events[0].end, m(90));
  assert.equal(events[0].items.length, 3);
  assert.equal(events[1].end, null, 'an open interval keeps its event open');
});
