const test = require('node:test');
const assert = require('node:assert');

const { analyzeGitHubUser } = require('../src/js/githubAnalyzer.js');

const CACHE_KEY = 'gaf_user_cache';
const ONE_HOUR = 60 * 60 * 1000;

// In-memory localStorage, reset for every test so cache state never leaks.
let store;
test.beforeEach(() => {
  store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value))
  };
});

function readCache() {
  return JSON.parse(store.get(CACHE_KEY) || '{}');
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

// Real fetch settles a pending promise by rejecting with signal.reason, a
// DOMException named 'AbortError', once the signal fires. This does the same.
function rejectOnAbort(signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

test('requests /api/github with the normalized username and the caller\'s signal', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => jsonResponse(200, { languages: ['Go'] }));
  const controller = new AbortController();

  await analyzeGitHubUser('  OctoCat ', { signal: controller.signal });

  assert.strictEqual(fetchMock.mock.callCount(), 1);
  const [url, init] = fetchMock.mock.calls[0].arguments;
  assert.strictEqual(url, '/api/github?user=octocat');
  assert.strictEqual(init.signal, controller.signal);
});

test('a cache hit inside the TTL does not call fetch again', async (t) => {
  let now = 1_700_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => jsonResponse(200, { languages: ['Go'], stars: 5 }));

  const first = await analyzeGitHubUser('octocat');
  now += ONE_HOUR - 1;
  const second = await analyzeGitHubUser('octocat');

  assert.strictEqual(fetchMock.mock.callCount(), 1);
  assert.deepStrictEqual(second, first);
});

test('an entry past its TTL is fetched again and the cache is refreshed', async (t) => {
  let now = 1_700_000_000_000;
  t.mock.method(Date, 'now', () => now);
  let stars = 5;
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => jsonResponse(200, { languages: ['Go'], stars }));

  await analyzeGitHubUser('octocat');
  now += ONE_HOUR + 1;
  stars = 9;
  const refreshed = await analyzeGitHubUser('octocat');

  assert.strictEqual(fetchMock.mock.callCount(), 2);
  assert.strictEqual(refreshed.stars, 9);
  assert.deepStrictEqual(readCache().octocat, { ts: now, data: refreshed });
});

// The shapes api/github.js sends back when the ?user= lookup fails, and the
// message the recommender panel shows for each.
const errorCases = [
  {
    label: 'unknown user (GitHub 404 behind the proxy)',
    username: 'ghost',
    response: jsonResponse(502, { error: 'GitHub 404' }),
    message: "GitHub user 'ghost' not found. Please ensure the username is correct."
  },
  {
    label: 'rate limit (GitHub 403 behind the proxy)',
    username: 'octocat',
    response: jsonResponse(502, { error: 'GitHub 403' }),
    message: 'GitHub API rate limit reached. Please try again later.'
  },
  {
    label: 'bad token (GitHub 401 behind the proxy)',
    username: 'octocat',
    response: jsonResponse(502, { error: 'GitHub 401' }),
    message: 'GitHub API authorization failed. Please check the API token configuration or try again.'
  },
  {
    label: 'invalid username (proxy returns 400)',
    username: 'not/valid',
    response: jsonResponse(400, { error: 'Invalid user' }),
    message: "The username 'not/valid' is not in a valid GitHub format."
  },
  {
    label: 'non-JSON error page',
    username: 'octocat',
    response: { ok: false, status: 500, json: async () => { throw new SyntaxError('Unexpected token <'); } },
    message: 'Failed to fetch user data: 500'
  }
];

for (const { label, username, response, message } of errorCases) {
  test(`non-2xx: ${label} rejects with the message the UI shows, and is not cached`, async (t) => {
    t.mock.method(console, 'error', () => {});
    t.mock.method(globalThis, 'fetch', async () => response);

    await assert.rejects(analyzeGitHubUser(username), { message });
    assert.strictEqual(store.has(CACHE_KEY), false);
  });
}

test('a request cancelled before the response arrives rejects with AbortError and logs nothing', async (t) => {
  const errorLog = t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', (url, init) => rejectOnAbort(init.signal));
  const controller = new AbortController();

  const pending = analyzeGitHubUser('octocat', { signal: controller.signal });
  controller.abort();

  await assert.rejects(pending, { name: 'AbortError' });
  assert.strictEqual(errorLog.mock.callCount(), 0);
  assert.strictEqual(store.has(CACHE_KEY), false);
});

test('a request cancelled while the body is downloading still rejects with AbortError', async (t) => {
  const errorLog = t.mock.method(console, 'error', () => {});
  // Headers have arrived, so fetch resolves; aborting now makes json() reject.
  t.mock.method(globalThis, 'fetch', async (url, init) => ({
    ok: true,
    status: 200,
    json: () => rejectOnAbort(init.signal)
  }));
  const controller = new AbortController();

  const pending = analyzeGitHubUser('octocat', { signal: controller.signal });
  controller.abort();

  await assert.rejects(pending, { name: 'AbortError' });
  assert.strictEqual(errorLog.mock.callCount(), 0);
  assert.strictEqual(store.has(CACHE_KEY), false);
});
