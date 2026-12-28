const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
const SETTINGS = 'tabSwitcherSettings';
const CACHE = 'tabScreenshotCacheV2';

async function load({ settings, captureTime = 0, tabCount = 2 } = {}) {
  const store = settings ? { [SETTINGS]: settings } : {};
  const listeners = {};
  const on = (name) => ({ addListener: (listener) => { listeners[name] = listener; } });
  const tabs = Array.from({ length: tabCount }, (_, i) => i + 1).map((id) => ({
    id, windowId: 1, index: id - 1, active: id === 1, url: `https://${id}.example/`
  }));
  const calls = { captured: 0, created: [], sent: [], switched: [] };
  const context = vm.createContext({
    console, setTimeout: (fn, ms) => setTimeout(fn, ms / 100), clearTimeout, URL,
    chrome: {
      storage: {
        onChanged: on('storage'),
        session: { get: async () => ({}), set: async () => {} },
        local: {
          get: async (keys) => Object.fromEntries([keys].flat().filter((k) => k in store).map((k) => [k, store[k]])),
          set: async (values) => Object.assign(store, values),
          remove: async (key) => { delete store[key]; }
        }
      },
      tabs: {
        onActivated: on('activated'), onRemoved: on('removed'), onUpdated: on('updated'),
        query: async ({ active }) => tabs.filter((tab) => !active || tab.active),
        get: async (id) => tabs.find((tab) => tab.id === id),
        update: async (id) => { calls.switched.push(id); extension.activate(id); },
        create: async (options) => { calls.created.push({ ...options }); },
        sendMessage: async (...args) => { calls.sent.push(args); },
        captureVisibleTab: async () => {
          calls.captured++;
          await new Promise((resolve) => setTimeout(resolve, captureTime));
          return 'data:full';
        }
      },
      windows: { onFocusChanged: on('focus'), WINDOW_ID_NONE: -1 },
      commands: { onCommand: on('command') },
      runtime: { onMessage: on('message') },
      action: { onClicked: on('action') },
      scripting: { executeScript: async () => [] }
    }
  });
  vm.runInContext(`${source}\nshrinkScreenshot = async () => 'data:small';`, context);
  const wait = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
  const extension = {
    store, calls, listeners, wait,
    activate(id) {
      tabs.forEach((tab) => { tab.active = tab.id === id; });
      listeners.activated({ tabId: id, windowId: 1 });
    },
    saved: () => Object.keys(store[CACHE] || {}),
    message: (request) => new Promise((resolve) => listeners.message(request, { tab: tabs[0] }, resolve))
  };
  return extension;
}

test('captures a preview of visited tabs', async () => {
  const extension = await load();
  await extension.wait();
  assert.deepEqual(extension.saved(), ['1']);
});

test('captures nothing while previews are off', async () => {
  const extension = await load({ settings: { showPreviews: false } });
  extension.activate(2);
  await extension.wait();
  assert.equal(extension.calls.captured, 0);
  assert.deepEqual(extension.saved(), []);
});

test('turning previews off deletes the saved ones', async () => {
  const extension = await load();
  await extension.wait();
  extension.listeners.storage(
    { [SETTINGS]: { oldValue: undefined, newValue: { showPreviews: false } } }, 'local'
  );
  await extension.wait();
  assert.equal(CACHE in extension.store, false);
});

test('a tab opened during another capture still gets a preview', async () => {
  const extension = await load({ captureTime: 40 });
  await extension.wait(15);
  assert.equal(extension.calls.captured, 1);
  extension.activate(2);
  await extension.wait(200);
  assert.ok(extension.saved().includes('2'));
});

test('Open in Tab from a preview lands next to its page', async () => {
  const extension = await load();
  await extension.message({ action: 'openInNewTab', url: 'https://link.example/' });
  assert.deepEqual(extension.calls.created, [
    { url: 'https://link.example/', windowId: 1, index: 1, openerTabId: 1 }
  ]);
  await extension.message({ action: 'openInNewTab', url: 'javascript:alert(1)' });
  assert.equal(extension.calls.created.length, 1);
});

test('Escape inside a preview closes it in the main page only', async () => {
  const extension = await load();
  await extension.message({ action: 'peekFrameEscape' });
  assert.deepEqual(structuredClone(extension.calls.sent), [[1, { action: 'closePeek' }, { frameId: 0 }]]);
});

test('the last-tab shortcut goes back and forth between two tabs', async () => {
  const extension = await load({ tabCount: 3 });
  extension.activate(3);
  await extension.wait();
  for (let i = 0; i < 3; i++) {
    extension.listeners.command('last-tab');
    await extension.wait();
  }
  assert.deepEqual(extension.calls.switched, [1, 3, 1]);
});

test('two fast last-tab presses end up where they started', async () => {
  const extension = await load({ tabCount: 3 });
  extension.activate(3);
  extension.listeners.command('last-tab');
  extension.listeners.command('last-tab');
  await extension.wait();
  assert.deepEqual(extension.calls.switched, [1, 3]);
});

test('the last-tab shortcut does nothing with a single tab', async () => {
  const extension = await load({ tabCount: 1 });
  extension.listeners.command('last-tab');
  await extension.wait();
  assert.deepEqual(extension.calls.switched, []);
});
