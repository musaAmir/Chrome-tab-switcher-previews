# Tab Switcher Previews

A fast, keyboard-first tab switcher for Chrome on Windows, Mac and Linux, with live page previews, instant tab search, quick tab actions, and floating Link Peek.

## Features

- **MRU Tab Switching** — Orders your window's tabs by most recently used so your active workflow is always one keystroke away.
- **Room for Every Tab** — When your tabs don't all fit, the row scrolls as you move, the next tab peeks in at the edge, and a small count (`+9`) says how many more there are.
- **Live Page Previews** — Captures local screenshot thumbnails automatically as you browse (with theme-aware placeholders for unvisited tabs).
- **Last-Tab Shortcut (`Alt+Q`)** — Jump straight back and forth between your two most recent tabs, on any page, without opening the switcher.
- **Instant Tab Search (`/` or `F`)** — Press `/` or `F` (or switch to Tap & Stay Open mode) to filter every open tab in your window by title or site.
- **Quick Tab Actions** — Press `Backspace` / `W` or middle-click to close tabs, press `M` or click the audio badge to mute/unmute, and press `1`–`9` to jump straight to any of the first nine tabs.
- **Two Switching Modes** — Classic **Hold & Release** (fast Alt-Tab style) or **Tap & Stay Open** for interactive browsing and filtering.
- **Floating Link Peek** — Hold a modifier key (configurable, or toggleable off) and click any link to preview it in a floating panel with Copy Link, Open in Tab, and automatic popup fallback for sites that block embedding.
- **Works on Restricted Pages** — Pressing your shortcut on `chrome://`, New Tab, or Web Store pages jumps straight to your previous tab instead of doing nothing.
- **Customizable & Private** — Dark, Light, and System themes, 8 colors for the selected tab, three preview sizes, preview cache clearing, and 100% local storage with zero tracking.

## Keyboard Controls

- **Switch forward / backward:** `Ctrl+2` / `Ctrl+3` on a Mac, `Alt+X` / `Alt+Z` on Windows and Linux (customizable at `chrome://extensions/shortcuts`)
- **Jump between your two most recent tabs:** `Alt+Q` (`Option+Q` on a Mac)
- **Inside the switcher:**
  - `←` / `→` / `Tab`: Move selection
  - `Enter` (or release modifier in Hold mode): Switch to selected tab
  - `/` or `F`: Pin open & filter all tabs by title or URL
  - `1`–`9`: Jump directly to tab 1–9
  - `Backspace` / `Delete` / `W` / Middle-click / `×`: Close tab
  - `M` / Click audio badge: Mute or unmute tab
  - `Esc` / Click outside: Close without switching (Windows and some Linux desktops keep `Alt+Esc` for themselves, so click outside while `Alt` is held)

### Using Ctrl+Tab

Chrome keeps `Ctrl+Tab` for itself: an extension can't set it, not even as a default, and the shortcuts page doesn't accept it. It can be switched over once by hand. The steps and the code to paste are in the extension's settings under **Use Ctrl+Tab instead**. They rely on an unofficial part of Chrome, so an update could undo it.

## Privacy

- Screenshot previews, settings, and MRU tab order stay strictly on your device using Chrome extension storage.
- Incognito tabs are never captured to disk and never read from the normal-window screenshot cache.
- Zero analytics, ads, trackers, or external servers.

## Tests

`npm install` and `npm test` (only needed for development, leave `node_modules` out of the store upload).

GitHub also runs `npm run test:browser` on every pull request: it loads the extension in Chromium and presses real keys. See `.github/workflows/test.yml` for what it needs.

## License

MIT
