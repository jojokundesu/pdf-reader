# FlipVault Pro — handover

Everything a new session (human or AI) needs to work on this repository without re-deriving it.
It is deliberately blunt about the traps: each one below cost real time to find.

Current state: **1.9.2** — `versionName "1.9.2"`, `versionCode 17` in `android/app/build.gradle`,
`package.json` 1.9.2. Release notes live in `docs/release-notes.md`, the per-release verification
(including the prompt audit and the measured numbers) in `docs/verification-<version>.md`.

## 1. What the app is

An offline-first reader: PDFs plus EPUB/MOBI/AZW/CBZ/CBR/DjVu/TXT/HTML converted on device into
page-based reading copies. One page of logic (`src/main.js`, ~8,800 lines), one stylesheet, no
framework. The Android app is the same web build inside Capacitor.

```
src/main.js          every feature: library, reader, gestures, preserve layer, filmstrip, scroll mode
src/style.css        all styling (the end of the file is newest — rail, scroll mode, slot layers)
index.html           the shell; most DOM is a template literal inside src/main.js
src/dictionary.js    offline WordNet lookup (generated dictionary lives in public/dictionary, git-ignored)
src/text-selection.js, src/page-curl.js, src/sources.js, src/store.js, …
public/              dictionary chunks, backgrounds, fonts, licenses
tests/               node tests (unit) + Playwright browser suites
android/             Capacitor Android project (Gradle, signing config read from env in CI)
.github/workflows    `verify` (node tests + build) and `android` (assemble, sign, publish release)
```

## 2. Prerequisites for a brand-new session

```sh
npm ci                     # Node 22; installs Playwright, Chromium, pdf-lib, pdfjs, Capacitor
npm run build              # production bundle + offline service worker (also builds the dictionary)
```

- `npm run build` needs the `wordnet` dev dependency (installed by `npm ci`); it writes ~25 MB into
  `public/dictionary/`, which is git-ignored and never committed.
- The browser suites need a **built** app served over HTTP. Build first, then serve:

  ```sh
  ./node_modules/.bin/vite preview --port 4173 --host 0.0.0.0
  curl -s -o /dev/null -w '%{http_code}\n' http://localhost:4173/     # expect 200
  ```

  Bind to `0.0.0.0` (not `127.0.0.1`) so the sandbox preview proxy can reach it.

- Every browser suite is driven with:

  ```sh
  TEST_URL=http://localhost:4173 TEST_OFFLINE=1 node tests/<suite>.mjs
  ```

  - `TEST_URL` — where the built app is served. Defaults to `http://localhost:5173` in some suites,
    so **always set it**.
  - `TEST_OFFLINE=1` — makes the suites assert on the service worker / offline behaviour instead of
    hitting the network.

## 3. Every test, and how to run it

| Command                        | What it covers                                                                                                                                                                   | Runtime  |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `npm test`                     | `node --test tests/*.test.js`: geometry, storage, selection, dictionary, backgrounds, signing, and the **packaging guards** (static regexes over `src/main.js`, see §7)          | ~1 s     |
| `node tests/features-1.9.mjs`  | the 1.9.x feature suite, 26 checks: scroll mode, preserve classification, the rail, strip selection/search/eviction, TOC, shutter, edges, tabs                                   | ~2.5 min |
| `node tests/e2e.mjs`           | the whole reader as a user drives it: import, turn, search, themes, zoom, spread, RTL, references, thumbnails (25 checks)                                                        | ~3 min   |
| `node tests/reader-polish.mjs` | finish and feel: page-turn timing, idle chrome, mixed page sizes, sepia maths, study summary, shutter, focus mode, backgrounds, picker fallbacks, linked-book export (25 checks) | ~3 min   |
| `node tests/reader-update.mjs` | update-in-place: settings and library survive a reload, vault export/import (8 checks)                                                                                           | ~1 min   |
| `node tests/page-audio.mjs`    | the page-turn sound (6 checks)                                                                                                                                                   | ~1 min   |
| `node tests/large-pdf.mjs`     | a synthetic 1,000-page PDF: bounded canvas count, jumps 500 → 1000 → 1, strip windowing and seeking with zero page turns                                                         | ~25 s    |
| `node tests/stability.mjs`     | the failures that only show up in the field: a wedged worker, linked (`content://`) books, a cancelled render, an Android cold boot, a failed open (13 checks)                   | ~45 s    |

Rules of thumb:

- Run the whole battery before a release; a suite that fails once and passes on a re-run is a _flaky
  suite_, not a green light — find out which (§5 explains the two known ones).
- Browser suites need a **fresh build**. `npm run build` after any `src/` change, and restart
  `vite preview` if it died.
- Never `prettier --write` the whole tree: `src/dictionary.js`, `src/text-selection.js`,
  `tests/backgrounds.test.js`, `tests/page-audio.mjs` and `tests/reader-update.mjs` have pre-existing
  drift. Format the files you touched, with the project's own binary
  (`./node_modules/.bin/prettier --write <file>`), not `npx`.

## 4. How the reader is put together

- **One page canvas + a preserve layer.** `#pdfCanvas` carries the page through a CSS `filter` for the
  theme; `#pdfPreserve` paints the rectangles that must keep their own colours, unfiltered, on top.
  `composite()` draws both into a scratch canvas for exports.
- **Preserve decision** (`analyzeImageRegion`, `textCharsInRect`, `isPhotoOrArtwork`,
  `mergeImageStrips`, `preservedRects`): a rectangle is kept when it is photographic/illustrated
  (paper ratio, colour ratio, foreground midtone ratio, how many luminance bins are filled), when it
  is not a banner (aspect < 3.8), when no more than 45 characters of live text sit inside it, and
  when it is not flat single-tint artwork. Results are memoised per page + raster zoom and the paint
  carries a stamp (book, page, theme, crop) so a late paint cannot cover a newer page.
- **Filmstrip** (`buildFilm`, `filmRange`, `filmSpacers`, `updateFilmWindow`, `onFilmScroll`,
  `syncFilmSelection`, `markFilmSelected`): the track is always as long as the book, built from a
  left spacer, the mounted buttons and a right spacer. Books ≤ 200 pages mount every button; longer
  books mount `FILM_WINDOW` (160) around the reader's page and slide the window as they approach an
  edge. **Never rebuild all the buttons inside a scroll or selection path** — that clamps
  `scrollLeft` to 0 and is exactly the bug 1.9.2 had to fix.
- **Scroll mode** (`buildScrollStack` … `resetScrollZoom`): a vertical stack of `.scroll-page` divs,
  windowed above 300 pages (`SCROLL_VIRTUAL_MAX`, `SCROLL_WINDOW` 120 slots and two spacers), each
  slot owning `canvas.scroll-canvas`, `.text-layer`, `.search-layer`, `.text-highlight-layer`,
  `.selection-layer`, `.page-ui`, and an optional `canvas.image-preserve-layer` (`#scrollPreserve-<n>`).
  `body.scroll-layout` swaps the top bar for the right-hand rail; `scroll-hud-open` shows it;
  `body.dataset.strip` marks a book whose pages are columns.

## 5. Traps that cost time (read this before debugging)

- **Playwright's `waitForFunction` can stall for its whole timeout in this sandbox**, even on a
  predicate that is already true (`() => true`). Use `waitUntil(page, fn, { label })` from
  `tests/browser.mjs` for anything that must be reliable; it polls with `page.evaluate` from Node.
  Symptom: "the veil never came down" while a screenshot shows the reader open, or an export menu
  that obviously opened.
- **An unawaited `page.waitForEvent(...)` rejects into the void** and Node kills the process with an
  unrelated message (`Target page … has been closed`). Hold the promise as `{ ok, error }`.
- **A playhead that nobody can hear**: `tests/page-audio.mjs` and the reader's sound share
  `localStorage`; clear it if a run starts muted.
- **The guided tour blocks taps.** Set `localStorage["flipvault.tutorialSeen"] = "1"` before the app
  loads (all the browser suites do), or click `#tutorialSkip`.
- **`window.__flipvault` only exists with `?debug=1`** — the test surface is opt-in so a shipped build
  has none. Handy members: `page`, `book`, `state`, `go(n)`, `showHome()`, `heal()`, `probe()`,
  `imageRects(n)`, `keepRects(n)` (the last two return the preserve decision for a page).
- **`releaseCanvas()` throws on a 0 × 0 canvas**; released scroll slots keep a 1 × 1 canvas.
- **`withTimeout()` resolves `{ ok: false }`** — it does not reject. `await`ing it without checking
  `ok` silently continues with `undefined`.
- **Plain `chromium.launch()` fails** in this sandbox (`@sparticuz/chromium` provides the binary and
  the shared libraries). Always import `launch` from `tests/browser.mjs`.
- **Prettier reflows long template strings**, so a patch anchored on a source line may not match after
  formatting. Re-read the region before patching; keep patches small and assert the match count.
- **CSS escapes**: `●` / `✦` in `content:` need escapes; a stray `content: "●"` is fine but
  `content: "● "` inside a template literal has bitten before.
- Room-mode chrome leaves ~116 px on the left at 393 px wide; do not "fix" a zone by widening it past
  the stage.
- Capacitor plugin proxies are thenables: `await`ing the plugin object hangs the boot for ever. The
  plugin is passed around inside `{ app }` and never awaited.

## 6. Release process

1. Green battery (§3), `npm run build`, version bumped in `package.json` and
   `android/app/build.gradle` (`versionName`, `versionCode` +1).
2. `docs/release-notes.md`: new section at the top, `## What is new in X.Y.Z — the <name> release`,
   banner updated to `> **X.Y.Z is the build to install.**`; `docs/verification-X.Y.Z.md` written
   from the template of the previous release (prompt audit table, what changed, measured numbers,
   suite results).
3. One commit on the working branch, `git push origin <branch>`, `gh pr create`, `gh pr merge <n>
--merge`, then `gh run watch <run-id> --exit-status --interval 30` on `main`.
4. The `android` workflow assembles and signs the APK, verifies the certificate against the secrets,
   and publishes `signed-<merge-sha>` with `FlipVault-Pro-Android.apk`. Check it with
   `gh release view signed-<merge-sha>`; the download link in the README always points at the newest
   release.
5. Signing keys live only in GitHub Actions secrets — see `docs/android-signing.md`. Never put a
   keystore, password or token in the repository or in a commit message.

## 7. Packaging guards

`tests/packaging.test.js` reads `src/main.js` as text and asserts on shape, because these details
have each been the root cause of a shipped failure. Keep them true when refactoring:

- `function fitSize(n = page, aspectOverride = 0)`
- `return { app: App };` — the Android plugin stays boxed and never awaited
- the two startup native calls stay inside `withTimeout(...)`
- `<body class="at-home">` — the first paint is the shelf
- exactly two `hideVeil()` calls inside `openBook()`, and the literal sequence
  `hideVeil();\n  // Text extraction is deliberately not awaited`
- no `#loading` inside `render()`
- `releaseEntry(v); cache.delete(n);`
- `parseInt(String(key), 10)`
- a single DjVu WASM import

## 8. Where to look first

| Question                                    | File / symbol                                                                                             |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| "Why is this page's picture not preserved?" | `preservedRects`, `isPhotoOrArtwork`; `window.__flipvault.imageRects(n)` / `keepRects(n)` with `?debug=1` |
| "Why is the strip in the wrong place?"      | `updateFilmWindow`, `onFilmScroll`, `centerFilmOnPage`, `markFilmSelected`                                |
| "Why did a jump in a webtoon fold a page?"  | `go()` — it must never call `turn()` when `isScrollMode()`                                                |
| "Why is the strip blurry / soft?"           | `scrollPageWidth`, `refreshScrollRasters`, `setScrollZoom`                                                |
| "Why is a canvas 1 × 1 and hidden?"         | `resetPreserveLayer`, `releaseScrollSlotImage` — 1 × 1 is the released state                              |
| "Why did opening a book hang?"              | `openBook` → `loadBookDocument` → `retireDocument`; all worker work is bounded                            |
