const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createServiceWorkerHarness } = require('./helpers/sw-harness');

// Derive CACHE_NAME from sw.js source so the test never needs a hardcoded version string.
// If sw.js bumps the date/version, this test automatically uses the new value.
const swPath = path.join(__dirname, '../sw.js');
const swContent = fs.readFileSync(swPath, 'utf8');
const cacheNameMatch = swContent.match(/const CACHE_NAME\s*=\s*'([^']+)'/);
if (!cacheNameMatch) throw new Error('Could not parse CACHE_NAME from sw.js');
const CURRENT_CACHE_NAME = cacheNameMatch[1];
const { caches, listeners, stubCache } = createServiceWorkerHarness({
  cacheName: CURRENT_CACHE_NAME
});
require('../sw.js'); // executes it in our mocked environment

test('Service Worker registers install assets list manifest', async () => {
  assert.ok(typeof listeners['install'] === 'function');
  
  let installEventCalled = false;
  const event = {
    waitUntil: (p) => {
      event.promise = p;
      installEventCalled = true;
    }
  };
  
  listeners['install'](event);
  await event.promise;

  assert.ok(installEventCalled);
  assert.ok(caches.openedName.startsWith('gsoc-finder-'));
  assert.ok(stubCache.added.includes('index.html'));
  assert.ok(stubCache.added.includes('src/js/app.js'));
});

test('Service Worker activate event deletes old caches', async () => {
  assert.ok(typeof listeners['activate'] === 'function');
  
  const event = {
    waitUntil: (p) => {
      event.promise = p;
    }
  };
  
  caches.deleted = [];
  listeners['activate'](event);
  await event.promise;

  assert.ok(caches.deleted.includes('old-cache-v1'));
  assert.strictEqual(caches.deleted.includes(CURRENT_CACHE_NAME), false);
});
