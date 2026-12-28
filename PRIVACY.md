# Privacy Policy

Tab Switcher Previews processes browsing data strictly locally on your device to provide live tab previews, recent-tab ordering, tab search, and optional Link Peek.

## What the extension accesses

- Open tab metadata (title, URL, favicon, pinned/audible/muted state, and window membership)
- Visible-tab screenshots captured locally to render preview thumbnails
- User preferences for theme, selected tab color, preview size, switcher mode, and Peek settings

## How data is used

- Tab metadata is used to build the recent-tab switcher, live tab search, and audio/pin indicators
- Screenshots are resized and stored locally in `chrome.storage.local` so previews load instantly
- MRU tab ordering is stored in `chrome.storage.session` and cleared when the browser closes
- Settings are stored locally in `chrome.storage.local`

## Incognito handling

- Incognito tabs are never captured to the screenshot cache and never receive cached previews from normal windows

## Data sharing

- The extension never transmits browsing history, tab metadata, screenshots, or settings to any remote server
- No analytics, advertising, trackers, or third-party APIs are used
- No data is sold or shared with third parties

## Storage & user control

- Screenshot cache entries are automatically capped and pruned (max 25 thumbnails)
- Turning off **Show page previews** stops capturing screenshots and deletes the saved ones
- You can clear the local preview cache or reset all settings anytime at the bottom of the settings page

## Optional Link Peek behavior

- Link Peek can be enabled or disabled in Settings and only embeds sites that permit embedding
- When a site blocks embedding, Link Peek falls back to opening it in a focused popup window or normal tab

## Contact

mlamirmusa@gmail.com
