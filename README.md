# FlipVault Pro

An offline-first reader for Android, with real canvas page folds, non-destructive highlighting and a private on-device library for PDFs, ebooks, text and comics.

**[Download for Android](https://github.com/jojokundesu/pdf-reader/releases/latest/download/FlipVault-Pro-Android.apk)** — free APK, no account, works offline after install.

| Platform                      | Status                                     |
| ----------------------------- | ------------------------------------------ |
| Android phones                | **Available now** — download the APK above |
| iPhone / iOS                  | Coming soon                                |
| Windows, macOS, Linux desktop | Coming soon                                |

Install the APK, open the app, and tap **+** to add your PDFs. Updates install over the existing app and keep your books, notes and reading positions — no uninstall needed.

## What it does

- **Turn pages by dragging anywhere** on a page, not just the corners. A deliberate drag or a short flick turns the page; corner peels still work. Pinch or double-tap to zoom, with spread layout and right-to-left reading included.
- **Select text the standard way.** Press and hold a word to select it, keep dragging to extend the selection, then use the app's own bar to **Highlight** (saved per book, and drawn into exported PDFs), copy, translate, comment or look up the **Meaning** in a built-in offline English dictionary with definitions, synonyms and examples. Android's native copy/translate popup is suppressed so the bar is never covered.
- **Paperclip bookmarks** with notes, full-book bookmark tabs and a notes drawer.
- **Full-text search** that marks the exact word on the page, with snippets, match counting and a thumbnail filmstrip that flags annotated pages.
- **Your library first:** the app opens on the bookshelf with covers, progress and a Continue-reading card, and only shows the guided tour on the very first launch. A brief minimise returns you to the same page, and the reference split view can be dragged, resized and closed.
- **Reader tools in the top bar:** find, reader tools and exit focus are icon buttons, and the tools panel carries layout, theme, background, page thumbnails, go to page, bookmarks, reference, sound, the reading timer, fullscreen, the guide and the library. There is no three-dot menu and there are no arrows beside the page — swipe, use the arrow keys, or type a page number. Reading-time estimates and a 20-minute reading ritual are included.
- **Reading-room backgrounds, built in.** Choose one of the eleven artwork backgrounds that ship inside the app — nine reading rooms for the library, two wooden desks behind the pages — or add your own image or a PDF page. Keep one fixed or let **Advanced** change it each time the app opens, and dim the artwork so text stays readable. Anything smaller than 800 × 800 px, or too wide or tall, is refused with the reason.
- **Pure black surroundings** by default, with charcoal, forest and warm-brown alternatives, plus paper, sepia, aged cream, mocha, slate night, AMOLED dark and e-ink page themes for night reading.
- **Your data stays yours:** no account, no analytics, no cloud sync, no network requests. Export annotated PDFs or a printable study summary, and back up notes and positions to a `.flipvault.json` vault.

The first launch creates a 12-page sample book locally, so the reader is usable straight away. Tap **+** to import a PDF or supported EPUB, MOBI/AZW, CBZ/CBR, DjVu, TXT or HTML book. Non-PDF formats are converted on-device; see the 1.6.0 candidate notes for reflow and image-format limits.

## Keep your notes safe

The app stores your PDFs, annotations and reading positions on the device. A vault backup holds annotations and positions but **not** the book files themselves, so keep your originals and re-import them after a restore — their source fingerprints reattach saved notes, including for supported books converted to the reader’s internal page format. Export a vault from the shield button before clearing app data or uninstalling. On Android, enabling auto-backup writes a fresh copy to `Documents/FlipVault/` on every saved change. PDFs and vaults are stored unencrypted, so keep backups somewhere you trust.

## Updates

Releases are published from the `main` branch. Each one is signed with a permanent signing key held in GitHub Actions secrets, and the certificate is verified before anything is published — so an update installs over the previous version without uninstalling. The download link above always points to the newest release, and the release page lists what is included and how to use it.

Older preview builds were signed with temporary debug keys. Android cannot update those in place: uninstall one of them once, install the release above, then restore your vault and re-import your PDFs. Do that only after exporting a backup. Details are in [docs/android-signing.md](docs/android-signing.md).

## 1.9.2 · strip-and-picture release

Themes and long books were the two places the reader still got in its own way. Both were fixed from
the root, and the numbers below were measured in the browser at phone size.

- **Greyscale artwork survives a theme.** A pencil drawing, a manga plate or a black-and-white
  photograph has no colour at all, so the old rule dropped it and the dark filter turned it into a
  photo-negative; a cover painted on white paper lost its colours for the opposite reason. Pictures are
  judged by their ink now — a shaded drawing fills five or more luminance bands, a page of type fills
  two — while flat diagrams, thin banners and margin graphics stay part of the page.
- **A graphic lying over live text is not a picture.** Rectangles are checked against the document's own
  text positions, so a margin block that happens to cover a paragraph no longer pastes a white box
  across it and leaves the type unselectable underneath.
- **The thumbnail strip is as long as the book.** A 1,000-page book is 50,994 px of strip with 160
  thumbnails mounted around the page being read: a fling, a seek or a jump slides the window instead of
  rebuilding the strip, and the strip moving never turns the reader's page.
- **A vertical strip has its own controls.** A glass rail on the right edge appears on a double-tap —
  page chip, find, paperclips, thumbnails, tools, exit focus, library — and fades five seconds later.
  Arrow keys, the page chip and search hits scroll the strip instead of folding a sheet; press and hold
  selects a word; pinch and Ctrl/⌘-wheel zoom the column and re-rasterise it.
- **Long strips are windowed.** Above 300 pages the stack mounts 120 pages around the reader, keeps at
  most five page rasters alive, and paints highlights into per-page layers rather than one canvas per
  page.

## 1.8.3 · paper-physics release

The page fold is the app's signature, and it was wrong in ways a phone shows
plainly. Everything below was checked in the code and then measured:

- **The spring exploded.** `k = 2600` was integrated with explicit Euler at the
  frame's own `dt`; at 60 fps `damping · dt = 1.70`, so the velocity flipped sign
  every frame and the sheet grew instead of settling (eigenvalue −1.074) until
  the 300 ms cap cut it off. Replaced with the closed-form critically damped
  solution — stable at any frame rate, no overshoot from rest, and the flick's
  own velocity goes straight into it.
- **Backward folds were cut in half.** `#curlCanvas` was pinned to `right: 0`
  for both directions, so a right-to-left fold was drawn past the canvas edge.
  The canvas is now placed from the page's own box, per direction.
- **Night themes flashed white.** Cream, mocha and slate had no fold filter at
  all, and dark used a different one from the page. The fold is now filtered
  while it is composited, so the sheet and the page it lifts agree, in every
  theme — and the fold's shadows stay shadows.
- **The crease could turn horizontal**, a second swipe could collide with the
  first sheet, and a flick was measured after an `await` (so it read as 0).
  Damped, cancelled, and captured at pointerup.
- **A failed open could leave the veil up for ever** (the 1.8.2 shelf race
  turned into a stuck overlay), each book now has its own worker, and a
  cancelled render no longer triggers a false "worker stalled" heal.
- **Memory**: eviction actually cleans pages, fold composites are evicted by
  page (they never were — `"5:curl" - page` is `NaN`), text extraction and
  thumbnails have deadlines, and study summaries embed JPEGs instead of
  full-resolution PNG data URLs.
- **Reader chrome**: the reference panel no longer re-renders on every turn or
  writes `localStorage` on every pointermove, backgrounds only rotate on launch,
  and phone safe-area insets survive the media queries.

## 1.8.2 · cold-return release

Everything below was recorded on a 4 GB Android phone after the app had been in the background for hours:

- **Opening a book from Home** could hang forever when the previous document's worker had been suspended: closing it waited for a reply that never came. Closing is now bounded, a silent worker is terminated, and the loading veil covers the shelf so a tap always shows feedback.
- **A stalled worker heals itself** on return: 1.8 s probe, terminate, reopen on the same page.
- **Linked PDFs are read in windows** (`readRange` + `PDFDataRangeTransport`, `disableAutoFetch`/`disableStream`), never fetched whole, and importing no longer reads the file twice.
- **Memory**: 8 MP page cap on 4 GB devices, 1200 px fold sheets, canvases and decoded page data released on eviction and when leaving the reader.
- **Shelf fixes**: paperclips/search on a cold start, vault restore with no book open, removing the last-read book, the rail's active room, and 0% for "Not started".

## 1.8.1 · tap-to-import release

Three reports from a phone, each reproduced in the branch before it was fixed:

- **Add a book** — the Android bridge was returned through an `async` function, so the plugin object was adopted as a thenable and the tap died on `SourceFiles.then()`. Fixed at the wrapper; the picker opens, every selected file imports, and a refused or instantly-empty picker falls back to the file chooser.
- **Notes & highlights** — on a phone the sidebar holding the paperclip button is hidden. There is now a paperclip in the reader bar and **Reader tools → Notes & highlights**; the panel opens in one tap and every entry carries its `PAGE n`.
- **Thumbnail numbers** — the strip was 52 px and clipped the number row; it is 62 px now and no longer fades away when idle.
- **Page turns** — the fold's release phase ran to its 626 ms cap on every turn; the next page is committed first and the release settles in ≤300 ms (37–54 ms measured).

## 1.8.0 · quiet-turning release

Six audit findings, each verified in the code before it was touched:

- **Import** — one path behind every trigger (toolbar, home hero, empty shelf), importing every selected file and referencing it in place. Legacy copied PDFs can be relinked from the vault dialog, with a byte-for-byte check before the copy is removed.
- **Page turns** — the loading veil belongs to opening a book only; text extraction runs after the canvas is painted and cancels itself; each page is fitted from its own aspect ratio; the forward page is prefetched first.
- **Thumbnails** — queued behind the page you are reading instead of competing with it, with a capped cache.
- **Chrome** — the HUD and thumbnail strip wake on a deliberate tap, never on a swipe, drag, pinch or long press.
- **Linked books** — the Android plugin reports the real outcome of `takePersistableUriPermission`, so a reference that cannot survive a restart is stored as a copy instead.
- **Export** — reads the book's source bytes; a moved file offers relinking.
- **Packaging** — one DjVu WASM (SIMD) instead of two (−573 KB), no service worker in a native install plus one-time cleanup of old workers and caches, and a release-time asset check.

## 1.7.0 · reading-room release

Six fixes from an in-depth Android audit, all at the root:

- **Storage** — importing a PDF keeps a reference to the file in place (Android SAF URI with a persistable grant, or a File System Access handle) plus cover, metadata, bookmarks and progress. No second copy. Missing or moved files are reported and can be relinked. Still 100% offline.
- **Back button** — dismisses dialog → drawer → Reader tools → menus → search → selection → reference, then returns to the library, then leaves the app.
- **Reader tools** — a bottom sheet pinned to the visual viewport on phones, so it can no longer be positioned off the left edge.
- **Reading area** — full-bleed page on a `100dvh` stage with floating chrome; the page grows to 98% of the screen width (+24% area at 480 × 1072); the thumbnail scrubber stays but is 52 px tall and auto-hides.
- **Sharpness** — pages raster at the screen's real `devicePixelRatio` (up to 3.25×), cache entries are invalidated when the layout height changes, neighbour pages are pre-rendered.
- **Page turns** — cached composites, prefetch, a capped fold resolution and a rebuilt spring: a 3D fold now settles in ~200 ms instead of ~1 s, still the same physical curl.

## 1.6.0 · previous release

This is a review build on a separate branch, **not a stable release**. The Android download above remains the last approved release until the changes here are tested and explicitly approved. The optional **FlipVault Preview** APK is a separate install with its own library; it cannot replace or update FlipVault Pro.

- **Selection is the standard long-press-and-drag.** Hold a word to select it, drag to extend the selection word by word, and the app's own bar offers **Highlight** alongside copy, translate, comment and share. Highlights persist with the book, survive reloads and are baked into exported PDFs. The marker and eraser tools - and the zoom +/- buttons with their percentage readout - are gone; pinch and double-tap are the whole zoom story.
- **Meaning, offline:** the new action looks selected words up in a dictionary bundled with the app (146,000 English headwords, definitions, synonyms and examples). It never calls the network, and it is English-only for now.
- **Android's own copy/translate popup no longer covers the app bar.** Selection is handled by the reader itself, so the actions you see are the actions that work.
- **The library is the front door:** books, covers, progress and a Continue-reading card come first, the guided tour appears only on a true first launch, and a WebView reload after a brief minimise reopens the book where you left it.
- **Focus mode fits a phone:** the reader tools panel now carries layout, theme and page position, thumbnails can be toggled, and every control stays on screen.
- **Reader options in one place:** find, reader tools and exit focus are icon buttons in the top bar, the three-dot menu is gone, and the arrows beside the page are gone — page turns are swipes, arrow keys or a typed page number. The thumbnail strip follows the page you are reading.
- **Reading-room artwork ships with the app:** the eleven backgrounds taken from the two artwork sheets are bundled inside the APK, so they work offline with no import. Pick one for the library, the reading room or both, keep it fixed or change it on every launch, and dim it so text stays readable. Uploaded artwork is checked before it is stored — anything under 800 × 800 px, too wide or too tall is refused with the reason.
- **Night reading is easier on the eyes:** Warm parchment is no longer a bright white page, and the dark side now has Dark cream (warm brown paper), Mocha, Slate night (cool blue-grey) and AMOLED dark alongside e-ink contrast.
- **Reference split view fixes:** drag it by its header, resize it from the corner grip, minimise or close it - it no longer stays stuck on top until a restart.
- **More books, imported privately:** PDF, EPUB, MOBI/AZW/AZW3, CBZ/CBR, DjVu/DJV, TXT and HTML/HTM can be added from device storage. Conversion is performed on-device with no upload. EPUB/MOBI/AZW text is reflowed into simple pages; HTML scripts and remote resources are not run or fetched. Comic pages are sorted naturally by filename. DjVu and comic pages are raster pages.
- **Better offline reading language support:** imported text embeds Noto Sans Latin, Bengali, Devanagari, Tamil and Telugu fonts; PDFs with selectable text keep their source text and layout.
- **Regression coverage:** verified TXT/EPUB Unicode imports, comic archive ordering, text selection and copy/share controls, focus-mode access, and the existing reader, vault and export flows.

**Import boundaries:** non-PDF source files are limited to 250 MB; ZIP/RAR expansions are capped at 500 MB, comics at 1,000 pages, DjVu at 2,000 pages and text reflow at 4 million characters. DRM-protected books and password-protected archives/PDFs are not supported. EPUB/MOBI styling, embedded illustrations, audio/video and interactive elements are not retained during text reflow. DjVu and comic pages are page images (no OCR). Files are converted for reading; the original non-PDF source is not stored. Search and text selection work on real text-based PDFs and reflowed text imports, not image-only pages. Reflowed text currently embeds Latin, Bengali, Devanagari, Tamil and Telugu fonts; glyphs in other writing systems may be replaced.

Found an issue or want a format or tool considered? Open an issue in this repository. FlipVault has no telemetry or cloud sync, so reports are only received when you choose to send them.

## For developers

```sh
npm ci
npm run dev        # development server on 0.0.0.0 (builds the dictionary first)
npm test           # geometry, storage, selection and signing unit tests
npm run dictionary # rebuild public/dictionary from WordNet (git-ignored, ~25 MB)
npm run build      # production bundle and offline service worker
npm run android:sync   # build, then copy the web assets + plugins into android/
cd android && ./gradlew :app:assembleRelease
```

The offline dictionary is generated at build time from the `wordnet` dev dependency into `public/dictionary/`, so it is never committed. `npm run dev` and `npm run build` run the generator automatically; run `npm run dictionary` by hand only after changing the generator. After `npm install` adds or updates a Capacitor plugin (for example `@capacitor/app`, which handles Android resume and "Open with" links), `npm run android:sync` must run before building the APK, otherwise the native project keeps the old plugin list.

A full handover — every test and how to run it, the environment variables and ports, the architecture
of `src/main.js`, the traps that have cost real time and the release steps — is in
[docs/handover.md](docs/handover.md). Per-release verification, including the prompt audit and the
measured numbers, is in `docs/verification-<version>.md`.

The web build runs in any current browser and can be installed from the browser menu. The Android app packages the same reader, so no connection is needed for reading. Automated tests cover page-turn gestures, text selection and highlighting, search-hit alignment, dictionary lookup, the library and resume flows, backup and restore, offline reload, PDF export and a synthetic 1,000-page import. Android release builds are compiled in CI, and the signing certificate is checked before anything is published.

Apache-2.0. PDF.js, pdf-lib, JSZip, the MOBI and DjVu/RAR readers, Lucide and Capacitor retain their own licenses. Embedded Noto Sans fonts are OFL-1.1; the license is included in `public/licenses/Noto-Sans-OFL.txt`.
