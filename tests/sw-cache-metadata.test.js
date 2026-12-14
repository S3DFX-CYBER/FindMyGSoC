const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  cacheNameForHash,
  checkServiceWorker,
  parseCriticalAssets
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

test('parses both quote styles and ignores commented entries', () => {
  const assets = parseCriticalAssets([
    'const CRITICAL_ASSETS = [',
    "  'index.html',",
    '  "privacy.html",',
    "  // 'removed.html',",
    '];'
  ].join('\n'));

  assert.deepStrictEqual(assets, ['index.html', 'privacy.html']);
});

test('ignores an array terminator inside a critical asset comment', () => {
  const assets = parseCriticalAssets([
    'const CRITICAL_ASSETS = [',
    "  'index.html',",
    '  // Example terminator: ];',
    "  'privacy.html',",
    '];'
  ].join('\n'));

  assert.deepStrictEqual(assets, ['index.html', 'privacy.html']);
});

test('rejects unsupported critical asset expressions instead of skipping them', () => {
  assert.throws(
    () => parseCriticalAssets('const CRITICAL_ASSETS = [dynamicAsset];'),
    /Unsupported CRITICAL_ASSETS entry/
  );
});

test('rejects expressions appended to the critical assets array', () => {
  assert.throws(
    () => parseCriticalAssets([
      'const CRITICAL_ASSETS = [',
      "  'index.html',",
      "].concat(['privacy.html']);"
    ].join('\n')),
    /CRITICAL_ASSETS must be a literal array/
  );
});

test('normalizes CRLF in text assets before hashing', (t) => {
  const fixture = createFixture(t);
  const assetPath = path.join(fixture.rootDir, 'assets/app.js');
  fs.writeFileSync(assetPath, 'first\nsecond\n');
  const lfHash = checkServiceWorker(fixture).actualHash;

  fs.writeFileSync(assetPath, 'first\r\nsecond\r\n');
  const crlfHash = checkServiceWorker(fixture).actualHash;

  assert.strictEqual(crlfHash, lfHash);
});

test('resolves root-relative critical asset paths inside the repository', (t) => {
  const fixture = createFixture(t);
  const source = fs.readFileSync(fixture.swPath, 'utf8')
    .replace("'assets/app.js'", "'/assets/app.js'");
  fs.writeFileSync(fixture.swPath, source);

  const result = checkServiceWorker({ ...fixture, write: true });
  assert.strictEqual(result.valid, true);
});

test('--write replaces an empty hash line without consuming CACHE_NAME', (t) => {
  const fixture = createFixture(t);
  const source = fs.readFileSync(fixture.swPath, 'utf8')
    .replace("const CACHE_NAME", "// assets-hash:\nconst CACHE_NAME");
  fs.writeFileSync(fixture.swPath, source);

  const result = checkServiceWorker({ ...fixture, write: true });
  const updatedSource = fs.readFileSync(fixture.swPath, 'utf8');

  assert.strictEqual(result.valid, true);
  assert.match(updatedSource, /^\/\/ assets-hash: [a-f\d]{64}$/m);
  assert.match(updatedSource, /^const CACHE_NAME = 'gsoc-finder-[a-f\d]{16}';$/m);
  assert.strictEqual((updatedSource.match(/assets-hash:/g) || []).length, 1);
});

test('repository service worker cache metadata is current', () => {
  const result = checkServiceWorker();
  assert.strictEqual(result.valid, true);
});
