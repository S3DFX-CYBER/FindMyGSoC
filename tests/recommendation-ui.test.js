const test = require('node:test');
const assert = require('node:assert');

const recommendationName = 'Acme <script>alert("x")</script> "Labs"';
const modulePath = require.resolve('../src/js/recommendation-ui.js');

function createClassList() {
  const classes = new Set();

  return {
    add: (...names) => names.forEach(name => classes.add(name)),
    remove: (...names) => names.forEach(name => classes.delete(name)),
    contains: name => classes.has(name),
    toggle(name, force) {
      const shouldAdd = force === undefined ? !classes.has(name) : force;

      if (shouldAdd) classes.add(name);
      else classes.delete(name);

      return shouldAdd;
    }
  };
}

function createElement(id) {
  return {
    id,
    value: '',
    innerHTML: '',
    textContent: '',
    style: {},
    dataset: {},
    disabled: false,
    listeners: {},
    classList: createClassList(),

    addEventListener(event, handler) {
      this.listeners[event] = handler;
    },

    querySelector() {
      return null;
    },

    querySelectorAll() {
      return [];
    }
  };
}

function createHarness() {
  const elements = {
    btnGetRecommendations: createElement('btnGetRecommendations'),
    aiGhUsername: createElement('aiGhUsername'),
    aiResumeText: createElement('aiResumeText'),
    aiLoadingState: createElement('aiLoadingState'),
    aiErrorState: createElement('aiErrorState'),
    aiErrorMsg: createElement('aiErrorMsg'),
    aiResultsContainer: createElement('aiResultsContainer')
  };

  const documentListeners = {};
  const dispatchedEvents = [];

  globalThis.document = {
    addEventListener(event, handler) {
      documentListeners[event] = handler;
    },

    getElementById(id) {
      return elements[id] || null;
    },

    dispatchEvent(event) {
      dispatchedEvents.push(event);
      return true;
    }
  };

  globalThis.CustomEvent = class CustomEvent {
    constructor(type) {
      this.type = type;
    }
  };

  globalThis.bookmarkedSet = new Set();
  globalThis.compareList = [];

  globalThis.extractSkills = () => [];

  globalThis.getRecommendations = () => [{
    org: {
      name: recommendationName,
      github: 'acme-labs/example',
      cat: 'Development',
      desc: 'Test organisation'
    },
    score: 95,
    reasons: ['Matches your skills'],
    matchedSkills: []
  }];

  return {
    elements,
    documentListeners,
    dispatchedEvents
  };
}

async function withHarness(callback) {
  const globalNames = [
    'document',
    'CustomEvent',
    'bookmarkedSet',
    'compareList',
    'extractSkills',
    'getRecommendations',
    'handleRecImgError',
    'refreshRecommendations',
    'toggleBookmark',
    'toggleCompare'
  ];

  const previousGlobals = {};

  globalNames.forEach(name => {
    previousGlobals[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  });

  try {
    delete require.cache[modulePath];

    const harness = createHarness();

    require(modulePath);

    harness.documentListeners.DOMContentLoaded();

    const getRecsBtn = harness.elements.btnGetRecommendations;
    harness.elements.aiResumeText.value = 'Test resume';

    await getRecsBtn.listeners.click();

    return await callback(harness);
  } finally {
    delete require.cache[modulePath];

    globalNames.forEach(name => {
      const descriptor = previousGlobals[name];

      if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor);
      } else {
        delete globalThis[name];
      }
    });
  }
}

test('organisation names are safely escaped in recommendation cards', async () => {
  await withHarness(({ elements }) => {
    const html = elements.aiResultsContainer.innerHTML;

    assert.ok(
      html.includes(
        'Acme &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &quot;Labs&quot;'
      ),
      'Organisation name should be HTML escaped'
    );

    assert.ok(
      !html.includes('<script>'),
      'Raw script markup must not appear in the generated HTML'
    );
  });
});

test('logo fallback is wired to the expected error handler', async () => {
  await withHarness(() => {
    const html = globalThis.document
      .getElementById('aiResultsContainer')
      .innerHTML;

    // Verify the recommendation card calls the expected handler.
    assert.ok(
      html.includes(
        'onerror="handleRecImgError(this, this.dataset.orgName)"'
      ),
      'Logo should use handleRecImgError as its fallback'
    );

    // Simulate a broken image.
    const placeholderClasses = createClassList();
    placeholderClasses.add('hidden');

    const placeholder = {
      classList: placeholderClasses,
      textContent: ''
    };

    const image = {
      style: {},
      parentElement: {
        querySelector(selector) {
          assert.strictEqual(selector, '.logo-placeholder');
          return placeholder;
        }
      }
    };

    globalThis.handleRecImgError(image, recommendationName);

    assert.strictEqual(image.style.display, 'none');
    assert.strictEqual(placeholder.textContent, 'A');
    assert.strictEqual(placeholderClasses.contains('hidden'), false);
    assert.strictEqual(placeholderClasses.contains('flex'), true);
  });
});

test('toggleBookmark receives the event and organisation name in the correct order', async () => {
  await withHarness(({ elements }) => {
    let receivedArgs;

    globalThis.toggleBookmark = (...args) => {
      receivedArgs = args;
    };

    const button = {
      dataset: { bookmarkOrg: recommendationName },
      classList: createClassList(),
      querySelector: () => null
    };

    const event = {
      stopPropagation() {},
      target: {
        closest(selector) {
          return selector === '[data-bookmark-org]' ? button : null;
        }
      }
    };

    elements.aiResultsContainer.listeners.click(event);

    assert.deepStrictEqual(receivedArgs, [event, recommendationName]);
  });
});

test('toggleCompare receives the event and organisation name in the correct order', async () => {
  await withHarness(({ elements }) => {
    let receivedArgs;

    globalThis.toggleCompare = (...args) => {
      receivedArgs = args;
    };

    const button = {
      dataset: { compareOrg: recommendationName }
    };

    const card = {};

    const event = {
      stopPropagation() {},
      target: {
        closest(selector) {
          if (selector === '[data-compare-org]') return button;
          if (selector === '[data-org-name]') return card;
          return null;
        }
      }
    };

    elements.aiResultsContainer.listeners.click(event);

    assert.deepStrictEqual(receivedArgs, [event, recommendationName]);

    
  });
});