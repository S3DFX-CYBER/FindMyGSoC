const test = require('node:test');
const assert = require('node:assert');
const { createServiceWorkerHarness } = require('./helpers/sw-harness');

const { caches, fetchState, listeners, stubCache } = createServiceWorkerHarness();

require('../sw.js');

test('Service Worker Fetch: Static Asset triggers Stale-While-Revalidate strategy', async () => {
  assert.ok(typeof listeners['fetch'] === 'function');

  // Set up cached response
  const cachedResponse = {
    status: 200,
    clone: () => ({ status: 200 })
  };
  caches.matchVal = cachedResponse;
  fetchState.attempted = false;
  globalThis.fetch.shouldFail = false;

  const event = {
    request: { url: 'https://example.com/src/js/app.js' },
    respondWith: (promise) => {
      event.promise = promise;
    },
    waitUntil: (promise) => {
      event.waitUntilPromise = promise;
    }
  };

  listeners['fetch'](event);
  const response = await event.promise;

  assert.strictEqual(response.status, 200);
  assert.ok(caches.matchedReq);

  // Stale-while-revalidate triggers background fetch to update the cache
  if (event.waitUntilPromise) {
    await event.waitUntilPromise;
  }
  assert.ok(fetchState.attempted);
});

test('Service Worker Fetch: API endpoint triggers Network-First strategy (success)', async () => {
  caches.matchVal = null;
  fetchState.attempted = false;
  globalThis.fetch.shouldFail = false;
  stubCache.putCalls = [];

  const event = {
    request: { url: 'https://example.com/api/github?repo=test' },
    respondWith: (promise) => {
      event.promise = promise;
    }
  };

  listeners['fetch'](event);
  const response = await event.promise;

  assert.strictEqual(response.status, 200);
  assert.ok(fetchState.attempted);
  assert.strictEqual(stubCache.putCalls.length, 1);
});

test('Service Worker Fetch: API endpoint triggers Network-First strategy and falls back to cache when offline', async () => {
  const cachedResponse = {
    status: 200,
    clone: () => ({ status: 200 }),
    fromCache: true
  };
  caches.matchVal = cachedResponse;
  fetchState.attempted = false;
  globalThis.fetch.shouldFail = true; // offline simulation

  const event = {
    request: { url: 'https://example.com/api/github?repo=test' },
    respondWith: (promise) => {
      event.promise = promise;
    }
  };

  listeners['fetch'](event);
  const response = await event.promise;

  assert.strictEqual(response.status, 200);
  assert.ok(response.fromCache);
});
