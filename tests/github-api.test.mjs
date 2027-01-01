import test from 'node:test';
import assert from 'node:assert/strict';

let moduleId = 0;

async function freshHandler() {
  const { default: handler } = await import(`../api/github.js?test=${++moduleId}`);
  return handler;
}

function request(query) {
  return { method: 'GET', url: `https://example.test/api/github?${query}` };
}

function installFetch(t, fixture) {
  const previousToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = 'test-token';
  t.after(() => {
    if (previousToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previousToken;
  });
  const calls = [];
  const attempts = new Set();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const authorization = options.headers.Authorization;
    calls.push({ url, authorization });
    if (!attempts.has(url) && authorization) {
      attempts.add(url);
      return Response.json({}, { status: 401 });
    }
    return Response.json(fixture(url));
  });
  return calls;
}

const cases = [
  {
    mode: 'repository stats', query: 'repo=org/project',
    expected: { stars: 12, forks: 3, issues: 4, watchers: 12, lastCommit: 'Today',
      activity: 'active', language: 'JavaScript', gfi: null },
    endpoints: 2,
  },
  { mode: 'good first issue count', query: 'repo=org/project&gfi=1',
    expected: { gfi: 7 }, endpoints: 1 },
  { mode: 'good first issue items', query: 'repo=org/project&gfi=1&issues=1',
    expected: { total: 7, items: [{ title: 'Example', html_url: 'https://github.com/org/project/issues/1',
      created_at: '2026-01-01', comments: 2, labels: [{ name: 'good first issue', color: '123456' }] }] },
    endpoints: 1 },
  { mode: 'user profile', query: 'user=example',
    expected: { languages: ['JavaScript'], topics: ['testing'], stars: 12, activity: 'high' }, endpoints: 1 },
];

for (const { mode, query, expected, endpoints } of cases) {
  test(`${mode} retries without authorization and caches its response`, async (t) => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    t.mock.method(Date, 'now', () => now);
    const calls = installFetch(t, (url) => {
      if (url.includes('/commits?')) return [{ commit: { author: { date: '2026-01-01T10:00:00Z' } } }];
      if (url.includes('/search/issues?')) return {
        total_count: 7, items: [{ ...cases[2].expected.items[0], labels: [
          { name: 'good first issue', color: '123456', extra: true },
        ] }],
      };
      if (url.includes('/users/example/repos?')) return [{ stargazers_count: 12,
        language: 'JavaScript', topics: ['testing'], pushed_at: '2026-01-01T10:00:00Z' }];
      if (url.endsWith('/repos/org/project')) return { stargazers_count: 12, forks_count: 3,
        open_issues_count: 4, watchers_count: 12, language: 'JavaScript' };
      throw new Error(`Unexpected URL: ${url}`);
    });
    const handler = await freshHandler();
    const response = await handler(request(query));
    assert.equal(response.status, 200);
    const data = await response.json();
    const { ts, ...shape } = data;
    assert.deepEqual(shape, expected);
    if (mode === 'repository stats' || mode === 'user profile') assert.equal(ts, now);
    else assert.equal(Object.hasOwn(data, 'ts'), false);
    assert.equal(calls.length, endpoints * 2);
    for (const url of new Set(calls.map((call) => call.url))) {
      assert.deepEqual(calls.filter((call) => call.url === url).map((call) => call.authorization),
        ['Bearer test-token', undefined]);
    }
    const cached = await handler(request(query));
    const cachedShape = mode === 'good first issue count' ? data : { ...data, cached: true };
    assert.deepEqual(await cached.json(), cachedShape);
    assert.equal(calls.length, endpoints * 2);
  });
}

test('the oldest cache entry is evicted at the size limit', async (t) => {
  const calls = installFetch(t, () => ({ total_count: 1 }));
  const handler = await freshHandler();
  for (let i = 0; i < 1000; i++) {
    const response = await handler(request(`repo=org/repo${i}&gfi=1`));
    assert.deepEqual(await response.json(), { gfi: 1 });
  }
  const fullCount = calls.length;
  const oldest = await handler(request('repo=org/repo0&gfi=1'));
  assert.deepEqual(await oldest.json(), { gfi: 1 });
  assert.equal(calls.length, fullCount);
  await handler(request('repo=org/new&gfi=1'));
  const count = calls.length;
  const recent = await handler(request('repo=org/repo999&gfi=1'));
  assert.deepEqual(await recent.json(), { gfi: 1 });
  assert.equal(calls.length, count);
  await handler(request('repo=org/repo0&gfi=1'));
  assert.equal(calls.length, count + 1);
});
