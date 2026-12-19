# Tallshot

A free, private full-page screenshot extension for Chrome: one click captures the whole web page as a single image. No account, no ads, no upsell, and nothing leaves your browser.

## Install (unpacked)

1. Open `chrome://extensions` (also works in Edge, Brave, Arc and other Chromium browsers, version 121+).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension/` folder in this repo.
4. Pin Tallshot from the puzzle-piece menu so the button stays in the toolbar.

## Use

- Click the toolbar button, or press **Alt+Shift+P** (change it at `chrome://extensions/shortcuts`).
  If another screenshot extension already uses Alt+Shift+P, Chrome quietly leaves Tallshot without a shortcut. Set one for Tallshot at `chrome://extensions/shortcuts`.
- Stay on the tab while the badge counts to 100%. A new tab then opens with the screenshot.
- From there: **Download PNG**, **JPG**, **PDF**, **Copy** to clipboard, view at **Actual size**, or **Delete**.

The 15 most recent captures are kept in the extension's local storage; older ones are removed automatically.

## How it works

- `background.js` scrolls the page one screen at a time, calls `chrome.tabs.captureVisibleTab` for each screen (Chrome allows two per second), and stitches the frames on an `OffscreenCanvas` at full Retina resolution.
- `page.js` runs inside the page. It hides scrollbars, turns sticky elements static so they don't repeat, and hides fixed elements (headers, chat bubbles, cookie bars) after the first frame. Afterwards it puts every style and the scroll position back.
- Pages that scroll an inner element rather than the window (mail clients, docs and chat apps) are detected, and that element is captured instead.
- Pages taller than a canvas can hold (about 13,000 CSS px at 2×) are split into several images stacked top to bottom. Downloads include every part.
- `pdf.js` is a small PDF writer with no dependencies. Pages are sized so the PDF prints at the page's real size.
- Permissions are `activeTab` and `scripting` only, so the extension can touch a page only when you click the button.

## Limits

- Chrome blocks extensions from capturing its own pages (`chrome://`, the new tab page, the Chrome Web Store).
- For `file://` pages, turn on **Allow access to file URLs** on the extension's details page.
- Infinite-scroll pages stop after 250 screens.
- Content inside iframes is captured as it appears on screen, but scrollable iframes are not expanded.
