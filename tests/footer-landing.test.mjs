import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadBrowserScript(filePath, globals = {}) {
  const code = fs.readFileSync(filePath, 'utf8');
  const context = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    ...globals,
  });
  vm.runInContext(code, context, { filename: filePath });
  return context;
}

test('footer.js: updateFooterStats handles missing ORGS safely', () => {
  const elements = {};
  const ctx = loadBrowserScript('src/js/footer.js', {
    document: {
      addEventListener: () => {},
      getElementById: (id) => elements[id] ?? null,
    },
    fetch: async () => ({ text: async () => '' }),
  });

  assert.doesNotThrow(() => ctx.updateFooterStats());
});

test('footer.js: updateFooterStats counts veteran and newcomer orgs', () => {
  const elements = {
    footerOrgCount: { textContent: '' },
    footerVeteranOrgCount: { textContent: '' },
    footerNewcomerOrgCount: { textContent: '' },
  };

  const ctx = loadBrowserScript('src/js/footer.js', {
    ORGS: [
      { years: 12 }, // veteran
      { years: 10 }, // veteran
      { years: 5 },  // neither
      { years: 3 },  // newcomer
      { years: 1 },  // newcomer
    ],
    document: {
      addEventListener: () => {},
      getElementById: (id) => elements[id] ?? null,
    },
    fetch: async () => ({ text: async () => '' }),
  });

  ctx.updateFooterStats();

  assert.equal(elements.footerOrgCount.textContent, 5);
  assert.equal(elements.footerVeteranOrgCount.textContent, 2);
  assert.equal(elements.footerNewcomerOrgCount.textContent, 2);
});
