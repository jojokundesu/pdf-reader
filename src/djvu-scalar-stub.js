/**
 * Stand-in for djvu-rs' scalar (non-SIMD) WebAssembly build.
 *
 * The package statically imports both variants and picks one at runtime, which
 * made every FlipVault build ship ~1.1 MB of WebAssembly for a choice that is
 * already made before the reader can open a book: the app needs
 * `structuredClone` (Chrome 98+) to save its own state, and SIMD landed in
 * Chrome 91, so a WebView new enough to run FlipVault can always take the SIMD
 * build. Vite rewrites the scalar import to this module (see vite.config.js) so
 * the second copy is never emitted or packed into the APK.
 *
 * Reaching this module therefore means the WebView is too old for the reader
 * anyway; it fails with a sentence a person can act on instead of a bare
 * WebAssembly link error.
 */
export default function init() {
  throw new Error(
    "This device's WebView is too old to open DjVu files. Update Android System WebView and try again.",
  );
}
export const WasmDocument = undefined;
export const WasmPage = undefined;
export const WasmPixmap = undefined;
export const WasmRenderRequest = undefined;
export const WasmLazyDocument = undefined;
export const WasmLazyIndirectDocument = undefined;
export const initThreadPool = undefined;
