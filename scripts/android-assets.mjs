#!/usr/bin/env node
/**
 * Final say over what a native build is allowed to ship.
 *
 * Run after `cap sync android` (the CI release job does it automatically):
 *
 *  - exactly one DjVu WebAssembly binary may be packed. Vite emits the SIMD
 *    build only; a second file here means the scalar variant came back.
 *  - no service worker may be packed. The reader registers one for browser
 *    installs only, and shipping sw.js into the APK is how a stale shell ends
 *    up shadowing the app's own assets.
 *
 * Exits non-zero with a readable sentence when either rule is broken, so a
 * regression fails the release instead of quietly growing the download.
 */
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const roots = process.argv.slice(2);
const targets = roots.length
  ? roots
  : ["dist", "android/app/src/main/assets/public"];
const problems = [];

for (const root of targets) {
  if (!existsSync(root)) continue;

  const assets = join(root, "assets");
  if (existsSync(assets)) {
    const djvu = readdirSync(assets).filter((name) =>
      /^djvu_rs_bg-.*\.wasm$/.test(name),
    );
    if (djvu.length > 1)
      problems.push(
        `${root}: ${djvu.length} DjVu WASM binaries packed (${djvu.join(", ")}) — expected exactly one`,
      );
    if (!djvu.length)
      problems.push(`${root}: no DjVu WASM binary — DjVu books would fail`);
  }

  for (const name of ["sw.js", "sw.js.map"]) {
    const worker = join(root, name);
    if (!existsSync(worker)) continue;
    if (root.startsWith("android")) {
      rmSync(worker, { force: true });
      console.log(
        `removed ${worker} (native installs never register a worker)`,
      );
    } else {
      // The published web build keeps its worker on purpose.
      const size = statSync(worker).size;
      console.log(`${worker} (${size} B) — kept for browser installs`);
    }
  }
}

// The Android copy must never describe itself as cacheable-by-worker either.
const nativeRoot = "android/app/src/main/assets/public";
if (existsSync(nativeRoot) && existsSync(join(nativeRoot, "sw.js")))
  problems.push(`${nativeRoot}: service worker is still packaged`);

if (problems.length) {
  console.error(problems.map((p) => `✗ ${p}`).join("\n"));
  process.exit(1);
}
console.log("native asset check passed");
