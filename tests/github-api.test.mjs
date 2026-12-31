import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/github.js';

const originalFetch = globalThis.fetch;
const originalAbortTimeout = AbortSignal.timeout;
const originalGithubToken = process.env.GITHUB_TOKEN;

function restoreGlobals() {
  globalThis.fetch = originalFetch;
  AbortSignal.timeout = originalAbortTimeout;
  if (originalGithubToken === undefined) {
    delete process.env.GITHUB_TOKEN;
  } else {
    process.env.GITHUB_TOKEN = originalGithubToken;
  }
}

function makeJsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('400 and 204 paths remain unchanged', async (t) => {
  t.after(restoreGlobals);

  const optionsRes = await handler(new Request('https://example.com/api/github', { method: 'OPTIONS' }));
  assert.equal(optionsRes.status, 204);

  const missingRes = await handler(new Request('https://example.com/api/github'));
  assert.equal(missingRes.status, 400);
  assert.deepEqual(await missingRes.json(), { error: 'Missing repo or user parameter' });

  const badRepoRes = await handler(new Request('https://example.com/api/github?repo=invalid'));
  assert.equal(badRepoRes.status, 400);
  assert.deepEqual(await badRepoRes.json(), { error: 'Invalid repo' });
});

test('timed-out GitHub request returns JSON error with Cache-Control: no-store', async (t) => {
  t.after(restoreGlobals);

  const timeouts = [];
  AbortSignal.timeout = (ms) => {
    timeouts.push(ms);
    return new AbortController().signal;
  };
  globalThis.fetch = async () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };

  const res = await handler(new Request('https://example.com/api/github?repo=org/timeout-repo'));
  assert.equal(res.status, 500);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  const data = await res.json();
  assert.match(data.error, /Fetch failed:.*timeout/i);
  assert.deepEqual(timeouts, [5000, 5000]);
});

test('401 retry receives a fresh timeout signal without mutating shared headers', async (t) => {
  t.after(restoreGlobals);
  process.env.GITHUB_TOKEN = 'secret-token';

  const seenCalls = [];
  let signalCounter = 0;
  AbortSignal.timeout = (ms) => {
    assert.equal(ms, 5000);
    const controller = new AbortController();
    controller.signal._id = ++signalCounter;
    return controller.signal;
  };

  globalThis.fetch = async (url, options) => {
    seenCalls.push({
      url,
      auth: options.headers?.Authorization,
      signal: options.signal,
    });
    if (seenCalls.length === 1) {
      return makeJsonResponse({ message: 'Bad credentials' }, 401);
    }
    return makeJsonResponse({ total_count: 4 });
  };

  const res = await handler(new Request('https://example.com/api/github?repo=org/retry-repo&gfi=1'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { gfi: 4 });

  assert.equal(seenCalls.length, 2);
  assert.equal(seenCalls[0].auth, 'Bearer secret-token');
  assert.equal(seenCalls[1].auth, undefined);
  assert.notEqual(seenCalls[0].signal, seenCalls[1].signal);
  assert.equal(seenCalls[0].signal._id, 1);
  assert.equal(seenCalls[1].signal._id, 2);
});

test('commits timeout preserves repository metadata and skips caching false low activity', async (t) => {
  t.after(restoreGlobals);

  let repoFetchCount = 0;
  globalThis.fetch = async (url) => {
    if (url.endsWith('/repos/org/commits-timeout')) {
      repoFetchCount++;
      return makeJsonResponse({
        stargazers_count: 120,
        forks_count: 30,
        open_issues_count: 12,
        watchers_count: 120,
        language: 'JavaScript',
      });
    }
    if (url.includes('/commits?per_page=1')) {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const res1 = await handler(new Request('https://example.com/api/github?repo=org/commits-timeout'));
  assert.equal(res1.status, 200);
  assert.equal(res1.headers.get('Cache-Control'), 'no-store');
  const body1 = await res1.json();
  assert.equal(body1.stars, 120);
  assert.equal(body1.forks, 30);
  assert.equal(body1.issues, 12);
  assert.equal(body1.language, 'JavaScript');
  assert.equal(body1.lastCommit, '—');
  assert.equal(body1.activity, 'unknown');

  // Must not have been cached in memory as low activity; second call fetches again.
  const res2 = await handler(new Request('https://example.com/api/github?repo=org/commits-timeout'));
  assert.equal(res2.status, 200);
  assert.equal(repoFetchCount, 2);
});

test('unreadable commit body is reported as unknown and not cached', async (t) => {
  t.after(restoreGlobals);

  let commitsCallCount = 0;
  globalThis.fetch = async (url) => {
    if (url.endsWith('/repos/org/bad-commit-json')) {
      return makeJsonResponse({
        stargazers_count: 50,
        forks_count: 5,
        open_issues_count: 2,
        watchers_count: 50,
        language: 'Python',
      });
    }
    if (url.includes('/commits?per_page=1')) {
      commitsCallCount++;
      return new Response('<html>502 Bad Gateway</html>', { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const res1 = await handler(new Request('https://example.com/api/github?repo=org/bad-commit-json'));
  assert.equal(res1.status, 200);
  assert.equal(res1.headers.get('Cache-Control'), 'no-store');
  const body1 = await res1.json();
  assert.equal(body1.activity, 'unknown');
  assert.equal(body1.lastCommit, '—');

  const res2 = await handler(new Request('https://example.com/api/github?repo=org/bad-commit-json'));
  assert.equal(res2.status, 200);
  assert.equal(commitsCallCount, 2);
});

test('error responses use Cache-Control: no-store across handlers', async (t) => {
  t.after(restoreGlobals);

  globalThis.fetch = async () => makeJsonResponse({ message: 'rate limit' }, 403);

  const gfiRes = await handler(new Request('https://example.com/api/github?repo=org/err-gfi&gfi=1'));
  assert.equal(gfiRes.status, 200);
  assert.equal(gfiRes.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await gfiRes.json(), { gfi: null, error: 'GitHub 403' });

  const issuesRes = await handler(new Request('https://example.com/api/github?repo=org/err-issues&gfi=1&issues=1'));
  assert.equal(issuesRes.status, 200);
  assert.equal(issuesRes.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await issuesRes.json(), { total: 0, items: [], error: 'GitHub 403' });

  const userRes = await handler(new Request('https://example.com/api/github?user=err-user'));
  assert.equal(userRes.status, 502);
  assert.equal(userRes.headers.get('Cache-Control'), 'no-store');
});

test('failed GFI requests do not overwrite previously cached valid counts', async (t) => {
  t.after(restoreGlobals);

  let failNext = false;
  globalThis.fetch = async () => {
    if (failNext) {
      return makeJsonResponse({ message: 'rate limit' }, 403);
    }
    return makeJsonResponse({
      total_count: 7,
      items: [
        {
          title: 'Good first issue',
          html_url: 'https://github.com/org/cached-gfi/issues/1',
          created_at: '2026-12-01T00:00:00Z',
          comments: 1,
          labels: [{ name: 'good first issue', color: '7057ff' }],
        },
      ],
    });
  };

  const okRes = await handler(new Request('https://example.com/api/github?repo=org/cached-gfi&gfi=1&issues=1'));
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get('Cache-Control'), null);
  const okBody = await okRes.json();
  assert.equal(okBody.total, 7);
  assert.equal(okBody.items.length, 1);

  failNext = true;
  const cachedCountRes = await handler(new Request('https://example.com/api/github?repo=org/cached-gfi&gfi=1'));
  assert.equal(cachedCountRes.status, 200);
  assert.deepEqual(await cachedCountRes.json(), { gfi: 7 });

  const cachedIssuesRes = await handler(new Request('https://example.com/api/github?repo=org/cached-gfi&gfi=1&issues=1'));
  assert.equal(cachedIssuesRes.status, 200);
  const cachedIssuesBody = await cachedIssuesRes.json();
  assert.equal(cachedIssuesBody.total, 7);
  assert.equal(cachedIssuesBody.cached, true);
});
