import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";

// Static guards for the things that only fail in a shipped APK. They read the
// sources the build consumes, so they run before (and without) a build.

const read = (path) =>
  readFileSync(new URL("../" + path, import.meta.url), "utf8");
const main = read("src/main.js");
const sources = read("src/sources.js");
const plugin = read(
  "android/app/src/main/java/com/flipvault/pro/SourceFilesPlugin.java",
);
const vite = read("vite.config.js");
const workflow = read(".github/workflows/build.yml");

test("every import trigger goes through the platform picker", () => {
  assert.match(main, /sources\.pickBookFiles\(\{\s*multiple:\s*true\s*\}\)/);
  // The legacy paths that jumped straight to the file input are gone.
  assert.ok(
    !/homeImport"\)\.onclick = \(\) => \$\("#pdfFile"\)\.click\(\)/.test(main),
  );
  assert.ok(
    !/homeEmptyAdd"\)\?\.addEventListener\("click", \(\) => \$\("#pdfFile"\)/.test(
      main,
    ),
  );
  // Both the top bar and the home hero share one entry point.
  assert.match(main, /on\("import", startBookImport\)/);
  assert.match(main, /\$\("#homeImport"\)\.onclick = startBookImport/);
  // Every picked file is imported, not just the first.
  assert.match(main, /for \(let i = 0; i < picks\.length; i \+= 1\)/);
});

test("a reference the platform cannot persist is never stored as one", () => {
  assert.match(plugin, /private boolean persist\(Uri uri\)/);
  assert.match(plugin, /getPersistedUriPermissions\(\)/);
  assert.match(plugin, /return false;/);
  assert.match(plugin, /file\.put\("persisted", persisted\)/);
  assert.match(sources, /picked\.persisted === false/);
});

test("the annotated export reads the book's source, not a stored copy", () => {
  assert.match(main, /bytes = await sources\.readBookBytes\(book\)/);
  assert.ok(!/book\.data\.slice\(0\)/.test(main));
});

test("page turns never raise the loading veil", () => {
  const render = main.slice(
    main.indexOf("async function render()"),
    main.indexOf("async function paintPages"),
  );
  assert.ok(!/#loading/.test(render), "render() still touches the veil");
  assert.match(
    main,
    /hideVeil\(\);\n  \/\/ Text extraction is deliberately not awaited/,
  );
  assert.match(main, /function fitSize\(n = page, aspectOverride = 0\)/);
});

test("only a tap wakes the HUD", () => {
  assert.ok(
    !/document\.addEventListener\("pointermove", wakeHUD/.test(main),
    "pointermove still wakes the HUD",
  );
  assert.match(main, /HUD_TAP_SLOP/);
});

test("a native install never registers a worker and cleans up old ones", () => {
  assert.match(
    main,
    /if \(store\.isNative\(\)\) await clearNativeWebCaches\(\)/,
  );
  assert.match(main, /async function clearNativeWebCaches\(\)/);
  assert.match(main, /unregister\(\)/);
  assert.match(workflow, /node scripts\/android-assets\.mjs/);
});

test("only one DjVu WebAssembly build is emitted", () => {
  assert.match(vite, /single-djvu-wasm/);
  assert.match(vite, /src\/djvu-scalar-stub\.js/);
  const assets = new URL("../dist/assets/", import.meta.url);
  if (!existsSync(assets)) return; // CI tests run before the first build
  const wasm = readdirSync(assets).filter((n) =>
    /^djvu_rs_bg-.*\.wasm$/.test(n),
  );
  assert.equal(wasm.length, 1, `packed ${wasm.join(", ")}`);
});

test("a linked book is read in windows, never in one piece", () => {
  // The plugin offers random access…
  assert.match(plugin, /public void readRange\(PluginCall call\)/);
  assert.match(plugin, /channel\.read\(buffer, start \+ read\)/);
  assert.match(plugin, /RANGE_UNSUPPORTED/);
  // …and the reader asks PDF.js for exactly the windows the page needs.
  assert.match(main, /PDFDataRangeTransport/);
  assert.match(main, /disableAutoFetch: true/);
  assert.match(main, /disableStream: true/);
  assert.match(sources, /export async function readRange\("?|, offset, length/);
  // The export and conversion path reads chunks too.
  assert.match(sources, /async function readLinkedBytes\(record\)/);
});

test("a dead worker can never block opening a book", () => {
  assert.match(main, /const DESTROY_TIMEOUT = 700/);
  assert.match(main, /async function retireDocument\(\)/);
  assert.match(main, /killWorker\(\)/);
  assert.ok(
    !/if \(pdf\) await pdf\.destroy\(\);/.test(main),
    "openBook still awaits destroy() without a deadline",
  );
  // Every PDF.js call has a deadline.
  assert.match(main, /const PAGE_TIMEOUT = 4_000/);
  assert.match(main, /const RENDER_TIMEOUT = 8_000/);
  assert.match(main, /new PdfStalled/);
});

test("the loading veil covers the shelf, not just the reading stage", () => {
  const markup = main.slice(0, main.indexOf("function refreshIcons"));
  const stageStart = markup.indexOf('<section id="stage"');
  const stageEnd = markup.indexOf("</section>", stageStart);
  const veil = markup.indexOf('<div id="loading"');
  const style = read("src/style.css");
  assert.ok(veil > stageEnd, "the veil is still inside #stage");
  assert.match(style, /\.loading \{\n  position: fixed;/);
});

test("a broken picker falls back, a cancelled one does not", () => {
  assert.match(sources, /if \(isNative\(\)\) throw new Error\(/);
  const fallback = main.slice(
    main.indexOf("async function importFromPlatform"),
    main.indexOf("function startBookImport"),
  );
  assert.match(
    fallback,
    /catch \(error\) \{[\s\S]*\$\("#pdfFile"\)\.click\(\);/,
  );
  assert.ok(
    !/performance\.now\(\) - startedAt < 400/.test(fallback),
    "the 400 ms timer fallback is still there",
  );
});

test("the Android picker offers every format the reader converts", () => {
  for (const mime of [
    "text/html",
    "application/x-cbz",
    "application/vnd.comicbook-rar",
    "application/x-cbr",
    "application/vnd.amazon.ebook",
    "image/x-djvu",
  ])
    assert.ok(plugin.includes(`"${mime}"`), `${mime} is not offered`);
  assert.match(
    plugin,
    /try \(android\.content\.res\.AssetFileDescriptor descriptor =/,
  );
});

test("the splash hands over to the app theme", () => {
  const styles = read("android/app/src/main/res/values/styles.xml");
  assert.match(styles, /postSplashScreenTheme">@style\/AppTheme\.NoActionBar</);
});

// ── 1.8.3 ───────────────────────────────────────────────────────────────────

const curl = read("src/curl.js");
const css = read("src/style.css");
const importers = read("src/importers.js");

test("the page fold is solved, not integrated", () => {
  // Explicit Euler with the old constants diverged; the closed form cannot.
  assert.match(curl, /export function settleOffset/);
  assert.match(curl, /Math\.exp\(-omega \* t\)/);
  assert.ok(
    !/vx \+= \(stiffness/.test(curl) && !/stiffness/.test(curl),
    "the discrete spring integrator must be gone",
  );
  assert.match(curl, /clampVelocity/);
});

test("the fold canvas is placed for the direction it folds", () => {
  assert.match(css, /#curlCanvas \{[^}]*left: 0;/s);
  assert.ok(
    !/:root\[data-theme="[a-z]+"\] #curlCanvas/.test(css),
    "the per-theme CSS filters on the fold are replaced by a canvas filter",
  );
  assert.ok(!/#curlCanvas \{[^}]*right: 0;/s.test(css));
  assert.match(main, /function startCurl\(/);
  assert.match(main, /pageLeft: pageEl\?\.offsetLeft \|\| 0/);
  assert.match(css, /\.book-viewport:not\(\.zoomed\) \{\s*overflow: hidden;/);
});

test("the fold is painted in the reader's own paper", () => {
  assert.match(main, /function themeFilter\(\)/);
  assert.match(main, /function themePaper\(\)/);
  assert.match(main, /const filter = forCurl && canvasFilterSupport/);
  assert.match(main, /ctx\.filter = "none";/);
  // The composite's stamp has to notice a theme change.
  assert.match(main, /@\$\{theme\}:/);
});

test("one worker per document, and only its own is terminated", () => {
  assert.match(main, /function retireWorker\(worker\)/);
  assert.match(main, /dyingWorker = pdfWorker/);
  assert.ok(
    !/if \(!settled\.ok\) \{\s*killWorker\(\);/s.test(main),
    "a bounded teardown must not kill whichever worker is current",
  );
  assert.match(main, /pdfWorker = loaded\.worker \|\| null;/);
  assert.match(main, /dyingReader\?\.abort\?\.\(\)/);
});

test("a cancelled render is not a stalled worker", () => {
  assert.match(main, /function isCancellation\(error\)/);
  assert.match(main, /RenderingCancelledException/);
  assert.match(main, /if \(isCancellation\(rendered\.error\)\) return null;/);
  assert.ok(
    !/if \(!rendered\.ok\) \{[\s\S]{0,400}?throw new PdfStalled/.test(
      /const rendered = await withTimeout\(renderTask\.promise, RENDER_TIMEOUT\);([\s\S]*?)\n  \}/.exec(
        main,
      )?.[1] || "",
    ),
  );
});

test("a failed open can never leave the veil up", () => {
  // showHome owns the veil once it has bumped the token, and a stale open
  // never touches it.
  assert.match(main, /if \(token === openToken\) hideVeil\(\);\s*\}\s*(?=\n)/);
  assert.ok(
    !/if \(token !== openToken\) \{\s*\/\/ A stale open[\s\S]{0,300}?hideVeil\(\);/s.test(
      main,
    ),
  );
  const openBook =
    /async function openBook\(b[\s\S]*?\n\}/.exec(main)?.[0] || "";
  assert.ok(openBook.length > 0);
  assert.equal(
    (openBook.match(/hideVeil\(\)/g) || []).length,
    2,
    "openBook hides the veil on its own failure path and in its finally only",
  );
});

test("eviction releases pages the cache drops", () => {
  assert.match(main, /releaseEntry\(v\);\s*cache\.delete\(n\);/);
  assert.match(main, /const n = parseInt\(String\(key\), 10\);/);
  assert.match(
    main,
    /releaseCanvas\(item\.canvas\);\s*composites\.delete\(key\);/,
  );
});

test("text and thumbnails cannot hang on a dead worker", () => {
  assert.match(
    main,
    /await withTimeout\(\s*entry\.pdfPage\.getTextContent\(\{ includeMarkedContent: true \}\),\s*PAGE_TIMEOUT,/,
  );
  assert.match(main, /thumbRetries/);
});

test("the Android plugin tells a missing file from an unseekable one", () => {
  assert.match(plugin, /"SOURCE_MISSING"/);
  assert.match(plugin, /"SOURCE_PERMISSION"/);
  assert.match(plugin, /catch \(java\.io\.FileNotFoundException/);
  assert.match(sources, /function rangeError\(error\)/);
  assert.match(sources, /code === "SOURCE_MISSING"/);
  assert.match(
    sources,
    /if \(error instanceof SourceUnavailable\) throw error;/,
  );
});

test("phone insets survive the media queries", () => {
  assert.match(
    css,
    /@media \(max-width: 850px\)[\s\S]{0,400}?\.topbar \{[\s\S]{0,160}?height: calc\(65px \+ env\(safe-area-inset-top\)\);/,
  );
  assert.match(css, /height: calc\(61px \+ env\(safe-area-inset-top\)\);/);
  assert.ok(
    !/\.home \{\s*display: none;[\s\S]{0,200}?padding: calc\(14px \+ env\(safe-area-inset-top\)\)/s.test(
      css,
    ),
    ".home sits below a top bar that already carries the inset",
  );
});

test("the HTML importer survives a captioned image", () => {
  assert.match(importers, /addText\(child\.getAttribute\("alt"\), "caption"\)/);
  assert.match(importers, /const addText = \(value, kind = "body"\)/);
  assert.match(importers, /let clean = raw;/);
});

test("the App plugin is boxed, never awaited as a bare proxy", () => {
  // Capacitor hands back a Proxy whose `then` is a native bridge call. Awaiting
  // anything that returns it hangs init() for ever on Android: the promise
  // machinery probes `then`, the probe never settles, and the shelf, the
  // settings and the backgrounds are never reached.
  assert.match(main, /return \{ app: App \};/);
  assert.doesNotMatch(
    main,
    /resumeFromBackground\(\);\s*\}\)\.catch\(\(\) => \{\}\);\s*return App;/,
  );
  assert.match(
    main,
    /\(await listenForSharedDocuments\(\)\.catch\(\(\) => null\)\)\?\.app/,
  );
  // The native startup calls are bounded, so a slow bridge cannot stall a boot.
  assert.match(main, /withTimeout\(installBackHandler\(\), 2000\)/);
  assert.match(main, /withTimeout\(sharedApp\.getLaunchUrl\(\), 2000\)/);
});

test("the first paint is the shelf, not a blank reader", () => {
  assert.match(read("index.html"), /<body class="at-home">/);
});

test("CI runs the stability suite and caches Gradle", () => {
  assert.match(workflow, /npm run test:stability/);
  assert.match(workflow, /gradle\/actions\/setup-gradle@v4/);
});
