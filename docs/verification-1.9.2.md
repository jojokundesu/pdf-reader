# FlipVault Pro 1.9.2 — verification against 1.9.1 (`2bc4cb1`)

Every claim in the 1.9.2 brief was read against the shipped 1.9.1 source before anything was
changed, then reproduced in the browser against a production build. The table records what the
code actually did; the sections after it record what was built and what was measured.

## Prompt audit

| #    | Claim                                                                                                                                                                               | Verdict                        | What the code actually did                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1.1  | Themed pages invert greyscale artwork, drop the colour of a cover that sits on white paper, and preserve flat diagrams, thin banners and margin blocks that should simply be themed | **Confirmed**                  | `preservedRects()` (1.9.1) sorted rectangles into three area classes and asked one question — `paperRatio < 0.55 && colourRatio >= 0.15`. A pencil illustration has no colour at all, so a full-page one (area ≥ 0.4) was dropped and the theme's `invert()` filter turned it into a photo-negative; a character cover at 63 % paper was dropped for the same reason; a pale single-tint diagram at 24 % colour was kept and pasted back as a bright block; a 48 pt banner and a 46 pt margin graphic were kept because they are small (`paperRatio < 0.92`), the margin one landing across sixteen lines of body type. There was no tone test anywhere: no midtone ratio, no luminance histogram, and no idea how much _live text_ sits inside a rectangle. |
| 1.1b | A drawing the converter cut into strips is preserved strip by strip                                                                                                                 | **Confirmed**                  | Twelve 16 pt bands became twelve rectangles, twelve paint passes and twelve seams. There was no merge step in `pageImageRects()`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 1.2  | The preserve pass is re-done on every turn and every theme change, and its worker reads are unbounded                                                                               | **Confirmed** (adjusted)       | `preservedRects()` walked every rectangle and re-analysed the pixels on every single paint, and the operator list behind `pageImageRects()` was re-read per paint as well. The classification is now memoised per page + zoom (invalidated when the entry is released), the text runs behind the text test are memoised per page, the reads are bounded by `PAGE_TIMEOUT` (4 s) and the result is stamped so a paint that finishes after its page is gone cannot land. The brief said "performance"; the measurable truth was _repeat work_, not a slow single pass — one 24 × 24 probe per rectangle.                                                                                                                                                       |
| 2    | In a long book the strip is a wall: the track is only as long as the mounted window, and a seek inside it snaps back                                                                | **Confirmed** (adjusted)       | 1.9.1 mounted a window of 160 thumbnails and then let the strip's own width be 160 thumbnails: dragging past the window re-centred the window on the reader's page, so a fling hit a wall at 160 pages, and a 1,000-page book had no way to reach page 900 from the strip. 1.9.2 keeps the true track with two spacers (`film-spacer-left` / `-right`) and moves the mounted window along it. The brief's "it snaps back" was real but had a second, deeper cause found only by probing: **any** full rebuild of the buttons inside `syncFilmSelection()`/`updateFilmWindow()` resets `scrollLeft` to 0, so every seek landed on page 1. The window update is now incremental (trailing edge, then leading edge) and both re-centring paths are guarded.     |
| 3.1  | Scroll mode has no chrome of its own                                                                                                                                                | **Confirmed**                  | `body.scroll-layout` did not exist in 1.9.1 — the shelf/reader top bar simply sat over the strip, and there was no page chip, no thumbnails drawer and no zoom control in a mode where page numbers and columns are the whole interface. There was no way to hide it either.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 3.2  | Scroll mode leaks memory and paints into slots that have been released                                                                                                              | **Partially right — adjusted** | `evictScrollPages(center)` already released the page raster, highlight canvas and preserve canvas of anything further than 2 pages away, so the leak was not in eviction. What actually grew was (a) one DOM slot for **every** page (`for n = 1..numPages`) — a thousand divs on a thousand-page book, (b) a `slot.hl` **canvas** per page for highlights, (c) an `await` between "take a canvas from the pool" and "commit it to the slot", so a raster could be committed after its slot had been evicted and released, and (d) `slot.preserve` kept even when the theme needs no preserve layer.                                                                                                                                                         |
| 3.3  | A jump in a strip book turns pages, the strip has no window, and selection/search only work on the single page canvas                                                               | **Confirmed**                  | `go()` called `await turn(±1)` for an adjacent page regardless of layout, and a distant jump rebuilt the whole stack. `syncScrollPosition()` estimated the middle page by walking slots, there was no window for long books, and `visibleLayers()`, `pageElement()`, `wordRangeAtPoint()`, `paintSelection()` and the search painter all only knew `#pdfCanvas` / `#textLayer` — so a press-and-hold or a search hit in a strip either missed or painted into the single-page layers, which are hidden in scroll mode.                                                                                                                                                                                                                                       |

## What changed

- `src/main.js` — **preserve** (`analyzeImageRegion` now reports paper ratio, colour ratio, foreground
  midtone ratio and a 16-bin luminance histogram; `textCharsInRect()` + `pageTextRuns` count live,
  selectable characters inside a rectangle; `isPhotoOrArtwork()` decides from aspect, tone, colour,
  text and area; `mergeImageStrips()` joins touching rectangles with the same x/width;
  `preservedRects()` memoised in `preserveCache` keyed by page + raster zoom and cleared by
  `releaseEntry()`).
  **Filmstrip** (`FILM_WINDOW`/`FILM_EDGE`, `filmRange`, `filmSpacers`, `applyFilmSpacers`,
  `measureFilmMetrics`, `thumbNode`, `observeFilmThumbs`, incremental `updateFilmWindow`,
  `filmCentrePage`, `onFilmScroll` with a scroll anchor, `markFilmSelected`, `filmScrolledAt` /
  `filmSyncedPage` guards, `centerFilmOnPage(behavior, { force })`).
  **Scroll mode** (`scroll-layout` / `scroll-hud-open` / `scroll-thumbs-open` body classes,
  `showScrollHud` / `hideScrollHud` / `toggleScrollHud` / `updateScrollChip`, `SCROLL_HUD_MS` 5 s and
  `SCROLL_TAP_MS` 300 ms; `SCROLL_VIRTUAL_MAX` 300 and `SCROLL_WINDOW` 120 with `scrollSpan`,
  `scrollRange`, `applyScrollSpacers`, `shiftScrollWindow`, `scrollSlotPitch`, `scrollSlotTop`,
  `scrollToSlot`, `scrollJumpLockUntil`, binary `scrollMiddlePage`, `syncScrollPosition`,
  `mountScrollOverlays`, `paintScrollPage`, `evictScrollPages`, `refreshScrollRasters`,
  `scrollPageWidth`, `setScrollZoom` / `resetScrollZoom` 1–3× with pinch and Ctrl/⌘-wheel,
  `applyStripFlag`, `openGoToPageDialog`, press-and-hold selection with `SCROLL_HOLD_MS` 380 ms and a
  14 px slop, delegated `.text-highlight` clicks). Debug handles gained `imageRects(n)` and
  `keepRects(n)` so the preserve decision can be inspected from `?debug=1`.
- `src/style.css` — the strip's right-hand glass rail (52 px column, 40 × 40 buttons, opacity-based
  hide with `pointer-events: none`), the page chip, the thumbnails drawer, `--scroll-zoom` sizing and
  the per-slot layers inside `.scroll-page`.
- `index.html` / the shell template — `#scrollPageChip`, `#scrollRailRule`, `#scrollThumbsBtn`,
  `#scrollZoomReset`, `#scrollHomeBtn`, all `scroll-only`.
- `tests/features-1.9.mjs` — **+5 checks** (26 total): the preserve classification on a six-page
  fixture, the rail's reveal/geometry/fade, a key press in a strip, search and press-and-hold
  highlighting inside a strip slot, and raster eviction.
- `tests/large-pdf.mjs` — the strip must span the whole book (spacers included), keep ≤ 200 buttons,
  seek to 250 → 950 → 0 with the target page inside the mounted window and **zero page turns**.
- `tests/browser.mjs` — `waitUntil(page, fn, …)`, a Node-side poller (see below).
- `tests/reader-polish.mjs`, `tests/stability.mjs` — a download wait can no longer crash a run from
  inside a promise nobody is awaiting, and the two waits that used to stall are polled from Node.
- `package.json` 1.9.2, `android/app/build.gradle` versionName 1.9.2 / versionCode 17.

## Measured behaviour

### The preserve decision (six-page fixture, dark theme, 393 × 830)

| Page | Page content                                                    | Rect kept? | Result                                                     |
| ---- | --------------------------------------------------------------- | ---------- | ---------------------------------------------------------- |
| 1    | Full-page pen-and-ink illustration, 9 of 10 midtone bins filled | yes        | tones preserved (91 % of the layer is midtone, 0 % colour) |
| 2    | Painted character cover on 63 % white paper                     | yes        | colours kept (colour ratio 0.37 of the rectangle)          |
| 3    | Flat word web, one pale tint on white                           | **no**     | themed with the page                                       |
| 4    | 48 pt banner of rasterised type over body text                  | **no**     | themed with the page                                       |
| 5    | Margin graphic whose box lies over 16 lines of live text        | **no**     | text stays selectable and themed                           |
| 6    | One shaded drawing cut into twelve 16 pt strips                 | yes        | **one** merged rectangle, one paint                        |

### The filmstrip on a 1,000-page book

`scrollWidth` 50,994 px, `clientWidth` 363 px, thumb pitch 51 px, **160** mounted `.thumb` buttons.
Seeking by writing `scrollLeft` and dispatching a scroll:

| Seek | Centred on | First mounted | Last mounted | Reader's page |
| ---- | ---------- | ------------- | ------------ | ------------- |
| 250  | 254        | 174           | 333          | 1             |
| 950  | 954        | 841           | 1,000        | 1             |
| 0    | 5          | 1             | 160          | 1             |

Zero page turns across all three seeks, and the left spacer grew to 8,097 px while the right spacer
went from 36,708 px to 42,828 px. A jump (`go(1000)`) leaves the strip centred on the selected
thumbnail, clamped at the end of the track.

### The rail (webtoon, 393 × 830)

52 px wide, right edge at 383 px, seven buttons in the order `scrollPageChip`, `focusSearch`,
`clipsTop`, `scrollThumbsBtn`, `focusTools`, `exitFocus`, `scrollHomeBtn`, **zero overlapping
targets**, hidden (`opacity: 0`, `pointer-events: none`) until a double-tap, never by a single tap,
gone again 5.4 s after the last touch, and it never zooms the strip. `ArrowRight` in a strip scrolls
without a single `#curlCanvas` fold, `body.dataset.strip` is `on`, the slot's `marginTop` is `0px`
and no `canvas.scroll-highlights` is allocated.

### Scroll stack on a 1,000-page book

120 slots (pages 1–120) with a 489,280 px bottom spacer; `go(900)` moves the window to 840–959,
five rasters alive, chip `900 / 1000`, and the furthest scroll position lands at 462,185 px. Eviction
keeps ≤ 5 page rasters at any time.

## Verification

| Suite                                           | Result |
| ----------------------------------------------- | ------ |
| `npm test` (node tests, incl. packaging guards) | 91 / 0 |
| `npm run build`                                 | ok     |
| `tests/features-1.9.mjs`                        | 26 / 0 |
| `tests/e2e.mjs`                                 | 25 / 0 |
| `tests/reader-polish.mjs`                       | 25 / 0 |
| `tests/reader-update.mjs`                       | 8 / 0  |
| `tests/page-audio.mjs`                          | 6 / 0  |
| `tests/large-pdf.mjs` (1,000 pages)             | 1 / 0  |
| `tests/stability.mjs`                           | 13 / 0 |

All browser suites ran against the production build on `http://localhost:4173` with
`TEST_URL=http://localhost:4173 TEST_OFFLINE=1`.

## Two test-harness faults found while verifying (both were reported as product failures)

1. **Playwright's `waitForFunction` intermittently never runs.** In this environment a wait whose
   predicate was _already true_ — `() => true` included — sat out its whole timeout in roughly one
   run in three, and the next wait on the same page worked. It turned an open that finished in 302 ms
   into "the veil never came down" and a menu that opened synchronously into "the export menu never
   opened". `tests/browser.mjs` now exports `waitUntil()`, which polls with `page.evaluate` from Node;
   the three waits that could hit it use it. Nothing about the app changed.
2. **An unawaited download wait could kill the process.** `const p = page.waitForEvent("download")`
   only rejects when it is awaited, so a slow export surfaced as `Target page … has been closed`
   with no message about the export. The polish suite now holds the promise's outcome
   (`{ ok, download }`) and reports it where the export is checked.

A third, real, product bug was found by a test rather than by a reviewer: `markFilmSelected()` now
owns the `.thumb.selected` mark, because a window rebuild could drop it and nothing re-applied it.
