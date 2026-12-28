// Options page script for Tab Switcher Previews v3.1.1

const SETTINGS_KEY = 'tabSwitcherSettings';
const LEGACY_SETTINGS_KEY = 'arcTabSwitcherSettings';

const defaultSettings = {
  theme: 'dark',
  accentColor: 'blue',
  previewSize: 100,
  maxTabs: 'auto',
  showPreviews: true,
  switcherMode: 'hold',
  peekEnabled: true,
  peekModifier: 'Alt',
  peekSize: 75,
  peekBlur: 4
};

const accentHex = {
  blue: '#3b82f6',
  purple: '#8b5cf6',
  pink: '#ec4899',
  red: '#ef4444',
  orange: '#f97316',
  green: '#22c55e',
  teal: '#14b8a6'
};

async function loadSettings() {
  try {
    const result = await chrome.storage.local.get([SETTINGS_KEY, LEGACY_SETTINGS_KEY]);
    const saved = result[SETTINGS_KEY] || result[LEGACY_SETTINGS_KEY] || {};

    if (!result[SETTINGS_KEY] && result[LEGACY_SETTINGS_KEY]) {
      await chrome.storage.local.set({ [SETTINGS_KEY]: saved });
    }

    return { ...defaultSettings, ...saved };
  } catch (error) {
    console.error('Failed to load settings:', error);
    return { ...defaultSettings };
  }
}

async function saveSettings(settings) {
  try {
    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
    chrome.runtime.sendMessage({ action: 'settingsUpdated' }).catch(() => {});
    showSaveStatus('Settings saved');
  } catch (error) {
    console.error('Failed to save settings:', error);
    showSaveStatus('Failed to save', true);
  }
}

let saveStatusTimeout = null;
function showSaveStatus(message, isError = false) {
  const statusEl = document.getElementById('saveStatus');
  statusEl.textContent = message;
  statusEl.style.color = isError ? '#ef4444' : '#22c55e';
  statusEl.style.opacity = '1';

  if (saveStatusTimeout) {
    clearTimeout(saveStatusTimeout);
  }
  saveStatusTimeout = setTimeout(() => {
    statusEl.style.opacity = '0';
    saveStatusTimeout = null;
  }, 2200);
}

function applyOptionsTheme(theme, accent) {
  document.body.classList.remove('dark-theme', 'light-theme', 'auto-theme');
  if (theme === 'system') {
    document.body.classList.add('auto-theme');
  } else if (theme === 'light') {
    document.body.classList.add('light-theme');
  } else {
    document.body.classList.add('dark-theme');
  }

  document.documentElement.style.setProperty('--accent', accentHex[accent] || accentHex.blue);
}

function updatePeekDependentUI(enabled) {
  const container = document.getElementById('peekDependent');
  if (container) {
    container.classList.toggle('disabled', !enabled);
  }
}

function applySettingsToUI(settings) {
  document.getElementById('theme').value = settings.theme;

  document.querySelectorAll('.color-btn').forEach((btn) => {
    const selected = btn.dataset.color === settings.accentColor;
    btn.classList.toggle('selected', selected);
    btn.setAttribute('aria-pressed', String(selected));
  });

  document.getElementById('previewSize').value = settings.previewSize;
  document.getElementById('previewSizeValue').textContent = settings.previewSize + '%';

  document.getElementById('switcherMode').value = settings.switcherMode;
  document.getElementById('maxTabs').value = settings.maxTabs;
  document.getElementById('showPreviews').checked = settings.showPreviews;

  document.getElementById('peekEnabled').checked = settings.peekEnabled !== false;
  updatePeekDependentUI(settings.peekEnabled !== false);
  document.getElementById('peekModifier').value = settings.peekModifier;
  document.getElementById('peekSize').value = settings.peekSize;
  document.getElementById('peekSizeValue').textContent = settings.peekSize + '%';
  document.getElementById('peekBlur').value = settings.peekBlur;
  document.getElementById('peekBlurValue').textContent = settings.peekBlur + 'px';
}

async function loadAssignedShortcuts() {
  try {
    const manifest = chrome.runtime.getManifest();
    const versionEl = document.getElementById('versionLabel');
    if (versionEl && manifest?.version) {
      versionEl.textContent = `Version ${manifest.version}`;
    }

    if (chrome.commands?.getAll) {
      const commands = await chrome.commands.getAll();
      const forward = commands.find((c) => c.name === 'tab-switcher-forward');
      const backward = commands.find((c) => c.name === 'tab-switcher-backward');
      const lastTab = commands.find((c) => c.name === 'last-tab');
      const forwardEl = document.getElementById('shortcutForward');
      const backwardEl = document.getElementById('shortcutBackward');
      const lastTabEl = document.getElementById('shortcutLastTab');
      if (forwardEl) forwardEl.textContent = forward?.shortcut || 'Not set';
      if (backwardEl) backwardEl.textContent = backward?.shortcut || 'Not set';
      if (lastTabEl) lastTabEl.textContent = lastTab?.shortcut || 'Not set';
    }
  } catch (error) {
    // Keep fallback labels if commands API is unavailable
  }
}

async function init() {
  let settings = await loadSettings();
  applySettingsToUI(settings);
  applyOptionsTheme(settings.theme, settings.accentColor);
  loadAssignedShortcuts();

  document.getElementById('theme').addEventListener('change', async (e) => {
    settings.theme = e.target.value;
    applyOptionsTheme(settings.theme, settings.accentColor);
    await saveSettings(settings);
  });

  document.querySelectorAll('.color-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      settings.accentColor = btn.dataset.color;
      applySettingsToUI(settings);
      applyOptionsTheme(settings.theme, settings.accentColor);
      await saveSettings(settings);
    });
  });

  document.getElementById('previewSize').addEventListener('input', (e) => {
    document.getElementById('previewSizeValue').textContent = e.target.value + '%';
  });
  document.getElementById('previewSize').addEventListener('change', async (e) => {
    settings.previewSize = parseInt(e.target.value, 10);
    await saveSettings(settings);
  });

  document.getElementById('switcherMode').addEventListener('change', async (e) => {
    settings.switcherMode = e.target.value;
    await saveSettings(settings);
  });

  document.getElementById('maxTabs').addEventListener('change', async (e) => {
    settings.maxTabs = e.target.value;
    await saveSettings(settings);
  });

  document.getElementById('showPreviews').addEventListener('change', async (e) => {
    settings.showPreviews = e.target.checked;
    await saveSettings(settings);
  });

  document.getElementById('peekEnabled').addEventListener('change', async (e) => {
    settings.peekEnabled = e.target.checked;
    updatePeekDependentUI(settings.peekEnabled);
    await saveSettings(settings);
  });

  document.getElementById('peekModifier').addEventListener('change', async (e) => {
    settings.peekModifier = e.target.value;
    await saveSettings(settings);
  });

  document.getElementById('peekSize').addEventListener('input', (e) => {
    document.getElementById('peekSizeValue').textContent = e.target.value + '%';
  });
  document.getElementById('peekSize').addEventListener('change', async (e) => {
    settings.peekSize = parseInt(e.target.value, 10);
    await saveSettings(settings);
  });

  document.getElementById('peekBlur').addEventListener('input', (e) => {
    document.getElementById('peekBlurValue').textContent = e.target.value + 'px';
  });
  document.getElementById('peekBlur').addEventListener('change', async (e) => {
    settings.peekBlur = parseInt(e.target.value, 10);
    await saveSettings(settings);
  });

  document.getElementById('clearCacheBtn').addEventListener('click', async () => {
    try {
      await chrome.runtime.sendMessage({ action: 'clearScreenshotCache' });
      showSaveStatus('Preview cache cleared');
    } catch (error) {
      showSaveStatus('Failed to clear cache', true);
    }
  });

  document.getElementById('resetSettingsBtn').addEventListener('click', async () => {
    settings = { ...defaultSettings };
    applySettingsToUI(settings);
    applyOptionsTheme(settings.theme, settings.accentColor);
    await saveSettings(settings);
    showSaveStatus('Settings reset to defaults');
  });

  document.getElementById('shortcutsLinkTop').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });
}

document.addEventListener('DOMContentLoaded', init);
