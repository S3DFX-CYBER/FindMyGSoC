#!/usr/bin/env node
/* eslint-env node */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const SW_PATH = path.join(ROOT_DIR, 'sw.js');
const HASH_LINE_PREFIX = '// assets-hash:';
const CACHE_NAME_PATTERN = /const CACHE_NAME\s*=\s*'([^']+)';/;
const TEXT_ASSET_EXTENSIONS = new Set(['.css', '.html', '.js', '.json', '.mjs', '.txt', '.xml']);

function updateQuoteState(character, quote, escaped) {
  if (escaped) return { quote, escaped: false };
  if (character === '\\') return { quote, escaped: true };
  return { quote: character === quote ? '' : quote, escaped: false };
}

function criticalAssetsBody(source) {
  const declarationIndex = source.indexOf('const CRITICAL_ASSETS');
  const openingBracketIndex = source.indexOf('[', declarationIndex);
  if (declarationIndex === -1 || openingBracketIndex === -1) {
    throw new Error('Could not find CRITICAL_ASSETS in sw.js');
  }

  let quote = '';
  let escaped = false;
  let lineComment = false;
  for (let index = openingBracketIndex + 1; index < source.length; index += 1) {
    const character = source[index];
    const nextCharacter = source[index + 1];

    if (lineComment) {
      lineComment = character !== '\n';
      continue;
    }
    if (quote) {
      ({ quote, escaped } = updateQuoteState(character, quote, escaped));
      continue;
    }
    if (character === '/' && nextCharacter === '/') {
      lineComment = true;
      index += 1;
    } else if (character === "'" || character === '"') {
      quote = character;
    } else if (character === ']') {
      const semicolonIndex = source.indexOf(';', index + 1);
      const initializerSuffix = semicolonIndex === -1
        ? source.slice(index + 1)
        : source.slice(index + 1, semicolonIndex);
      if (semicolonIndex === -1 || initializerSuffix.trim()) {
        throw new Error('CRITICAL_ASSETS must be a literal array');
      }
      return source.slice(openingBracketIndex + 1, index);
    }
  }

  throw new Error('Could not find the end of CRITICAL_ASSETS in sw.js');
}

function parseCriticalAssets(source) {
  const assets = [];
  criticalAssetsBody(source).split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//')) return;

    const quote = trimmed[0];
    const closingQuoteIndex = quote === "'" || quote === '"'
      ? trimmed.indexOf(quote, 1)
      : -1;
    let remainder = closingQuoteIndex > 1
      ? trimmed.slice(closingQuoteIndex + 1).trimStart()
      : '';
    if (remainder.startsWith(',')) remainder = remainder.slice(1).trimStart();

    if (closingQuoteIndex <= 1 || (remainder && !remainder.startsWith('//'))) {
      throw new Error(`Unsupported CRITICAL_ASSETS entry: ${trimmed}`);
    }
    assets.push(trimmed.slice(1, closingQuoteIndex));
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
  return Buffer.from(contents.toString('utf8').replaceAll('\r\n', '\n'));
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
  const existingHashLine = source
    .split(/\r?\n/)
    .find((line) => line.startsWith(HASH_LINE_PREFIX));
  const storedHash = existingHashLine?.slice(HASH_LINE_PREFIX.length).trim() || '';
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
  const existingHashLine = source
    .split(/\r?\n/)
    .find((line) => line.startsWith(HASH_LINE_PREFIX));

  if (existingHashLine !== undefined) {
    source = source.replace(existingHashLine, hashLine);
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
