const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { compareSources, extractAppScript, extractFunctions } = require('../scripts/check-app-drift.js');

const ROOT = path.join(__dirname, '..');
const NO_ALLOWANCES = new Map();

function page(script) {
  return `<html>\n<script>\nfunction unrelated() {}\n</script>\n<script>\nfunction renderOrgs() {}\n${script}\n</script>\n</html>`;
}

function driftedNames(inline, mirror, allowed = NO_ALLOWANCES) {
  return compareSources(page(inline), `function renderOrgs() {}\n${mirror}`, allowed)
    .drifted.map(({ name }) => name);
}

test('reports a function whose logic differs, with the line in each file', () => {
  const result = compareSources(
    page('function limit() { return 3; }'),
    'function renderOrgs() {}\nfunction limit() { return 4; }',
    NO_ALLOWANCES
  );
  assert.deepStrictEqual(result.drifted, [{ name: 'limit', inlineLine: 7, mirrorLine: 2 }]);
});

test('ignores comments, whitespace, quotes, semicolons and trailing commas', () => {
  assert.deepStrictEqual(driftedNames(
    '  function a(x){\n    // inline note\n    return go({ k: "v", n: [x,], })\n  }',
    "function a(x) {\n  /* mirror note */\n  return go({ k: 'v', n: [x] });\n}"
  ), []);
});

test('ignores template indentation but not template text', () => {
  assert.deepStrictEqual(driftedNames('const a = () => `<p>\n      hi</p>`;', 'const a = () => `<p>\n  hi</p>`;'), []);
  assert.deepStrictEqual(driftedNames('const a = () => `<p>hi</p>`;', 'const a = () => `<p>bye</p>`;'), ['a']);
});

test('treats a declaration and a globalThis assignment as the same function', () => {
  assert.deepStrictEqual(driftedNames('globalThis.a = function(x) { return x; };', 'function a(x) { return x; }'), []);
});

test('distinguishes async functions from sync ones', () => {
  assert.deepStrictEqual(driftedNames('async function a() { go(); }', 'function a() { go(); }'), ['a']);
});

test('is not fooled by braces in strings, comments, regexes or templates', () => {
  const tricky = [
    'function tricky(s) {',
    "  const a = '}'; // }",
    '  /* } */',
    '  const b = s.replace(/[}/"]/g, "{");',
    '  const c = `} ${s ? `{${{ k: 1 }.k}` : "}"} {`;',
    '  return a + b + c.length / 2 / 1;',
    '}'
  ].join('\n');
  const functions = extractFunctions(`${tricky}\nfunction after() {}`);
  assert.deepStrictEqual([...functions.keys()], ['tricky', 'after']);
  assert.deepStrictEqual(driftedNames(tricky, tricky.replace('/ 2', '/ 3')), ['tricky']);
});

test('only looks at top-level functions', () => {
  const source = 'function outer() { function inner() {} }\n(function() { function hidden() {} })();';
  assert.deepStrictEqual([...extractFunctions(source).keys()], ['outer']);
});

test('skips allowed drift and flags allowances that are no longer needed', () => {
  const allowed = new Map([['a', 'reason'], ['b', 'reason']]);
  const result = compareSources(
    page('function a() { return 1; }\nfunction b() {}'),
    'function a() { return 2; }\nfunction b() {}',
    allowed
  );
  assert.deepStrictEqual(result.drifted, []);
  assert.deepStrictEqual(result.allowed, ['a']);
  assert.deepStrictEqual(result.staleAllowances, ['b']);
});

test('fails loudly when the app script cannot be identified', () => {
  assert.throws(() => extractAppScript('<script>function other() {}</script>'), /found 0/);
});

test('catches a divergence introduced into the real files', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const mirror = fs.readFileSync(path.join(ROOT, 'src/js/app.js'), 'utf8');
  // Give both files the same new function, then change only the mirror.
  const probe = 'function driftProbe(value) { return value > 1; }\n';
  const inlineWithProbe = html.replace('function renderOrgs(', `${probe}function renderOrgs(`);
  const names = (mirrorProbe) => compareSources(inlineWithProbe, `${mirror}\n${mirrorProbe}`)
    .drifted.map(({ name }) => name);

  assert.ok(!names(probe).includes('driftProbe'));
  assert.ok(names(probe.replace('> 1', '>= 1')).includes('driftProbe'));
});
