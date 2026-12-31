#!/usr/bin/env node
/* eslint-env node */

/*
 * index.html carries the app script that users run; src/js/app.js mirrors it and
 * is what the tests import. This reports functions that exist in both but no
 * longer do the same thing.
 *
 * Report-only by default, because the two files had already drifted when the
 * check was added. Pass --strict to exit 1 when anything has drifted.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const HTML_PATH = path.join(ROOT_DIR, 'index.html');
const MIRROR_PATH = path.join(ROOT_DIR, 'src', 'js', 'app.js');

// index.html has many inline scripts. Only the app one defines this function.
const APP_SCRIPT_MARKER = 'renderOrgs';

/*
 * Functions that are meant to differ, as name -> reason. This is for permanent,
 * deliberate differences only. Drift that should be fixed stays in the report.
 */
const ALLOWED_DRIFT = new Map([
  ['updateThemeIcon', 'the mirror guards classList.contains because the test DOM stubs may omit it']
]);

const IDENTIFIER_START = /[\p{L}\p{Nl}$_#]/u;
const IDENTIFIER_PART = /[\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}$_#]/u;
const OPENERS = new Set(['(', '[', '{']);
const CLOSERS = new Set([')', ']', '}']);
// A slash after one of these words starts a regex; after any other word it divides.
const REGEX_KEYWORDS = new Set([
  'await', 'case', 'delete', 'do', 'else', 'in', 'instanceof', 'new', 'of',
  'return', 'throw', 'typeof', 'void', 'yield'
]);

function startsRegex(previous) {
  if (!previous) return true;
  if (previous.type === 'word') return REGEX_KEYWORDS.has(previous.value);
  if (previous.type !== 'punctuator') return false;
  return !CLOSERS.has(previous.value);
}

function endOfString(source, start) {
  const quote = source[start];
  for (let index = start + 1; index < source.length; index += 1) {
    if (source[index] === '\\') index += 1;
    else if (source[index] === quote) return index + 1;
    else if (source[index] === '\n') break;
  }
  throw new Error('Unterminated string');
}

function endOfRegex(source, start) {
  let inClass = false;
  for (let index = start + 1; index < source.length; index += 1) {
    const character = source[index];
    if (character === '\\') index += 1;
    else if (character === '\n') break;
    else if (character === '[') inClass = true;
    else if (character === ']') inClass = false;
    else if (character === '/' && !inClass) return endOfWord(source, index + 1);
  }
  throw new Error('Unterminated regular expression');
}

function endOfWord(source, start) {
  let index = start;
  while (index < source.length && IDENTIFIER_PART.test(source[index])) index += 1;
  return index;
}

function endOfNumber(source, start) {
  let index = start;
  while (index < source.length && /[\w.]/.test(source[index])) index += 1;
  return index;
}

function endOfComment(source, start) {
  const isLine = source[start + 1] === '/';
  const end = source.indexOf(isLine ? '\n' : '*/', start + 2);
  if (end === -1) {
    if (isLine) return source.length;
    throw new Error('Unterminated comment');
  }
  return isLine ? end : end + 2;
}

// Reads literal template text up to the closing backtick or the next `${`.
function readTemplateText(source, start) {
  for (let index = start; index < source.length; index += 1) {
    if (source[index] === '\\') index += 1;
    else if (source[index] === '`') return { end: index, next: index + 1, closed: true };
    else if (source.startsWith('${', index)) return { end: index, next: index + 2, closed: false };
  }
  throw new Error('Unterminated template literal');
}

// 'a' and "a" are the same string, so the token holds the contents, not the quotes.
function stringValue(raw) {
  return raw.slice(1, -1).replace(/\\(['"])/g, '$1');
}

function tokenize(source) {
  const tokens = [];
  // One entry per open brace: true when it was opened by `${` in a template.
  const braces = [];
  let index = 0;

  const push = (type, value, start) => tokens.push({ type, value, start });
  const pushTemplateText = (start) => {
    const text = readTemplateText(source, start);
    // The inline script is indented deeper, so only the presence of space counts.
    push('template', source.slice(start, text.end).replace(/\s+/g, ' '), start);
    if (text.closed) {
      push('templateEnd', '`', text.end);
    } else {
      push('punctuator', '{', text.end);
      braces.push(true);
    }
    index = text.next;
  };

  while (index < source.length) {
    const start = index;
    const character = source[index];
    const next = source[index + 1];

    if (/\s/.test(character)) {
      index += 1;
    } else if (character === '/' && (next === '/' || next === '*')) {
      index = endOfComment(source, start);
    } else if (character === "'" || character === '"') {
      index = endOfString(source, start);
      push('string', stringValue(source.slice(start, index)), start);
    } else if (character === '`') {
      pushTemplateText(start + 1);
    } else if (character === '/' && startsRegex(tokens.at(-1))) {
      index = endOfRegex(source, start);
      push('regex', source.slice(start, index), start);
    } else if (IDENTIFIER_START.test(character)) {
      index = endOfWord(source, start);
      push('word', source.slice(start, index), start);
    } else if (/\d/.test(character) || (character === '.' && /\d/.test(next))) {
      index = endOfNumber(source, start);
      push('number', source.slice(start, index), start);
    } else {
      index += 1;
      push('punctuator', character, start);
      if (character === '{') braces.push(false);
      if (character === '}' && braces.pop()) pushTemplateText(index);
    }
  }
  return tokens;
}

function isPunctuator(token, value) {
  return token?.type === 'punctuator' && token.value === value;
}

function isWord(token, value) {
  return token?.type === 'word' && token.value === value;
}

// Index of the bracket that closes the one at `open`.
function closingIndex(tokens, open) {
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    if (tokens[index].type !== 'punctuator') continue;
    if (OPENERS.has(tokens[index].value)) depth += 1;
    if (CLOSERS.has(tokens[index].value)) depth -= 1;
    if (depth === 0) return index;
  }
  throw new Error('Unbalanced brackets');
}

// Reads `name` from `name =` or `globalThis.name =`, plus where the value starts.
function readAssignment(tokens, index) {
  const first = tokens[index];
  let nameIndex = -1;
  if (isWord(first, 'const') || isWord(first, 'let') || isWord(first, 'var')) {
    nameIndex = index + 1;
  } else if ((isWord(first, 'globalThis') || isWord(first, 'window')) && isPunctuator(tokens[index + 1], '.')) {
    nameIndex = index + 2;
  }
  const isAssignment = nameIndex !== -1
    && tokens[nameIndex]?.type === 'word'
    && isPunctuator(tokens[nameIndex + 1], '=')
    && !isPunctuator(tokens[nameIndex + 2], '=');
  return isAssignment ? { name: tokens[nameIndex].value, valueIndex: nameIndex + 2 } : null;
}

function arrowBodyEnd(tokens, bodyIndex) {
  if (isPunctuator(tokens[bodyIndex], '{')) return closingIndex(tokens, bodyIndex);
  for (let index = bodyIndex; index < tokens.length; index += 1) {
    if (isPunctuator(tokens[index], ';')) return index - 1;
    if (tokens[index].type === 'punctuator' && OPENERS.has(tokens[index].value)) {
      index = closingIndex(tokens, index);
    }
  }
  throw new Error('An arrow function without braces must end with a semicolon');
}

/*
 * Reads the function starting at `index`, or returns null. `parts` leaves out the
 * name and the function keyword, so `function a() {}` and `globalThis.a =
 * function() {}` compare as equal.
 */
function readFunction(tokens, index) {
  let cursor = index;
  const prefix = [];
  if (isWord(tokens[cursor], 'async')) {
    prefix.push(tokens[cursor]);
    cursor += 1;
  }

  if (isWord(tokens[cursor], 'function')) {
    cursor += 1;
    if (isPunctuator(tokens[cursor], '*')) {
      prefix.push(tokens[cursor]);
      cursor += 1;
    }
    const name = tokens[cursor].type === 'word' ? tokens[cursor].value : '';
    if (name) cursor += 1;
    const end = closingIndex(tokens, closingIndex(tokens, cursor) + 1);
    return { name, end, parts: [...prefix, ...tokens.slice(cursor, end + 1)] };
  }

  const paramsEnd = isPunctuator(tokens[cursor], '(') ? closingIndex(tokens, cursor) : cursor;
  if (!isPunctuator(tokens[paramsEnd + 1], '=') || !isPunctuator(tokens[paramsEnd + 2], '>')) return null;
  const end = arrowBodyEnd(tokens, paramsEnd + 3);
  return { name: '', end, parts: [...prefix, ...tokens.slice(cursor, end + 1)] };
}

// Semicolons and trailing commas are style here, so neither counts as drift.
function fingerprint(parts) {
  const significant = parts.filter((token, index) => {
    if (isPunctuator(token, ';')) return false;
    const next = parts[index + 1];
    return !(isPunctuator(token, ',') && next?.type === 'punctuator' && CLOSERS.has(next.value));
  });
  return JSON.stringify(significant.map((token) => [token.type, token.value]));
}

function lineAt(source, position) {
  return source.slice(0, position).split('\n').length;
}

/*
 * Maps each top-level function name to its line and fingerprint. When a name is
 * defined twice the later one wins, as it does in the browser.
 */
function extractFunctions(source) {
  const tokens = tokenize(source);
  const functions = new Map();

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const assignment = readAssignment(tokens, index);
    const isDeclaration = isWord(token, 'function')
      || (isWord(token, 'async') && isWord(tokens[index + 1], 'function'));

    if (assignment || isDeclaration) {
      const found = readFunction(tokens, assignment ? assignment.valueIndex : index);
      if (found) {
        const name = assignment ? assignment.name : found.name;
        // A name is missing for `element.onclick = function() {}`, which cannot be matched up.
        if (name) {
          functions.set(name, {
            line: lineAt(source, token.start),
            fingerprint: fingerprint(found.parts)
          });
        }
        index = found.end;
      }
    } else if (token.type === 'punctuator' && OPENERS.has(token.value)) {
      // Anything inside brackets is nested, so it is not top level.
      index = closingIndex(tokens, index);
    }
  }
  return functions;
}

// Returns the app script and how many lines of HTML come before it.
function extractAppScript(html) {
  const matches = [];
  let cursor = html.indexOf('<script>');
  while (cursor !== -1) {
    const start = cursor + '<script>'.length;
    const end = html.indexOf('</script>', start);
    if (end === -1) break;
    const source = html.slice(start, end);
    if (source.includes(`function ${APP_SCRIPT_MARKER}(`)) {
      matches.push({ source, lineOffset: lineAt(html, start) - 1 });
    }
    cursor = html.indexOf('<script>', end);
  }
  if (matches.length !== 1) {
    throw new Error(`Expected one inline script defining ${APP_SCRIPT_MARKER}, found ${matches.length}`);
  }
  return matches[0];
}

function compareSources(html, mirrorSource, allowedDrift = ALLOWED_DRIFT) {
  const script = extractAppScript(html);
  const inline = extractFunctions(script.source);
  const mirror = extractFunctions(mirrorSource);
  const shared = [...inline.keys()].filter((name) => mirror.has(name));
  if (shared.length === 0) throw new Error('Found no functions in common');

  const differing = shared.filter((name) => inline.get(name).fingerprint !== mirror.get(name).fingerprint);
  return {
    sharedCount: shared.length,
    allowed: differing.filter((name) => allowedDrift.has(name)),
    drifted: differing.filter((name) => !allowedDrift.has(name)).map((name) => ({
      name,
      inlineLine: inline.get(name).line + script.lineOffset,
      mirrorLine: mirror.get(name).line
    })),
    // An entry nobody needs would hide real drift later.
    staleAllowances: [...allowedDrift.keys()].filter((name) => !differing.includes(name))
  };
}

function main(args) {
  const unknownArg = args.find((arg) => arg !== '--strict');
  if (unknownArg) throw new Error(`Unknown argument: ${unknownArg}`);

  const result = compareSources(fs.readFileSync(HTML_PATH, 'utf8'), fs.readFileSync(MIRROR_PATH, 'utf8'));
  console.log(`${result.drifted.length} of ${result.sharedCount} shared functions have drifted between index.html and src/js/app.js.`);
  result.drifted.forEach(({ name, inlineLine, mirrorLine }) => {
    console.log(`  ${name} (index.html:${inlineLine}, src/js/app.js:${mirrorLine})`);
  });
  result.allowed.forEach((name) => {
    console.log(`Allowed: ${name}, ${ALLOWED_DRIFT.get(name)}.`);
  });
  result.staleAllowances.forEach((name) => {
    console.log(`Remove ${name} from ALLOWED_DRIFT: it no longer differs.`);
  });

  if (args.includes('--strict')) {
    if (result.drifted.length > 0) process.exitCode = 1;
  } else if (result.drifted.length > 0) {
    console.log('Report only: this does not fail the build. If your change touched one of these, update both files.');
  }
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`App drift check failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { compareSources, extractAppScript, extractFunctions };
