const test = require('node:test');
const assert = require('node:assert');

// Mock browser globals for Node.js test environment
globalThis.window = {};
globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {}
};
globalThis.sessionStorage = {
  getItem: () => null,
  setItem: () => {}
};

// Stub DOM elements for issues page
const mockElements = {
  issuesLastUpdated: { textContent: '' },
  issuesContainer: { innerHTML: '' }
};

const stubGrid = {
  innerHTML: '',
  appendChild: function(node) {
    this.nodes.push(node);
  },
  nodes: []
};

globalThis.document = {
  documentElement: {
    classList: {
      toggle: () => {}
    }
  },
  getElementById: (id) => mockElements[id] || null,
  querySelector: (sel) => {
    if (sel === '#issues .grid') return stubGrid;
    return null;
  },
  querySelectorAll: () => [],
  addEventListener: () => {},
  createElement: (tag) => ({
    className: '',
    innerHTML: '',
    onclick: null
  })
};

// Mock fetch
globalThis.fetch = async (url) => {
  return {
    ok: true,
    json: async () => ({
      updated_at: new Date().toISOString(),
      issues: [
        {
          title: 'Fix alignment in navigation <img src=x onerror=alert(1)>',
          repo: 'django/django',
          url: 'https://github.com/django/django/issues/1',
          labels: ['good first issue', '<script>alert(1)</script>'],
          comments: 2
        }
      ]
    })
  };
};

// Set up global ORGS
globalThis.ORGS = require('../src/js/org.js');

// Import the module
require('../src/js/skillExtractor.js');
const { renderGoodFirstIssues, fetchGH } = require('../src/js/app.js');

test('renderGoodFirstIssues fetches and renders issue cards successfully', async () => {
  stubGrid.nodes = [];
  await renderGoodFirstIssues();

  assert.strictEqual(stubGrid.nodes.length, 1);
  const card = stubGrid.nodes[0];
  assert.ok(card.innerHTML.includes('Fix alignment in navigation'));
  assert.ok(card.innerHTML.includes('django/django'));
  assert.ok(!card.innerHTML.includes('<img src=x'));
  assert.ok(!card.innerHTML.includes('<script>'));
  assert.ok(card.innerHTML.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('fetchAllIssues preserves existing valid gfi count on data.error and accepts 0 without error', async (t) => {
  const prevFetch = globalThis.fetch;
  const prevGetElementById = globalThis.document.getElementById;

  const orgsWithGithub = globalThis.ORGS.filter(o => o.github);
  assert.ok(orgsWithGithub.length >= 2);
  const orgWithError = orgsWithGithub[0];
  const orgWithZero = orgsWithGithub[1];
  const prevGhStates = orgsWithGithub.map(o => o._gh);

  t.after(() => {
    globalThis.fetch = prevFetch;
    globalThis.document.getElementById = prevGetElementById;
    orgsWithGithub.forEach((o, idx) => {
      if (prevGhStates[idx] === undefined) delete o._gh;
      else o._gh = prevGhStates[idx];
    });
  });

  orgWithError._gh = { gfi: 5 };
  orgWithZero._gh = { gfi: 3 };

  const dummyEl = () => ({
    style: {},
    textContent: '',
    innerHTML: '',
    value: '',
    disabled: false,
    classList: { toggle: () => {}, add: () => {}, remove: () => {} },
    appendChild: () => {}
  });
  const elements = {
    fetchIssuesBtn: dummyEl(),
    fetchIssuesSpin: dummyEl(),
    fetchIssuesTxt: dummyEl(),
    issuesContainer: dummyEl()
  };
  globalThis.document.getElementById = (id) => elements[id] || dummyEl();

  globalThis.fetch = async (url) => {
    if (url.includes(encodeURIComponent(orgWithError.github))) {
      return {
        ok: true,
        json: async () => ({ total: 0, items: [], error: 'GitHub 403' })
      };
    }
    if (url.includes(encodeURIComponent(orgWithZero.github))) {
      return {
        ok: true,
        json: async () => ({ total: 0, items: [] })
      };
    }
    return {
      ok: true,
      json: async () => ({ total: 2, items: [] })
    };
  };

  await globalThis.fetchAllIssues();

  assert.strictEqual(orgWithError._gh.gfi, 5);
  assert.strictEqual(orgWithZero._gh.gfi, 0);
});

test('fetchGH does not cache activity unknown and retries on subsequent calls', async (t) => {
  const prevFetch = globalThis.fetch;
  const prevSetItem = globalThis.localStorage.setItem;
  const stored = {};
  globalThis.localStorage.setItem = (k, v) => { stored[k] = v; };

  t.after(() => {
    globalThis.fetch = prevFetch;
    globalThis.localStorage.setItem = prevSetItem;
  });

  let callCount = 0;
  globalThis.fetch = async () => {
    callCount++;
    if (callCount === 1) {
      return {
        ok: true,
        json: async () => ({ stars: 42, activity: 'unknown', lastCommit: '—' })
      };
    }
    return {
      ok: true,
      json: async () => ({ stars: 42, activity: 'active', lastCommit: 'Today' })
    };
  };

  const first = await fetchGH('org/unknown-retry');
  assert.strictEqual(first.activity, 'unknown');
  assert.strictEqual(callCount, 1);
  assert.strictEqual(stored.gaf_ghc, undefined);

  const second = await fetchGH('org/unknown-retry');
  assert.strictEqual(second.activity, 'active');
  assert.strictEqual(callCount, 2);
  assert.ok(stored.gaf_ghc);

  const third = await fetchGH('org/unknown-retry');
  assert.strictEqual(third.activity, 'active');
  assert.strictEqual(callCount, 2);
});
