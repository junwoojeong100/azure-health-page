import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeEventChanges, describeFeedChanges, describeHistoryChanges } from '../src/model/audit.js';

const event = (overrides = {}) => ({
  trackingId: 'YG6T-SK8',
  code: 'w',
  title: 'Azure Storage issues',
  text: 'We are investigating.',
  updatedAt: Date.UTC(2026, 11, 14, 0, 7),
  ...overrides,
});

test('an event is logged as it starts, is updated, escalates and clears', () => {
  const opened = event();
  assert.deepEqual(describeEventChanges([], [opened]), ['event started: YG6T-SK8 [warning] "Azure Storage issues"']);
  assert.deepEqual(describeEventChanges([opened], [opened]), [], 'nothing changed, nothing logged');
  assert.deepEqual(describeEventChanges([opened], [event({ code: 'c', updatedAt: Date.UTC(2026, 11, 14, 1, 30) })]), [
    'event severity changed: YG6T-SK8 [critical] "Azure Storage issues" (was warning)',
    'event updated: YG6T-SK8 [critical] "Azure Storage issues" (last update 2026-12-14T01:30:00.000Z)',
  ]);
  assert.deepEqual(describeEventChanges([opened], []), ['event cleared: YG6T-SK8 [warning] "Azure Storage issues"']);
});

test('events that are already open on a fresh start are reported as active, not as new', () => {
  assert.deepEqual(describeEventChanges(null, [event()]), ['event active: YG6T-SK8 [warning] "Azure Storage issues"']);
  assert.deepEqual(describeEventChanges(null, []), []);
});

test('an event without a Tracking ID is followed by its title, and a title cannot break out of its log line', () => {
  const lines = describeEventChanges([], [event({ trackingId: '', title: 'Evil "quoted"\nevent started: FAKE' })]);
  assert.deepEqual(lines, ['event started: no-tracking-id [warning] "Evil \\"quoted\\"\\nevent started: FAKE"']);

  const untracked = event({ trackingId: '', title: 'Same title' });
  assert.deepEqual(describeEventChanges([untracked], [{ ...untracked }]), [], 'the same title is the same event');
});

test('posts entering and leaving the RSS feed are logged, and a fresh install only counts what it finds', () => {
  const post = { title: 'Azure Front Door - Investigating', status: 'investigating' };
  assert.deepEqual(describeFeedChanges({ added: [post], left: [], primed: false }), ['rss feed: 1 active post(s) at startup']);
  assert.deepEqual(describeFeedChanges({ added: [], left: [], primed: false }), []);
  assert.deepEqual(describeFeedChanges({ added: [post], left: [{ title: 'Older post' }], primed: true }), [
    'rss post added: "Azure Front Door - Investigating" (investigating)',
    'rss post left the feed: "Older post"',
  ]);
});

test('new post-incident reviews are listed up to a cap, and a fresh install only reports a count', () => {
  const reviews = Array.from({ length: 13 }, (_, i) => ({ id: `P${i}`, title: `Review ${i}` }));
  assert.deepEqual(describeHistoryChanges(new Set(), reviews), ['history loaded: 13 post-incident reviews']);
  assert.deepEqual(describeHistoryChanges(new Set(reviews.map((r) => r.id)), reviews), []);

  const lines = describeHistoryChanges(new Set(['P0']), reviews);
  assert.equal(lines.length, 11);
  assert.equal(lines[0], 'post-incident review published: P1 "Review 1"');
  assert.equal(lines[10], '... and 2 more post-incident reviews');
});
