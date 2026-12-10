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
 *
 * Dates written as `date: GSOC_SELECTION_DATE` are resolved from the constant in
 * the same file. Skipping them is how an earlier version of this test passed
 * while the two copies disagreed about when the 2026 projects were announced.
 */
function constantValue(source, name) {
  const match = source.match(new RegExp(`const ${name} = new Date\\('([^']+)'\\);`));
  assert.ok(match, `${name} is not defined`);
  return match[1];
}

function schedule(source, marker) {
  const start = source.indexOf(marker);
  assert.notStrictEqual(start, -1, `${marker} not found`);
  const block = source.slice(start);
  const end = block.indexOf('].filter');
  assert.notStrictEqual(end, -1, `${marker} block is not terminated`);
  const body = block.slice(0, end);

  const entries = Array.from(body.matchAll(/\{ date: ([^,]+), label: '([^']+)'/g), (m) => {
    const expr = m[1].trim();
    const literal = expr.match(/^new Date\('([^']+)'\)$/);
    const constant = expr.match(/^(GSOC_[A-Z_]+)$/);
    assert.ok(literal || constant, `unrecognised date expression in ${marker}: ${expr}`);
    const iso = literal ? literal[1] : constantValue(source, constant[1]);
    return { iso, label: m[2] };
  });

  // One date per milestone: a regex that silently skipped a form would make the
  // agreement test weaker than it looks.
  const declared = (body.match(/label: '/g) || []).length;
  assert.strictEqual(entries.length, declared, `${marker}: ${declared} milestones but ${entries.length} dates extracted`);
  return entries;
}

test('both app scripts carry the same 2027 schedule', () => {
  const inline = schedule(INLINE, 'const MILESTONES_2027');
  const mirror = schedule(MIRROR, 'const MILESTONES_2027');
  assert.ok(inline.length > 0, 'the inline script has 2027 milestones');
  assert.deepStrictEqual(mirror, inline, 'the mirror matches the inline script, dates and labels');
});

test('both app scripts carry the same 2026 schedule', () => {
  const inline = schedule(INLINE, 'const MILESTONES_2026');
  const mirror = schedule(MIRROR, 'const MILESTONES_2026');
  assert.deepStrictEqual(mirror, inline, 'the mirror matches the inline script, dates and labels');
  assert.strictEqual(
    constantValue(MIRROR, 'GSOC_SELECTION_DATE'),
    constantValue(INLINE, 'GSOC_SELECTION_DATE'),
    'the selection date constant is the same in both copies'
  );
});

test('the 2027 schedule is exactly what Google published', () => {
  // developers.google.com/open-source/gsoc/timeline, 2027 section. The 18:00 UTC
  // times are Google's; a midnight default puts the countdown eighteen hours early.
  assert.deepStrictEqual(schedule(INLINE, 'const MILESTONES_2027'), [
    { iso: '2027-01-18T18:00:00Z', label: 'Org Applications Open' },
    { iso: '2027-02-02T18:00:00Z', label: 'Org Applications Close' },
    { iso: '2027-02-18T18:00:00Z', label: 'Accepted Orgs Announced' },
    { iso: '2027-03-15T18:00:00Z', label: 'Contributor Applications Open' },
    { iso: '2027-03-30T18:00:00Z', label: 'Contributor Applications Close' },
    { iso: '2027-04-20T18:00:00Z', label: 'Proposal Rankings Due' },
    { iso: '2027-04-29T18:00:00Z', label: 'Accepted Projects Announced' },
    { iso: '2027-05-24T00:00:00Z', label: 'Coding Begins' },
    { iso: '2027-07-05T18:00:00Z', label: 'Midterm Evaluations Begin' },
    { iso: '2027-07-09T18:00:00Z', label: 'Midterm Evaluation Deadline' },
    { iso: '2027-08-16T18:00:00Z', label: 'Final Week Begins' },
    { iso: '2027-08-23T18:00:00Z', label: 'Contributor Final Submissions Due' },
    { iso: '2027-08-30T18:00:00Z', label: 'Mentor Final Evaluations Due' },
    { iso: '2027-11-01T18:00:00Z', label: 'Extended Timeline Final Deadline' },
    { iso: '2027-11-08T18:00:00Z', label: 'Extended Mentor Evaluations Due' },
  ]);
});

test('the 2026 schedule is exactly what Google published', () => {
  // The 2026 section of the same page. Accepted projects were announced on
  // 30 April at 18:00 UTC; one copy of this file used to say 8 May.
  assert.deepStrictEqual(schedule(INLINE, 'const MILESTONES_2026'), [
    { iso: '2026-02-19T18:00:00Z', label: 'Accepted Orgs Announced' },
    { iso: '2026-03-16T18:00:00Z', label: 'Contributor Proposals Open' },
    { iso: '2026-03-31T23:30:00+05:30', label: 'Proposal Submission Deadline' },
    { iso: '2026-04-30T18:00:00Z', label: 'Accepted Projects Announced' },
    { iso: '2026-05-25T00:00:00Z', label: 'Coding Officially Begins' },
    { iso: '2026-07-06T18:00:00Z', label: 'Midterm Evaluations Begin' },
    { iso: '2026-07-10T18:00:00Z', label: 'Midterm Evaluation Deadline' },
    { iso: '2026-08-17T00:00:00Z', label: 'Final Submissions Begin' },
    { iso: '2026-08-24T18:00:00Z', label: 'Final Submission Deadline (Standard)' },
    { iso: '2026-08-31T18:00:00Z', label: 'Mentor Final Evaluations Due (Standard)' },
    { iso: '2026-11-02T18:00:00Z', label: 'Extended Timeline Final Deadline' },
    { iso: '2026-11-09T18:00:00Z', label: 'Extended Mentor Evaluations Due' },
  ]);
});

test('every milestone is a real date in ascending order', () => {
  for (const marker of ['const MILESTONES_2027', 'const MILESTONES_2026']) {
    const times = schedule(INLINE, marker).map((m) => Date.parse(m.iso));
    assert.ok(times.every((t) => Number.isFinite(t)), `${marker} has an unparseable date`);
    assert.deepStrictEqual(times, [...times].sort((a, b) => a - b), `${marker} is not chronological`);
  }
});

test('dates are formatted in UTC, so a midnight milestone is not shown a day early', () => {
  // 24 May 2027 at 00:00 UTC renders as 23 May in Los Angeles without this.
  for (const [name, source] of [['index.html', INLINE], ['src/js/app.js', MIRROR]]) {
    const call = source.match(/toLocaleDateString\('en-US', \{[^}]*\}\)/);
    assert.ok(call, `${name} formats a milestone date`);
    assert.match(call[0], /timeZone: 'UTC'/, `${name} pins the formatter to UTC`);
  }
});

test('the cycle is resolved per call, not once at load', () => {
  for (const [name, source] of [['index.html', INLINE], ['src/js/app.js', MIRROR]]) {
    assert.match(source, /function activeCycle\(/, `${name} resolves the cycle in a function`);
    assert.ok(
      !/const MILESTONES = MILESTONES_2027\.some/.test(source),
      `${name} must not freeze the choice at load time`
    );
  }
});

test('the card is redrawn when the cycle rolls over', () => {
  // A tab open across the last milestone has to redraw the list, heading and
  // badge, not only the countdown.
  for (const [name, source] of [['index.html', INLINE], ['src/js/app.js', MIRROR]]) {
    assert.match(source, /let renderedCycleYear = null;/, `${name} remembers the rendered cycle`);
    assert.match(source, /renderedCycleYear = year;/, `${name} records it on render`);
    assert.match(
      source,
      /if \(renderedCycleYear !== null && renderedCycleYear !== year\) \{\s*renderTimeline\(\);/,
      `${name} redraws on a cycle change`
    );
  }
});

test('the heading and badge follow the cycle being shown', () => {
  assert.match(INLINE, /id="timeline-heading"/, 'the heading has an id');
  assert.match(INLINE, /id="timeline-year-badge"/, 'the badge has an id');

  for (const [name, source] of [['index.html', INLINE], ['src/js/app.js', MIRROR]]) {
    assert.match(source, /heading\.textContent = `\$\{year\} Timeline`/, `${name} updates the heading`);
    assert.match(source, /badge\.textContent = String\(year\)/, `${name} updates the badge`);
  }
});
