#!/usr/bin/env node
/* eslint-env node */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const SW_PATH = path.join(ROOT_DIR, 'sw.js');
const HASH_LINE_PATTERN = /^\/\/ assets-hash:[ \t]*(\S*)[ \t]*$/m;
const CACHE_NAME_PATTERN = /const CACHE_NAME\s*=\s*'([^']+)';/;
const CRITICAL_ASSETS_PATTERN = /const CRITICAL_ASSETS\s*=\s*\[([\s\S]*?)\];/;
const TEXT_ASSET_EXTENSIONS = new Set(['.css', '.html', '.js', '.json', '.mjs', '.txt', '.xml']);

function parseCriticalAssets(source) {
  const listMatch = source.match(CRITICAL_ASSETS_PATTERN);
  if (!listMatch) {
    throw new Error('Could not find CRITICAL_ASSETS in sw.js');
  }

  const assets = [];
  listMatch[1].split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//')) return;

    const entryMatch = trimmed.match(/^(['"])([^'"]+)\1\s*,?\s*(?:\/\/.*)?$/);
    if (!entryMatch) {
      throw new Error(`Unsupported CRITICAL_ASSETS entry: ${trimmed}`);
    }
    assets.push(entryMatch[2]);
  });
  if (assets.length === 0) {
    throw new Error('CRITICAL_ASSETS must contain at least one local asset');
  }
  return assets;
}

function resolveAssetPath(rootDir, asset) {
  if (/^[a-z][a-z\d+.-]*:/i.test(asset) || asset.startsWith('//')) {
    throw new Error(`CRITICAL_ASSETS contains a non-local URL: ${asset}`);
  }

  // Vercel serves landing.html for the root route represented by "./".
  const relativePath = asset === './'
    ? 'landing.html'
    : asset.replace(/^(?:\.\/|\/)/, '').split(/[?#]/, 1)[0];
  const resolvedPath = path.resolve(rootDir, relativePath);
  const relativeToRoot = path.relative(rootDir, resolvedPath);

  if (relativeToRoot.startsWith('..' + path.sep) || path.isAbsolute(relativeToRoot)) {
    throw new Error(`CRITICAL_ASSETS points outside the repository: ${asset}`);
  }
  if (!fs.statSync(resolvedPath).isFile()) {
    throw new Error(`CRITICAL_ASSETS entry is not a file: ${asset}`);
  }
  return resolvedPath;
}

function readAssetForHash(filePath) {
  const contents = fs.readFileSync(filePath);
  if (!TEXT_ASSET_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    return contents;
  }
  return Buffer.from(contents.toString('utf8').replace(/\r\n/g, '\n'));
}

function calculateAssetsHash(rootDir, assets) {
  const hash = crypto.createHash('sha256');
  assets.forEach((asset) => {
    hash.update(asset);
    hash.update('\0');
    hash.update(readAssetForHash(resolveAssetPath(rootDir, asset)));
    hash.update('\0');
  });
  return hash.digest('hex');
}

function cacheNameForHash(hash) {
  return `gsoc-finder-${hash.slice(0, 16)}`;
}

function inspectServiceWorker(rootDir, swPath) {
  const source = fs.readFileSync(swPath, 'utf8');
  const cacheNameMatch = source.match(CACHE_NAME_PATTERN);
  if (!cacheNameMatch) {
    throw new Error('Could not find CACHE_NAME in sw.js');
  }

  const assets = parseCriticalAssets(source);
  const actualHash = calculateAssetsHash(rootDir, assets);
  const storedHash = source.match(HASH_LINE_PATTERN)?.[1] || '';
  const cacheName = cacheNameMatch[1];
  const expectedCacheName = cacheNameForHash(actualHash);

  return {
    source,
    actualHash,
    storedHash,
    cacheName,
    expectedCacheName,
    valid: storedHash === actualHash && cacheName === expectedCacheName
  };
}

function writeServiceWorkerMetadata(swPath, inspection) {
  const hashLine = `// assets-hash: ${inspection.actualHash}`;
  let source = inspection.source;

  if (HASH_LINE_PATTERN.test(source)) {
    source = source.replace(HASH_LINE_PATTERN, hashLine);
  } else {
    source = source.replace(CACHE_NAME_PATTERN, `${hashLine}\n$&`);
  }
  source = source.replace(
    CACHE_NAME_PATTERN,
    `const CACHE_NAME = '${inspection.expectedCacheName}';`
  );
  fs.writeFileSync(swPath, source);
}

function checkServiceWorker({ rootDir = ROOT_DIR, swPath = SW_PATH, write = false } = {}) {
  let inspection = inspectServiceWorker(rootDir, swPath);
  if (write && !inspection.valid) {
    writeServiceWorkerMetadata(swPath, inspection);
    inspection = inspectServiceWorker(rootDir, swPath);
  }
  return inspection;
}

function main(args) {
  const unknownArgs = args.filter((arg) => arg !== '--write');
  if (unknownArgs.length > 0) {
    throw new Error(`Unknown argument: ${unknownArgs[0]}`);
  }

  const write = args.includes('--write');
  const result = checkServiceWorker({ write });
  if (!result.valid) {
    console.error('Service worker cache metadata is stale.');
    console.error(`Recorded assets hash: ${result.storedHash || '(missing)'}`);
    console.error(`Current assets hash:  ${result.actualHash}`);
    console.error(`Current CACHE_NAME:   ${result.cacheName}`);
    console.error(`Expected CACHE_NAME:  ${result.expectedCacheName}`);
    console.error('Run "npm run check:sw-cache -- --write", then commit the updated sw.js.');
    process.exitCode = 1;
    return;
  }

  console.log(write
    ? `Updated service worker cache metadata: ${result.cacheName}`
    : `Service worker cache metadata is current: ${result.cacheName}`);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Service worker cache check failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  cacheNameForHash,
  calculateAssetsHash,
  checkServiceWorker,
  inspectServiceWorker,
  parseCriticalAssets
};
