# 1.8.2 — verification report

Two failures recorded on a 4 GB Android phone after hours in the background,
audited against the live `main` (v1.8.1) before anything was edited. Every claim
in the brief below was checked in the file and line it names.

## Prompt audit

| #   | Brief claim                                                                                                                                                      | Verdict                        | What the code actually did                                                                                                                                                                                                                                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.1 | `showHome()` keeps `pdf`; `openBook()` awaits `pdf.destroy()`                                                                                                    | **Confirmed**                  | `showHome()` never touched `pdf`/`pdfTask`; `openBook()` began with `if (pdf) await pdf.destroy()`. A worker suspended by Android never answers, so that `await` never settled — every tap on Home hung there, forever.                                                                                           |
| 1.2 | `#loading` is inside `#stage`, which `.at-home` hides                                                                                                            | **Confirmed**                  | `#loading` was the last child of `<section id="stage">`; `.at-home .stage { display: none !important }` hid the veil with it. The open looked like a dead tap, so more taps went on top of it.                                                                                                                    |
| 1.3 | `openBook()` has no `openToken`, no `try/finally`                                                                                                                | **Confirmed**                  | Neither existed; a failed `getDocument()` left `book` overwritten and `pdf` destroyed.                                                                                                                                                                                                                            |
| 2   | No timeouts, no RenderTask cancellation, no cross-book thumbnail guard                                                                                           | **Confirmed**                  | `getPageCanvas()` stored a bare promise in `pageRenders`; the thumbnail pump, the prefetch and the curl preparation all wait on `pageRenders.size`, so one hung render froze thumbnails and swipes. `thumbnail()` wrote `thumbs.set(n, url)` with no `activePdf` check.                                           |
| 2   | No background-resume self-healing                                                                                                                                | **Confirmed**                  | `appStateChange` and `visibilitychange` only saved state and reset the clock.                                                                                                                                                                                                                                     |
| 3.1 | `readBookBytes()`/`fileFor()` fetch `convertFileSrc(uri)` and blob it                                                                                            | **Confirmed**                  | Both did exactly that — three full copies of a 100 MB PDF alive at once.                                                                                                                                                                                                                                          |
| 3.2 | Import reads the file twice                                                                                                                                      | **Confirmed**                  | `importPDF()` did `file.arrayBuffer()`, made a separate document for the cover, destroyed it, then `openBook()` re-read the whole file.                                                                                                                                                                           |
| 3.3 | Canvas/worker memory leaks                                                                                                                                       | **Partially right — adjusted** | Eviction already set `canvas.width = 1`, so the backing store was freed (not a pure leak). What was really missing: `pdfPage.cleanup()` (decoded scan images staying in the worker), releasing composites on eviction, a 12 MP `pixelBudget` on a 4 GB device, and any release at all in `showHome()`. All fixed. |
| 4   | `#clips`/`#search` crash on Home; rail hardcodes `.active`; vault restore calls `openBook(undefined)`; last-read book cannot be removed; "Not started" shows ~8% | **Confirmed (all five)**       | `showClips()` read `state.paperclips`, `searchBook()` read `pdf.numPages`, `#reader` was hardcoded `active`, the vault handler did `state = null; await openBook(book)`, removal refused while `book?.pdfHash` matched, and `Math.round((1 / 12) * 100)` = 8% for page one.                                       |
| 5.1 | Backward edge-drag progress uses the forward formula                                                                                                             | **Confirmed**                  | `progress = (curl.w - curl.p.x) / (2 * curl.w)` for both directions. `PageCurl.begin()` starts `p.x` at `0.5` when reversing, so a backward drag read ≈0.5 immediately — `completeTurn()` (>0.28) completed the turn on a nudge.                                                                                  |
| 5.2 | 30 s timer runs on Home                                                                                                                                          | **Confirmed**                  | `setInterval(..., 30000)` only checked `ready && !document.hidden`.                                                                                                                                                                                                                                               |
| 5.3 | `save()` awaits native auto-backup                                                                                                                               | **Confirmed**                  | `syncNativeVault()` and the linked-vault write were awaited inside the save queue, which `openBook()`/`showHome()` await.                                                                                                                                                                                         |
| 5.4 | `textCache` keeps PDF.js `items`                                                                                                                                 | **Confirmed**                  | `textCache.set(n, { items, text })`; only `text` was ever read again.                                                                                                                                                                                                                                             |
| 5.5 | `offerRelink()` interpolates `b.title`                                                                                                                           | **Confirmed**                  | Raw `${b.title}` in the dialog markup.                                                                                                                                                                                                                                                                            |
| 5.6 | Picker cancel vs. failure handled with a 400 ms timer                                                                                                            | **Confirmed**                  | `importFromPlatform()` clicked `#pdfFile` whenever a pick returned empty in under 400 ms.                                                                                                                                                                                                                         |
| 5.8 | Splash theme / safe area                                                                                                                                         | **Confirmed**                  | `AppTheme.NoActionBarLaunch` had no `postSplashScreenTheme`; `.topbar` and `.home` had no `env(safe-area-inset-top)`.                                                                                                                                                                                             |

Nothing was patched around a symptom. Where the brief described an effect
("tapping does nothing"), the cause was fixed: the unbounded `await`, not the
tap handler.

## Changes by file

- **`src/main.js`** — deadlines on every PDF.js call (`OPEN_TIMEOUT` 12 s,
  `PAGE_TIMEOUT` 4 s, `RENDER_TIMEOUT` 8 s, `PROBE_TIMEOUT` 1.8 s,
  `DESTROY_TIMEOUT` 700 ms); a managed `PDFWorker` with `killWorker()`; bounded
  `retireDocument()`; rewritten `openBook(b, { atPage, heal })` with `openToken`,
  a single commit point and a `finally` that always lowers the veil;
  `resetReaderRuntime()`, `clearPageCache()`, `dropComposites()` that release
  canvases and call `pdfPage.cleanup()`; RenderTask cancellation and a
  cross-book guard in `thumbnail()`; `pdfAnswers()` + `healStalledWorker()` on
  resume; `rangeTransportFor()` + `loadBookDocument()` + `importLinkedPDF()`
  (range reads, no double read, clean fallback); 8 MP page cap on 4 GB devices;
  fold composites built at `CURL_MAX_EDGE`; shelf guards, rail state, vault
  restore, last-book removal, 0% "Not started", clock only in the reader,
  non-blocking vault copy, text-only `pageText()`, `esc(b.title)`,
  `turnProgress()` for backward drags.
- **`src/sources.js`** — `readRange`, `sourceSize`, `rangeInfo`, `rangeReader`,
  chunked `readLinkedBytes()` for export and conversion, and `pickBookFiles()`
  throwing when a native install has no plugin.
- **`src/range-source.js`** (new) — `createRangeReader()` (chunked reads,
  clipping, sticky abort, short-read rejection), `turnProgress()`, `withTimeout()`.
- **`src/storage.js`** — `fingerprintWindows()` / `fingerprintFromWindows()`;
  `fingerprint()` routes through them, so a windowed hash and a whole-file hash
  are the same number (unit-tested at five sizes).
- **`SourceFilesPlugin.java`** — `readRange(uri, offset, length)` through
  `openFileDescriptor` + `FileChannel.read(buffer, position)`, base64 reply with
  `bytesRead`, `RANGE_UNSUPPORTED` for providers that cannot seek or report no
  length; six more MIME types; `try-with-resources` in `stat()`; `catch
(Exception)` in `persist(Uri)`.
- **`src/style.css` / `styles.xml`** — veil is a fixed, full-screen overlay
  (z-index 90); `postSplashScreenTheme`; safe-area padding.
- **Tests** — `tests/range-source.test.js` (9), `tests/sources.test.js` (+3),
  `tests/packaging.test.js` (+6 source guards), `tests/stability.mjs` (10
  browser checks), `npm run test:stability`.

## Verification

| Suite                                       | Result                                        |
| ------------------------------------------- | --------------------------------------------- |
| `npm test`                                  | **66 pass, 0 fail**                           |
| `test:e2e`                                  | **25 PASS** with `TEST_OFFLINE=1` (24 online) |
| `test:polish`                               | **14 PASS, 0 FAIL**                           |
| `test:stability`                            | **10 PASS, 0 FAIL** (three consecutive runs)  |
| `test:update` / `test:audio` / `test:large` | 8 PASS / 5 PASS / PASS (1 000-page book)      |

```
PASS going Home survives a destroy() that never settles
PASS tapping a book on Home opens it after a wedged destroy()
PASS paperclips and search on the shelf show a message, not a crash
PASS restoring a vault on the shelf lands back on the shelf
PASS the veil covers the shelf, not just the reading stage
PASS a stalled worker heals in ~2.7 s, on the same page
PASS linked open: 4 range reads, largest 3607 B of 3607 B, 0 full fetches
PASS removing the last-read book from the shelf works
PASS “Not started” renders as 0%, not 8% of page one
PASS no uncaught errors in the stability run
10 PASS, 0 FAIL
```

Measured numbers for the brief's own scenarios:

- **"Tapping Honeycomb VII does nothing"** — with `pdfTask.destroy()` replaced by
  a promise that never settles (exactly what a suspended worker looks like), Home
  arrives in ~1.4 s and the next book opens; before the fix this awaited forever.
- **"Page 10 hangs behind Preparing your pages…"** — with `pdf.getPage()` hanging,
  `healStalledWorker()` notices in 1.8 s, terminates the worker, reopens at the
  same page in ~2.7 s total, and leaves no veil behind.
- **"Thumbnails 10–16 stay blank"** — every render now has a deadline, so
  `pageRenders` can never stay non-empty and the thumbnail queue always drains.
- **Linked reads** — a stubbed provider that can seek: the book opens with
  `disableAutoFetch` and `disableStream` set, four range reads, zero
  `fetch(convertFileSrc())` calls. A provider that cannot seek falls back to one
  read, and `exportPDF()` uses the same chunked reader.

## The first release attempt (and what it caught)

PR #16 merged to `main` as `846d8b9`, and its release run failed at _Browser
integration & offline tests_. The failure was real, not flaky, and it was worth
having: the new full-screen veil exposed two ordering bugs and the suites raced
it.

1. **`showHome()` clobbered a book opened while the shelf was arriving.** It
   awaited `save()` and `retireDocument()`, then unconditionally cleared
   `book`/`pdf`/`state` — so a tap during that window opened a book and then
   threw it away. `showHome()` now takes an `openToken` like `openBook()` and
   stands down when a newer open wins.
2. **The session marker was written too late.** A reload the instant the shelf
   painted resumed the book the reader had just left. It is now cleared before
   the first `await`.
3. **Queued navigation ran against a null document.** A swipe mid-turn, a
   reference jump or a filmstrip tap that landed after leaving the reader threw
   an unhandled rejection; `go`/`turn`/`buildFilm`/`renderTabs`/
   `updateReadingStats` now return early with no document.
4. **The suites raced the veil.** `settle()` saw `#loading` hidden once — before
   the app raises it again to resume a book — and then clicked into it. It now
   waits for the veil to _stay_ down, and the notes step taps through a helper
   instead of losing 30 s to an intercepted click.

Re-verified on the workflow's own command (`TEST_OFFLINE=1`, e2e → polish →
update → audio → large): **54 PASS, exit 0**, twice, plus `npm test` 66/0 and
`test:stability` 10/0 three runs in a row.

## Release attempts

| Run           | Commit    | Outcome                                                                                                                             |
| ------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `48167342975` | `846d8b9` | verify failed — `showHome()` clobbered the book a shelf tap opened                                                                  |
| `48258222268` | `f7d3dfd` | verify failed — press-and-hold landed on the veil, nothing selected                                                                 |
| `48259781536` | `e6ab3fb` | **verify green**; the APK build stopped on Maven Central HTTP 429 (rate limit), `rerun-failed-jobs` is not permitted for this token |

The third attempt is the important one: the whole verify job — unit tests, build,
e2e, polish, update, audio, large-pdf — passes on the release commit. What is
missing is only the Gradle resolve, which fails when Maven Central throttles the
runner; the workflow needs one more push to retry it.

## What the suites now guard

`tests/stability.mjs` covers the five reported failures end to end, and the
browser suites no longer race the veil: `settle()` waits for it to stay down,
`tapUnder()` clicks through it, `continueReading()` tolerates losing the race to
the app's own resume, and `holdUntilSelected()` presses the way a finger would.
Those four helpers exist because the app is now _allowed_ to block taps while a
book opens — that is the fix, not a side effect.
