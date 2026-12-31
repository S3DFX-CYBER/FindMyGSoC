const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { compareSources, extractAppScript, extractFunctions, run } = require('../scripts/check-app-drift.js');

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
  const [{ id, ...location }] = result.drifted;
  assert.match(id, /^[0-9a-f]{12}$/);
  assert.deepStrictEqual(location, { name: 'limit', inlineLine: 7, mirrorLine: 2 });
});

test('ignores comments, whitespace, quotes, semicolons and trailing commas', () => {
  assert.deepStrictEqual(driftedNames(
    '  function a(x){\n    // inline note\n    return go({ k: "v", n: [x,], });\n  }',
    "function a(x) {\n  /* mirror note */\n  return go({ k: 'v', n: [x] });\n}"
  ), []);
});

test('ignores the indentation of the inline script inside templates, but no other template text', () => {
  assert.deepStrictEqual(driftedNames('  const a = () => `<p>\n    hi</p>`;', 'const a = () => `<p>\n  hi</p>`;'), []);
  assert.deepStrictEqual(driftedNames('const a = () => `<p>\n    hi</p>`;', 'const a = () => `<p>\n  hi</p>`;'), ['a']);
  assert.deepStrictEqual(driftedNames('const a = () => `a  b`;', 'const a = () => `a b`;'), ['a']);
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

test('reports small syntax differences that change behaviour', () => {
  const pairs = [
    ['return; 1;', 'return 1;'],
    ['return\n1;', 'return 1;'],
    ['if (x); return 1;', 'if (x) return 1;'],
    ['return [,].length;', 'return [].length;'],
    ['return x + ++y;', 'return x++ + y;'],
    ['return /a/g;', 'return /a/i;'],
    ['return 1n;', 'return "1n";'],
    ['return 1e400;', 'return null;']
  ];
  pairs.forEach(([first, second]) => {
    assert.deepStrictEqual(driftedNames(`function a(x, y) { ${first} }`, `function a(x, y) { ${second} }`), ['a'], first);
  });
});

test('treats equal strings as equal however they are quoted', () => {
  assert.deepStrictEqual(driftedNames(String.raw`function a() { return "\\\""; }`, String.raw`function a() { return '\\"'; }`), []);
});

test('tells regular expressions from division', () => {
  const source = "function a(s) { if (s) /'}/.test(s); }\nfunction b(n) { return n++ / 2; }";
  assert.deepStrictEqual(driftedNames(source, source), []);
  assert.deepStrictEqual(driftedNames(source, source.replace('/ 2', '/ 3')), ['b']);
});

test('finds functions in later declarators, reassignments and arrows without semicolons', () => {
  assert.deepStrictEqual(driftedNames('const z = 0, a = () => 1;', 'const z = 0, a = () => 2;'), ['a']);
  assert.deepStrictEqual(driftedNames('let a = () => 1; a = () => 2;', 'let a = () => 1; a = () => 3;'), ['a']);
  assert.deepStrictEqual(driftedNames('const a = () => 1\nconst b = () => 2', 'const a = () => 1\nconst b = () => 3'), ['b']);
});

test('still compares a function that a later wrapper calls', () => {
  const wrapped = (body) => `function a() { ${body} }\nconst original = a;\na = function() { original(); };`;
  assert.deepStrictEqual(driftedNames(wrapped('go();'), wrapped('go();')), []);
  assert.deepStrictEqual(driftedNames(wrapped('return; go();'), wrapped('go();')), ['a']);
});

test('ignores a declaration that a later one overrides', () => {
  assert.deepStrictEqual(driftedNames('function a() { old(); }\nfunction a() { go(); }', 'function a() { go(); }'), []);
});

test('does not count code earlier on the line as indentation', () => {
  const declaration = 'function a() { return `<p>\n    hi</p>`; }';
  assert.deepStrictEqual(driftedNames(`const x = 0; ${declaration}`, `const x = 0;\n${declaration}`), []);
});

test('only looks at top-level functions', () => {
  const source = 'function outer() { function inner() {} }\n(function() { function hidden() {} })();';
  assert.deepStrictEqual([...extractFunctions(source).keys()], ['outer']);
});

test('allows only the exact difference that was approved', () => {
  const inline = page('function a() { return 1; }\nfunction b() {}');
  const mirror = 'function a() { return 2; }\nfunction b() {}';
  const [{ id }] = compareSources(inline, mirror, NO_ALLOWANCES).drifted;
  const allowed = new Map([['a', { id, reason: 'test' }], ['b', { id: 'unused', reason: 'test' }]]);

  const approved = compareSources(inline, mirror, allowed);
  assert.deepStrictEqual(approved.drifted, []);
  assert.deepStrictEqual(approved.allowed, ['a']);
  assert.deepStrictEqual(approved.staleAllowances, ['b']);

  const changed = compareSources(inline, mirror.replace('2', '3'), allowed);
  assert.deepStrictEqual(changed.drifted.map(({ name }) => name), ['a']);
  assert.deepStrictEqual(changed.staleAllowances, ['a', 'b']);
});

test('finds the app script whatever the spacing or tag attributes, and fails loudly when it cannot', () => {
  assert.match(extractAppScript('<script>function renderOrgs () {}</script>').source, /renderOrgs/);
  const withAttribute = '<script src="a.js"></script>\n<script type="text/javascript">\nfunction renderOrgs() {}</script>';
  assert.strictEqual(extractAppScript(withAttribute).source, '\nfunction renderOrgs() {}');
  const awkwardMarkup = '<scripture></scripture><script data-x=">">function renderOrgs() {}</script>';
  assert.strictEqual(extractAppScript(awkwardMarkup).source, 'function renderOrgs() {}');
  assert.throws(() => extractAppScript('<script>function other() {}</script>'), /found 0/);
});

test('fails when either copy cannot be parsed', () => {
  const valid = 'function renderOrgs() {}';
  assert.throws(() => compareSources('<script>function renderOrgs() {</script>', valid), /Could not parse the app script/);
  assert.throws(() => compareSources(page(''), 'function renderOrgs() {'), /Could not parse src\/js\/app\.js/);
});

test('drift exits 0 by default and 1 with --strict', (t) => {
  t.mock.method(console, 'log', () => {});
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-drift-'));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(rootDir, 'src', 'js'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'index.html'), page('function a() { return 1; }'));
  const mirrorPath = path.join(rootDir, 'src', 'js', 'app.js');
  const options = { rootDir, allowedDrift: NO_ALLOWANCES };

  fs.writeFileSync(mirrorPath, 'function renderOrgs() {}\nfunction a() { return 2; }');
  assert.strictEqual(run([], options), 0);
  assert.strictEqual(run(['--strict'], options), 1);

  fs.writeFileSync(mirrorPath, 'function renderOrgs() {}\nfunction a() { return 1; }');
  assert.strictEqual(run(['--strict'], options), 0);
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
