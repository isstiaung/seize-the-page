# Seize the Page

*Carpe diem, for web pages.* A free, private, open-source full-page screenshot extension for Chrome: one click captures the whole web page as a single image. No account, no ads, and nothing leaves your browser.

https://github.com/user-attachments/assets/776d39d2-6da0-4a0e-99d0-35e14fd0db4a

*A 39-second walkthrough, with no sound. A long page in a made-up refunds tool is captured in one click. In the editor an email address is blurred, the menu is cropped off, and an arrow and a note are added. The result is saved as a PDF. Then just one table is captured, and the page as a phone shows it.*

![A full-page capture open in the editor, with an arrow and note, a box, a highlight and a blurred email address](docs/editor.png)

- **The whole page in one image**, even when headers stick, content loads as you scroll, or the page scrolls inside a panel.
- **Capture one element**, capture after a countdown, or capture the page as a phone would show it.
- **Crop, blur, highlight, box, arrow and text**, with the original always kept.
- **PNG, JPG or PDF**, copy, or drag the image straight into another app.
- **Cookie banners and chat bubbles** are left out of the picture.

## Install

It isn't on the Chrome Web Store, so you load it from a folder on your disk. Pick a folder you won't move or delete, such as `~/Extensions/seize-the-page`.

1. Get the files into `~/Extensions/seize-the-page`, in one of two ways:
   - **From a release:** download `seize-the-page-<version>.zip` from the [latest release](https://github.com/isstiaung/seize-the-page/releases/latest) and unzip it into `~/Extensions/` (it unpacks to a `seize-the-page/` folder).
   - **From the code:** clone this repo and run `npm run install-local`.
2. Open `chrome://extensions`. Seize the Page also works in Edge, Brave, Arc and other Chromium browsers, version 121+.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose `~/Extensions/seize-the-page`.
5. Pin Seize the Page from the puzzle-piece menu so the button stays in the toolbar.

The manifest pins the extension ID (`aninfhmbfacimbifikkfkbolabpjnmcf`), so it stays the same whichever folder Chrome loads it from.

### Update

1. Put the new files in the same folder: run `npm run install-local`, or unzip the new release over the old one.
2. Click the **reload arrow** on Seize the Page's card in `chrome://extensions`.

**Never click Remove to update.** Chrome deletes an extension's data when it is removed, including your **All screenshots** library and your options, even if you load it again straight away. Reloading keeps them. To keep a screenshot for good, download it.

## Use

- Click the toolbar button, or press **Alt+Shift+P** (change it at `chrome://extensions/shortcuts`).
  If another screenshot extension already uses Alt+Shift+P, Chrome quietly leaves Seize the Page without a shortcut. Choose one for it on that same page.
- Stay on the tab while the badge counts up. A new tab then opens with the screenshot.
- To stop early, click the Seize the Page button again. It keeps what it has captured so far.
- More ways to capture, from the toolbar button's right-click menu, the right-click menu on any page, or keyboard shortcuts you set at `chrome://extensions/shortcuts`:
  - **Capture an element…** Hover to outline part of the page and click it. ↑ and ↓ widen or narrow the outline; Esc cancels. You get just that part, even if it's taller than the window.
  - **Capture in 3 seconds**, so you can open a menu or hover over something first. Click the button again to cancel.
  - **Capture at phone width**: the page laid out for a 393-pixel-wide phone screen, at 3× resolution.
- Cookie banners, consent pop-ups and chat bubbles are hidden while capturing, and come back afterwards.
- In the result tab:
  - **Download** in your chosen format (⌘/Ctrl+S; ⇧⌘/Ctrl+S asks where to save), the other format, or **PDF**
  - **Copy** (⌘/Ctrl+C)
  - **Drag out**: drag the image straight into a folder or another app
  - **Edit** (E): crop, blur (for emails, names and numbers), highlight, boxes, arrows and text, in six colours, with undo. Edits save as you go and every download, copy and PDF includes them. The original capture is kept: **Reset** takes them all off.
  - **Actual size** (or click the image)
  - **Delete**
- **All screenshots** (in the result tab, or right-click the toolbar button) lists every capture, with bulk download and delete. Captures stay on your computer until you delete them.

![The All screenshots page with a full page, one element and a phone-width capture](docs/library.png)

## Options

Right-click the toolbar button and choose **Options**:

| Option | Default |
|---|---|
| Infinite scroll | Capture the page as it first loaded, plus at most 10 more screens of newly loaded content (1–500) |
| Clean up | Hide cookie banners, consent pop-ups and chat bubbles while capturing (on) |
| Countdown | 3 seconds before **Capture in…** starts (1–60) |
| Phone width | Off until you allow it. It uses Chrome's phone emulator, which Chrome lists as debugger access |
| Image format | PNG (or JPG) |
| PDF page size | US Letter. Also Letter landscape, Legal (portrait or landscape), A4 (portrait or landscape), or the full image on one page |
| PDF extras | Print the URL and capture time on each page (off); keep links clickable (on); smart page breaks, so pages end in a gap rather than through a line of text (on) |
| File name template | `screencapture-{url}-{date:yyyy-MM-dd-HH_mm_ss}`. Tokens: `{url}` `{domain}` `{path}` `{title}` `{date:…}` |
| Copy | Shrink to 25 megapixels so Google Docs and Slides accept the paste (on) |
| Downloads folder, Save As, auto-download | Off. These need the optional Downloads permission, which Seize the Page asks for only when you turn one on |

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
- Edits are stored as data next to the capture (`edits.js`), never burned into it, and every export draws them fresh. Blur covers the area with a pattern of squares that doesn't depend on what is underneath, so there is nothing in the exported image to recover the text from. PDFs also leave out links that touch a blur.
- Phone width uses Chrome's own device emulation through the `debugger` API, and takes each frame from the emulated screen.

## Permissions

| Permission | Why |
|---|---|
| `activeTab`, `scripting` | Touch a page only when you click the button or press the shortcut |
| `storage`, `unlimitedStorage` | Keep options and screenshots locally |
| `contextMenus` | The capture options and "All screenshots" on the toolbar button, and the capture options on the page's right-click menu |
| `downloads` (optional) | Folder, Save As and auto-download. Asked for only when you turn one on |
| `debugger` (optional) | Phone-width captures, through Chrome's device emulation. Asked for only when you allow it in Options. Chrome's prompt warns that it can "read and change all your data on all websites", because the debugger could be used that way; Seize the Page attaches it only for the length of a phone-width capture, and you can turn it off in Options. While it runs, Chrome shows a "started debugging this browser" bar |

## Limits

- Chrome blocks extensions from scripting its own pages (`chrome://`, the new tab page, the Chrome Web Store). Seize the Page captures the visible part if Chrome allows it, and otherwise explains why it can't.
- For `file://` pages, turn on **Allow access to file URLs** on the extension's details page. The error page has a button that takes you there.
- Infinite-scroll pages stop 10 screens past their original bottom (change it in Options), or when you click the button again. Ordinary long pages are captured in full, up to 1,000 screens.
- Resizing the window's width mid-capture stops the capture. Changes in height (an infobar, the downloads bar) are fine.
- Phone width lays the page out at phone size, but a site that serves a different page to phones (by checking the browser's name) still sends its desktop version.
- Pages wider than the window are captured at the window's width, and content that scrolls inside an iframe shows only its visible part.
- Pinch-zoomed pages must be zoomed back out first. Ordinary browser zoom (⌘/Ctrl + and −) is fine.

## Develop

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to send a change.

```sh
npm install
npx playwright install chromium
npm test               # end-to-end test in headless Chromium
npm run install-local  # copy extension/ to ~/Extensions/seize-the-page, then click reload in Chrome
```

### Release a new version

1. Run `npm run set-version 1.2.3`. It updates `extension/manifest.json`, `package.json` and `package-lock.json`.
2. Open a pull request and merge it. CI runs the end-to-end test on every pull request.
3. Tag the merge and push the tag: `git tag v1.2.3 && git push origin v1.2.3`.

The tag starts `.github/workflows/release.yml`. It:

- fails if the tagged commit isn't on `main`
- fails if the tag and the files disagree on the version
- runs the test
- zips `extension/` into `seize-the-page-1.2.3.zip`
- publishes a GitHub Release with the zip attached

**Run workflow** on the Actions tab does a trial run that builds the zip as an artifact and publishes nothing.

Chrome won't install a `.crx` from outside the Web Store, so releases are zips that you load unpacked.

The `"key"` in the manifest is a public key: it only fixes the extension's ID. The matching private key isn't in this repo, and nothing here needs it. If you publish your own fork, remove `"key"` so it gets an ID of its own.

## Contributing

Bug reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE).
