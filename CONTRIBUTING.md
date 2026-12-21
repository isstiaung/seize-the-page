# Contributing

Bug reports and pull requests are welcome.

- **Bugs:** a page that captures badly is the most useful report there is. Include its address if it's public, or a small HTML file that shows the same problem.
- **Bigger features:** open an issue first. The aim is a small, private screenshot tool, so some good ideas won't fit.

## Working on the code

It's plain JavaScript with no build step. `extension/` is exactly what Chrome loads.

```sh
npm install
npx playwright install chromium
npm test
```

`npm test` captures test pages in headless Chromium and checks the images pixel by pixel. To run only some parts, name them: `PART=basic,edits npm test` (`basic`, `stitch`, `modes`, `element`, `edits`).

To try a change by hand, load the `extension/` folder at `chrome://extensions` with **Load unpacked**. If you already use Seize the Page, do this in a separate Chrome profile: both copies have the same ID, and removing one deletes your saved screenshots.

If you fix a page that captured badly, add a small version of it to `test/e2e.mjs`.

## Ground rules

- Nothing leaves the browser: no network requests, analytics or remote code.
- No new required permissions without discussing it first.

Contributions are released under the [MIT licence](LICENSE).
