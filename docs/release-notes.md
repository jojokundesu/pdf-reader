# FlipVault Pro {{VERSION}}

A private, offline reading room for Android and the browser. PDF pages retain their source rendering; supported ebooks, text and comic archives are converted locally into page-based reading copies.

> **1.9.2 is the build to install.** It is signed with the same key as every FlipVault Pro release, so it updates in place and keeps your library. The optional **FlipVault Preview** APK is a separate install with its own library and cannot update FlipVault Pro.

## What is new in 1.9.2 — the strip and the picture release

Everything here was reproduced against the shipped 1.9.1 build before it was changed, and every number
below was measured in the browser at phone size.

- **Pictures on a themed page are judged by their ink, not by their colour.** A pencil drawing, a manga
  plate, a black-and-white photograph and a charcoal sketch have no colour in them at all, so 1.9.1
  dropped them and the dark theme's filter turned them into photo-negatives. A cover painted on white
  paper was dropped for the opposite reason — too much white — and lost its colours. A rectangle is now
  kept when it is _illustrated_: a shaded drawing fills five or more luminance bands, a page of type
  fills two. Flat single-tint diagrams, thin banners of rasterised type and margin graphics stop being
  pasted back over the page, and a drawing the converter cut into strips is merged back into one picture.
- **A picture that lies over live text is not a picture.** Two thirds of a scanned page can be a
  margin graphic whose box happens to cover a paragraph; keeping it pasted a white block across the
  text and left the type unselectable under it. Rectangles are now measured against the document's own
  text positions, and anything with more than a line of selectable text inside it stays themed.
- **The preserve pass is done once, not once per turn.** Rectangles and their classification are
  memoised per page and per raster size, the text behind the text test is read once per page, every
  worker read is bounded, and a paint that finishes after its page has gone can no longer land on it.
- **The thumbnail strip is as long as the book.** 1.9.1 mounted a window of 160 thumbnails and then let
  the strip be only that wide, so dragging past it hit a wall and a 1,000-page book could not be
  reached from the strip at all. The track now spans every page with a spacer at each end: a
  1,000-page book is 50,994 px of strip, 160 buttons are mounted around the page you are reading, and
  a fling, a seek or a jump moves the window instead of rebuilding the strip — with the reader's page
  never changing because the strip moved. While fixing this, a real bug surfaced: any rebuild inside
  the selection path clamped the strip's scroll position back to zero, which is why the strip used to
  snap to page 1 after a jump.
- **A vertical strip gets its own controls.** In a webtoon the top bar used to lie across the pages.
  Now a glass rail on the right edge appears on a double-tap — page chip, find, paperclips, thumbnails,
  tools, exit focus, library — fades five seconds after your last touch, and never zooms or turns the
  page by accident. It is thumb-sized (52 px wide, 40 px buttons), it is reachable one-handed, and the
  thumbnails drawer slides the strip aside instead of covering it.
- **Long strip books are windowed, and the strip remembers what it may keep.** Above 300 pages the
  stack mounts 120 pages around the reader and moves the window as they scroll; highlights are painted
  into per-page layers instead of one canvas per page, preserved pictures are only kept when the theme
  actually needs them, and anything further than two pages away gives its raster back. Five page
  rasters are alive at any moment, however long the book.
- **A strip now behaves like a page.** Arrow keys, the page chip and a search hit scroll the strip
  instead of folding a sheet; a double-tap opens the rail rather than zooming; press and hold a word
  selects it and the same highlight/copy/meaning bar appears; saved highlights can be tapped to open
  their sheet; pinch and Ctrl/⌘-wheel zoom the column between 1× and 3× and re-rasterise at the new
  width instead of upscaling a blurry copy.

## What is new in 1.9.1 — the steady-stage release

Nothing new to learn, and nothing new to look at: 1.9.1 is the release where the reader stops getting in its own way.
Every item below was reproduced against the shipped 1.9.0 build before it was changed.

- **The Android app opens, every time.** 1.9.0 could hang on a cold start — the shelf never appeared and the reader sat on a
  blank `1 / 12` shell with no backgrounds and no saved settings. The cause was a promise that never settled: Capacitor's plugin
  object is a `Proxy` whose every property, `then` included, is a call into the native bridge, and awaiting it left `init()` waiting
  for ever. The plugin is now passed around in a box (`{ app }`) and never awaited, the two native startup calls are capped at two
  seconds, the settings load in one pass, and the shelf is the first thing the app paints — a saved library can no longer come back
  at full brightness because it predates the dim setting.
- **A page's pictures belong to that page.** Turning on a dark or sepia theme used to leave the last page's photograph painted over
  the new one; the layer now carries a stamp (book, page, theme, crop) and is emptied the moment its page, its book or its theme
  changes. The fold in the air keeps its pictures again when margin trimming is off, the rectangles are measured in page space
  rather than in whatever transform the image happened to be drawn with, and a **scanned textbook page** — white paper, black type,
  one tinted margin — is recognised as paper and stays dark instead of coming back as a bright block.
- **A thousand pages is a thousand pages, not a thousand buttons.** The filmstrip is a bounded window of 160 thumbnails around the
  page you are reading (all of them up to 200 pages, so small books are unchanged), re-centred when you jump, search or tap a
  border, and the selection is moved instead of the whole strip being walked on every turn. The collapsed shutter tab shows the
  page you are on, not the page you collapsed it on.
- **A webtoon goes where you tell it.** Jumping to a page or a chapter in a vertical strip now scrolls to that page (it was a
  `NaN` scroll before, which is to say no scroll at all), a turn no longer tears the strip down and rebuilds it, a theme change
  repaints the strip in place, and a narrow column is rasterised at the width of the column instead of the height of a sheet of
  paper, so strip pages are sharp instead of upscaled.
- **Contents opens immediately on a huge book.** The tree — titles, groups, bold and italic — is drawn as soon as the drawer opens,
  with page numbers filling in behind it: on screen for the rows you can see, in the background for a short book, and on demand
  for the one you tap. The button in the top bar is now the same 38 px square as its neighbours, and the drawer takes the chosen
  background like every other surface.
- **One border tap, one page.** A clean tap on the outer strip used to flip twice — once for the sheet it lifted and once for the
  border zone under the finger. A tap is now never a fold: the sheet springs back and the border turns exactly one page, without
  waking the chrome or arming the double-tap zoom.
- **The reference window keeps its pictures.** It no longer releases the page it is painting before the paint has finished.

## What is new in 1.9.0 — the long-page release

Every item below was reproduced against the shipped 1.8.4 code before it was changed.

- **Strips and manhwa read downwards.** A book whose pages are tall and narrow — a webtoon, a
  scan cut into strips — is detected on open (four pages sampled; a page at least 2.6× taller than
  it is wide, or 60 % of them at least 2.1×) and opens as one continuous vertical strip:
  **Vertical scroll** is in the layout menu and the choice is remembered per book. The strip is
  virtualised — only the pages near the viewport hold a raster, and at most five are kept before the
  far ones are released — so a 300-panel webtoon costs the same memory as a 20-page one. The page
  number, the progress bar, the filmstrip thumbnail and the saved position all follow the middle of
  what you are actually looking at, and themes, margin trimming, text, highlights, search, zoom and
  picture preservation work inside it. The fold is switched off there, because a strip has no
  borders to turn.
- **A picture on a dark page keeps its colours.** Night and sepia themes used to invert the whole
  page — photograph, figure and comic panel included. The reader now reads the page's own operator
  list, follows the transform of every image it draws, and paints just those rectangles again,
  unfiltered, in a layer above the themed raster and below highlights, search, text and selection.
  Small marks under 24 × 24 px are left alone, anything covering most of the page is left alone
  unless the file is a comic archive or the picture is genuinely colourful (a measured 10 % spread
  between its channels), and the layer is crop-aware, so it lines up with a trimmed page. It is on by
  default, works in the fold composite and the reference window too, and the switch —
  **Preserve images in dark & tinted themes** — re-paints the page the moment it changes.
- **The border turns the page, and the border is wider than it looks.** The outer strips of the
  reading area are tap zones: a clean tap on the right goes forward, on the left goes back, and RTL
  books reverse. A zone is not just the edge of the screen — it runs from the screen edge across the
  whole margin and 38 px _into_ the paper, so a thumb that lands a little short of the sheet still
  turns it (in the reading room that is 0–115 px of a 393 px phone, where before only 0–35 px, all of
  it off the paper, counted). Zones never wake the chrome, never double-tap to zoom, and a drag that
  starts there still peels the sheet like any other; a deliberate tap 40 px inside the page is still
  a tap on the page. Two bugs behind the old behaviour went with it: the listener sat on the inset
  stage, so the outermost strip of the screen never received a tap at all, and a fixed 80 ms window
  after a turn swallowed the next border tap — the guard is now scoped to the press that made the
  turn. **Tap borders to turn** in Settings turns the zones off and the choice is stored.
- **A real table of contents.** The drawer was a flat list of whatever the file's own bookmarks
  happened to be. It is a tree now — parts, sections, subsections — read from the outline with its
  destinations resolved to the page you land on, and EPUB, HTML and MOBI imports get the same shape
  from their `h1`–`h6` headings with the page each heading is actually printed on. The drawer opens
  from the left with the cover, the file size, your progress, the page and the percentage; a
  chevron expands a branch without jumping, tapping a row jumps and closes it, the branch you are
  reading is already open, and the section you are in stays marked as you turn pages. Books with no
  outline have no Contents button at all.
- **The strip gets out of the way.** The thumbnail strip now has a real handle: a small tab showing
  `31 / 148` and an up-chevron pulls it open, and collapsing it hands 54 px of height back to the
  page on a phone, remembered across books and launches. In focus mode on a phone the page is edge to edge
  again — the media-query padding that the last release's rule never reached is gone.
- **The reference window at its smallest.** At 155 × 170 both grips and all three header controls
  are still reachable: the panel has a compact mode under 245 px, the grips are 38 × 38, dragging one
  no longer writes to `localStorage` on every frame, the panel re-centres itself when the window
  shrinks, and a transparent canvas no longer grows a border.
- **Trim page margins, from either door.** The theme menu's switch and the tools panel's button are
  the same switch now. Trimming applies to composites, saved annotations and exported pages as well
  as to the screen, a cropped page is rendered at a higher scale (within the same pixel budget), and
  the ink box no longer refuses a page whose text runs to both edges.
- **The fold behaves on a tall page.** The crease's vertical travel is bounded by the horizontal one
  (`max(12 px, 0.85 × span)`, with the interior damped to 35 %), so a nearly vertical drag on a
  webtoon page can no longer throw the corner across the sheet.
- **Smaller things.** A linked book is re-opened by the handle it was imported with, an import that
  times out destroys its task instead of leaking it, the default room's artwork is dimmed to 44 % by
  default, and a reader who has chosen a background never has the default one handed back to them.

## What was new in 1.8.4 — the room-to-read release

Every item below was reproduced against the shipped 1.8.3 code before it was changed.

- **The page gets the whole screen.** On a phone, focus mode still carried 18 px of padding and a 10 px side reserve, so "focus" never quite was. It is edge to edge now, and the shutter over the thumbnail strip really is a shutter: close it and the page takes the room the strip was using (52 px of height on a 900 px window), and it stays closed across books and restarts. Two new ways to read a scan: **Trim page margins** in the theme menu crops the white border away — row- and column-ink projections with a median bar and gap-limited regrowth, so a registration square in each corner is ignored while a short last line is kept — and the saved highlights follow the words they mark, because highlights are stored against the whole page and only mapped at paint time.
- **A warm page that is actually warm, and not a lightbox.** Sepia used `sepia(0.5) … brightness(0.95)`, which left a white page at rgb(242, 233, 216) — brighter than the room at night. It is `brightness(0.72) sepia(0.58) saturate(1.25) contrast(0.94)` now, in the page, the reference window and the fold alike: a white page becomes rgb(218, 199, 166), the sheet's back is the same #dbc8a7 paper, and the fold's sheen is dimmed to match.
- **The reference window fits its frame.** A `width: 100%` canvas rule fought the panel's own layout, so at 160×180 the page pushed the header buttons out of the window. The canvas is now fitted with a single `Math.min` scale, the header title truncates instead of shoving, the two grips are 38 px, and the window can be shrunk to 150×160 without losing a control.
- **The fold finishes the gesture it started.** A flick is measured in CSS pixels but the sheet lives in its raster's pixels — on a 3× screen the throw was scaled away to a third of the intended speed. The crease keeps its slope when a finger drifts vertically (no more wall-calendar fold), a completed turn stops the moment the sheet clears the page instead of coasting, and a keyboard or filmstrip turn now lifts the sheet from its corner with a little diagonal drift. Jumping to a page, zooming, rotating or changing theme takes any sheet still in the air down with it.
- **Memory comes back on every path.** Thumbnails and page text release the PDF.js page they decoded when nothing is caching it; a raster that lands after the reader moved to another book is released instead of cached; a sharper raster supersedes the one that was in flight; thumbnails' retry counters move with the book. Importing a cover now records the page count it actually read (it asked for it _after_ the document had been destroyed, so every imported book was filed as 0 pages), cover and artwork documents are destroyed under a deadline and their pages released, a DjVu page that fails halfway is freed, and a File System Access permission that merely lapsed is re-requested instead of being reported as a deleted book.
- **Shared files open on a reader that is awake.** A cold "Open with" launch was handled before settings existed and then torn down by the shelf that followed. The launch URL is read after settings, backgrounds and the sample book are ready, the book it opens wins over the shelf and the resume marker, and web (File System Access) shares are adopted by handle rather than copied. A book whose file is gone, or whose permission was revoked, now says so and offers a re-link instead of falling back to a doomed whole-file re-read.
- **Layers in the right order, and a first launch with a view.** Drawers, focus tools, popovers, search, selection actions, the resume chip, the loader and the toast had overlapping z-indexes — the drawer's close button sat under the focus-mode top bar. They are a documented stack now, and the drawer head keeps its safe-area inset. A fresh install finally opens onto the candlelit stacks and the oak desk; choosing **No background** still stores that choice and stays plain.
- **Fewer ways to leave a worker behind.** A shelved linked import aborts its reader and retires its worker, a consumed hand-off destroys any document it replaces, and the curl's own regression test no longer leaks its frame clock into the tests that follow it.

## What was new in 1.8.3 — the paper-physics release

The fold is the reason this reader exists, and on a phone it was wrong in ways you could see. Each item was checked in the code before it was changed.

- **The sheet no longer shakes itself apart.** The release used a spring stiff enough that, at 60 frames per second, its damping term overshot every single frame: the sheet's velocity flipped sign on each frame and the oscillation _grew_ (eigenvalue −1.074) until the 300 ms cap cut it off — and on a 32 ms hitch one frame threw the sheet 266% past its target and the next snapped it to −779%. It is now the exact solution of a critically damped spring, evaluated at the frame's own time: no integration, no stability limit, no overshoot from rest, and a flick's velocity is carried straight through. The sheet settles in about 190 ms.
- **Backward folds are whole.** The fold canvas was pinned to the right edge of the book for both directions, so every right-to-left (and RTL) fold was drawn past the canvas and clipped. It is now placed from the page's own box — the half of the surface to the left for a forward fold, to the right for a backward one — and locked for the length of the fold so a rotation cannot stretch a sheet already in the air.
- **Night themes no longer flash white.** Cream, mocha and slate had no filter on the fold at all, dark used a different one from the page, and the sheet's back was always painted `#fdfbf7`. The fold is now filtered while it is composited, its back is painted in the theme's own paper, and the per-theme CSS filters that inverted its shadows are gone.
- **The crease behaves.** A near-vertical drag could swing the fold through 90° and read as a calendar page for a few frames; the crease is now confined to the half of the sheet it is peeling and its vertical travel is damped. A fast second swipe cancels the first sheet instead of fighting it for the same point, and a flick is measured at pointerup with a smoothed velocity instead of after an `await` that always made it read as zero.
- **No stuck loader, no stolen workers.** A failed open could leave the full-screen veil over the shelf for ever, because the shelf it fell back to had already taken ownership of the token that lowers it. Each book now gets its own PDF.js worker, so a slow teardown can never terminate the worker a new book is reading through, and a cancelled render (a zoom, a fast turn) is no longer reported as a stalled worker.
- **Memory actually comes back.** Evicted pages now release their canvases _and_ their decoded page data, fold composites are finally evicted by page (the key `"5:curl"` made the old distance check `NaN`, so they never were), text extraction and thumbnails have deadlines, the reference panel gives its bitmap back, and a study summary embeds half-size JPEGs instead of full-resolution PNG data URLs.
- **Smaller things.** The reference panel no longer re-renders on every page turn or writes `localStorage` on every frame of a drag; backgrounds only rotate on launch (picking a tile with rotation on used to throw the choice away in the same frame); multi-file imports open the first book and shelve the rest; a re-link is confirmed from three windows instead of the whole file; the back button and shared files are wired before the first book can open; and the phone top bar keeps its notch inset.

## What was new in 1.8.2 — the cold-return release

Two failures recorded on a 4 GB Android phone after hours in the background, plus the memory work that makes the second one impossible.

- **Tapping a book on the shelf can no longer do nothing.** Leaving the reader kept its PDF.js document open. When Android had suspended that document's worker, opening the next book began by closing the old one — and closing a dead worker waits for a reply that never comes, so every tap on Home hung forever behind an invisible loader. Every PDF.js call now has a deadline, closing a document is bounded to 700 ms and a worker that misses it is terminated instead of waited for, and the "Preparing your pages…" veil is a real overlay that covers the shelf, so an open always shows feedback.
- **A suspended worker heals itself.** Returning to a book after a long background trip probes the page engine once; if it does not answer within 1.8 s the worker is terminated, every cached bitmap is released and the book is reopened on the page you were on. Thumbnails and swipes that used to wait forever on a dead worker now recover with the page.
- **Linked PDFs are no longer copied into memory.** The Android plugin gained `readRange(uri, offset, length)`, and linked books are opened through PDF.js's `PDFDataRangeTransport` with `disableAutoFetch` and `disableStream`. A 524-page PDF is read in windows of at most one chunk, never fetched whole, and importing no longer reads the file twice — the fingerprint comes from three windows and the parsed document is handed straight to the reader. Providers that cannot seek fall back to a one-shot read automatically.
- **Room to breathe on a 4 GB phone.** Page rasters are capped at 8 MP on such devices, the fold's sheet is built at 1200 px instead of full resolution, and every evicted page now releases its canvas and its decoded page data. Leaving the reader frees all of it.
- **The shelf stopped crashing.** Paperclips and search on a cold start explain themselves instead of throwing, restoring a vault with no book open returns to the shelf, the last-read book can be removed from the shelf, the rail highlights the room you are actually in, and "Not started" shows 0% instead of eight percent of page one.
- **Smaller correctness fixes.** Backward edge-drags measured their progress with the forward formula, so a nudge completed the turn; the reading clock no longer ticks on the shelf; the Android auto-backup write no longer blocks opening a book; page text is cached as text, not as PDF.js item arrays; a book's title is escaped in the relink dialog; and a picker that cannot start now falls back to the file chooser while a picker the reader cancelled stays quiet.

## What was new in 1.8.1 — the tap-to-import release

Three field reports from a phone, each reproduced before it was fixed.

- **"Add a book" now adds the book.** The Android bridge was being handed back through an `async` function, so JavaScript treated the plugin object as a thenable and the tap died on `SourceFiles.then() is not implemented on web`. The plugin is now resolved through a plain wrapper that never lets the promise adopt it; the tap opens the document picker, every selected file is imported, and if the picker refuses or comes back instantly empty the reader falls back to the browser file chooser instead of doing nothing. A second book in the same selection no longer yanks the reader back to the shelf over the book the first one just opened.
- **Notes & highlights stay put, and each entry names its page.** On a phone the sidebar that held the paperclip button is hidden — reaching your highlights meant guessing where to tap. There are now two deliberate, always-present doors: a paperclip in the reader bar (one tap after waking the chrome) and **Reader tools → Notes & highlights**. The panel opens immediately, each paperclip shows `PAGE n · edge` and each highlighted passage shows `PAGE n`.
- **Page numbers on thumbnails are legible again.** The strip was clipped to 52 px at phone widths, cutting the number row in half, and the idle state faded the whole strip away. The strip is now 62 px, the number sits fully inside it at 9 px, and idle no longer hides the strip or its numbers.
- **Turns are fast again.** The slow part of a page turn was never the raster: the fold animation's release phase always ran to its 626 ms cap. The next page is committed before the fold plays and the release settles in 300 ms at most — 37–54 ms per turn in the regression suite instead of ~500 ms, with the same curl.

## What was new in 1.8.0 — the quiet-turning release

Six reports, checked against the code before anything was changed. Five were real, one was already partly fixed, and every fix is at the cause.

- **One import door.** The Import button, the home hero and the empty shelf now share a single path: ask the platform for files (Android's document picker, or the browser's file picker), then import **everything that comes back** instead of only the first file. The plain file input is a fallback for platforms that cannot hand back a durable reference, not the default route. Books imported before this release, whose PDF is still copied inside the vault, can be reclaimed: **Vault backup & restore → Space held by book copies → link the original**. The copy is deleted only after the file you choose hashes to the same document, so notes, highlights, bookmarks and your page stay exactly where they are.
- **The page never dims to turn.** The "Reading … on this device" veil was only ever meant for an import, and it was never cleared — turn a page and the sentence came back over the page you had just opened. The veil now belongs to opening a book and disappears the moment the first page is painted. Text extraction is no longer awaited before the page is readable; it runs on the PDF.js worker, cancels itself when you turn again, and repaints the search overlay when it lands.
- **Pages are measured one by one.** Every page was fitted using the aspect ratio of whichever page happened to be open, so in a book whose pages differ in size a prefetched neighbour was rasterised at the wrong height and thrown away the instant it arrived. Each page is now fitted from its own shape, cache reuse is judged with the same one-pixel tolerance the rasteriser uses, and the next page is prefetched **before** the previous one.
- **Thumbnails know their place.** A dozen 0.13-scale thumbnail rasters used to be queued on the same worker the visible page was waiting for. They now go through one queue that yields to every turn, raster and text extraction, and the in-memory thumbnail cache is capped at 240 entries instead of growing with the book.
- **A swipe leaves the page alone.** The chrome and the thumbnail strip used to wake on any pointer movement, so the very swipe that turned a page put the HUD back over it. Only a deliberate, non-drag tap — under 8 px of travel, under 600 ms — reveals them now; drags, pinches, pans and long presses do not.
- **Linked books are honest about their grant.** Android's `takePersistableUriPermission` can refuse, and the plugin used to swallow that refusal and report success, which would turn a "linked" book into a broken one at the next launch. The plugin now asks the system's persisted-permission list and reports per file, and the reader keeps a copy for any file it could not make durable.
- **Export works for linked books.** Annotated export read `book.data`, which a linked book does not have. It reads the book's source now, and if the file has moved it offers **Find the file** instead of failing.
- **Smaller, cleaner package.** The DjVu engine shipped two WebAssembly builds (scalar and SIMD) for a choice made at runtime; the reader already requires a WebView new enough to have SIMD, so only the SIMD build is emitted (−573 KB in the APK). A native install never registers the service worker, and now also unregisters any worker an older build left behind and clears the app's own Cache Storage — IndexedDB, where your books and notes live, is not touched. The release job refuses to package more than one DjVu binary or a `sw.js`. The eleven built-in background photographs stay JPEG: measured, WebP at quality 80 saved 15% overall but made one photograph 25% _larger_, so the originals are kept.

### What was new in 1.7.0 — the reading-room release

Six things were wrong next to a dedicated native reader on the same PDF. All six are fixed at the source, not papered over, and every one of them still works with the phone in aeroplane mode.

- **A 40 MB book no longer costs 40 MB of storage.** Importing a PDF now keeps a _reference_ to the file where it already lives — an Android Storage Access Framework URI with a persistable permission, or a File System Access handle in the browser — together with the cover, page count, bookmarks, highlights, notes and reading position. The catalog entry is a few kilobytes; the PDF is read on demand. Files you move, rename or delete are reported plainly, and **Find the file** points FlipVault at them again with notes and page intact. Books imported through the plain file input, and formats that must be converted (EPUB, MOBI, CBZ, DjVu, TXT), still keep their generated copy so they keep working. The library card now says `linked · 0 KB copied` so you can see it.
- **Android's Back button behaves like Android.** Back closes an open dialog, then the notes drawer, then Reader tools, then the menu window, the search panel, the selection and the reference split — one layer per press — before it returns to the library, and only then does it leave the app.
- **Reader tools can no longer slide off the screen.** On a phone the panel is a bottom sheet pinned to the visual viewport by CSS alone, so no layout-width arithmetic — the thing that made Android's WebView push it off the left edge — can place it outside the screen. Buttons get two columns and their labels wrap instead of being sliced.
- **The paper gets the screen back.** In focus mode the toolbar, caption and thumbnail rail float above the page instead of reserving bands around it: the stage is the full `100dvh`, there is no wooden frame, the stacked paper shadows are gone, and the page is fitted with a 5 px glass margin. On a 480 × 1072 phone the page grows from 422 × 573 to 470 × 638 CSS px (+24% area) at 98% of the screen width. Reader tools no longer reserves the strip's height, and a wide or short page can use the full height.
- **The thumbnail scrubber is still there — just slim.** 52 px tall instead of 96, 32 × 44 px thumbnails, floating, and it fades out of the way after a few seconds of reading and comes back on the next tap.
- **Pages are sharp at native pixel density, and the fold is quick.** The page raster is now rendered at the screen's own `devicePixelRatio` (up to 3.25×) instead of being capped at 2.35× and upscaled by the compositor, with pixel budgets raised to match (8/12/16 MP by device memory). A cache entry is only reused when it was rasterised at the current page height, so a stale, softer bitmap can no longer be stretched after the layout settles. Neighbouring pages and their composited sheets are pre-rastered while you read, composites are cached until their highlights or clips change, and the 3D fold animates from cache: measured 1–2 ms from keypress to a ready sheet, ~8 ms to paint the new page. The fold's spring was rebuilt (k 150 → 1100) so a turn settles in about a fifth of a second instead of a full second, at a capped animation resolution, with a hard stop so a dropped frame can never leave the page mid-fold.

### Everything from 1.6.0

- **Selection works the way every other reader works.** Press and hold a word and that word is selected; keep dragging and the selection grows word by word. Releasing keeps it, tapping elsewhere clears it, and the double-tap/triple-tap word and sentence shortcuts are gone along with every selection mode switch in the options.
- **Reader options live in one place.** Reader tools now hold layout, theme, background, page thumbnails, go to page, bookmark, reference, sound, timer, fullscreen, guide, tour and library. The top bar is three icons — find, reader tools and exit focus — and the three-dot menu is gone because there is nothing left behind it.
- **No arrows beside the page.** Page turns are swipes, the arrow keys, or typing a page number; the floating left/right arrows, the first/last buttons and the footer chevrons are removed.
- **Thumbnails follow you.** The filmstrip scrolls to keep the page you are reading in view instead of staying parked on page one, in both the desktop footer and the phone filmstrip.
- **Reading-room artwork, included.** The two artwork sheets in the repository ship inside the app as eleven built-in backgrounds — nine reading rooms for the library and two wooden desks for the reading room — so they are available offline and need no import. Choose your own image or a PDF page instead if you prefer; anything under 800 × 800 px, too wide or too tall is refused with the reason. **Advanced** keeps one picture fixed or changes it every time the app is opened, and the artwork can be dimmed so text stays readable.
- **Better dark themes.** Warm parchment was pushed so bright it acted like a lightbox at night, so it is now a calm aged paper, and the dark side has **Dark cream** (warm brown page, cream ink), **Mocha** (deeper, dimmer brown), **Slate night** (cool blue-grey) and **AMOLED dark**, each with a matching stage tint. The page keeps its own colour; the surround changes.
- **Reading data is backed up as before, and backed up sooner.** The vault still carries how far you read, bookmarks, highlights, paperclips and notes; a page turn is now written within a fraction of a second, so a reload or a crash lands on the page you were actually on.

### What was new in 1.5.0

- **Highlight from text selection.** Select text and choose **Highlight**. Highlights are saved with the book, redrawn after a reload and included in exported PDFs. The marker, eraser, zoom +/-, zoom percentage, duplicate "Search book" and "Read" tools are gone, along with the "Install on your device" menu entry.
- **Meaning, fully offline.** A new selection action looks words up in a dictionary built into the app: 146,000 English headwords with definitions, synonyms and examples. Nothing is fetched from the network. English only for now.
- **The app's own selection bar wins.** Page text is selected by the reader with the native text-selection menu suppressed, so Android's floating Copy/Translate popup can no longer sit on top of Copy, Highlight, Meaning, Translate, Comment and More.
- **Library first.** The app opens on the bookshelf with covers, progress and a Continue-reading card. The welcome tour appears only on a true first launch and closing it retires it for good.
- **Resume after a brief minimise.** Position and progress are saved every time Android pauses the app, and a WebView reload reopens the same book instead of dropping you back to the shelf.
- **Search marks the exact word.** Search overlays are projected from the real text ranges, so a hit is painted on the word it matched and follow-up actions apply to that hit.
- **Focus mode fits a phone.** Reader tools now include layout, theme and page position, keep every button on screen, and no longer hide the three-dot menu behind a dragged layout.
- **Reference split view is usable:** drag it by the header, resize it from the corner grip, minimise it, or close it with its own X. It no longer floats unclosable until the app restarts.
- **Android "Open with" support.** PDFs shared from a file manager, Downloads or a mail attachment can open directly in FlipVault through a new intent filter and content-URI import path.
- **Regression coverage:** the browser suite now exercises select-to-highlight, dictionary lookup, search-hit alignment, first-run library landing, resume-after-reload, reference panel geometry, mobile focus tools and the existing vault, export and import flows, plus new unit coverage for saved highlight validation.

### Import limits to know before testing

- DRM-protected books, password-protected documents and encrypted comic archives are not supported. CBR multi-volume archives are not supported.
- EPUB and MOBI/AZW are reflowed as text. Original CSS/layout, embedded illustrations, audio/video, interactive content and remote assets are intentionally not carried over. Scripts do not run and external resources are never fetched.
- DjVu and comic pages are raster images; they do not gain OCR or selectable text. Search and selection work on text-based PDFs and reflowed text formats, not image-only scans.
- Reflowed text embeds Latin, Bengali, Devanagari, Tamil and Telugu fonts. Glyphs from other writing systems may be replaced.
- Non-PDF source files are converted for the reader and are not retained as originals. Keep a separate copy of your source files.
- A linked PDF is never copied, so it has to stay where it is. Moving, renaming or deleting it (or wiping the SD card it lives on) makes FlipVault ask you to point at it again; your notes, highlights and page are kept either way. Books added through **Open with** from another app can only be linked when Android grants a persistable permission — otherwise FlipVault stores the copy, which is the one case where the old behaviour remains.
- The dictionary is English-only and covers common dictionary headwords and inflections; proper nouns, technical jargon and inflected forms outside its word list may return no entry.
- Android "Open with" import has not been verified on a physical device in this candidate; if the chooser entry is missing on your phone, open the app and use **+** to import instead.

## What is in this release

| File                                       | What it is                                                                       |
| ------------------------------------------ | -------------------------------------------------------------------------------- |
| `FlipVault-Pro-Android.apk`                | Android app, package `com.flipvault.pro`, complete offline reader and PDF engine |
| `FlipVault-Pro-web.zip`                    | Same app as a static website; unzip onto any HTTPS host                          |
| `FlipVault-Pro-signing-certificate.sha256` | Public SHA-256 certificate fingerprint of the signing key used for this build    |

Requirements: Android 8.0 (API 26) or newer for the APK. The web build needs a current browser with
IndexedDB; hosting it over HTTPS enables install-to-home-screen.

## How to install

1. Download `FlipVault-Pro-Android.apk` on the phone.
2. Tap the file and allow installing from the browser/file manager if Android asks.
3. Open **FlipVault Pro**. The first launch creates a 12-page sample book, _The art of paying
   attention_, so the reader is usable immediately.
4. Use **+** to import a PDF or supported EPUB, MOBI/AZW, CBZ/CBR, DjVu, TXT or HTML file from device storage. Import is offline; converted formats have the limits listed above.

Updating later: install the newer `FlipVault-Pro-Android.apk` over the top of the existing app.
Books, notes and positions are kept, because the package name and signing certificate are unchanged
and the version code increases. No uninstall is needed.

## How to use it

**Reading**

- Drag anywhere across a page with the **hand / Read** tool selected to turn it: drag left for the
  next page, right for the previous one (Manga mode reverses this). A deliberate drag of about 22% of
  the page width, or a short brisk flick, completes the turn.
- Corner and edge peels use the same fold physics. A stationary hold or a vertical drag does
  nothing, and a second finger cancels the gesture so pinch zoom can take over.
- Above 100% zoom a one-finger drag pans the page; return to 100% or use the arrows to turn.
- Toolbar controls cover single/spread/auto layout, RTL reading order, 1–4x zoom, themes and the
  reader background (Pure black, Charcoal, Forest, Warm brown). Pure black is the default; the
  background never recolours your PDF.

**Marking up**

- Pick a marker to draw on the PDF layer; choose from six colours or a custom picker, 8/18/32 px
  presets or a 4–60 px brush, 15–70% opacity, and a straight-line toggle with 350 ms
  hold-to-straighten.
- The precision eraser (10–80 px) removes part of a stroke, the whole-stroke eraser removes all of
  it, and each page keeps 60 undo/redo steps for the session.
- Marker, eraser and paperclip layers are independent, so ink never lands on top of the bookmarks.

**Finding your place**

- Paperclips mark pages with a note; drag them along the page edge or move them between edges.
  Full-book bookmark tabs and a notes drawer list everything.
- Full-text search returns snippets and pulses the destination page.
- The filmstrip shows lazy thumbnails with indicators for annotated pages and bookmarks.

**Focus mode**

- The focus timer hides its own controls while idle, estimates reading time and remaining time from
  elapsed time and pages traversed, and offers a 20-minute reading ritual plus a floating reference
  view that navigates independently.
- The speaker button toggles the page-turn sound; the choice is remembered across books and
  restarts. Page turns play a bundled recording of a paper page turn — no network audio, no
  analytics, no account.

**Keeping your notes**

- Everything lives in the app: IndexedDB holds the original PDFs plus reading state, and the app
  requests persistent storage where the platform allows it.
- The shield button downloads a `.flipvault.json` vault backup. Vaults store annotations and
  positions, **not** book binaries, so keep your original files and re-import them after a
  restore; their source fingerprints reattach saved notes even if filenames changed.
- On Android, enable auto-backup to write `Documents/FlipVault/Auto-backup.flipvault.json` on every
  saved change, and use the native share sheet to export annotated PDFs or a printable study
  summary.
- Clearing site data, deleting app data or uninstalling removes the on-device library. Export a
  vault backup first.

## Known limitations

- A planar folded-paper simulation with cylindrical lighting, not a fully deformable 3D mesh; the
  backface is a reflected copy of the artwork with paper shading.
- Encrypted/password-protected PDFs are rejected. There is no OCR, cloud sync or account recovery.
- Search pulses the destination page instead of aligning word overlays, so image-only scans need
  OCR elsewhere.
- Page render resolution is capped for memory safety on midrange phones; smoothness depends on the
  device and the document.
- Physical-device install and reading behaviour are not covered by automated tests.

## More information

- [README](https://github.com/jojokundesu/pdf-reader/blob/{{BRANCH}}/README.md) — full feature list,
  architecture and development commands.
- [Android signing guide](https://github.com/jojokundesu/pdf-reader/blob/{{BRANCH}}/docs/android-signing.md) —
  how the signing key is kept, backed up and verified, and what to do about legacy preview builds.
