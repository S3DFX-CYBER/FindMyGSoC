const nativeURL = globalThis.URL;

function createServiceWorkerHarness({ cacheName } = {}) {
  const listeners = {};
  const fetchState = { attempted: false };
  const stubCache = {
    added: [],
    putCalls: [],
    addAll: async (assets) => { stubCache.added = assets; },
    put: async (req, resp) => { stubCache.putCalls.push({ req, resp }); }
  };
  const self = {
    addEventListener: (event, handler) => { listeners[event] = handler; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} }
  };
  const caches = {
    deleted: [], matchReq: null, matchedReq: null, matchVal: null, openedName: null,
    open: async (name) => { caches.openedName = name; return stubCache; },
    keys: async () => cacheName ? ['old-cache-v1', cacheName] : [],
    delete: async (name) => { caches.deleted.push(name); return true; },
    match: async (req) => {
      caches.matchReq = req;
      caches.matchedReq = req;
      if (req.url && req.url.includes('stale-asset.js')) {
        return { status: 200, clone: () => ({ status: 200 }) };
      }
      return caches.matchVal;
    }
  };
  globalThis.self = self;
  globalThis.addEventListener = self.addEventListener;
  globalThis.skipWaiting = self.skipWaiting;
  globalThis.clients = self.clients;
  globalThis.caches = caches;
  globalThis.fetch = async (req) => {
    fetchState.attempted = true;
    globalThis.fetch.calledWith = req;
    if (globalThis.fetch.shouldFail) throw new Error('Network failure');
    return { status: 200, clone: () => ({ status: 200 }) };
  };
  globalThis.fetch.shouldFail = false;
  globalThis.fetch.calledWith = null;
  globalThis.URL = class {
    constructor(url) {
      this.href = url;
      try {
        const parsed = new nativeURL(url);
        this.origin = parsed.origin;
        this.pathname = parsed.pathname;
        this.protocol = parsed.protocol;
      } catch {
        this.origin = 'https://example.com';
        this.pathname = url;
        this.protocol = 'https:';
      }
    }
  };
  return { caches, fetchState, listeners, stubCache };
}

module.exports = { createServiceWorkerHarness };
