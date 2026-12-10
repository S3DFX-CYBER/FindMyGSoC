/* eslint-env node */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const INLINE = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const MIRROR = fs.readFileSync(path.join(ROOT, 'src/js/app.js'), 'utf8');

/**
 * The app script exists twice, and the timeline is one of the things both copies
 * carry. These tests read the two files rather than one of them, so a schedule
 * added to the inline script and forgotten in the mirror fails here instead of
 * drifting silently in the browser.
 */
function milestoneDates(source, marker) {
  const start = source.indexOf(marker);
  assert.notStrictEqual(start, -1, `${marker} not found`);
  const block = source.slice(start);
  const end = block.indexOf('].filter');
  assert.notStrictEqual(end, -1, `${marker} block is not terminated`);
  return Array.from(block.slice(0, end).matchAll(/new Date\('([^']+)'\)/g), (m) => m[1]);
}

function milestoneLabels(source, marker) {
  const start = source.indexOf(marker);
  const block = source.slice(start);
  const end = block.indexOf('].filter');
  return Array.from(block.slice(0, end).matchAll(/label: '([^']+)'/g), (m) => m[1]);
}

test('both app scripts carry the same 2027 schedule', () => {
  const inline = milestoneDates(INLINE, 'const MILESTONES_2027');
  const mirror = milestoneDates(MIRROR, 'const MILESTONES_2027');

  assert.ok(inline.length > 0, 'the inline script has 2027 milestones');
  assert.deepStrictEqual(mirror, inline, 'the mirror matches the inline script');
  assert.deepStrictEqual(
    milestoneLabels(MIRROR, 'const MILESTONES_2027'),
    milestoneLabels(INLINE, 'const MILESTONES_2027'),
    'labels match too, not just the dates'
  );
});

test('both app scripts carry the same 2026 schedule', () => {
  assert.deepStrictEqual(
    milestoneDates(MIRROR, 'const MILESTONES_2026'),
    milestoneDates(INLINE, 'const MILESTONES_2026')
  );
});

test('the 2027 milestones are the ones Google published, at the published times', () => {
  const dates = milestoneDates(INLINE, 'const MILESTONES_2027');

  // developers.google.com/open-source/gsoc/timeline states 18:00 UTC for each of
  // these, which is what the countdown reads.
  const expected = [
    '2027-01-18T18:00:00Z', // org applications open
    '2027-02-02T18:00:00Z', // org applications close
    '2027-02-18T18:00:00Z', // accepted orgs announced
    '2027-03-15T18:00:00Z', // contributor applications open
    '2027-03-30T18:00:00Z', // contributor applications close
    '2027-04-20T18:00:00Z', // proposal rankings due
    '2027-04-29T18:00:00Z', // accepted projects announced
  ];
  assert.deepStrictEqual(dates.slice(0, expected.length), expected);
  assert.ok(dates.includes('2027-05-24T00:00:00Z'), 'coding begins 24 May');
  assert.ok(dates.includes('2027-11-08T18:00:00Z'), 'last extended evaluation, 8 November');
});

test('every milestone is a real date in ascending order', () => {
  for (const marker of ['const MILESTONES_2027', 'const MILESTONES_2026']) {
    const times = milestoneDates(INLINE, marker).map((d) => Date.parse(d));
    assert.ok(times.every((t) => Number.isFinite(t)), `${marker} has an unparseable date`);
    const sorted = [...times].sort((a, b) => a - b);
    assert.deepStrictEqual(times, sorted, `${marker} is not in chronological order`);
  }
});

test('the cycle is resolved per call, not once at load', () => {
  // A tab left open across the last 2027 milestone has to fall back to 2026
  // without a reload, so the selection lives in a function in both copies.
  for (const [name, source] of [['index.html', INLINE], ['src/js/app.js', MIRROR]]) {
    assert.match(source, /function activeCycle\(/, `${name} resolves the cycle in a function`);
    assert.ok(
      !/const MILESTONES = MILESTONES_2027\.some/.test(source),
      `${name} must not freeze the choice at load time`
    );
  }
});

test('the heading and badge follow the cycle being shown', () => {
  // The elements are markup, so they exist in the page; the code that keeps them
  // in step exists in both copies of the script.
  assert.match(INLINE, /id="timeline-heading"/, 'the heading has an id');
  assert.match(INLINE, /id="timeline-year-badge"/, 'the badge has an id');

  for (const [name, source] of [['index.html', INLINE], ['src/js/app.js', MIRROR]]) {
    assert.match(source, /heading\.textContent = `\$\{year\} Timeline`/, `${name} updates the heading`);
    assert.match(source, /badge\.textContent = String\(year\)/, `${name} updates the badge`);
  }
});
