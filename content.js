// Content script for Tab Switcher Previews v3.1.1

let switcherVisible = false;
let switcherPinned = false; // Stay open for search/interactive mode even after modifier release
let shadowRoot = null;
let allWindowTabs = [];
let visibleTabs = [];
let cardElements = [];
let currentTabId = null;
let selectedIndex = 0;
let searchQuery = '';
let focusBeforeSearch = null; // Given back when the switcher closes

// Track modifier key states
let ctrlPressed = false;
let metaPressed = false;
let shiftPressed = false;
let altPressed = false;

// Short window to catch a fast shortcut tap released just before the switcher opens
let lastModifierReleaseAt = 0;
const QUICK_TAP_WINDOW_MS = 350;

// Safety timeout to auto-close switcher if stuck in hold-and-release mode
let safetyTimeout = null;
const SAFETY_TIMEOUT_MS = 10000;

// Settings
const SETTINGS_KEY = 'tabSwitcherSettings';
const LEGACY_SETTINGS_KEY = 'arcTabSwitcherSettings';
const DEFAULT_SETTINGS = {
  theme: 'dark',
  accentColor: 'blue',
  previewSize: 100,
  maxTabs: 'auto',
  showPreviews: true,
  switcherMode: 'hold', // 'hold' | 'sticky'
  peekEnabled: true,
  peekModifier: 'Alt',
  peekSize: 75,
  peekBlur: 4
};
let currentSettings = { ...DEFAULT_SETTINGS };

const accentColors = {
  blue: { primary: '#3b82f6', hover: 'rgba(59, 130, 246, 0.22)' },
  purple: { primary: '#8b5cf6', hover: 'rgba(139, 92, 246, 0.22)' },
  pink: { primary: '#ec4899', hover: 'rgba(236, 72, 153, 0.22)' },
  red: { primary: '#ef4444', hover: 'rgba(239, 68, 68, 0.22)' },
  orange: { primary: '#f97316', hover: 'rgba(249, 115, 22, 0.22)' },
  green: { primary: '#22c55e', hover: 'rgba(34, 197, 94, 0.22)' },
  teal: { primary: '#14b8a6', hover: 'rgba(20, 184, 166, 0.22)' }
};

function sendMsg(payload) {
  try {
    return chrome.runtime.sendMessage(payload).catch(() => null);
  } catch (error) {
    return Promise.resolve(null);
  }
}

async function loadSettings() {
  try {
    const result = await chrome.storage.local.get([SETTINGS_KEY, LEGACY_SETTINGS_KEY]);
    const saved = result[SETTINGS_KEY] || result[LEGACY_SETTINGS_KEY];
    currentSettings = { ...DEFAULT_SETTINGS, ...(saved || {}) };

    if (!result[SETTINGS_KEY] && result[LEGACY_SETTINGS_KEY]) {
      await chrome.storage.local.set({ [SETTINGS_KEY]: result[LEGACY_SETTINGS_KEY] });
    }
  } catch (error) {
    // Use defaults if storage is unavailable
  }
}

// Load on init and on window focus; options page also broadcasts 'settingsUpdated'
loadSettings();
window.addEventListener('focus', loadSettings);

function getPreviewDimensions() {
  const scale = Math.min(150, Math.max(75, parseInt(currentSettings.previewSize, 10) || 100)) / 100;
  return {
    cardWidth: Math.round(172 * scale),
    cardHeight: Math.round(146 * scale),
    previewHeight: Math.round(98 * scale)
  };
}

function cleanupZombies() {
  const existingHost = document.getElementById('tab-switcher-host');
  if (existingHost) existingHost.remove();
  const existingOverlay = document.getElementById('tab-switcher-overlay');
  if (existingOverlay) existingOverlay.remove();
}
cleanupZombies();

// Dismiss cleanly on window blur instead of accidentally switching tabs
window.addEventListener('blur', () => {
  ctrlPressed = false;
  metaPressed = false;
  shiftPressed = false;
  altPressed = false;
  hidePeekHints();

  if (switcherVisible) {
    hideSwitcher();
  }
});

function getMaxTabsForWidth() {
  const windowWidth = window.innerWidth;
  const { cardWidth } = getPreviewDimensions();
  const tabGap = 8;
  const containerPadding = 28;
  const minMargin = 48;

  const availableWidth = windowWidth - minMargin * 2 - containerPadding;
  const maxTabs = Math.max(1, Math.floor((availableWidth + tabGap) / (cardWidth + tabGap)));

  if (currentSettings.maxTabs !== 'auto') {
    return Math.min(parseInt(currentSettings.maxTabs, 10) || maxTabs, maxTabs);
  }
  return maxTabs;
}

function getEffectiveTheme() {
  if (currentSettings.theme === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return currentSettings.theme;
}

function getThemeStyles() {
  const theme = getEffectiveTheme();
  const accent = accentColors[currentSettings.accentColor] || accentColors.blue;
  const { cardWidth, cardHeight, previewHeight } = getPreviewDimensions();

  if (theme === 'light') {
    return `
      :host {
        --bg-primary: rgba(255, 255, 255, 0.95);
        --bg-surface: rgba(0, 0, 0, 0.04);
        --bg-hover: rgba(0, 0, 0, 0.06);
        --bg-selected: ${accent.hover};
        --text-primary: #18181b;
        --text-secondary: #52525b;
        --text-tertiary: #a1a1aa;
        --border-color: rgba(0, 0, 0, 0.1);
        --hairline: rgba(0, 0, 0, 0.08);
        --shadow: 0 24px 64px rgba(0, 0, 0, 0.2), 0 4px 16px rgba(0, 0, 0, 0.08), 0 0 0 1px rgba(0, 0, 0, 0.08);
        --kbd-bg: rgba(0, 0, 0, 0.06);
        --kbd-text: #3f3f46;
        --badge-bg: rgba(24, 24, 27, 0.78);
        --badge-text: #ffffff;
        --accent-color: ${accent.primary};
        --accent-hover: ${accent.hover};
        --tab-card-width: ${cardWidth}px;
        --tab-card-height: ${cardHeight}px;
        --tab-preview-height: ${previewHeight}px;
      }
    `;
  }

  return `
    :host {
      --bg-primary: rgba(24, 24, 28, 0.94);
      --bg-surface: rgba(255, 255, 255, 0.05);
      --bg-hover: rgba(255, 255, 255, 0.09);
      --bg-selected: ${accent.hover};
      --text-primary: #f4f4f5;
      --text-secondary: #a1a1aa;
      --text-tertiary: #71717a;
      --border-color: rgba(255, 255, 255, 0.11);
      --hairline: rgba(255, 255, 255, 0.08);
      --shadow: 0 24px 64px rgba(0, 0, 0, 0.52), 0 4px 16px rgba(0, 0, 0, 0.3), 0 0 0 1px rgba(255, 255, 255, 0.1);
      --kbd-bg: rgba(255, 255, 255, 0.08);
      --kbd-text: #d4d4d8;
      --badge-bg: rgba(18, 18, 22, 0.78);
      --badge-text: #f4f4f5;
      --accent-color: ${accent.primary};
      --accent-hover: ${accent.hover};
      --tab-card-width: ${cardWidth}px;
      --tab-card-height: ${cardHeight}px;
      --tab-preview-height: ${previewHeight}px;
    }
  `;
}

function getDisplayDomain(url) {
  if (!url) return 'New Tab';
  try {
    const parsed = new URL(url);
    if (/^https?:$/.test(parsed.protocol) && parsed.hostname) {
      return parsed.hostname.replace(/^www\./, '');
    }
    return url.length > 36 ? url.slice(0, 33) + '...' : url;
  } catch (error) {
    return 'New Tab';
  }
}

function getFallbackFavicon(title, url) {
  const domain = getDisplayDomain(url);
  const letter = (domain[0] || title?.[0] || 'T').toUpperCase().replace(/[^A-Z0-9]/g, '') || 'T';
  const isDark = getEffectiveTheme() === 'dark';
  const bg = isDark ? '#3f3f46' : '#e4e4e7';
  const fg = isDark ? '#f4f4f5' : '#27272a';
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">` +
      `<rect width="16" height="16" rx="4" fill="${bg}"/>` +
      `<text x="8" y="11.5" font-family="system-ui,-apple-system,sans-serif" font-size="9.5" font-weight="600" fill="${fg}" text-anchor="middle">${letter}</text>` +
      `</svg>`
  )}`;
}

function getFallbackPreview(url, isDark) {
  let domain = getDisplayDomain(url);
  if (domain.length > 24) domain = domain.slice(0, 21) + '...';
  const escapedDomain = domain.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const bgStart = isDark ? '#202026' : '#f8fafc';
  const bgEnd = isDark ? '#16161b' : '#e2e8f0';
  const bar = isDark ? '#27272f' : '#f1f5f9';
  const titleColor = isDark ? '#d4d4d8' : '#334155';
  const subColor = isDark ? '#71717a' : '#94a3b8';

  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120" viewBox="0 0 200 120">` +
      `<defs><linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">` +
      `<stop offset="0%" stop-color="${bgStart}"/><stop offset="100%" stop-color="${bgEnd}"/>` +
      `</linearGradient></defs>` +
      `<rect width="200" height="120" fill="url(#bg)"/>` +
      `<rect width="200" height="24" fill="${bar}"/>` +
      `<circle cx="12" cy="12" r="3.5" fill="#ef4444" opacity="0.75"/>` +
      `<circle cx="24" cy="12" r="3.5" fill="#eab308" opacity="0.75"/>` +
      `<circle cx="36" cy="12" r="3.5" fill="#22c55e" opacity="0.75"/>` +
      `<text x="100" y="68" font-family="system-ui,-apple-system,sans-serif" font-size="12.5" fill="${titleColor}" text-anchor="middle" font-weight="500">${escapedDomain}</text>` +
      `<text x="100" y="86" font-family="system-ui,-apple-system,sans-serif" font-size="9.5" fill="${subColor}" text-anchor="middle">Preview captures on visit</text>` +
      `</svg>`
  )}`;
}

function modifierAlreadyReleased() {
  if (currentSettings.switcherMode === 'sticky') return false;
  return (
    !ctrlPressed &&
    !metaPressed &&
    !altPressed &&
    !shiftPressed &&
    Date.now() - lastModifierReleaseAt < QUICK_TAP_WINDOW_MS
  );
}

function armSafetyTimeout() {
  if (safetyTimeout) clearTimeout(safetyTimeout);
  // Don't auto-close while the user is actively searching / in sticky mode
  if (switcherPinned) {
    safetyTimeout = null;
    return;
  }
  safetyTimeout = setTimeout(() => {
    if (switcherVisible && !switcherPinned) {
      hideSwitcher();
    }
  }, SAFETY_TIMEOUT_MS);
}

function computeVisibleTabs() {
  const maxTabs = getMaxTabsForWidth();
  if (!searchQuery.trim()) {
    return allWindowTabs.slice(0, maxTabs);
  }
  const needle = searchQuery.trim().toLowerCase();
  const matches = allWindowTabs.filter((tab) => {
    const title = (tab.title || '').toLowerCase();
    const url = (tab.url || '').toLowerCase();
    return title.includes(needle) || url.includes(needle);
  });
  return matches.slice(0, Math.max(maxTabs, 12));
}

function updateActiveFooter() {
  if (!shadowRoot) return;
  const titleEl = shadowRoot.getElementById('tab-switcher-active-title');
  const urlEl = shadowRoot.getElementById('tab-switcher-active-url');
  const countEl = shadowRoot.getElementById('tab-switcher-search-count');

  if (countEl) {
    countEl.textContent = searchQuery.trim()
      ? `${visibleTabs.length} of ${allWindowTabs.length}`
      : `${allWindowTabs.length} tabs`;
  }

  const tab = visibleTabs[selectedIndex];
  if (!tab) {
    if (titleEl) titleEl.textContent = 'No matching tabs';
    if (urlEl) urlEl.textContent = '';
    return;
  }
  if (titleEl) titleEl.textContent = tab.title || 'Untitled';
  if (urlEl) urlEl.textContent = getDisplayDomain(tab.url);
}

// Fast selection update: toggles classes only, zero DOM rebuild or image re-decode
function updateSelection(nextIndex) {
  if (visibleTabs.length === 0) {
    selectedIndex = 0;
    updateActiveFooter();
    return;
  }

  const clamped = ((nextIndex % visibleTabs.length) + visibleTabs.length) % visibleTabs.length;
  const prevCard = cardElements[selectedIndex];
  if (prevCard) prevCard.classList.remove('selected');

  selectedIndex = clamped;
  const nextCard = cardElements[selectedIndex];
  if (nextCard) {
    nextCard.classList.add('selected');
    nextCard.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
  }

  updateActiveFooter();
}

function pinAndFocusSearch() {
  if (!switcherVisible || !shadowRoot) return;
  switcherPinned = true;
  if (safetyTimeout) {
    clearTimeout(safetyTimeout);
    safetyTimeout = null;
  }
  const bar = shadowRoot.getElementById('tab-switcher-search-bar');
  const input = shadowRoot.getElementById('tab-switcher-search-input');
  if (bar) bar.classList.add('visible');
  if (input) focusSearchInput(input);
}

function focusSearchInput(input) {
  if (!focusBeforeSearch) focusBeforeSearch = document.activeElement;
  input.focus();
}

function restorePageFocus() {
  const element = focusBeforeSearch;
  focusBeforeSearch = null;
  if (element && element !== document.body && element.isConnected) {
    element.focus({ preventScroll: true });
  }
}

async function closeTabFromSwitcher(tabId) {
  const resp = await sendMsg({ action: 'closeTab', tabId });
  if (!resp || !resp.success) return;

  allWindowTabs = allWindowTabs.filter((t) => t.id !== tabId);
  if (tabId === currentTabId || allWindowTabs.length === 0) {
    hideSwitcher();
    return;
  }
  renderGrid();
  armSafetyTimeout();
}

async function toggleMuteFromSwitcher(tabId) {
  const resp = await sendMsg({ action: 'toggleMuteTab', tabId });
  if (!resp || !resp.success) return;

  const target = allWindowTabs.find((t) => t.id === tabId);
  if (target) {
    target.muted = resp.muted;
    renderGrid();
    armSafetyTimeout();
  }
}

function renderGrid() {
  const grid = shadowRoot ? shadowRoot.getElementById('tab-switcher-grid') : null;
  if (!grid) return;

  visibleTabs = computeVisibleTabs();
  if (selectedIndex >= visibleTabs.length) selectedIndex = Math.max(0, visibleTabs.length - 1);
  if (selectedIndex < 0) selectedIndex = 0;

  grid.textContent = '';
  cardElements = [];

  if (visibleTabs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'tab-switcher-empty';
    empty.textContent = 'No matching tabs';
    grid.appendChild(empty);
    updateActiveFooter();
    return;
  }

  const isDark = getEffectiveTheme() === 'dark';

  visibleTabs.forEach((tab, index) => {
    const tabCard = document.createElement('div');
    tabCard.className = 'tab-switcher-card';
    if (index === selectedIndex) tabCard.classList.add('selected');
    if (tab.id === currentTabId) tabCard.classList.add('current');

    // Preview box
    const previewDiv = document.createElement('div');
    previewDiv.className = 'tab-switcher-preview';

    const previewImg = document.createElement('img');
    const previewSrc =
      tab.screenshot && currentSettings.showPreviews
        ? tab.screenshot
        : getFallbackPreview(tab.url, isDark);
    previewImg.setAttribute('src', previewSrc);
    previewImg.setAttribute('alt', '');
    previewImg.draggable = false;
    previewDiv.appendChild(previewImg);

    // Status badges (audio / mute / pinned)
    if (tab.audible || tab.muted || tab.pinned) {
      const badges = document.createElement('div');
      badges.className = 'tab-switcher-status-badges';

      if (tab.audible || tab.muted) {
        const audioBtn = document.createElement('button');
        audioBtn.type = 'button';
        audioBtn.className = `tab-switcher-badge tab-switcher-badge-audio${tab.muted ? ' muted' : ''}`;
        audioBtn.title = tab.muted ? 'Unmute tab (M)' : 'Mute tab (M)';
        audioBtn.setAttribute('aria-label', audioBtn.title);
        audioBtn.innerHTML = tab.muted
          ? '<svg width="11" height="11" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M9.383 3.076A1 1 0 0110 4v12a1 1 0 01-1.707.707L4.586 13H2a1 1 0 01-1-1V8a1 1 0 011-1h2.586l3.707-3.707a1 1 0 011.09-.217zM12.293 7.293a1 1 0 011.414 0L15 8.586l1.293-1.293a1 1 0 111.414 1.414L16.414 10l1.293 1.293a1 1 0 01-1.414 1.414L15 11.414l-1.293 1.293a1 1 0 01-1.414-1.414L13.586 10l-1.293-1.293a1 1 0 010-1.414z" clip-rule="evenodd"/></svg>'
          : '<svg width="11" height="11" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M9.383 3.076A1 1 0 0110 4v12a1 1 0 01-1.707.707L4.586 13H2a1 1 0 01-1-1V8a1 1 0 011-1h2.586l3.707-3.707a1 1 0 011.09-.217zM14.657 2.929a1 1 0 011.414 0A9.972 9.972 0 0119 10a9.972 9.972 0 01-2.929 7.071 1 1 0 01-1.414-1.414A7.971 7.971 0 0017 10c0-2.21-.894-4.208-2.343-5.657a1 1 0 010-1.414zm-2.829 2.828a1 1 0 011.415 0A5.983 5.983 0 0115 10a5.984 5.984 0 01-1.757 4.243 1 1 0 01-1.415-1.415A3.984 3.984 0 0013 10a3.983 3.983 0 00-1.172-2.828 1 1 0 010-1.415z" clip-rule="evenodd"/></svg>';
        audioBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          switcherPinned = true;
          toggleMuteFromSwitcher(tab.id);
        });
        badges.appendChild(audioBtn);
      }

      if (tab.pinned) {
        const pinBadge = document.createElement('span');
        pinBadge.className = 'tab-switcher-badge';
        pinBadge.title = 'Pinned tab';
        pinBadge.innerHTML =
          '<svg width="10" height="10" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z"/></svg>';
        badges.appendChild(pinBadge);
      }

      previewDiv.appendChild(badges);
    }

    // Quick-jump index badge (1-9)
    if (index < 9) {
      const idxBadge = document.createElement('span');
      idxBadge.className = 'tab-switcher-index';
      idxBadge.textContent = String(index + 1);
      previewDiv.appendChild(idxBadge);
    }

    // Close button on hover/selected
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tab-switcher-close';
    closeBtn.title = 'Close tab (Backspace / Middle-click)';
    closeBtn.setAttribute('aria-label', `Close ${tab.title || 'tab'}`);
    closeBtn.textContent = '\u00d7';
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      switcherPinned = true;
      closeTabFromSwitcher(tab.id);
    });
    previewDiv.appendChild(closeBtn);

    // Title + favicon row
    const infoDiv = document.createElement('div');
    infoDiv.className = 'tab-switcher-info';
    const titleDiv = document.createElement('div');
    titleDiv.className = 'tab-switcher-title';

    const fallbackFavicon = getFallbackFavicon(tab.title, tab.url);
    const faviconImg = document.createElement('img');
    faviconImg.className = 'tab-switcher-favicon';
    faviconImg.setAttribute('src', tab.favIconUrl || fallbackFavicon);
    faviconImg.setAttribute('alt', '');
    faviconImg.draggable = false;
    faviconImg.addEventListener('error', () => {
      if (faviconImg.src !== fallbackFavicon) {
        faviconImg.src = fallbackFavicon;
      }
    });

    const titleSpan = document.createElement('span');
    titleSpan.className = 'tab-switcher-title-text';
    titleSpan.textContent = tab.title || 'Untitled';

    titleDiv.appendChild(faviconImg);
    titleDiv.appendChild(titleSpan);

    if (tab.id === currentTabId) {
      const dot = document.createElement('span');
      dot.className = 'tab-switcher-current-dot';
      dot.title = 'Current tab';
      titleDiv.appendChild(dot);
    }

    infoDiv.appendChild(titleDiv);
    tabCard.appendChild(previewDiv);
    tabCard.appendChild(infoDiv);

    // Only real pointer movement selects a card (prevents resting-cursor hijacks)
    tabCard.addEventListener('mousemove', (e) => {
      if ((!e.movementX && !e.movementY) || selectedIndex === index) return;
      updateSelection(index);
    });

    // Middle-click closes the tab directly
    tabCard.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      switcherPinned = true;
      closeTabFromSwitcher(tab.id);
    });

    // Left-click switches to the tab
    tabCard.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      switchToTab(tab.id);
    });

    grid.appendChild(tabCard);
    cardElements.push(tabCard);
  });

  if (cardElements[selectedIndex]) {
    cardElements[selectedIndex].scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
      behavior: 'auto'
    });
  }
  updateActiveFooter();
}

async function showSwitcher() {
  if (switcherVisible || !document.body) return;

  switcherVisible = true;
  switcherPinned = currentSettings.switcherMode === 'sticky';
  searchQuery = '';

  armSafetyTimeout();
  sendMsg({ action: 'switcherShown' });

  await loadSettings();
  if (!switcherVisible) return;
  switcherPinned = currentSettings.switcherMode === 'sticky';
  armSafetyTimeout();
  cleanupZombies();

  const host = document.createElement('div');
  host.id = 'tab-switcher-host';
  host.style.cssText =
    'position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 2147483647; pointer-events: none;';
  document.body.appendChild(host);

  // Closed shadow root keeps other tabs' titles & screenshots private from host page scripts
  shadowRoot = host.attachShadow({ mode: 'closed' });

  const themeStyle = document.createElement('style');
  themeStyle.textContent = getThemeStyles();
  shadowRoot.appendChild(themeStyle);

  const theme = getEffectiveTheme();
  const overlay = document.createElement('div');
  overlay.id = 'tab-switcher-overlay';
  overlay.className = `theme-${theme}`;
  overlay.style.visibility = 'hidden';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', 'Switch tab');
  overlay.innerHTML = `
    <div class="tab-switcher-container">
      <div class="tab-switcher-search-bar${switcherPinned ? ' visible' : ''}" id="tab-switcher-search-bar">
        <svg class="tab-switcher-search-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <circle cx="8.5" cy="8.5" r="5.25"/>
          <path d="M12.4 12.4L16 16"/>
        </svg>
        <input
          type="text"
          id="tab-switcher-search-input"
          class="tab-switcher-search-input"
          placeholder="Filter open tabs by title or site..."
          aria-label="Filter open tabs by title or site"
          autocomplete="off"
          spellcheck="false"
        />
        <span class="tab-switcher-search-count" id="tab-switcher-search-count"></span>
      </div>
      <div class="tab-switcher-grid" id="tab-switcher-grid"></div>
      <div class="tab-switcher-footer">
        <div class="tab-switcher-active-meta" aria-live="polite">
          <span class="tab-switcher-active-title" id="tab-switcher-active-title"></span>
          <span class="tab-switcher-active-url" id="tab-switcher-active-url"></span>
        </div>
        <div class="tab-switcher-hints">
          <button type="button" class="tab-switcher-hint-btn" id="tab-switcher-search-trigger" title="Filter all open tabs (/ or F)">
            <kbd class="tab-switcher-kbd">/</kbd> Search
          </button>
          <span class="tab-switcher-hint-item"><kbd class="tab-switcher-kbd">⌫</kbd> Close</span>
          <span class="tab-switcher-hint-item"><kbd class="tab-switcher-kbd">Esc</kbd></span>
        </div>
      </div>
    </div>
  `;

  shadowRoot.appendChild(overlay);

  const styleLink = document.createElement('link');
  styleLink.rel = 'stylesheet';
  styleLink.href = chrome.runtime.getURL('styles.css');

  await new Promise((resolve) => {
    styleLink.onload = resolve;
    styleLink.onerror = resolve;
    shadowRoot.insertBefore(styleLink, themeStyle);
    setTimeout(resolve, 60);
  });

  if (!switcherVisible || !shadowRoot) return;

  renderGrid();
  overlay.style.visibility = 'visible';

  const searchInput = shadowRoot.getElementById('tab-switcher-search-input');
  const searchTrigger = shadowRoot.getElementById('tab-switcher-search-trigger');

  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      selectedIndex = 0;
      renderGrid();
    });
    if (switcherPinned) {
      focusSearchInput(searchInput);
    }
  }

  if (searchTrigger) {
    searchTrigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      pinAndFocusSearch();
    });
  }

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) {
      e.preventDefault();
      e.stopPropagation();
      hideSwitcher();
    }
  });
}

window.addEventListener('pagehide', () => hideSwitcher());

function hideSwitcher() {
  if (!switcherVisible) return;

  if (safetyTimeout) {
    clearTimeout(safetyTimeout);
    safetyTimeout = null;
  }

  const host = document.getElementById('tab-switcher-host');
  if (host) host.remove();
  shadowRoot = null;
  cardElements = [];
  restorePageFocus();

  switcherVisible = false;
  switcherPinned = false;
  searchQuery = '';

  ctrlPressed = false;
  metaPressed = false;
  shiftPressed = false;
  altPressed = false;

  sendMsg({ action: 'switcherHidden' });
}

function switchToTab(tabId) {
  hideSwitcher();
  sendMsg({ action: 'switchToTab', tabId });
}

function isSearchInputFocused() {
  if (!shadowRoot) return false;
  const input = shadowRoot.getElementById('tab-switcher-search-input');
  return Boolean(input && shadowRoot.activeElement === input);
}

// Listen for messages from background script
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  (async () => {
    try {
      if (request.action === 'ping') {
        sendResponse({ success: true });
      } else if (request.action === 'settingsUpdated') {
        await loadSettings();
        sendResponse({ success: true });
      } else if (request.action === 'frameSwitcherKey') {
        if (request.key === 'escape') {
          hideSwitcher();
        } else if (switcherVisible && !switcherPinned && visibleTabs[selectedIndex]) {
          switchToTab(visibleTabs[selectedIndex].id);
        }
        sendResponse({ success: true });
      } else if (request.action === 'closePeek') {
        closePeek();
        sendResponse({ success: true });
      } else if (request.action === 'toggleSwitcher') {
        allWindowTabs = request.tabs || [];
        currentTabId = request.currentTabId;
        const direction = request.direction || 'forward';

        if (switcherVisible) {
          if (visibleTabs.length > 0) {
            const delta = direction === 'forward' ? 1 : -1;
            updateSelection(selectedIndex + delta);
            armSafetyTimeout();
          }
        } else {
          visibleTabs = computeVisibleTabs();
          if (direction === 'forward') {
            selectedIndex = visibleTabs.length > 1 ? 1 : 0;
          } else {
            selectedIndex = visibleTabs.length > 1 ? visibleTabs.length - 1 : 0;
          }

          if (modifierAlreadyReleased()) {
            if (visibleTabs[selectedIndex]) switchToTab(visibleTabs[selectedIndex].id);
          } else {
            await showSwitcher();
          }
        }
        sendResponse({ success: true });
      }
    } catch (error) {
      console.error('Error in message listener:', error);
      sendResponse({ success: false, error: error.message });
    }
  })();
  return true;
});

const MODIFIER_KEYS = ['Control', 'Meta', 'Alt', 'Shift'];

// The key as printed on the keyboard. On a Mac, Option turns letters and digits into symbols.
function getActionKey(e) {
  if (e.altKey) {
    const match = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(e.code || '');
    if (match) return (match[1] || match[2]).toLowerCase();
    if (e.code === 'Slash') return '/';
  }
  return e.key.toLowerCase();
}

function handleGlobalKeydown(e) {
  // Events made up by the page must not close, mute or switch tabs
  if (!e.isTrusted || !e.key) return;

  if (e.key === 'Control') ctrlPressed = true;
  if (e.key === 'Meta') metaPressed = true;
  if (e.key === 'Shift') shiftPressed = true;
  if (e.key === 'Alt') altPressed = true;

  if (!switcherVisible) return;

  // The page still sees keys typed in our search field, but not that it is a text field, so its
  // own shortcuts would fire: typing "m" in the switcher on YouTube muted the video.
  if (!MODIFIER_KEYS.includes(e.key)) e.stopImmediatePropagation();

  // Enter and arrows belong to the input method while it is composing text
  if (e.isComposing) return;

  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    hideSwitcher();
    return;
  }

  if (e.key === 'Enter') {
    e.preventDefault();
    e.stopPropagation();
    if (visibleTabs[selectedIndex]) {
      switchToTab(visibleTabs[selectedIndex].id);
    }
    return;
  }

  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
    e.preventDefault();
    e.stopPropagation();
    updateSelection(selectedIndex + 1);
    armSafetyTimeout();
    return;
  }

  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
    e.preventDefault();
    e.stopPropagation();
    updateSelection(selectedIndex - 1);
    armSafetyTimeout();
    return;
  }

  if (e.key === 'Tab') {
    e.preventDefault();
    e.stopPropagation();
    updateSelection(selectedIndex + (e.shiftKey ? -1 : 1));
    armSafetyTimeout();
    return;
  }

  if (isSearchInputFocused()) return;

  // In hold mode the shortcut's modifier is still down here, so it can't be a reason to ignore
  // the key. Once the switcher is pinned, Ctrl/Cmd/Alt combinations belong to the browser again.
  if (switcherPinned && (e.ctrlKey || e.metaKey || e.altKey)) return;

  const key = getActionKey(e);

  // "/" or "f" opens and focuses live search (pins the switcher open).
  // On many keyboards "/" needs Shift, which is awkward together with the held modifier.
  if (key === '/' || key === 'f') {
    e.preventDefault();
    pinAndFocusSearch();
    return;
  }

  // Quick actions: Backspace/Delete/W (close), M (mute), 1-9 (jump)
  const selectedTab = visibleTabs[selectedIndex];
  if (key === 'backspace' || key === 'delete' || key === 'w') {
    if (!selectedTab) return;
    e.preventDefault();
    switcherPinned = true;
    closeTabFromSwitcher(selectedTab.id);
    return;
  }

  if (key === 'm') {
    if (!selectedTab) return;
    e.preventDefault();
    switcherPinned = true;
    toggleMuteFromSwitcher(selectedTab.id);
    return;
  }

  if (/^[1-9]$/.test(key)) {
    const tab = visibleTabs[parseInt(key, 10) - 1];
    if (!tab) return;
    e.preventDefault();
    switchToTab(tab.id);
  }
}

function handleGlobalKeyup(e) {
  if (!e.isTrusted || !e.key) return;

  if (switcherVisible && !MODIFIER_KEYS.includes(e.key)) e.stopImmediatePropagation();

  ctrlPressed = e.ctrlKey;
  metaPressed = e.metaKey;
  shiftPressed = e.shiftKey;
  altPressed = e.altKey;

  const isModifierKey = MODIFIER_KEYS.includes(e.key);
  if (isModifierKey && !ctrlPressed && !metaPressed && !altPressed && !shiftPressed) {
    lastModifierReleaseAt = Date.now();
  }

  if (!switcherVisible || switcherPinned) return;

  if (isModifierKey) {
    e.preventDefault();
    if (!ctrlPressed && !metaPressed && !altPressed && !shiftPressed) {
      if (visibleTabs[selectedIndex]) {
        switchToTab(visibleTabs[selectedIndex].id);
      }
    }
  }
}

function handleGlobalKeypress(e) {
  if (switcherVisible) e.stopImmediatePropagation();
}

// On window, so we come before anything the page listens for on document
window.addEventListener('keydown', handleGlobalKeydown, true);
window.addEventListener('keypress', handleGlobalKeypress, true);
window.addEventListener('keyup', handleGlobalKeyup, true);

// ========== PEEK FEATURE ==========

let peekVisible = false;
let peekHost = null;
let peekShadowRoot = null;
const PEEK_FRAME_NAME = 'tab-switcher-peek-frame';

// Require ONLY the configured modifier to be held (avoids hijacking e.g. Cmd+Shift+Click)
function isPeekModifierHeld(e) {
  if (currentSettings.peekEnabled === false) return false;
  switch (currentSettings.peekModifier) {
    case 'Alt':
      return e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    case 'Control':
      return e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
    case 'Meta':
      return e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    case 'Shift':
      return e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    default:
      return e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
  }
}

// Walk composedPath so links inside open Shadow DOM trees work too
function findClosestLink(e) {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  for (const node of path) {
    if (node && node.nodeType === 1 && node.tagName && node.tagName.toUpperCase() === 'A') {
      const href = typeof node.href === 'string' ? node.href : node.href?.baseVal;
      if (href) return { element: node, href };
    }
  }
  return null;
}

let peekHintActive = false;

function showPeekHints() {
  if (peekHintActive || !document.documentElement) return;
  peekHintActive = true;
  document.documentElement.classList.add('tab-switcher-peek-active');
}

function hidePeekHints() {
  if (!peekHintActive || !document.documentElement) return;
  peekHintActive = false;
  document.documentElement.classList.remove('tab-switcher-peek-active');
}

// Inject minimal cursor hint style only on HTML documents with a head
if (document.head) {
  const peekGlobalStyle = document.createElement('style');
  peekGlobalStyle.textContent = `
    .tab-switcher-peek-active a[href] {
      cursor: zoom-in !important;
    }
    .tab-switcher-peek-active a[href]:hover {
      outline: 2px dashed rgba(59, 130, 246, 0.5) !important;
      outline-offset: 2px !important;
      border-radius: 3px !important;
    }
  `;
  document.head.appendChild(peekGlobalStyle);
}

document.addEventListener(
  'keydown',
  (e) => {
    if (peekVisible || switcherVisible || currentSettings.peekEnabled === false) return;
    if (e.key === currentSettings.peekModifier && isPeekModifierHeld(e)) {
      showPeekHints();
    } else if (peekHintActive && !isPeekModifierHeld(e)) {
      hidePeekHints();
    }
  },
  true
);

document.addEventListener(
  'keyup',
  (e) => {
    if (e.key === currentSettings.peekModifier) {
      hidePeekHints();
    }
  },
  true
);

document.addEventListener(
  'click',
  (e) => {
    if (!e.isTrusted || currentSettings.peekEnabled === false || !isPeekModifierHeld(e)) return;

    const match = findClosestLink(e);
    if (!match) return;

    const url = match.href;
    if (!/^https?:\/\//i.test(url) || url === window.location.href + '#') return;

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    hidePeekHints();
    openPeek(url, match.element.textContent?.trim() || url);
  },
  true
);

async function openPeek(url, title) {
  if (!document.body) return;
  if (peekVisible) closePeek();

  peekVisible = true;

  peekHost = document.createElement('div');
  peekHost.id = 'tab-switcher-peek-host';
  peekHost.style.cssText =
    'position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 2147483647;';
  document.body.appendChild(peekHost);

  peekShadowRoot = peekHost.attachShadow({ mode: 'closed' });

  const theme = getEffectiveTheme();
  const accent = accentColors[currentSettings.accentColor] || accentColors.blue;

  const displayTitle = title.length > 60 ? title.substring(0, 57) + '...' : title;
  let displayUrl = url;
  try {
    const parsed = new URL(url);
    displayUrl = parsed.hostname + parsed.pathname;
    if (displayUrl.length > 60) displayUrl = displayUrl.substring(0, 57) + '...';
  } catch (e) {}

  const isDark = theme === 'dark';
  const sizePercent = currentSettings.peekSize || 75;
  const sizeVW = sizePercent + 'vw';
  const sizeVH = sizePercent + 'vh';
  const blurPx = currentSettings.peekBlur ?? 4;
  const bgOpacity = isDark ? 0.3 + blurPx / 40 : 0.15 + blurPx / 50;

  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    .peek-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, ${bgOpacity.toFixed(2)});
      backdrop-filter: blur(${blurPx}px);
      -webkit-backdrop-filter: blur(${blurPx}px);
      display: flex;
      align-items: center;
      justify-content: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      animation: peekFadeIn 0.14s ease-out;
    }
    @keyframes peekFadeIn { from { opacity: 0; } to { opacity: 1; } }
    @keyframes peekSlideUp {
      from { opacity: 0; transform: translateY(16px) scale(0.97); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    .peek-panel {
      width: ${sizeVW};
      max-width: ${sizePercent >= 96 ? '100%' : '1600px'};
      height: ${sizeVH};
      max-height: ${sizePercent >= 96 ? '100%' : '1000px'};
      background: ${isDark ? '#1e1e23' : '#ffffff'};
      border-radius: 14px;
      box-shadow: ${
        isDark
          ? '0 25px 60px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.08)'
          : '0 25px 60px rgba(0, 0, 0, 0.2), 0 0 0 1px rgba(0, 0, 0, 0.06)'
      };
      display: flex;
      flex-direction: column;
      overflow: hidden;
      animation: peekSlideUp 0.18s ease-out;
    }
    .peek-titlebar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 14px;
      background: ${isDark ? '#16161a' : '#f5f5f7'};
      border-bottom: 1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'};
      flex-shrink: 0;
      user-select: none;
    }
    .peek-titlebar-info {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .peek-title {
      font-size: 13px;
      font-weight: 600;
      color: ${isDark ? '#e4e4e7' : '#18181b'};
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .peek-url {
      font-size: 11px;
      color: ${isDark ? '#71717a' : '#71717a'};
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .peek-btn {
      background: ${isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)'};
      border: 1px solid ${isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)'};
      color: ${isDark ? '#d4d4d8' : '#3f3f46'};
      border-radius: 8px;
      padding: 6px 11px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
      font-family: inherit;
      transition: background 0.1s, color 0.1s;
    }
    .peek-btn:hover {
      background: ${isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.1)'};
      color: ${isDark ? '#ffffff' : '#18181b'};
    }
    .peek-btn-open {
      background: ${accent.primary};
      border-color: ${accent.primary};
      color: #ffffff;
    }
    .peek-btn-open:hover {
      background: ${accent.primary};
      filter: brightness(1.12);
      color: #ffffff;
    }
    .peek-btn-close {
      width: 30px;
      height: 30px;
      padding: 0;
      justify-content: center;
      font-size: 16px;
      line-height: 1;
    }
    .peek-content {
      flex: 1;
      position: relative;
      overflow: hidden;
    }
    .peek-iframe {
      width: 100%;
      height: 100%;
      border: none;
      background: ${isDark ? '#1e1e23' : '#ffffff'};
    }
    .peek-loading {
      position: absolute;
      top: 0; left: 0; right: 0;
      height: 3px;
      background: ${isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)'};
      overflow: hidden;
    }
    .peek-loading-bar {
      height: 100%;
      width: 30%;
      background: ${accent.primary};
      border-radius: 3px;
      animation: peekLoading 1.2s ease-in-out infinite;
    }
    @keyframes peekLoading {
      0% { transform: translateX(-100%); }
      100% { transform: translateX(400%); }
    }
    .peek-loading.loaded { opacity: 0; transition: opacity 0.3s; }
    .peek-error {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      height: 100%;
      gap: 12px;
      color: ${isDark ? '#a1a1aa' : '#52525b'};
      font-size: 14px;
      padding: 40px;
      text-align: center;
    }
  `;

  peekShadowRoot.appendChild(style);

  const backdrop = document.createElement('div');
  backdrop.className = 'peek-backdrop';
  backdrop.innerHTML = `
    <div class="peek-panel">
      <div class="peek-titlebar">
        <div class="peek-titlebar-info">
          <div class="peek-title">${escapeHTML(displayTitle)}</div>
          <div class="peek-url">${escapeHTML(displayUrl)}</div>
        </div>
        <button type="button" class="peek-btn" id="peek-copy-link">Copy Link</button>
        <button type="button" class="peek-btn peek-btn-open" id="peek-open-tab">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M5 1H2.5A1.5 1.5 0 001 2.5v7A1.5 1.5 0 002.5 11h7A1.5 1.5 0 0011 9.5V7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
            <path d="M7 1h4v4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M11 1L5.5 6.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          Open in Tab
        </button>
        <button type="button" class="peek-btn peek-btn-close" id="peek-close" aria-label="Close peek">\u00d7</button>
      </div>
      <div class="peek-content">
        <div class="peek-loading" id="peek-loading">
          <div class="peek-loading-bar"></div>
        </div>
        <iframe class="peek-iframe" id="peek-iframe" name="${PEEK_FRAME_NAME}" loading="eager"></iframe>
      </div>
    </div>
  `;

  peekShadowRoot.appendChild(backdrop);

  const iframe = peekShadowRoot.getElementById('peek-iframe');
  const loading = peekShadowRoot.getElementById('peek-loading');

  let currentPeekUrl = url;
  let peekFallbackShown = false;

  async function fallbackToPeekPopup(fallbackUrl = currentPeekUrl) {
    if (peekFallbackShown || !peekVisible) return;
    peekFallbackShown = true;
    loading.classList.add('loaded');

    const response = await sendMsg({
      action: 'openInPopup',
      url: fallbackUrl,
      sizePercent: currentSettings.peekSize
    });

    if (response && response.success) {
      closePeek();
      return;
    }

    showPeekError(fallbackUrl, true);
  }

  async function isEmbedBlocked() {
    const response = await sendMsg({ action: 'isFrameReachable', frameName: PEEK_FRAME_NAME });
    return response?.reachable === false;
  }

  let embedChecked = false;

  iframe.addEventListener('load', async () => {
    loading.classList.add('loaded');
    // Escape pressed inside the previewed page never reaches this document
    sendMsg({ action: 'watchPeekFrame', frameName: PEEK_FRAME_NAME });

    if (!embedChecked) {
      embedChecked = true;
      if (await isEmbedBlocked()) {
        fallbackToPeekPopup(url);
        return;
      }
    }

    try {
      const iframeUrl = iframe.contentWindow.location.href;
      if (iframeUrl && iframeUrl !== 'about:blank') {
        currentPeekUrl = iframeUrl;
        const titleEl = peekShadowRoot?.querySelector('.peek-title');
        const urlEl = peekShadowRoot?.querySelector('.peek-url');
        if (titleEl) {
          try {
            const newTitle = iframe.contentDocument.title || iframeUrl;
            titleEl.textContent =
              newTitle.length > 60 ? newTitle.substring(0, 57) + '...' : newTitle;
          } catch (e) {}
        }
        if (urlEl) {
          try {
            const parsed = new URL(iframeUrl);
            let short = parsed.hostname + parsed.pathname;
            if (short.length > 60) short = short.substring(0, 57) + '...';
            urlEl.textContent = short;
          } catch (e) {}
        }
      }
    } catch (e) {
      // Cross-origin frame
    }
  });

  iframe.addEventListener('error', () => fallbackToPeekPopup(url));
  iframe.src = url;

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closePeek();
  });

  peekShadowRoot.getElementById('peek-close').addEventListener('click', closePeek);

  const copyBtn = peekShadowRoot.getElementById('peek-copy-link');
  copyBtn.addEventListener('click', async () => {
    try {
      const liveUrl = iframe.contentWindow.location.href;
      if (liveUrl && liveUrl !== 'about:blank') currentPeekUrl = liveUrl;
    } catch (e) {}
    try {
      await navigator.clipboard.writeText(currentPeekUrl);
      copyBtn.textContent = 'Copied!';
      setTimeout(() => {
        if (copyBtn.isConnected) copyBtn.textContent = 'Copy Link';
      }, 1500);
    } catch (e) {
      copyBtn.textContent = 'Copy failed';
    }
  });

  peekShadowRoot.getElementById('peek-open-tab').addEventListener('click', () => {
    try {
      const liveUrl = iframe.contentWindow.location.href;
      if (liveUrl && liveUrl !== 'about:blank') currentPeekUrl = liveUrl;
    } catch (e) {}
    sendMsg({ action: 'openInNewTab', url: currentPeekUrl });
    closePeek();
  });

  document.addEventListener('keydown', handlePeekKeydown, true);
}

function showPeekError(url, preferPopup = false) {
  if (!peekShadowRoot) return;
  const content = peekShadowRoot.querySelector('.peek-content');
  if (!content) return;

  const primaryButtonLabel = preferPopup ? 'Open in Popup' : 'Open in New Tab';
  content.innerHTML = `
    <div class="peek-error">
      <div>This site blocks inline embedding.</div>
      <button type="button" class="peek-btn peek-btn-open" id="peek-error-open">${primaryButtonLabel}</button>
    </div>
  `;

  const openBtn = peekShadowRoot.getElementById('peek-error-open');
  if (openBtn) {
    openBtn.addEventListener('click', () => {
      sendMsg(
        preferPopup
          ? { action: 'openInPopup', url, sizePercent: currentSettings.peekSize }
          : { action: 'openInNewTab', url }
      );
      closePeek();
    });
  }
}

function handlePeekKeydown(e) {
  if (!peekVisible) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closePeek();
  }
}

function closePeek() {
  if (!peekVisible) return;
  peekVisible = false;

  if (peekHost) {
    peekHost.remove();
    peekHost = null;
  }
  peekShadowRoot = null;
  document.removeEventListener('keydown', handlePeekKeydown, true);
}

function escapeHTML(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}
