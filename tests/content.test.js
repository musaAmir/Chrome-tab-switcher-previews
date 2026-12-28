const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');
const TABS = ['Mail', 'Video', 'Docs', 'News'].map((title, index) => ({
  id: index + 1, title, url: `https://${title.toLowerCase()}.example/`, audible: title === 'Video'
}));

async function load({ settings = {}, body = '<input id="page-input">' } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${body}</body></html>`, {
    url: 'https://mail.example/', runScripts: 'outside-only', pretendToBeVisual: true
  });
  const { window } = dom;
  const page = { window, sent: [], root: null, seenByPage: [] };
  let onMessage;

  window.innerWidth = 1600;
  window.matchMedia = () => ({ matches: true });
  window.Element.prototype.scrollIntoView = () => {};
  const attachShadow = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (options) {
    page.root = attachShadow.call(this, options);
    return page.root;
  };
  window.chrome = {
    runtime: {
      getURL: (file) => `chrome-extension://test/${file}`,
      onMessage: { addListener: (listener) => { onMessage = listener; } },
      sendMessage: async (message) => {
        page.sent.push(message);
        return { success: true, muted: true };
      }
    },
    storage: { local: { get: async () => ({ tabSwitcherSettings: settings }), set: async () => {} } }
  };

  // Scripts can't make trusted events, so collect the listeners and hand them event-like objects.
  const listeners = [];
  for (const target of [window, window.document]) {
    const add = target.addEventListener.bind(target);
    target.addEventListener = (type, listener, ...rest) => {
      if (type.startsWith('key')) listeners.push({ type, listener });
      add(type, listener, ...rest);
    };
  }
  window.eval(source);

  page.fire = (type, key, options = {}) => {
    const event = {
      type, key, isTrusted: true, code: '', prevented: false, stopped: false,
      ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
      preventDefault() { this.prevented = true; },
      stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.stopped = true; },
      ...options
    };
    for (const entry of listeners) {
      if (entry.type === type && !event.stopped) entry.listener(event);
    }
    return event;
  };
  page.message = (message) => new Promise((resolve) => onMessage(message, {}, resolve));
  page.toggle = () => page.message({
    action: 'toggleSwitcher', tabs: structuredClone(TABS), currentTabId: 1, direction: 'forward'
  });
  page.isOpen = () => Boolean(window.document.getElementById('tab-switcher-host'));
  page.actions = (name) => page.sent.filter((message) => message.action === name);
  page.input = () => page.root.getElementById('tab-switcher-search-input');
  page.settle = () => new Promise((resolve) => setTimeout(resolve, 10));
  return page;
}

async function openHolding(options) {
  const page = await load(options);
  page.fire('keydown', 'Control', { ctrlKey: true });
  await page.toggle();
  return page;
}
const held = { ctrlKey: true };

test('hold mode: releasing the modifier switches to the selected tab', async () => {
  const page = await openHolding();
  page.fire('keyup', 'Control');
  assert.deepEqual(page.actions('switchToTab').map((m) => m.tabId), [2]);
  assert.equal(page.isOpen(), false);
});

test('hold mode: numbers, M and W work while the modifier is held', async () => {
  const jump = await openHolding();
  jump.fire('keydown', '4', held);
  assert.deepEqual(jump.actions('switchToTab').map((m) => m.tabId), [4]);

  const mute = await openHolding();
  mute.fire('keydown', 'm', held);
  assert.deepEqual(mute.actions('toggleMuteTab').map((m) => m.tabId), [2]);

  const close = await openHolding();
  close.fire('keydown', 'w', held);
  assert.deepEqual(close.actions('closeTab').map((m) => m.tabId), [2]);
});

for (const key of ['/', 'f']) {
  test(`hold mode: ${key} opens search and keeps the switcher open`, async () => {
    const page = await openHolding();
    page.fire('keydown', key, held);
    assert.equal(page.root.activeElement, page.input());
    page.fire('keyup', 'Control');
    assert.equal(page.isOpen(), true);
    assert.equal(page.actions('switchToTab').length, 0);
  });
}

test('Option as modifier: symbols are read as the key that was pressed', async () => {
  const page = await load();
  page.fire('keydown', 'Alt', { altKey: true });
  await page.toggle();
  page.fire('keydown', '£', { altKey: true, code: 'Digit3' });
  assert.deepEqual(page.actions('switchToTab').map((m) => m.tabId), [3]);
});

test('stay-open mode leaves browser shortcuts alone', async () => {
  const page = await load({ settings: { switcherMode: 'sticky' } });
  await page.toggle();
  page.input().blur();
  assert.equal(page.fire('keydown', 'w', { metaKey: true }).prevented, false);
  assert.equal(page.actions('closeTab').length, 0);
});

test('letters typed in search do not trigger actions or reach the page', async () => {
  const page = await load({ settings: { switcherMode: 'sticky' } });
  await page.toggle();
  const event = page.fire('keydown', 'm');
  assert.equal(event.stopped, true);
  assert.equal(event.prevented, false, 'the letter must still be typed');
  assert.equal(page.fire('keypress', 'm').stopped, true);
  assert.equal(page.fire('keyup', 'm').stopped, true);
  assert.equal(page.actions('toggleMuteTab').length, 0);
  assert.equal(page.fire('keyup', 'Control').stopped, false, 'the page must see modifiers released');
});

test('with the switcher closed, the page gets every key', async () => {
  const page = await load();
  for (const type of ['keydown', 'keypress', 'keyup']) assert.equal(page.fire(type, 'm').stopped, false);
});

test('events made up by the page are ignored', async () => {
  const page = await openHolding();
  page.fire('keydown', 'Backspace', { isTrusted: false });
  page.fire('keydown', 'Enter', { isTrusted: false });
  page.fire('keyup', 'Control', { isTrusted: false });
  assert.equal(page.actions('closeTab').length + page.actions('switchToTab').length, 0);
  assert.equal(page.isOpen(), true);
});

test('Enter does not switch tab while an input method is composing', async () => {
  const page = await load({ settings: { switcherMode: 'sticky' } });
  await page.toggle();
  page.fire('keydown', 'Enter', { isComposing: true });
  assert.equal(page.isOpen(), true);
  page.fire('keydown', 'Enter');
  assert.equal(page.isOpen(), false);
});

test('closing search gives focus back to the page', async () => {
  const page = await load({ settings: { switcherMode: 'sticky' } });
  const input = page.window.document.getElementById('page-input');
  input.focus();
  await page.toggle();
  assert.notEqual(page.window.document.activeElement, input);
  page.fire('keydown', 'Escape');
  assert.equal(page.window.document.activeElement, input);
});

test('search filters the tabs', async () => {
  const page = await load({ settings: { switcherMode: 'sticky' } });
  await page.toggle();
  page.input().value = 'doc';
  page.input().dispatchEvent(new page.window.Event('input'));
  page.fire('keydown', 'Enter');
  assert.deepEqual(page.actions('switchToTab').map((m) => m.tabId), [3]);
});

test('Auto lists every tab, even when only one card fits', async () => {
  const page = await load();
  page.window.innerWidth = 320;
  page.fire('keydown', 'Control', held);
  await page.toggle();
  assert.equal(page.root.querySelectorAll('.tab-switcher-card').length, 4);
});

test('a saved limit still shortens the list, but search covers every tab', async () => {
  const page = await openHolding({ settings: { maxTabs: '3' } });
  assert.equal(page.root.querySelectorAll('.tab-switcher-card').length, 3);
  page.fire('keydown', 'f', held);
  page.input().value = 'news';
  page.input().dispatchEvent(new page.window.Event('input'));
  assert.equal(page.root.querySelector('.tab-switcher-title-text').textContent, 'News');
});

test('the old default blue becomes gray, a color the user picked stays', async () => {
  const old = await openHolding({ settings: { accentColor: 'blue' } });
  assert.equal(old.root.getElementById('tab-switcher-overlay').style.getPropertyValue('--selected'), '');
  const picked = await openHolding({ settings: { accentColor: 'purple' } });
  assert.match(picked.root.getElementById('tab-switcher-overlay').style.getPropertyValue('--selected'), /#8b5cf6/);
});

test('a count shows how many tabs are off screen on each side', async () => {
  const page = await load();
  const { prototype } = page.window.HTMLElement;
  // jsdom has no layout: four 100px cards in a 160px wide strip, scrolled by 130px
  Object.defineProperty(prototype, 'offsetWidth', { get: () => 100 });
  Object.defineProperty(page.window.Element.prototype, 'clientWidth', { get: () => 160 });
  Object.defineProperty(page.window.Element.prototype, 'scrollWidth', { get: () => 400 });
  page.fire('keydown', 'Control', held);
  await page.toggle();
  const more = (side) => page.root.getElementById(`tab-switcher-more-${side}`);
  assert.equal(more('left').hidden, true);
  assert.equal(more('right').textContent, '+3');
  const grid = page.root.getElementById('tab-switcher-grid');
  grid.scrollLeft = 130;
  grid.dispatchEvent(new page.window.Event('scroll'));
  assert.equal(more('left').textContent, '+2');
  assert.equal(more('right').textContent, '+2');
});
