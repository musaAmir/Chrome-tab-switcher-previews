'use strict';
// Runs this extension in a real Chromium. Needs a display, xdotool and a window manager, see
// .github/workflows/test.yml. No test reaches the internet: a local server answers for every address.
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '../..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeCertificate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-test-'));
  const [key, cert] = ['key.pem', 'cert.pem'].map((name) => path.join(dir, name));
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-subj', '/CN=localhost', '-keyout', key, '-out', cert
  ], { stdio: 'ignore' });
  const pair = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(dir, { recursive: true });
  return pair;
}

let certificate;
async function startServer(respond) {
  certificate ??= makeCertificate();
  const server = https.createServer(certificate, (request, response) => {
    const url = new URL(request.url, `https://${request.headers.host}`);
    const answer = respond(url) ?? '<title>Empty</title>';
    const { headers, body } = typeof answer === 'string' ? { body: answer } : answer;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...headers });
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

// respond(url) returns HTML, or { headers, body }, or nothing for an empty page.
async function openBrowser(respond, { viewport = null, worker: hasWorker = true } = {}) {
  const server = await startServer(respond);
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: false,
    ignoreHTTPSErrors: true,
    viewport,
    args: [
      `--disable-extensions-except=${ROOT}`,
      `--load-extension=${ROOT}`,
      `--host-resolver-rules=MAP * 127.0.0.1:${server.address().port}`,
      '--ignore-certificate-errors',
      '--window-position=0,0',
      '--window-size=1280,860'
    ]
  });
  context.on('close', () => {
    server.close();
    server.closeAllConnections();
  });

  const worker = hasWorker
    ? context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'))
    : null;
  // Chromium ignores key presses until its first page is on the screen
  const page = context.pages()[0];
  await page.goto('https://start.test/');
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await sleep(500);
  return { context, worker, id: worker && new URL(worker.url()).host, page };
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
