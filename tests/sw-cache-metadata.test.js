const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  cacheNameForHash,
  checkServiceWorker
} = require('../scripts/check-sw-cache.js');

function createFixture(t) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-cache-test-'));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(rootDir, 'assets'));
  fs.writeFileSync(path.join(rootDir, 'landing.html'), 'landing page');
  fs.writeFileSync(path.join(rootDir, 'assets/app.js'), 'first version');

  const swPath = path.join(rootDir, 'sw.js');
  fs.writeFileSync(swPath, [
    "const CACHE_NAME = 'gsoc-finder-old';",
    'const CRITICAL_ASSETS = [',
    "  './',",
    "  'assets/app.js'",
    '];',
    ''
  ].join('\n'));

  return { rootDir, swPath };
}

test('critical asset changes invalidate service worker cache metadata', (t) => {
  const fixture = createFixture(t);
  const written = checkServiceWorker({ ...fixture, write: true });
  assert.strictEqual(written.valid, true);

  fs.writeFileSync(path.join(fixture.rootDir, 'assets/app.js'), 'second version');
  const changed = checkServiceWorker(fixture);

  assert.strictEqual(changed.valid, false);
  assert.notStrictEqual(changed.actualHash, changed.storedHash);
  assert.notStrictEqual(changed.expectedCacheName, changed.cacheName);
});

test('--write updates the assets hash and CACHE_NAME together', (t) => {
  const fixture = createFixture(t);
  const before = checkServiceWorker(fixture);
  assert.strictEqual(before.valid, false);

  const after = checkServiceWorker({ ...fixture, write: true });
  assert.strictEqual(after.valid, true);
  assert.strictEqual(after.storedHash, after.actualHash);
  assert.strictEqual(after.cacheName, cacheNameForHash(after.actualHash));
  assert.notStrictEqual(after.cacheName, before.cacheName);
});

test('repository service worker cache metadata is current', () => {
  const result = checkServiceWorker();
  assert.strictEqual(result.valid, true);
});
