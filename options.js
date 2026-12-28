// Settings page for Tab Switcher Previews

const SETTINGS_KEY = 'tabSwitcherSettings';
const LEGACY_SETTINGS_KEY = 'arcTabSwitcherSettings';
const SCREENSHOT_CACHE_KEY = 'tabScreenshotCacheV2';
const IS_MAC = navigator.platform.startsWith('Mac');

const defaultSettings = {
  theme: 'dark',
  highlightColor: 'gray',
  previewSize: 100,
  maxTabs: 'auto',
  showPreviews: true,
  switcherMode: 'hold',
  peekEnabled: true,
  peekModifier: 'Alt',
  peekSize: 75,
  peekBlur: 4
};

const COLORS = {
  gray: '#8e8e93',
  blue: '#3b82f6',
  purple: '#8b5cf6',
  pink: '#ec4899',
  red: '#ef4444',
  orange: '#f97316',
  green: '#22c55e',
  teal: '#14b8a6'
};

const MODIFIERS = IS_MAC
  ? { Alt: 'Option', Meta: 'Command', Control: 'Control', Shift: 'Shift' }
  : { Alt: 'Alt', Meta: 'Windows', Control: 'Ctrl', Shift: 'Shift' };

// Chrome reports Mac shortcuts as symbols ("⌃2") and the rest as words ("Alt+X")
const KEY_NAMES = { '⌃': 'Ctrl', '⌥': 'Option', '⇧': 'Shift', '⌘': 'Cmd', '⇥': 'Tab' };

const $ = (id) => document.getElementById(id);
let settings = { ...defaultSettings };
let shortcuts = {};

async function loadSettings() {
  try {
    const result = await chrome.storage.local.get([SETTINGS_KEY, LEGACY_SETTINGS_KEY]);
    const saved = result[SETTINGS_KEY] || result[LEGACY_SETTINGS_KEY] || {};
    settings = { ...defaultSettings, ...saved };
    // Blue used to be the default, so a saved "blue" doesn't mean the user picked it
    if (!saved.highlightColor && saved.accentColor && saved.accentColor !== 'blue') {
      settings.highlightColor = saved.accentColor;
    }
  } catch (error) {
    console.error('Failed to load settings:', error);
  }
}

async function saveSettings(message = 'Saved') {
  render();
  try {
    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
    chrome.runtime.sendMessage({ action: 'settingsUpdated' }).catch(() => {});
    showStatus(message);
  } catch (error) {
    console.error('Failed to save settings:', error);
    showStatus('Could not save. Try again.');
  }
}

let statusTimeout = null;
function showStatus(message) {
  $('saveStatus').textContent = message;
  $('saveStatus').classList.add('visible');
  clearTimeout(statusTimeout);
  statusTimeout = setTimeout(() => $('saveStatus').classList.remove('visible'), 1800);
}

function splitShortcut(shortcut = '') {
  const keys = shortcut.includes('+') ? shortcut.split('+') : [...shortcut];
  return keys.map((key) => KEY_NAMES[key] || key);
}

function keyCaps(keys) {
  return keys.map((key) => {
    const kbd = document.createElement('kbd');
    kbd.textContent = key;
    return kbd;
  });
}

function renderShortcuts() {
  for (const [id, name] of [
    ['shortcutForward', 'tab-switcher-forward'],
    ['shortcutBackward', 'tab-switcher-backward'],
    ['shortcutLastTab', 'last-tab']
  ]) {
    const keys = splitShortcut(shortcuts[name]);
    if (keys.length) {
      $(id).replaceChildren(...keyCaps(keys));
    } else {
      const note = document.createElement('span');
      note.className = 'not-set';
      note.textContent = 'Not set. Another extension may use this key.';
      $(id).replaceChildren(note);
    }
  }

  const keys = splitShortcut(shortcuts['tab-switcher-forward']);
  if (!keys.length) {
    $('howTo').textContent = 'Pick a shortcut below to start switching tabs.';
  } else {
    const key = keys.pop();
    const wrap = (names) => {
      const span = document.createElement('span');
      span.className = 'keys';
      span.append(...keyCaps(names));
      return span;
    };
    $('howTo').replaceChildren(
      ...(settings.switcherMode === 'sticky'
        ? ['Press ', wrap([...keys, key]), ' on any website, then pick a tab or type to search.']
        : ['On any website, hold ', wrap(keys), ' and press ', wrap([key]), ' until you reach the tab you want. Let go to open it.'])
    );
  }

  const usesCtrlTab = ['⌃⇥', 'Ctrl+Tab'].includes(shortcuts['tab-switcher-forward']);
  $('ctrlTabOn').hidden = !usesCtrlTab;
  $('ctrlTabSteps').hidden = usesCtrlTab;
}

async function loadShortcuts() {
  const commands = await chrome.commands.getAll();
  shortcuts = Object.fromEntries(commands.map((command) => [command.name, command.shortcut]));
  renderShortcuts();
}

// The user's own recent tabs, so the example is what the switcher really shows
async function loadStage() {
  const [tabs, stored] = await Promise.all([
    chrome.tabs.query({ currentWindow: true }),
    chrome.storage.local.get(SCREENSHOT_CACHE_KEY)
  ]);
  const cache = stored[SCREENSHOT_CACHE_KEY] || {};
  const recent = tabs
    .filter((tab) => !tab.incognito && /^https?:/.test(tab.url || ''))
    .sort((a, b) => Boolean(cache[b.id]) - Boolean(cache[a.id]) || (b.lastAccessed || 0) - (a.lastAccessed || 0))
    .slice(0, 3)
    .map((tab) => ({ title: tab.title, icon: tab.favIconUrl, picture: cache[tab.id]?.dataUrl }));
  for (const title of ['Your last tab', 'The tab before that', 'And so on']) {
    if (recent.length < 3) recent.push({ title });
  }

  const showCards = () => {
    $('stageCards').replaceChildren(...recent.map((tab, index) => stageCard(tab, index === 1)));
    const picture = settings.showPreviews && recent[0].picture;
    $('stagePage').style.backgroundImage = picture ? `url("${picture}")` : '';
  };
  showCards();
  return showCards;
}

function stageCard({ title, icon, picture }, selected) {
  const favicon = () => {
    const img = document.createElement('img');
    img.className = 'tab-switcher-favicon';
    img.alt = '';
    img.src = icon || 'icon48.png';
    img.addEventListener('error', () => { img.src = 'icon48.png'; }, { once: true });
    return img;
  };
  const card = document.createElement('div');
  card.className = `tab-switcher-card${selected ? ' selected' : ''}`;
  const preview = document.createElement('div');
  preview.className = 'tab-switcher-preview';
  if (picture && settings.showPreviews) {
    const img = document.createElement('img');
    img.alt = '';
    img.src = picture;
    preview.append(img);
  } else {
    preview.classList.add('no-preview');
    preview.append(favicon());
  }
  const row = document.createElement('div');
  row.className = 'tab-switcher-title';
  const text = document.createElement('span');
  text.className = 'tab-switcher-title-text';
  text.textContent = title;
  row.append(favicon(), text);
  card.append(preview, row);
  return card;
}

let showStageCards = () => {};

function render() {
  const systemDark = matchMedia('(prefers-color-scheme: dark)').matches;
  const dark = settings.theme === 'system' ? systemDark : settings.theme !== 'light';
  document.body.className = dark ? 'theme-dark' : 'theme-light';

  const color = settings.highlightColor === 'gray' ? null : COLORS[settings.highlightColor];
  for (const [name, value] of [['--accent', color], ['--accent-knob', color && '#ffffff']]) {
    if (value) document.body.style.setProperty(name, value);
    else document.body.style.removeProperty(name);
  }

  const stage = $('stage');
  stage.style.setProperty('--scale', (0.7 * settings.previewSize) / 100);
  stage.style.setProperty('--columns', 3);
  if (color) stage.style.setProperty('--selected', `color-mix(in srgb, ${color} 55%, transparent)`);
  else stage.style.removeProperty('--selected');
  showStageCards();

  // An older version had a size slider: show whichever size is closest
  const size = [80, 100, 125].reduce((best, value) =>
    Math.abs(value - settings.previewSize) < Math.abs(best - settings.previewSize) ? value : best
  );
  const choices = { ...settings, previewSize: size };
  for (const input of document.querySelectorAll('input[type="radio"]')) {
    input.checked = input.value === String(choices[input.name]);
  }

  $('maxTabs').value = settings.maxTabs;
  $('showPreviews').checked = settings.showPreviews;
  $('peekEnabled').checked = settings.peekEnabled;
  $('peekModifier').value = settings.peekModifier;
  $('peekHint').textContent = `Hold ${MODIFIERS[settings.peekModifier]} and click a link to open it in a floating window.`;
  $('peekSize').value = settings.peekSize;
  $('peekSizeValue').textContent = `${settings.peekSize}%`;
  $('peekBlur').value = settings.peekBlur;
  $('peekBlurValue').textContent = `${settings.peekBlur}px`;
  $('peekOptions').classList.toggle('disabled', !settings.peekEnabled);
  for (const id of ['peekModifier', 'peekSize', 'peekBlur']) $(id).disabled = !settings.peekEnabled;

  renderShortcuts();
}

function buildControls() {
  for (const [value, color] of Object.entries(COLORS)) {
    const label = document.createElement('label');
    label.title = value[0].toUpperCase() + value.slice(1);
    label.style.setProperty('--swatch', color);
    const input = document.createElement('input');
    Object.assign(input, { type: 'radio', name: 'highlightColor', value, ariaLabel: label.title });
    label.append(input, document.createElement('span'));
    $('colors').append(label);
  }
  for (const [value, name] of Object.entries(MODIFIERS)) $('peekModifier').add(new Option(name, value));

  $('consoleKeys').append(...keyCaps(IS_MAC ? ['Option', 'Cmd', 'J'] : ['Ctrl', 'Shift', 'J']));
  $('versionLabel').textContent = `Version ${chrome.runtime.getManifest().version}`;

  // "Ctrl" is right on a Mac too: this part of Chrome reads it as the Control key
  $('ctrlTabCode').textContent = [
    ['tab-switcher-forward', 'Ctrl+Tab'],
    ['tab-switcher-backward', 'Ctrl+Shift+Tab']
  ].map(([commandName, keybinding]) =>
    `await chrome.developerPrivate.updateExtensionCommand(${JSON.stringify({ extensionId: chrome.runtime.id, commandName, keybinding })});`
  ).join('\n');
}

function listen() {
  document.addEventListener('change', (e) => {
    const input = e.target;
    if (input.type === 'radio') {
      settings[input.name] = input.name === 'previewSize' ? Number(input.value) : input.value;
    } else if (input.type === 'checkbox') {
      settings[input.id] = input.checked;
    } else if (input.type === 'range') {
      settings[input.id] = Number(input.value);
    } else {
      settings[input.id] = input.value;
    }
    saveSettings();
  });
  for (const [id, unit] of [['peekSize', '%'], ['peekBlur', 'px']]) {
    $(id).addEventListener('input', (e) => { $(`${id}Value`).textContent = e.target.value + unit; });
  }

  $('changeShortcuts').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
  $('openExtensions').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/' }));
  $('copyCode').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('ctrlTabCode').textContent);
      showStatus('Copied');
    } catch (error) {
      showStatus('Could not copy. Select the code and copy it yourself.');
    }
  });

  $('clearCacheBtn').addEventListener('click', async () => {
    try {
      await chrome.runtime.sendMessage({ action: 'clearScreenshotCache' });
      showStageCards = await loadStage();
      showStatus('Saved previews deleted');
    } catch (error) {
      showStatus('Could not delete the previews. Try again.');
    }
  });
  $('resetSettingsBtn').addEventListener('click', () => {
    settings = { ...defaultSettings };
    saveSettings('Settings reset');
  });

  // Keys may have been changed on Chrome's page in the meantime
  window.addEventListener('focus', loadShortcuts);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadShortcuts(); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render);
}

async function init() {
  buildControls();
  await loadSettings();
  render();
  listen();
  await loadShortcuts();
  showStageCards = await loadStage();
}

init();
