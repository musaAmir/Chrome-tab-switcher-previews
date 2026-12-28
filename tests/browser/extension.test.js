'use strict';
const assert = require('node:assert/strict');
const { afterEach, beforeEach, test } = require('node:test');
const { focusWindow, openBrowser, sleep, until, xdotool } = require('./harness');

const TITLES = { a: 'Alpha', b: 'Beta', c: 'Gamma', d: 'Delta' };

let context;
let worker;
let id;
let page; // Delta, the tab in front

beforeEach(async () => {
  let first;
  ({ context, worker, id, page: first } = await openBrowser((url) => {
    if (url.pathname === '/blocked') {
      return { headers: { 'X-Frame-Options': 'DENY' }, body: '<title>Blocked</title>' };
    }
    if (url.host === 'linked.test') return '<title>Linked</title><p id="inside">Inside</p>';
    const title = TITLES[url.pathname.slice(1)];
    return `<title>${title}</title><h1>${title}</h1>
      <a id="ok" href="https://linked.test/page">Link</a>
      <a id="blocked" href="https://linked.test/blocked">Blocked link</a>`;
  }));
  for (const name of Object.keys(TITLES)) {
    page = name === 'a' ? first : await context.newPage();
    await page.goto(`https://tabs.test/${name}`);
    await sleep(150);
  }
  await focusWindow(page);
});
afterEach(async () => {
  xdotool('keyup', 'alt');
  await context?.close();
});

// The switcher sits in a closed shadow root, so look at it from the content script's own world.
async function inExtension(target, expression) {
  const session = await context.newCDPSession(target);
  try {
    const worlds = [];
    session.on('Runtime.executionContextCreated', (event) => worlds.push(event.context));
    const { frameTree } = await session.send('Page.getFrameTree');
    await session.send('Runtime.enable');
    const world = worlds.find(
      (w) => w.origin === `chrome-extension://${id}` && w.auxData.frameId === frameTree.frame.id
    );
    if (!world) throw new Error('No content script on this page');
    const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
      contextId: world.id,
      expression,
      returnByValue: true
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  } finally {
    await session.detach();
  }
}

const switcher = () =>
  inExtension(page, `({
    open: switcherVisible && Boolean(shadowRoot?.querySelector('.tab-switcher-card')),
    pinned: switcherPinned,
    titles: visibleTabs.map((tab) => tab.title),
    selected: visibleTabs[selectedIndex]?.title
  })`);
const tabs = () => worker.evaluate(() => chrome.tabs.query({}));
const front = async () =>
  (await worker.evaluate(() => chrome.tabs.query({ active: true, lastFocusedWindow: true })))[0].title;
const frontIs = (title) => until(async () => (await front()) === title, `${title} in front`);

// Holds Alt and taps X, as a person does, and leaves Alt down.
async function holdOpen() {
  xdotool('keydown', 'alt', 'key', 'x');
  await until(async () => (await switcher()).open, 'the switcher');
}
const release = () => xdotool('keyup', 'alt');

test('Chrome gives all shortcuts their keys', async () => {
  const commands = await worker.evaluate(() => chrome.commands.getAll());
  assert.equal(commands.find((c) => c.name === 'tab-switcher-forward').shortcut, 'Alt+X');
  assert.equal(commands.find((c) => c.name === 'tab-switcher-backward').shortcut, 'Alt+Z');
  assert.equal(commands.find((c) => c.name === 'last-tab').shortcut, 'Alt+Q');
});

test('Alt+Q jumps back and forth between the last two tabs', async () => {
  xdotool('key', 'alt+q');
  await frontIs('Gamma');
  await sleep(300);
  xdotool('key', 'alt+q');
  await frontIs('Delta');
});

test('a quick tap goes to the previous tab', async () => {
  xdotool('key', 'alt+x');
  await frontIs('Gamma');
});

test('holding the modifier steps through the tabs, releasing it switches', async () => {
  await holdOpen();
  assert.deepEqual((await switcher()).titles, ['Delta', 'Gamma', 'Beta', 'Alpha']);
  assert.equal((await switcher()).selected, 'Gamma');
  xdotool('key', 'x');
  await until(async () => (await switcher()).selected === 'Beta', 'the next tab');
  xdotool('key', 'z');
  await until(async () => (await switcher()).selected === 'Gamma', 'the tab before');
  xdotool('key', 'x');
  await until(async () => (await switcher()).selected === 'Beta', 'the next tab');
  release();
  await frontIs('Beta');
});

test('Backspace closes the selected tab while the modifier is held', async () => {
  await holdOpen();
  xdotool('key', 'BackSpace');
  await until(async () => (await tabs()).length === 3, 'the tab to close');
  release();
  await sleep(300);
  assert.deepEqual((await tabs()).map((tab) => tab.title), ['Alpha', 'Beta', 'Delta']);
  assert.equal(await front(), 'Delta');
  assert.equal((await switcher()).open, true);
});

test('M mutes the selected tab while the modifier is held', async () => {
  await holdOpen();
  xdotool('key', 'm');
  await until(async () => (await tabs()).find((tab) => tab.title === 'Gamma').mutedInfo.muted, 'the mute');
});

test('a number jumps to that tab while the modifier is held', async () => {
  await holdOpen();
  xdotool('key', '4');
  await frontIs('Alpha');
});

for (const key of ['slash', 'f']) {
  test(`${key} opens the search while the modifier is held`, async () => {
    await holdOpen();
    xdotool('key', key);
    await until(async () => (await switcher()).pinned, 'the search field');
    release();
    xdotool('type', 'alph');
    await until(async () => (await switcher()).titles.join() === 'Alpha', 'the filtered tabs');
    xdotool('key', 'Return');
    await frontIs('Alpha');
  });
}

test('Escape closes the switcher and stays on the tab', async () => {
  await holdOpen();
  // Not with xdotool: the desktop takes Alt+Escape for itself
  await page.keyboard.press('Escape');
  await until(async () => !(await switcher()).open, 'the switcher to close');
  release();
  await sleep(300);
  assert.equal(await front(), 'Delta');
});

test('previews are taken, and turning them off removes them', async () => {
  const saved = () => worker.evaluate(async () => {
    const { tabScreenshotCacheV2: cache = {} } = await chrome.storage.local.get('tabScreenshotCacheV2');
    return Object.values(cache).map((entry) => entry.dataUrl.slice(0, 22));
  });
  await until(async () => (await saved()).length > 0, 'a preview');
  assert.equal((await saved())[0], 'data:image/jpeg;base64');

  const options = await context.newPage();
  await options.goto(`chrome-extension://${id}/options.html`);
  await sleep(300);
  await options.click('label.toggle:has(#showPreviews)');
  await until(async () => (await saved()).length === 0, 'the previews to be removed');
  await page.bringToFront();
  await sleep(1500);
  assert.deepEqual(await saved(), []);
});

test('Alt+click previews a link, and Escape closes it from inside the preview', async () => {
  await page.click('#ok', { modifiers: ['Alt'] });
  await until(() => inExtension(page, 'peekVisible'), 'the preview');
  const inside = await until(
    () => page.frames().find((frame) => frame.url().includes('linked.test')),
    'the previewed page'
  );
  await inside.waitForSelector('#inside');
  await sleep(300);
  await inside.click('#inside');
  xdotool('key', 'Escape');
  await until(async () => !(await inExtension(page, 'peekVisible')), 'the preview to close');
});

test('Open in Tab puts the page next to the one the link was on', async () => {
  await context.newPage();
  await page.bringToFront();
  await page.click('#ok', { modifiers: ['Alt'] });
  await until(() => inExtension(page, "Boolean(peekShadowRoot?.getElementById('peek-open-tab'))"), 'the preview');
  await sleep(300);
  await inExtension(page, "peekShadowRoot.getElementById('peek-open-tab').click()");
  await until(async () => (await tabs()).some((tab) => tab.title === 'Linked'), 'the new tab');
  const titles = (await tabs()).map((tab) => tab.title);
  assert.equal(titles.indexOf('Linked'), titles.indexOf('Delta') + 1);
});

test('a site that refuses to be embedded opens in its own window', async () => {
  const [popup] = await Promise.all([
    context.waitForEvent('page', { timeout: 8000 }),
    page.click('#blocked', { modifiers: ['Alt'] })
  ]);
  await popup.waitForURL('https://linked.test/blocked');
  const windows = await worker.evaluate(() => chrome.windows.getAll());
  assert.deepEqual(windows.map((w) => w.type).sort(), ['normal', 'popup']);
});
