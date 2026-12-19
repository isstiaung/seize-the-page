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
- Stay on the tab while the badge counts up. A new tab then opens with the screenshot.
- In the result tab:
  - **Download** in your chosen format (⌘/Ctrl+S; ⇧⌘/Ctrl+S asks where to save), the other format, or **PDF**
  - **Copy** (⌘/Ctrl+C)
  - **Actual size** (or click the image)
  - **Delete**
- **All screenshots** (in the result tab, or right-click the toolbar button) lists every capture, with bulk download and delete. Captures stay on your computer until you delete them.

## Options

Right-click the toolbar button and choose **Options**:

| Option | Default |
|---|---|
| Image format | PNG (or JPG) |
| PDF page size | US Letter. Also Letter landscape, Legal (portrait or landscape), A4 (portrait or landscape), or the full image on one page |
| PDF extras | Print the URL and capture time on each page (off); keep links clickable (on) |
| File name template | `screencapture-{url}-{date:yyyy-MM-dd-HH_mm_ss}`. Tokens: `{url}` `{domain}` `{path}` `{title}` `{date:…}` |
| Copy | Shrink to 25 megapixels so Google Docs and Slides accept the paste (on) |
| Downloads folder, Save As, auto-download | Off. These need the optional Downloads permission, which Tallshot asks for only when you turn one on |

## How it works

- `background.js` scrolls the page one screen at a time, calls `chrome.tabs.captureVisibleTab` for each screen (Chrome allows two a second), and stitches the frames on an `OffscreenCanvas` at full Retina resolution.
- `page.js` runs inside the page:
  - **Placing frames.** It follows one element of the page from frame to frame, so each frame lands in the right place even when the layout shifts while scrolling: shrinking headers, collapsing banners, lazy loading, infinite scroll, scroll snapping.
  - **Fixed and sticky elements.** Sticky elements are made relative. Fixed elements (headers, chat bubbles, cookie bars), including ones inside shadow DOM or that turn fixed only once you scroll, appear only in the first frame. Full-screen fixed backgrounds are kept.
  - **Waiting.** It hides scrollbars, turns off smooth scrolling and scroll snapping, and waits briefly for lazy images and entrance animations in view.
  - **Restoring.** Afterwards it puts every style and the scroll position back. If the extension stops mid-capture, the page restores itself.
- Pages that scroll an inner element rather than the window (mail, docs and chat apps, or `<body>` itself) are detected, and that element is captured.
- Pages taller than a canvas can hold (about 13,000 CSS px at 2×) are split into several images. Downloads include every part, and Copy joins them.
- `pdf.js` is a small PDF writer with no dependencies.

## Permissions

| Permission | Why |
|---|---|
| `activeTab`, `scripting` | Touch a page only when you click the button or press the shortcut |
| `storage`, `unlimitedStorage` | Keep options and screenshots locally |
| `contextMenus` | The "All screenshots" item on the toolbar button |
| `downloads` (optional) | Folder, Save As and auto-download. Asked for only when you turn one on |

## Limits

- Chrome blocks extensions from scripting its own pages (`chrome://`, the new tab page, the Chrome Web Store). Tallshot captures the visible part if Chrome allows it, and otherwise explains why it can't.
- For `file://` pages, turn on **Allow access to file URLs** on the extension's details page. The error page has a button that takes you there.
- Infinite-scroll pages stop after 250 screens.
- Pinch-zoomed pages must be zoomed back out first. Ordinary browser zoom (⌘/Ctrl + and −) is fine.
