#!/usr/bin/env node
/* eslint-env node */

/*
 * index.html carries the app script that users run; src/js/app.js mirrors it and
 * is what the tests import. This reports functions that exist in both but no
 * longer do the same thing.
 *
 * Report-only by default, because the two files had already drifted when the
 * check was added. Pass --strict to exit 1 on drift that is not allowed below.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
// Already a dev dependency. Its public API exposes the parser, so none is added.
const { Linter } = require('eslint');

const ROOT_DIR = path.resolve(__dirname, '..');

// Attribute values may contain `>`, so quoted ones are skipped whole.
const SCRIPT_TAG = /<script(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>/g;

// index.html has many inline scripts. Only the app one defines this function.
const APP_SCRIPT_MARKER = /\bfunction\s+renderOrgs\s*\(/;

/*
 * Functions that are meant to differ. This is for permanent, deliberate
 * differences only; drift that should be fixed stays in the report. The id is the
 * one printed in the report. It covers both copies, so changing either one brings
 * the function back into the report.
 */
const ALLOWED_DRIFT = new Map([
  ['updateThemeIcon', {
    id: '4813529febdf',
    reason: 'the mirror guards classList.contains because the test DOM stubs may omit it'
  }]
]);

const POSITION_KEYS = new Set(['end', 'loc', 'parent', 'range', 'start']);
const FUNCTION_TYPES = new Set(['ArrowFunctionExpression', 'FunctionDeclaration', 'FunctionExpression']);
const GLOBAL_OBJECTS = new Set(['globalThis', 'window']);

function parse(source, label) {
  const linter = new Linter();
  const messages = linter.verify(
    source,
    { parserOptions: { ecmaVersion: 'latest', sourceType: 'script' } },
    { allowInlineConfig: false }
  );
  const fatal = messages.find((message) => message.fatal);
  if (fatal) throw new Error(`Could not parse ${label}, line ${fatal.line}: ${fatal.message}`);
  return linter.getSourceCode().ast;
}

// The inline script sits deeper in its file, so drop the function's own indent.
function dedentTemplate(text, indent) {
  return text.replace(/\n[ \t]*/g, (lineStart) => `\n${lineStart.slice(1 + indent)}`);
}

/*
 * Copies a syntax tree without the details that cannot change behaviour. The
 * parser has already dropped comments, spacing, optional semicolons and trailing
 * commas, and has decoded string literals.
 */
function simplify(node, indent) {
  if (Array.isArray(node)) {
    return node
      .filter((item) => item?.type !== 'EmptyStatement')
      .map((item) => simplify(item, indent));
  }
  if (!node || typeof node !== 'object') return node;
  if (node.type === 'TemplateElement') return { template: dedentTemplate(node.value.raw, indent) };
  if (node.type === 'Literal') {
    // JSON has no bigint or Infinity, so keep the type next to the printed value.
    return node.regex ? { regex: node.regex } : { literal: typeof node.value, value: String(node.value) };
  }
  return Object.fromEntries(Object.entries(node)
    .filter(([key]) => !POSITION_KEYS.has(key))
    .map(([key, value]) => [key, simplify(value, indent)]));
}

// `function a() {}` and `globalThis.a = function() {}` count as the same function.
function fingerprint(node, indent) {
  const type = node.type === 'ArrowFunctionExpression' ? 'arrow' : 'function';
  return JSON.stringify({ ...simplify(node, indent), type, id: null });
}

function assignedName(target) {
  if (target.type === 'Identifier') return target.name;
  const isGlobalProperty = target.type === 'MemberExpression'
    && !target.computed
    && GLOBAL_OBJECTS.has(target.object.name);
  return isGlobalProperty ? target.property.name : null;
}

// Lists the [name, value] pairs that a top-level statement binds.
function bindings(statement) {
  if (statement.type === 'FunctionDeclaration') return [[statement.id.name, statement]];
  if (statement.type === 'VariableDeclaration') {
    return statement.declarations.map(({ id, init }) => [assignedName(id), init]);
  }
  const { expression } = statement;
  if (expression?.type === 'AssignmentExpression' && expression.operator === '=') {
    return [[assignedName(expression.left), expression.right]];
  }
  return [];
}

/*
 * Maps each top-level function name to its first line and a fingerprint. A name can
 * be bound again by a wrapper that still calls the original, so the fingerprint
 * covers every binding, in the order the browser applies them: declarations first.
 * Of several declarations only the last ever runs, so the others are left out.
 */
function extractFunctions(source, label = 'source') {
  const { body } = parse(source, label);
  const isDeclaration = (statement) => statement.type === 'FunctionDeclaration';
  const ordered = [...body.filter(isDeclaration), ...body.filter((statement) => !isDeclaration(statement))];

  const lines = source.split('\n');
  const functions = new Map();
  ordered.forEach((statement) => {
    bindings(statement).forEach(([name, value]) => {
      if (!name || !FUNCTION_TYPES.has(value?.type)) return;
      const { line } = value.loc.start;
      const indent = lines[line - 1].search(/\S/);
      const earlier = isDeclaration(statement) ? null : functions.get(name);
      functions.set(name, {
        line: earlier?.line ?? line,
        fingerprint: `${earlier?.fingerprint ?? ''}${fingerprint(value, indent)}`
      });
    });
  });
  return functions;
}

// Returns the app script and how many lines of HTML come before it.
function extractAppScript(html) {
  const matches = [];
  const tag = new RegExp(SCRIPT_TAG);
  while (tag.test(html)) {
    const start = tag.lastIndex;
    const end = html.indexOf('</script>', start);
    if (end === -1) break;
    const source = html.slice(start, end);
    if (APP_SCRIPT_MARKER.test(source)) {
      matches.push({ source, lineOffset: html.slice(0, start).split('\n').length - 1 });
    }
    tag.lastIndex = end;
  }
  if (matches.length !== 1) {
    throw new Error(`Expected one inline script defining renderOrgs, found ${matches.length}`);
  }
  return matches[0];
}

function differenceId(inline, mirror) {
  return crypto.createHash('sha256')
    .update(`${inline.fingerprint}\n${mirror.fingerprint}`)
    .digest('hex')
    .slice(0, 12);
}

function compareSources(html, mirrorSource, allowedDrift = ALLOWED_DRIFT) {
  const script = extractAppScript(html);
  const inline = extractFunctions(script.source, 'the app script in index.html');
  const mirror = extractFunctions(mirrorSource, 'src/js/app.js');
  const shared = [...inline.keys()].filter((name) => mirror.has(name));
  if (shared.length === 0) throw new Error('Found no functions in common');

  const differing = shared
    .filter((name) => inline.get(name).fingerprint !== mirror.get(name).fingerprint)
    .map((name) => ({
      name,
      id: differenceId(inline.get(name), mirror.get(name)),
      inlineLine: inline.get(name).line + script.lineOffset,
      mirrorLine: mirror.get(name).line
    }));
  const isAllowed = ({ name, id }) => allowedDrift.get(name)?.id === id;
  const allowed = differing.filter(isAllowed).map(({ name }) => name);
  return {
    sharedCount: shared.length,
    drifted: differing.filter((difference) => !isAllowed(difference)),
    allowed,
    staleAllowances: [...allowedDrift.keys()].filter((name) => !allowed.includes(name))
  };
}

// Prints the report and returns the exit code.
function run(args, { rootDir = ROOT_DIR, allowedDrift = ALLOWED_DRIFT } = {}) {
  const unknownArg = args.find((arg) => arg !== '--strict');
  if (unknownArg) throw new Error(`Unknown argument: ${unknownArg}`);

  const result = compareSources(
    fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8'),
    fs.readFileSync(path.join(rootDir, 'src', 'js', 'app.js'), 'utf8'),
    allowedDrift
  );
  console.log(`${result.drifted.length} of ${result.sharedCount} shared functions have drifted between index.html and src/js/app.js.`);
  result.drifted.forEach(({ name, id, inlineLine, mirrorLine }) => {
    console.log(`  ${name} (index.html:${inlineLine}, src/js/app.js:${mirrorLine}) id ${id}`);
  });
  result.allowed.forEach((name) => {
    console.log(`Allowed: ${name}, ${allowedDrift.get(name).reason}.`);
  });
  result.staleAllowances.forEach((name) => {
    console.log(`The ALLOWED_DRIFT entry for ${name} no longer matches. Remove it, or update its id if the new difference is deliberate.`);
  });

  if (result.drifted.length === 0) return 0;
  if (args.includes('--strict')) return 1;
  console.log('Report only: this does not fail the build. If your change touched one of these, update both files.');
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    console.error(`App drift check failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { compareSources, extractAppScript, extractFunctions, run };
