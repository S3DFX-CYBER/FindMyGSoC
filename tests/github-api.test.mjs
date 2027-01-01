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

test('repository body is parsed before slow commits request aborts its signal', async (t) => {
  t.after(restoreGlobals);

  AbortSignal.timeout = () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), 30);
    return controller.signal;
  };

  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/repos/org/slow-commits-abort')) {
      return {
        ok: true,
        status: 200,
        async json() {
          if (options.signal.aborted) {
            throw options.signal.reason;
          }
          return {
            stargazers_count: 88,
            forks_count: 14,
            open_issues_count: 6,
            watchers_count: 88,
            language: 'TypeScript',
          };
        },
      };
    }
    if (url.includes('/commits?per_page=1')) {
      return new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const res = await handler(new Request('https://example.com/api/github?repo=org/slow-commits-abort'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  const body = await res.json();
  assert.equal(body.stars, 88);
  assert.equal(body.language, 'TypeScript');
  assert.equal(body.lastCommit, '—');
  assert.equal(body.activity, 'unknown');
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

test('failed uncached GFI issues request does not overwrite previously cached count', async (t) => {
  t.after(restoreGlobals);

  let failIssues = false;
  let issuesFetchCount = 0;
  globalThis.fetch = async (url) => {
    if (url.includes('per_page=30')) {
      issuesFetchCount++;
      if (failIssues) {
        return makeJsonResponse({ message: 'rate limit' }, 403);
      }
    }
    return makeJsonResponse({ total_count: 7 });
  };

  // Seed only the count cache via ?gfi=1
  const seedRes = await handler(new Request('https://example.com/api/github?repo=org/seed-only-gfi&gfi=1'));
  assert.equal(seedRes.status, 200);
  assert.deepEqual(await seedRes.json(), { gfi: 7 });

  // Now trigger an actual uncached failing ?gfi=1&issues=1 request
  failIssues = true;
  const failedIssuesRes = await handler(new Request('https://example.com/api/github?repo=org/seed-only-gfi&gfi=1&issues=1'));
  assert.equal(failedIssuesRes.status, 200);
  assert.equal(failedIssuesRes.headers.get('Cache-Control'), 'no-store');
  const failedBody = await failedIssuesRes.json();
  assert.equal(failedBody.error, 'GitHub 403');
  assert.equal(issuesFetchCount, 1);

  // Verify the previously cached count remains unchanged
  const cachedCountRes = await handler(new Request('https://example.com/api/github?repo=org/seed-only-gfi&gfi=1'));
  assert.equal(cachedCountRes.status, 200);
  assert.deepEqual(await cachedCountRes.json(), { gfi: 7 });
});

test('malformed GFI responses return degraded error payloads with Cache-Control: no-store', async (t) => {
  t.after(restoreGlobals);

  globalThis.fetch = async () => makeJsonResponse({ unexpected: true });

  const issuesRes = await handler(new Request('https://example.com/api/github?repo=org/malformed-gfi&gfi=1&issues=1'));
  assert.equal(issuesRes.status, 200);
  assert.equal(issuesRes.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await issuesRes.json(), {
    total: null,
    items: [],
    error: 'Malformed GitHub response',
  });

  const countRes = await handler(new Request('https://example.com/api/github?repo=org/malformed-gfi&gfi=1'));
  assert.equal(countRes.status, 200);
  assert.equal(countRes.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await countRes.json(), {
    gfi: null,
    error: 'Malformed GitHub response',
  });
});
