import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzePir, classifyImpact, cleanTitle, extractWindow, parsePirBody } from '../src/azure/pir.js';

const iso = (ms) => new Date(ms).toISOString().slice(0, 16);

test('cleanTitle strips PIR/RCA prefixes and the tracking id', () => {
  assert.equal(
    cleanTitle('Post Incident Review (PIR) – Network Connectivity – Gateway service degradation in multiple regions'),
    'Network Connectivity – Gateway service degradation in multiple regions',
  );
  assert.equal(cleanTitle('Post Incident Review (PIR)  - Azure Software Load Balancer - Multiple Regions'), 'Azure Software Load Balancer - Multiple Regions');
  assert.equal(cleanTitle('RCA - Azure Resource Manager - Service Management Operation Failures'), 'Azure Resource Manager - Service Management Operation Failures');
  assert.equal(cleanTitle('Preliminary Post Incident Review (PIR) – Foo (Tracking ID ABCD-123)'), 'Foo');
  assert.equal(cleanTitle('Virtual Machines - West US - Resolved'), 'Virtual Machines - West US - Resolved');
});

// Opening sentences copied from real PIRs, with the window they should resolve to.
const WINDOWS = [
  ['Between 20:30 UTC on 30 September 2026 and 02:15 UTC on 1 October 2026, customers using several Azure networking services experienced failures.', '2026-09-30', '2026-09-30T20:30', '2026-10-01T02:15'],
  ['Between 10:03 UTC and 15:58 UTC on 29 September 2026, a platform issue resulted in impact.', '2026-09-29', '2026-09-29T10:03', '2026-09-29T15:58'],
  ['Between 14:44 and 19:41 UTC on 23 July 2026, a subset of customers experienced connectivity failures.', '2026-07-23', '2026-07-23T14:44', '2026-07-23T19:41'],
  ['Between 04:24 UTC on 29 May and 02:30 UTC on 30 May 2026, customers may have experienced failures.', '2026-05-29', '2026-05-29T04:24', '2026-05-30T02:30'],
  ['Between approximately 16:53 UTC on 5 November 2025 and 02:25 UTC on 6 November 2025, a subset of customers.', '2025-11-05', '2025-11-05T16:53', '2025-11-06T02:25'],
  ['Between 09:13 and 10:22 UTC on March 16, 2022, end-users of customers may have experienced errors.', '2022-03-16', '2022-03-16T09:13', '2022-03-16T10:22'],
  ['Summary of Impact: Between 07:31 UTC and 15:31 UTC on 16 Feb 2022, a subset of customers.', '2022-02-16', '2022-02-16T07:31', '2022-02-16T15:31'],
  // Eastern time (Azure Government) and China Standard Time are converted to UTC.
  ['Between 11:04 and 14:13 EST on 08 December 2025, customers using any of the Azure Government regions.', '2025-12-08', '2025-12-08T16:04', '2025-12-08T19:13'],
  ['Between 16:50 CST on 08 December 2025 and 02:00 CST on 09 December 2025 (China Standard Time) customers using Azure in China.', '2025-12-08', '2025-12-08T08:50', '2025-12-08T18:00'],
  // Two separate windows: use the earliest start and the latest end.
  ['Between 13:37 and 16:52 UTC on 18 March, and again between 23:20 UTC on 18 March and 00:30 UTC on 19 March, 2025, a combination of failures.', '2025-03-18', '2025-03-18T13:37', '2025-03-19T00:30'],
  // The window can come at the end of the sentence instead of the start.
  ['A platform issue caused some customers to experience failures when requesting managed identity tokens in the Australia East region, between 00:55 UTC and 06:28 UTC on 12 July 2024.', '2024-07-12', '2024-07-12T00:55', '2024-07-12T06:28'],
];

for (const [text, date, start, end] of WINDOWS) {
  test(`extractWindow: ${text.slice(0, 60)}…`, () => {
    const w = extractWindow(text, { date });
    assert.equal(iso(w.start), start);
    assert.equal(iso(w.end), end);
    assert.equal(w.approximate, false);
  });
}

test('extractWindow anchors a window without years to the incident date, also across New Year', () => {
  const cases = [
    ['Between 22:00 UTC on 31 December and 02:00 UTC on 1 January, customers saw errors.', '2025-12-31', '2025-12-31T22:00', '2026-01-01T02:00'],
    ['Between 22:00 UTC on 31 December 2025 and 02:00 UTC on 1 January, customers saw errors.', '2025-12-31', '2025-12-31T22:00', '2026-01-01T02:00'],
    ['Between 22:00 UTC on 31 December and 02:00 UTC on 1 January 2026, customers saw errors.', '2025-12-31', '2025-12-31T22:00', '2026-01-01T02:00'],
    ['Between 22:00 UTC on 30 September and 02:00 UTC on 1 October, customers saw errors.', '2026-09-30', '2026-09-30T22:00', '2026-10-01T02:00'],
  ];
  for (const [text, date, start, end] of cases) {
    const w = extractWindow(text, { date });
    assert.deepEqual([iso(w.start), iso(w.end), w.approximate], [start, end, false], text);
  }
});

test('extractWindow does not take a time near an unrelated "between" for the impact window', () => {
  const w = extractWindow('There was a communication problem between two services, which began at 10:00 UTC.', { date: '2024-07-12' });
  assert.equal(iso(w.start), '2024-07-12T00:00');
  assert.equal(w.approximate, true);
});

test('extractWindow handles a window that crosses midnight without dates', () => {
  const w = extractWindow('Between 22:00 UTC and 02:00 UTC on 5 June 2025, customers saw errors.', { date: '2025-06-05' });
  assert.equal(iso(w.start), '2025-06-05T22:00');
  assert.equal(iso(w.end), '2025-06-06T02:00');
});

test('extractWindow falls back to an approximate window when only a start is known', () => {
  const w = extractWindow('Starting at approximately 10:30 UTC on 30 August 2023, customers may have experienced issues.', { date: '2023-08-30' });
  assert.equal(iso(w.start), '2023-08-30T10:30');
  assert.equal(w.approximate, true);
  assert.ok(w.end > w.start);
});

test('extractWindow falls back to the incident date when no times are present', () => {
  const w = extractWindow('A platform issue caused some customers to experience failures.', { date: '2024-07-12' });
  assert.equal(iso(w.start), '2024-07-12T00:00');
  assert.equal(w.approximate, true);
});

test('parsePirBody splits modern PIRs into titled sections', () => {
  const html = `<p><em>Watch our video: <a href="https://aka.ms/air/X">link</a></em></p>
    <p><strong>What happened?&nbsp;</strong></p><p>First paragraph.</p><ul><li>One</li></ul>
    <p><strong>What went wrong and why?</strong></p><p>Because.</p>`;
  const { intro, sections } = parsePirBody(html);
  assert.match(intro, /Watch our video/);
  assert.deepEqual(sections.map((s) => s.title), ['What happened?', 'What went wrong and why?']);
  assert.match(sections[0].html, /<ul><li>One<\/li><\/ul>/);
});

test('parsePirBody understands older "Label: text" RCAs', () => {
  const html = `<p><strong>Summary of Impact:</strong> Between 07:31 UTC and 15:31 UTC on 16 Feb 2022, customers saw errors.</p>
    <p><strong>Root Cause:</strong> A bad deployment.</p><p><strong>Mitigation:</strong> Rolled back.</p>`;
  const { sections } = parsePirBody(html);
  assert.deepEqual(sections.map((s) => s.title), ['Summary of Impact', 'Root Cause', 'Mitigation']);
  assert.match(sections[0].html, /customers saw errors/);
  assert.ok(!sections[0].html.includes('Summary of Impact'));
});

test('parsePirBody strips scripts, styles and event handlers', () => {
  const { sections } = parsePirBody(
    '<p><strong>What happened?</strong></p><p onclick="x()">Hi <script>alert(1)</script><a href="javascript:alert(1)">bad</a><a href="https://ok.example">ok</a></p>',
  );
  assert.ok(!sections[0].html.includes('script'));
  assert.ok(!sections[0].html.includes('onclick'));
  assert.ok(!sections[0].html.includes('javascript:'));
  assert.match(sections[0].html, /href="https:\/\/ok\.example"/);
});

test('analyzePir combines title, summary and window', () => {
  const pir = analyzePir({
    id: 'TEST-123',
    date: '2026-09-29',
    title: 'Post Incident Review (PIR) – Azure OpenAI Service – Latency in Sweden Central',
    bodyHtml:
      '<p><strong>What happened?</strong></p><p>Between 10:03 UTC and 15:58 UTC on 29 September 2026, a platform issue resulted in impact to Azure OpenAI Service in the Sweden Central region.</p>',
  });
  assert.equal(pir.title, 'Azure OpenAI Service – Latency in Sweden Central');
  assert.match(pir.summary, /^Between 10:03 UTC/);
  assert.equal(iso(pir.start), '2026-09-29T10:03');
  assert.equal(pir.approximate, false);
});

test('classifyImpact: widespread incidents are major, regional ones partial, latency-only ones degraded', () => {
  // three or more regions -> major
  assert.equal(classifyImpact({ regions: ['east-us', 'west-europe', 'japan-east'], text: 'increased latency' }), 'major_outage');
  // a global service is major only with outage wording
  assert.equal(classifyImpact({ regions: ['global'], text: 'users were unable to sign in' }), 'major_outage');
  assert.equal(classifyImpact({ regions: ['global'], text: 'latency and intermittent failures' }), 'partial_outage');
  // one or two regions -> partial
  assert.equal(classifyImpact({ regions: ['east-us', 'west-europe'], text: 'service management failures' }), 'partial_outage');
  assert.equal(classifyImpact({ regions: ['sweden-central'], text: 'intermittent request failures and latency' }), 'partial_outage');
  assert.equal(classifyImpact({ regions: [], text: 'service management failures' }), 'partial_outage');
  // one region, only latency/throttling wording -> degraded
  assert.equal(classifyImpact({ regions: ['east-asia'], text: 'higher than normal latency and throttling' }), 'degraded_performance');
});
