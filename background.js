// Background service worker for Tab Switcher Previews

// Track MRU (Most Recently Used) tab order
let mruTabOrder = [];
const MRU_CACHE_KEY = 'mruTabOrderV1';
const MAX_MRU_ENTRIES = 100;

// Serialize MRU updates so concurrent events never interleave or clobber storage
let mruQueue = Promise.resolve();
function queueMRUUpdate(fn) {
  mruQueue = mruQueue
    .then(() => mruInitPromise)
    .then(fn)
    .catch((error) => {
      console.warn('MRU update failed:', error);
    });
  return mruQueue;
}

async function loadMRUOrder() {
  try {
    const stored = await chrome.storage.session.get(MRU_CACHE_KEY);
    const savedOrder = stored[MRU_CACHE_KEY];
    if (Array.isArray(savedOrder)) {
      mruTabOrder = savedOrder;
    }
  } catch (error) {
    console.warn('Failed to load MRU order', error);
  }
}

async function persistMRUOrder() {
  try {
    await chrome.storage.session.set({ [MRU_CACHE_KEY]: mruTabOrder });
  } catch (error) {
    console.warn('Failed to persist MRU order', error);
  }
}

function bumpTabInMRU(tabId) {
  if (typeof tabId !== 'number') return;
  mruTabOrder = [tabId, ...mruTabOrder.filter((id) => id !== tabId)].slice(0, MAX_MRU_ENTRIES);
}

function isRestrictedUrl(url = '') {
  if (!url) return true;
  return (
    url.startsWith('chrome://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('chrome-untrusted://') ||
    url.startsWith('chrome-search://') ||
    url.startsWith('edge://') ||
    url.startsWith('brave://') ||
    url.startsWith('about:') ||
    url.startsWith('devtools://') ||
    url.startsWith('view-source:') ||
    url.startsWith('https://chrome.google.com/webstore') ||
    url.startsWith('https://chromewebstore.google.com')
  );
}

function isSameSite(a, b) {
  if (a === b) return true;
  try {
    const { origin } = new URL(a);
    return origin !== 'null' && origin === new URL(b).origin;
  } catch (error) {
    return false;
  }
}

function isSafeHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

// Persisted screenshot cache using local storage (survives browser restarts)
const SCREENSHOT_CACHE_KEY = 'tabScreenshotCacheV2';
const MAX_SCREENSHOT_CACHE_ITEMS = 25;
const SCREENSHOT_WIDTH = 640; // Largest card shows ~320 CSS px; stays crisp at 2x
let tabScreenshotCache = new Map(); // Map<tabId, { dataUrl, timestamp, url }>
const cacheInitPromise = loadScreenshotCache();

async function loadScreenshotCache() {
  try {
    const stored = await chrome.storage.local.get(SCREENSHOT_CACHE_KEY);
    const entries = stored[SCREENSHOT_CACHE_KEY];
    if (entries && typeof entries === 'object') {
      Object.entries(entries).forEach(([id, entry]) => {
        if (entry && entry.dataUrl) {
          tabScreenshotCache.set(Number(id), entry);
        }
      });
    }
  } catch (error) {
    console.warn('Failed to load screenshot cache', error);
  }
}

async function persistScreenshotCache() {
  const plainObject = {};
  for (const [id, entry] of tabScreenshotCache.entries()) {
    plainObject[id] = entry;
  }
  try {
    await chrome.storage.local.set({ [SCREENSHOT_CACHE_KEY]: plainObject });
  } catch (error) {
    console.warn('Failed to persist screenshot cache', error);
  }
}

function pruneScreenshotCacheInMemory() {
  if (tabScreenshotCache.size <= MAX_SCREENSHOT_CACHE_ITEMS) return;
  const entries = Array.from(tabScreenshotCache.entries());
  entries.sort((a, b) => (a[1].timestamp || 0) - (b[1].timestamp || 0));
  while (tabScreenshotCache.size > MAX_SCREENSHOT_CACHE_ITEMS && entries.length) {
    const [oldestId] = entries.shift();
    tabScreenshotCache.delete(oldestId);
  }
}

// A full-window Retina capture is around 500 KB, so 25 of them overflow storage.local's 10 MB quota
async function shrinkScreenshot(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(blob, {
    resizeWidth: SCREENSHOT_WIDTH,
    resizeQuality: 'medium'
  });
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    const small = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(small);
    });
  } finally {
    bitmap.close();
  }
}

const SETTINGS_KEY = 'tabSwitcherSettings';
const LEGACY_SETTINGS_KEY = 'arcTabSwitcherSettings';

async function arePreviewsEnabled() {
  const stored = await chrome.storage.local.get([SETTINGS_KEY, LEGACY_SETTINGS_KEY]);
  const settings = stored[SETTINGS_KEY] || stored[LEGACY_SETTINGS_KEY];
  return settings?.showPreviews !== false;
}

// Turning previews off means no screenshots, not just hidden ones
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[SETTINGS_KEY]) return;
  const { oldValue, newValue } = changes[SETTINGS_KEY];
  if (newValue?.showPreviews === false && oldValue?.showPreviews !== false) {
    clearAllScreenshots();
  }
});

async function setScreenshot(tabId, dataUrl, url = null) {
  await cacheInitPromise;
  tabScreenshotCache.set(tabId, { dataUrl, timestamp: Date.now(), url });
  pruneScreenshotCacheInMemory();
  await persistScreenshotCache();
}

async function deleteScreenshot(tabId) {
  await cacheInitPromise;
  if (!tabScreenshotCache.has(tabId)) return;
  tabScreenshotCache.delete(tabId);
  await persistScreenshotCache();
}

async function clearAllScreenshots() {
  await cacheInitPromise;
  tabScreenshotCache.clear();
  try {
    await chrome.storage.local.remove(SCREENSHOT_CACHE_KEY);
  } catch (error) {
    console.warn('Failed to clear screenshot cache', error);
  }
}

function getScreenshot(tabId, url = null, incognito = false) {
  // Never expose normal-window cached previews inside incognito windows
  if (incognito) return null;

  // First try by tab ID, ensuring it still matches the tab's current URL
  const entry = tabScreenshotCache.get(tabId);
  if (entry?.dataUrl && (!entry.url || !url || entry.url === url)) return entry.dataUrl;

  // Fall back to URL match (useful after browser restart when tab IDs change)
  if (url) {
    for (const [, cachedEntry] of tabScreenshotCache.entries()) {
      if (cachedEntry.url === url && cachedEntry.dataUrl) {
        return cachedEntry.dataUrl;
      }
    }
  }

  // Web apps change their address all the time. An older picture of the same site beats none.
  if (entry?.dataUrl && isSameSite(entry.url, url)) return entry.dataUrl;

  return null;
}

// Track switcher overlay state so we never capture the overlay itself in screenshots
let switcherVisible = false;
let switcherTabId = null;
let switcherShownAt = 0;
const SWITCHER_STALE_MS = 15000;

function markSwitcherHidden() {
  switcherVisible = false;
  switcherTabId = null;
  switcherShownAt = 0;
}

function isSwitcherBlockingCapture() {
  if (!switcherVisible) return false;
  if (Date.now() - switcherShownAt > SWITCHER_STALE_MS) {
    markSwitcherHidden();
    return false;
  }
  return true;
}

// Screenshots are taken one at a time and spaced out: Chrome allows two captures a second
const CAPTURE_SPACING_MS = 550;
const CAPTURE_TRIES = 3;
let captureQueue = Promise.resolve();
let lastCaptureAt = 0;
const pendingCaptures = new Map(); // One timer per window, so a busy window can't cancel another's

// Resolves to true once the preview is saved
async function captureScreenshot(tabId, windowId) {
  if (isSwitcherBlockingCapture() || !(await arePreviewsEnabled())) return false;

  const wait = lastCaptureAt + CAPTURE_SPACING_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));

  const [tab] = await chrome.tabs.query({ active: true, windowId });
  // Screenshots go to disk, which incognito pages must not
  if (!tab || tab.id !== tabId || tab.incognito || isRestrictedUrl(tab.url)) return false;
  if (isSwitcherBlockingCapture()) return false;

  lastCaptureAt = Date.now();
  const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 55 });

  // The picture is of whatever was in front, so drop it if the user has moved on
  const latestTab = await chrome.tabs.get(tabId).catch(() => null);
  if (!latestTab?.active || !isSameSite(latestTab.url, tab.url)) return false;

  const shrunk = await shrinkScreenshot(dataUrl);
  if (!(await arePreviewsEnabled())) return false;
  await setScreenshot(tabId, shrunk, latestTab.url);
  return true;
}

function scheduleCaptureScreenshot(tabId, windowId, delay = 500, { refresh = false, tries = CAPTURE_TRIES } = {}) {
  clearTimeout(pendingCaptures.get(windowId));
  const timer = setTimeout(() => {
    pendingCaptures.delete(windowId);
    captureQueue = captureQueue
      .then(() => captureScreenshot(tabId, windowId))
      .then((saved) => {
        // Many pages draw their content after loading, so take a second picture a little later
        if (saved && refresh && !pendingCaptures.has(windowId)) {
          scheduleCaptureScreenshot(tabId, windowId, 1500);
        }
      })
      .catch(() => {
        if (tries > 1 && !pendingCaptures.has(windowId)) {
          scheduleCaptureScreenshot(tabId, windowId, 600, { refresh, tries: tries - 1 });
        }
      });
  }, delay);
  pendingCaptures.set(windowId, timer);
}

async function openUrlInPopup(url, senderTab, sizePercent = 75) {
  if (!isSafeHttpUrl(url)) {
    return { success: false, error: 'Only http(s) URLs can be opened.' };
  }

  const popupScale = Math.min(96, Math.max(40, parseInt(sizePercent, 10) || 75)) / 100;
  const fallbackWindow = {
    width: 1440,
    height: 900,
    left: 100,
    top: 100
  };

  let baseWindow = fallbackWindow;
  if (senderTab?.windowId !== undefined) {
    try {
      baseWindow = await chrome.windows.get(senderTab.windowId);
    } catch (error) {
      // Fall back to defaults if the source window is unavailable.
    }
  }

  const width = Math.max(480, Math.round((baseWindow.width || fallbackWindow.width) * popupScale));
  const height = Math.max(360, Math.round((baseWindow.height || fallbackWindow.height) * popupScale));
  const left = Math.round((baseWindow.left ?? fallbackWindow.left) + ((baseWindow.width || fallbackWindow.width) - width) / 2);
  const top = Math.round((baseWindow.top ?? fallbackWindow.top) + ((baseWindow.height || fallbackWindow.height) - height) / 2);

  try {
    const popupWindow = await chrome.windows.create({
      url,
      type: 'popup',
      focused: true,
      width,
      height,
      left,
      top,
      incognito: senderTab?.incognito
    });

    return { success: true, windowId: popupWindow.id };
  } catch (error) {
    try {
      await chrome.tabs.create({ url });
      return { success: true, fallback: 'tab' };
    } catch (tabError) {
      return { success: false, error: tabError.message || error.message };
    }
  }
}

// Listen for tab activation to maintain MRU order and capture screenshot
chrome.tabs.onActivated.addListener((activeInfo) => {
  const { tabId, windowId } = activeInfo;
  if (switcherVisible && switcherTabId !== tabId) {
    markSwitcherHidden();
  }

  queueMRUUpdate(async () => {
    bumpTabInMRU(tabId);
    await persistMRUOrder();
  });

  // A page that is already loaded can be captured right away, so short visits count too
  chrome.tabs
    .get(tabId)
    .then((tab) => scheduleCaptureScreenshot(tabId, windowId, tab.status === 'loading' ? 700 : 100))
    .catch(() => {});
});

// Listen for tab removal to clean up MRU list, switcher flag, and cache
chrome.tabs.onRemoved.addListener((tabId) => {
  if (switcherTabId === tabId) {
    markSwitcherHidden();
  }

  queueMRUUpdate(async () => {
    mruTabOrder = mruTabOrder.filter((id) => id !== tabId);
    await persistMRUOrder();
  });

  deleteScreenshot(tabId);
});

// Listen for tab updates (URL changes, page load completion)
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    // Drop the preview when the tab goes to another site. Within a site the next capture replaces it.
    const cached = tabScreenshotCache.get(tabId);
    if (cached && cached.url && !isSameSite(cached.url, changeInfo.url)) {
      deleteScreenshot(tabId);
    }
  }

  if (changeInfo.status === 'complete' && tab.active && tab.windowId !== undefined) {
    scheduleCaptureScreenshot(tabId, tab.windowId, 100, { refresh: true });
  }
});

// Handle window focus changes
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;

  queueMRUUpdate(async () => {
    const tabs = await chrome.tabs.query({ active: true, windowId });
    if (tabs.length > 0) {
      bumpTabInMRU(tabs[0].id);
      await persistMRUOrder();
      scheduleCaptureScreenshot(tabs[0].id, windowId, 300);
    }
  });
});

// Initialize MRU list when service worker starts
const mruInitPromise = Promise.all([loadMRUOrder(), chrome.tabs.query({})])
  .then(([_, tabs]) => {
    const allTabIds = new Set(tabs.map((t) => t.id));
    let validMru = mruTabOrder.filter((id) => allTabIds.has(id));

    const activeTabs = tabs.filter((t) => t.active);
    const activeTabIds = new Set(activeTabs.map((t) => t.id));

    if (validMru.length === 0) {
      validMru = [...activeTabIds, ...tabs.filter((t) => !activeTabIds.has(t.id)).map((t) => t.id)];
    } else {
      validMru = validMru.filter((id) => !activeTabIds.has(id));
      validMru = [...activeTabIds, ...validMru];

      const knownIds = new Set(validMru);
      const unknownTabs = tabs.filter((t) => !knownIds.has(t.id)).map((t) => t.id);
      validMru = [...validMru, ...unknownTabs];
    }

    mruTabOrder = validMru.slice(0, MAX_MRU_ENTRIES);
    persistMRUOrder();

    activeTabs.forEach((t) => scheduleCaptureScreenshot(t.id, t.windowId, 500));
  })
  .catch((error) => {
    console.error('MRU initialization failed:', error);
  });

// Listen for keyboard command
chrome.commands.onCommand.addListener((command) => {
  if (command === 'tab-switcher-forward') {
    toggleTabSwitcher('forward');
  } else if (command === 'tab-switcher-backward') {
    toggleTabSwitcher('backward');
  } else if (command === 'last-tab') {
    switchToLastTab();
  }
});

// Jump straight to the previous tab without opening the switcher, so it works on every page.
// Queued so that fast repeated presses each see the result of the one before.
function switchToLastTab() {
  return queueMRUUpdate(async () => {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const target = sortTabsByMRU(tabs).find((tab) => !tab.active);
    if (target) await chrome.tabs.update(target.id, { active: true });
  });
}

// Sort tabs by MRU order
function sortTabsByMRU(tabs) {
  const tabMap = new Map(tabs.map((tab) => [tab.id, tab]));
  const sortedTabs = [];
  const addedIds = new Set();

  for (const tabId of mruTabOrder) {
    if (tabMap.has(tabId)) {
      sortedTabs.push(tabMap.get(tabId));
      addedIds.add(tabId);
    }
  }

  for (const tab of tabs) {
    if (!addedIds.has(tab.id)) {
      sortedTabs.push(tab);
    }
  }

  return sortedTabs;
}

// Check if content script is loaded and inject if needed
async function ensureContentScript(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { action: 'ping' });
    return true;
  } catch (error) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js']
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      return true;
    } catch (injectError) {
      return false;
    }
  }
}

// Key events inside an iframe never reach the top-level content script, so with focus in an
// iframe the modifier release and Escape would be missed. Listen in subframes while open.
function watchFramesForSwitcherKeys(tabId) {
  chrome.scripting
    .executeScript({
      target: { tabId, allFrames: true },
      injectImmediately: true,
      func: () => {
        if (window === window.top || window.tabSwitcherWatchingKeys) return;
        window.tabSwitcherWatchingKeys = true;
        const finish = (key) => {
          window.tabSwitcherWatchingKeys = false;
          document.removeEventListener('keyup', onKeyup, true);
          document.removeEventListener('keydown', onKeydown, true);
          chrome.runtime.sendMessage({ action: 'frameSwitcherKey', key }).catch(() => {});
        };
        const onKeyup = (e) => {
          if (!['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) return;
          if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
          finish('modifierReleased');
        };
        const onKeydown = (e) => {
          if (e.key === 'Escape') finish('escape');
        };
        document.addEventListener('keyup', onKeyup, true);
        document.addEventListener('keydown', onKeydown, true);
      }
    })
    .catch(() => {});
}

// Same problem for Link Peek: once the user clicks in the preview, Escape stays in its frame
function watchPeekFrameForEscape(tabId, frameName) {
  chrome.scripting
    .executeScript({
      target: { tabId, allFrames: true },
      injectImmediately: true,
      args: [frameName],
      func: (name) => {
        if (window === window.top || window.name !== name || window.tabSwitcherWatchingPeek) return;
        window.tabSwitcherWatchingPeek = true;
        // Not in the capture phase: a page that closes its own dialog with Escape goes first
        window.addEventListener('keydown', (e) => {
          if (e.key !== 'Escape' || !e.isTrusted || e.defaultPrevented) return;
          chrome.runtime.sendMessage({ action: 'peekFrameEscape' }).catch(() => {});
        });
      }
    })
    .catch(() => {});
}

// Build serialized tab payloads with screenshots (lightweight fields only)
function buildTabListPayload(sortedTabs, isIncognito) {
  return sortedTabs.map((t, idx) => ({
    id: t.id,
    windowId: t.windowId,
    title: t.title || 'Untitled',
    url: t.url || '',
    favIconUrl: t.favIconUrl || '',
    pinned: Boolean(t.pinned),
    audible: Boolean(t.audible),
    muted: Boolean(t.mutedInfo?.muted),
    // Attach screenshots only for the top 25 MRU tabs to keep message payloads small
    screenshot: idx < MAX_SCREENSHOT_CACHE_ITEMS ? getScreenshot(t.id, t.url, isIncognito) : null
  }));
}

// Toggle the tab switcher
async function toggleTabSwitcher(direction = 'forward') {
  try {
    await cacheInitPromise;
    await mruInitPromise;
    await mruQueue;

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) return;

    const allTabs = await chrome.tabs.query({ currentWindow: true });
    const sortedTabs = sortTabsByMRU(allTabs);

    // On restricted pages (chrome://, New Tab, Web Store) Chrome forbids content scripts,
    // so fall back to switching directly to the next/previous MRU tab instead of doing nothing.
    if (isRestrictedUrl(tab.url)) {
      if (sortedTabs.length > 1) {
        const target = direction === 'backward' ? sortedTabs[sortedTabs.length - 1] : sortedTabs[1];
        if (target?.id !== undefined) {
          await chrome.tabs.update(target.id, { active: true });
        }
      }
      return;
    }

    const isLoaded = await ensureContentScript(tab.id);
    if (!isLoaded) {
      if (sortedTabs.length > 1) {
        const target = direction === 'backward' ? sortedTabs[sortedTabs.length - 1] : sortedTabs[1];
        if (target?.id !== undefined) {
          await chrome.tabs.update(target.id, { active: true });
        }
      }
      return;
    }

    const tabsWithScreenshots = buildTabListPayload(sortedTabs, Boolean(tab.incognito));

    try {
      await chrome.tabs.sendMessage(tab.id, {
        action: 'toggleSwitcher',
        tabs: tabsWithScreenshots,
        currentTabId: tab.id,
        direction
      });
    } catch (messageError) {
      console.error('Could not send message to tab:', messageError);
    }
  } catch (error) {
    console.error('Error toggling tab switcher:', error);
  }
}

// Notify open tabs when settings change from the Options page
async function broadcastSettingsUpdated() {
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.allSettled(
      tabs
        .filter((t) => t.id !== undefined && !isRestrictedUrl(t.url))
        .map((t) => chrome.tabs.sendMessage(t.id, { action: 'settingsUpdated' }))
    );
  } catch (error) {
    // Ignore broadcast failures
  }
}

// Listen for messages from content scripts and options page
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || typeof request.action !== 'string') return;

  if (request.action === 'switchToTab') {
    if (typeof request.tabId !== 'number') {
      sendResponse({ success: false, error: 'Missing tabId' });
      return;
    }
    chrome.tabs
      .update(request.tabId, { active: true })
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (request.action === 'closeTab') {
    if (typeof request.tabId !== 'number') {
      sendResponse({ success: false, error: 'Missing tabId' });
      return;
    }
    chrome.tabs
      .remove(request.tabId)
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (request.action === 'toggleMuteTab') {
    if (typeof request.tabId !== 'number') {
      sendResponse({ success: false, error: 'Missing tabId' });
      return;
    }
    chrome.tabs
      .get(request.tabId)
      .then((t) => {
        const nextMuted = !Boolean(t.mutedInfo?.muted);
        return chrome.tabs.update(request.tabId, { muted: nextMuted }).then(() => nextMuted);
      })
      .then((muted) => sendResponse({ success: true, muted }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (request.action === 'clearScreenshotCache') {
    clearAllScreenshots()
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (request.action === 'settingsUpdated') {
    broadcastSettingsUpdated().then(() => sendResponse({ success: true }));
    return true;
  }

  if (request.action === 'openInPopup') {
    openUrlInPopup(request.url, sender.tab, request.sizePercent)
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (request.action === 'openInNewTab') {
    if (!isSafeHttpUrl(request.url)) {
      sendResponse({ success: false, error: 'Only http(s) URLs can be opened.' });
      return;
    }
    // Next to the page the link was on, in the same window
    chrome.tabs
      .create({
        url: request.url,
        ...(sender.tab && {
          windowId: sender.tab.windowId,
          index: sender.tab.index + 1,
          openerTabId: sender.tab.id
        })
      })
      .catch(() => chrome.tabs.create({ url: request.url }))
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (request.action === 'isFrameReachable') {
    if (!sender.tab?.id) {
      sendResponse({ reachable: true });
      return;
    }
    chrome.scripting
      .executeScript({
        target: { tabId: sender.tab.id, allFrames: true },
        injectImmediately: true,
        func: () => window.name
      })
      .then((results) =>
        sendResponse({ reachable: results.some((r) => r.result === request.frameName) })
      )
      .catch(() => sendResponse({ reachable: true }));
    return true;
  }

  if (request.action === 'watchPeekFrame') {
    if (sender.tab?.id !== undefined) watchPeekFrameForEscape(sender.tab.id, request.frameName);
    sendResponse({ success: true });
    return;
  }

  if (request.action === 'peekFrameEscape') {
    if (sender.tab?.id !== undefined) {
      chrome.tabs.sendMessage(sender.tab.id, { action: 'closePeek' }, { frameId: 0 }).catch(() => {});
    }
    sendResponse({ success: true });
    return;
  }

  if (request.action === 'switcherShown') {
    switcherVisible = true;
    switcherTabId = sender.tab?.id ?? null;
    switcherShownAt = Date.now();
    if (sender.tab?.id !== undefined) watchFramesForSwitcherKeys(sender.tab.id);
    sendResponse({ success: true });
    return;
  }

  if (request.action === 'frameSwitcherKey') {
    if (sender.tab?.id !== undefined) {
      chrome.tabs
        .sendMessage(
          sender.tab.id,
          { action: 'frameSwitcherKey', key: request.key },
          { frameId: 0 }
        )
        .catch(() => {});
    }
    sendResponse({ success: true });
    return;
  }

  if (request.action === 'switcherHidden') {
    markSwitcherHidden();
    if (sender.tab?.id !== undefined) {
      chrome.tabs
        .get(sender.tab.id)
        .then((tab) => {
          if (tab && tab.active) {
            scheduleCaptureScreenshot(sender.tab.id, tab.windowId, 500);
          }
        })
        .catch(() => {});
    }
    sendResponse({ success: true });
  }
});

// Open options page when extension icon is clicked
chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});
