'use strict';
// Runs this extension in a real Chromium. Needs a display, xdotool and a window manager, see
// .github/workflows/test.yml. No test reaches the internet: every page comes from `respond`.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '../..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// respond(url) returns HTML, or { status, headers, body }, or nothing for an empty page.
async function openBrowser(respond, { viewport = null, worker: hasWorker = true } = {}) {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: false,
    viewport,
    args: [
      `--disable-extensions-except=${ROOT}`,
      `--load-extension=${ROOT}`,
      '--window-position=0,0',
      '--window-size=1280,860'
    ]
  });
  await context.route(/^https?:/, (route) => {
    const answer = respond(new URL(route.request().url())) ?? '<title>Empty</title>';
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      ...(typeof answer === 'string' ? { body: answer } : answer)
    });
  });

  const worker = hasWorker
    ? context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'))
    : null;
  return { context, worker, id: worker && new URL(worker.url()).host, page: context.pages()[0] };
}

// Real key presses, seen by the browser itself. Playwright's own keyboard goes straight to the
// page and never triggers the shortcuts in the manifest.
const xdotool = (...args) => execFileSync('xdotool', args.map(String), { encoding: 'utf8' });

// Gives the page keyboard focus with a real click on an empty part of it.
async function focusWindow(page) {
  await page.bringToFront();
  await sleep(200);
  xdotool('mousemove', 640, 600, 'click', 1);
  await sleep(200);
}

async function until(check, what, timeout = 8000) {
  const end = Date.now() + timeout;
  let last;
  do {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    await sleep(50);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
}

module.exports = { openBrowser, focusWindow, sleep, until, xdotool };
