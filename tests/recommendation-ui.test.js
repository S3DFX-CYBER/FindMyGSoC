const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// Stub DOM elements in the same style as tests/modal.test.js
class StubElement {
  constructor(id, tag = 'div') {
    this.id = id;
    this.tagName = tag.toUpperCase();
    this.innerHTML = '';
    this.textContent = '';
    this.value = '';
    this.disabled = false;
    this.className = '';
    this.style = {};
    this.dataset = {};
    this.parentElement = null;
    this.children = [];
    this.classes = new Set();
    this.classList = {
      add: (...clsList) => clsList.forEach((cls) => this.classes.add(cls)),
      remove: (...clsList) => clsList.forEach((cls) => this.classes.delete(cls)),
      contains: (cls) => this.classes.has(cls),
      toggle: (cls, force) => {
        if (force !== undefined) {
          if (force) this.classes.add(cls);
          else this.classes.delete(cls);
          return Boolean(force);
        }
        if (this.classes.has(cls)) {
          this.classes.delete(cls);
          return false;
        }
        this.classes.add(cls);
        return true;
      }
    };
    this.listeners = {};
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  addEventListener(event, handler) {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(handler);
  }

  removeEventListener(event, handler) {
    if (!this.listeners[event]) return;
    this.listeners[event] = this.listeners[event].filter((fn) => fn !== handler);
  }

  matches(selector) {
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    if (selector === '[data-bookmark-org]') return 'bookmarkOrg' in this.dataset;
    if (selector === '[data-compare-org]') return 'compareOrg' in this.dataset;
    if (selector === '[data-org-name]') return 'orgName' in this.dataset;
    return false;
  }

  closest(selector) {
    let el = this;
    while (el) {
      if (el.matches(selector)) return el;
      el = el.parentElement;
    }
    return null;
  }

  querySelectorAll(selector) {
    const matches = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) matches.push(child);
        visit(child);
      }
    };
    visit(this);
    return matches;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  async trigger(event, payload = { stopPropagation: () => {} }) {
    const handlers = this.listeners[event] || [];
    for (const handler of handlers) {
      await handler(payload);
    }
  }
}

const mockElements = {
  btnGetRecommendations: new StubElement('btnGetRecommendations', 'button'),
  aiGhUsername: new StubElement('aiGhUsername', 'input'),
  aiResumeText: new StubElement('aiResumeText', 'textarea'),
  aiResumeFile: new StubElement('aiResumeFile', 'input'),
  aiLoadingState: new StubElement('aiLoadingState', 'div'),
  aiErrorState: new StubElement('aiErrorState', 'div'),
  aiResultsContainer: new StubElement('aiResultsContainer', 'div'),
  aiErrorMsg: new StubElement('aiErrorMsg', 'div'),
  aiExportPdfBtn: new StubElement('aiExportPdfBtn', 'button')
};

const documentListeners = {};
const dispatchedEvents = [];

globalThis.document = {
  getElementById: (id) => mockElements[id] || null,
  addEventListener: (event, handler) => {
    if (!documentListeners[event]) documentListeners[event] = [];
    documentListeners[event].push(handler);
  },
  dispatchEvent: (event) => {
    dispatchedEvents.push(event);
    const handlers = documentListeners[event.type] || [];
    for (const handler of handlers) {
      handler(event);
    }
    return true;
  }
};

// Load the module and fire DOMContentLoaded so listeners bind to mockElements
require('../src/js/recommendation-ui.js');
globalThis.document.dispatchEvent({ type: 'DOMContentLoaded' });

async function renderSingleRecommendation(rec) {
  mockElements.aiGhUsername.value = '';
  mockElements.aiResumeText.value = 'Python';
  mockElements.aiResultsContainer.innerHTML = '';
  mockElements.aiResultsContainer.children = [];
  globalThis.compareList = [];
  globalThis.bookmarkedSet = new Set();
  globalThis.extractSkills = () => ['python'];
  globalThis.getRecommendations = () => [rec];

  await mockElements.btnGetRecommendations.trigger('click');
  return mockElements.aiResultsContainer.innerHTML;
}

test('escapes org names with <script> and double quotes even when globalThis.escapeHtml is undefined', async () => {
  const prevEscapeHtml = globalThis.escapeHtml;
  delete globalThis.escapeHtml;

  try {
    assert.strictEqual(typeof globalThis.escapeHtml, 'undefined');

    const maliciousName = 'Acme "Test" <script>alert(1)</script>';
    const expectedEscaped = 'Acme &quot;Test&quot; &lt;script&gt;alert(1)&lt;/script&gt;';

    const html = await renderSingleRecommendation({
      org: {
        name: maliciousName,
        github: 'acme-org/repo',
        cat: 'Web',
        desc: 'Sample description'
      },
      score: 92,
      matchedSkills: ['python'],
      reasons: ['Matches Python']
    });

    assert.ok(html.length > 0, 'resultsContainer.innerHTML should be populated');
    assert.strictEqual(html.includes('<script>'), false, 'raw <script> must not appear in innerHTML');
    assert.strictEqual(html.includes('</script>'), false, 'raw </script> must not appear in innerHTML');
    assert.strictEqual(html.includes(maliciousName), false, 'raw org name must not appear in innerHTML');

    const orgNameAttrs = html.match(/data-org-name="[^"]*"/g) || [];
    assert.strictEqual(orgNameAttrs.length, 2, 'both <img> and <article> should carry data-org-name');
    for (const attr of orgNameAttrs) {
      assert.strictEqual(attr, `data-org-name="${expectedEscaped}"`);
    }

    assert.ok(
      html.includes(`data-bookmark-org="${expectedEscaped}"`),
      'data-bookmark-org should contain the HTML-escaped org name'
    );
    assert.ok(
      html.includes(`data-compare-org="${expectedEscaped}"`),
      'data-compare-org should contain the HTML-escaped org name'
    );
    assert.match(
      html,
      /<h3[^>]*>Acme &quot;Test&quot; &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/h3>/,
      'heading text should contain the HTML-escaped org name'
    );
  } finally {
    if (prevEscapeHtml !== undefined) {
      globalThis.escapeHtml = prevEscapeHtml;
    }
  }
});

test('wires logo <img> onerror to handleRecImgError(this, this.dataset.orgName) and reveals placeholder with uppercased initial', async () => {
  const html = await renderSingleRecommendation({
    org: {
      name: 'django',
      github: 'django/django',
      cat: 'Web',
      desc: 'Python web framework'
    },
    score: 88,
    matchedSkills: ['python'],
    reasons: ['Matches Python']
  });

  assert.match(
    html,
    /<img\b[^>]*data-org-name="django"[^>]*onerror="handleRecImgError\(this, this\.dataset\.orgName\)"/,
    'logo <img> should wire onerror to handleRecImgError(this, this.dataset.orgName)'
  );
  assert.match(
    html,
    /<div class="logo-placeholder hidden\b/,
    'logo placeholder should render hidden by default'
  );

  assert.strictEqual(typeof globalThis.handleRecImgError, 'function');

  const logoWrapper = new StubElement('logoWrapper', 'div');
  const img = new StubElement('logoImg', 'img');
  img.dataset.orgName = 'django';
  const placeholder = new StubElement('logoPlaceholder', 'div');
  placeholder.classList.add('logo-placeholder', 'hidden');
  logoWrapper.appendChild(img);
  logoWrapper.appendChild(placeholder);

  globalThis.handleRecImgError(img, img.dataset.orgName);

  assert.strictEqual(img.style.display, 'none', 'broken logo image should be hidden');
  assert.strictEqual(placeholder.classList.contains('hidden'), false, 'placeholder should drop hidden class');
  assert.strictEqual(placeholder.classList.contains('flex'), true, 'placeholder should add flex class');
  assert.strictEqual(placeholder.textContent, 'D', 'placeholder should display uppercased initial');
});

test('bookmark and compare clicks inside aiResultsContainer call globals with (event, name) and dispatch compareListChanged', async () => {
  const root = path.resolve(__dirname, '..');
  const appSource = fs.readFileSync(path.join(root, 'src/js/app.js'), 'utf8');
  const indexSource = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

  assert.match(appSource, /globalThis\.toggleBookmark\s*=\s*function\s*\(\s*e\s*,\s*name\s*\)/);
  assert.match(appSource, /globalThis\.toggleCompare\s*=\s*function\s*\(\s*e\s*,\s*name\s*\)/);
  assert.match(indexSource, /function\s+toggleBookmark\s*\(\s*e\s*,\s*name\s*\)/);
  assert.match(indexSource, /function\s+toggleCompare\s*\(\s*e\s*,\s*name\s*\)/);

  const resultsContainer = mockElements.aiResultsContainer;
  resultsContainer.children = [];

  const card = new StubElement('recCard', 'article');
  card.dataset.orgName = 'Django';

  const bookmarkBtn = new StubElement('recBookmarkBtn', 'button');
  bookmarkBtn.dataset.bookmarkOrg = 'Django';
  const bookmarkIcon = new StubElement('recBookmarkIcon', 'span');
  bookmarkIcon.classList.add('material-symbols-outlined');
  bookmarkBtn.appendChild(bookmarkIcon);

  const compareBtn = new StubElement('recCompareBtn', 'button');
  compareBtn.dataset.compareOrg = 'Django';

  card.appendChild(bookmarkBtn);
  card.appendChild(compareBtn);
  resultsContainer.appendChild(card);

  const prevToggleBookmark = globalThis.toggleBookmark;
  const prevToggleCompare = globalThis.toggleCompare;

  try {
    // Bookmark click delegation
    globalThis.bookmarkedSet = new Set();
    const bookmarkCalls = [];
    globalThis.toggleBookmark = (event, name) => {
      bookmarkCalls.push([event, name]);
      globalThis.bookmarkedSet.add(name);
    };

    let bookmarkStopped = false;
    const bookmarkEvent = {
      target: bookmarkIcon,
      stopPropagation: () => { bookmarkStopped = true; }
    };

    await resultsContainer.trigger('click', bookmarkEvent);

    assert.strictEqual(bookmarkStopped, true, 'bookmark click should stop propagation');
    assert.strictEqual(bookmarkCalls.length, 1);
    assert.strictEqual(bookmarkCalls[0][0], bookmarkEvent, 'first argument to toggleBookmark must be the event');
    assert.strictEqual(bookmarkCalls[0][1], 'Django', 'second argument to toggleBookmark must be the org name');
    assert.strictEqual(bookmarkBtn.classList.contains('active'), true);
    assert.strictEqual(bookmarkIcon.classList.contains('icon-fill'), true);

    // Compare click delegation
    globalThis.compareList = [];
    dispatchedEvents.length = 0;
    const compareCalls = [];
    globalThis.toggleCompare = (event, name) => {
      compareCalls.push([event, name]);
      globalThis.compareList.push(name);
    };

    let compareStopped = false;
    const compareEvent = {
      target: compareBtn,
      stopPropagation: () => { compareStopped = true; }
    };

    await resultsContainer.trigger('click', compareEvent);

    assert.strictEqual(compareStopped, true, 'compare click should stop propagation');
    assert.strictEqual(compareCalls.length, 1);
    assert.strictEqual(compareCalls[0][0], compareEvent, 'first argument to toggleCompare must be the event');
    assert.strictEqual(compareCalls[0][1], 'Django', 'second argument to toggleCompare must be the org name');
    assert.ok(
      dispatchedEvents.some((ev) => ev.type === 'compareListChanged'),
      'clicking compare should dispatch compareListChanged'
    );
    assert.strictEqual(compareBtn.classList.contains('text-primary'), true);
    assert.ok(compareBtn.innerHTML.includes('Comparing'));
    assert.strictEqual(card.classList.contains('ring-2'), true);
  } finally {
    if (prevToggleBookmark === undefined) delete globalThis.toggleBookmark;
    else globalThis.toggleBookmark = prevToggleBookmark;

    if (prevToggleCompare === undefined) delete globalThis.toggleCompare;
    else globalThis.toggleCompare = prevToggleCompare;
  }
});
