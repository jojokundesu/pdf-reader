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
