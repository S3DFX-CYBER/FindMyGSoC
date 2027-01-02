/* eslint-env node */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ORGS = require('../scripts/orgs.js');

// The validator resolves data/ relative to itself, so run a copy beside fixtures.
function validate(t, files, args = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'org-keys-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'data'));
  for (const name of ['validate-generated-data.js', 'orgs.js']) {
    fs.copyFileSync(path.join(__dirname, '../scripts', name), path.join(root, 'scripts', name));
  }
  for (const [name, data] of Object.entries(files)) {
    fs.writeFileSync(path.join(root, 'data', name), JSON.stringify(data));
  }
  return spawnSync(process.execPath, [path.join(root, 'scripts/validate-generated-data.js'), ...args], {
    encoding: 'utf8',
  });
}

const ONLY = ['--only=project-facts,projects'];
const known = ORGS[0].name;

test('accepts known organisation keys and _meta', (t) => {
  const result = validate(t, {
    'project-facts.json': { [known]: {} },
    'projects-2026.json': { _meta: {}, [known]: [] },
  }, ONLY);
  assert.strictEqual(result.status, 0, result.stderr);
});

test('rejects unknown keys in project facts and projects', (t) => {
  const result = validate(t, {
    'project-facts.json': { 'No Such Org': {} },
    'projects-2026.json': { 'Renamed Org': [] },
  }, ONLY);
  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /project-facts\.json:No Such Org - unknown organisation/);
  assert.match(result.stderr, /projects-2026\.json:Renamed Org - unknown organisation/);
});

test('rejects unknown keys in mentors', (t) => {
  // The other datasets are absent here, so match the specific message.
  const result = validate(t, { 'mentors.json': { 'No Such Org': {} } });
  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /mentors\.json:No Such Org - unknown organisation/);
});
