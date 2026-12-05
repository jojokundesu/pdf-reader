import { Capacitor } from "@capacitor/core";
import * as store from "./storage.js";

/**
 * Book sources.
 *
 * A book no longer has to live inside the vault. When the platform can hand us
 * a durable reference to the original file — an Android Storage Access
 * Framework URI with a persistable grant, or a File System Access handle in a
 * Chromium browser — we keep only that reference (plus a cover, page count and
 * the reader's own notes) and read the bytes on demand.
 *
 * Everything here is local: a reference is a path on the same device, never a
 * URL and never a copy. If the file is moved or deleted the reference simply
 * stops resolving, and the reader is offered a way to point at it again.
 */

export class SourceUnavailable extends Error {
  constructor(reason) {
    super(reason || "That book's file is no longer on this device.");
    this.name = "SourceUnavailable";
    this.reason = reason || "missing";
  }
}

const isNative = () => Capacitor.isNativePlatform();
const hasFilePicker = () =>
  typeof window !== "undefined" &&
  typeof window.showOpenFilePicker === "function";

let pluginPromise;
/**
 * The native plugin, or null on a platform without one.
 *
 * The promise deliberately resolves to a *box* rather than to the plugin
 * object: a Capacitor plugin is a Proxy that throws for any property it does
 * not implement, and `then` is one of them. Returning the plugin from a `.then`
 * callback made the promise try to adopt it as a thenable, which threw
 * `"SourceFiles.then()" is not implemented on web`, left the cached promise
 * resolving to null, and turned every pick into a TypeError — so "Add a book"
 * did nothing at all on Android. Boxing it keeps the proxy out of the promise
 * machinery entirely.
 */
function nativePlugin() {
  if (!isNative()) return null;
  pluginPromise ??= import("@capacitor/core")
    .then(({ registerPlugin }) => ({ plugin: registerPlugin("SourceFiles") }))
    .catch(() => null);
  return pluginPromise;
}

/**
 * Resolve the box, never the plugin itself: an `async` function that returns
 * the proxy re-introduces the very thenable adoption the box exists to avoid.
 */
async function pluginBox() {
  const pending = nativePlugin();
  return pending ? await pending : null;
}

/** True when this platform can reference a file instead of copying it. */
export const canReference = () => isNative() || hasFilePicker();

/** Book formats we can hand straight to the reader without converting. */
const READABLE = ["pdf"];

const extensionOf = (name = "") => name.split(".").pop()?.toLowerCase() || "";
const isReadable = (name) => READABLE.includes(extensionOf(name));

/* ── references ──────────────────────────────────────────────────────────── */

/**
 * Ask the platform for book files. Resolves to
 * `[{ kind: "handle"|"uri", name, size, persisted, handle?, uri? }]`; an empty
 * array means the reader cancelled. `persisted === false` means the platform
 * could not promise the reference survives a restart, so callers must store a
 * copy instead of linking to it.
 */
export async function pickBookFiles({ multiple = false } = {}) {
  const plugin = (await pluginBox())?.plugin;
  if (plugin) {
    const { files } = (await plugin.pick({ multiple })) || {};
    return (files || []).map((file) => ({
      kind: "uri",
      uri: file.uri,
      name: file.name || "Book.pdf",
      size: file.size || 0,
      persisted: file.persisted !== false,
    }));
  }
  if (hasFilePicker()) {
    const handles = await window
      .showOpenFilePicker({
        multiple,
        excludeAcceptAllOption: false,
        types: [
          {
            description: "Books",
            accept: {
              "application/pdf": [".pdf"],
              "application/epub+zip": [".epub"],
              "application/vnd.comicbook+zip": [".cbz"],
              "application/x-mobipocket-ebook": [".mobi", ".azw3"],
              "image/vnd.djvu": [".djvu"],
              "text/plain": [".txt"],
            },
          },
        ],
      })
      .catch((error) => {
        if (error?.name === "AbortError") return [];
        throw error;
      });
    const picked = [];
    for (const handle of handles) {
      const file = await handle.getFile();
      picked.push({
        kind: "handle",
        handle,
        name: file.name,
        size: file.size,
        // File System Access handles survive a reload once permission is
        // granted; Chrome reports whether that is possible at all.
        persisted: true,
      });
    }
    return picked;
  }
  return [];
}

/**
 * Take over a `content://` URI handed to us by another app (share sheet, "open
 * with"). Only when Android grants a persistable permission does this become a
 * reference; otherwise the caller keeps the bytes, because a URI we cannot
 * reopen would be a broken book.
 */
export async function adoptUri(uri, name = "") {
  if (typeof uri !== "string" || !uri.startsWith("content://")) return null;
  const plugin = (await pluginBox())?.plugin;
  if (!plugin) return null;
  try {
    const { persisted } = await plugin.persist({ uri });
    if (!persisted) return null;
    const info = await plugin.stat({ uri }).catch(() => null);
    if (!info?.exists) return null;
    return {
      kind: "uri",
      uri,
      name: info.name || name || "Shared document.pdf",
      size: info.size || 0,
    };
  } catch {
    return null;
  }
}

/** A real `File` for a picked reference, so the importers can see it. */
export async function fileFor(picked) {
  if (picked.kind === "handle") return picked.handle.getFile();
  if (picked.kind === "uri") {
    const response = await fetch(Capacitor.convertFileSrc(picked.uri));
    if (!response.ok) throw new SourceUnavailable("missing");
    const blob = await response.blob();
    return new File([blob], picked.name || "Book.pdf", {
      type: blob.type || "application/pdf",
    });
  }
  throw new SourceUnavailable("unsupported");
}

/**
 * The catalog's own view of a reference. Handles are structured-clonable but
 * not JSON, so they live in their own object store; everything else is small
 * enough to sit on the record.
 */
export function referenceFrom(picked) {
  // A reference we could not make durable would be a broken book after the next
  // restart, so it counts as "no reference" and the caller stores a copy.
  if (!picked || picked.persisted === false) return { kind: "stored" };
  if (picked.kind === "handle")
    return { kind: "handle", name: picked.name || "" };
  if (picked.kind === "uri")
    return { kind: "uri", uri: picked.uri, name: picked.name || "" };
  return { kind: "stored" };
}

export function keepsCopy(reference) {
  return !reference || reference.kind === "stored" || !reference.kind;
}

/** Persist whatever the reference needs beyond the record itself. */
export async function rememberSource(pdfHash, reference, picked) {
  if (reference?.kind === "handle" && picked?.handle)
    await store.put("sources", {
      pdfHash,
      handle: picked.handle,
      name: picked.name,
    });
}

export async function handleFor(pdfHash) {
  try {
    return (await store.get("sources", pdfHash))?.handle || null;
  } catch {
    return null;
  }
}

export async function forgetSource(pdfHash) {
  await store.remove("sources", pdfHash).catch(() => {});
  const reference = (await store.get("pdfFiles", pdfHash).catch(() => null))
    ?.source;
  if (reference?.kind === "uri") {
    const plugin = (await pluginBox())?.plugin;
    if (plugin)
      await plugin.release({ uri: reference.uri }).catch(() => {});
  }
}

/* ── reading ─────────────────────────────────────────────────────────────── */

/**
 * The bytes of a book, however it is stored. Throws `SourceUnavailable` when a
 * referenced file has gone missing or its permission lapsed, so the caller can
 * offer to relink it instead of showing an empty page.
 */
export async function readBookBytes(record) {
  const reference = record?.source;
  if (!record) throw new SourceUnavailable("missing");
  if (keepsCopy(reference)) {
    // Hand out a copy: pdf.js takes ownership of the buffer it is given, and
    // the catalog's own copy must survive for the annotated-PDF export.
    if (record.data) return record.data.slice(0);
    throw new SourceUnavailable("missing");
  }
  if (reference.kind === "handle") {
    const handle = await handleFor(record.pdfHash);
    if (!handle) throw new SourceUnavailable("missing");
    try {
      let state = await handle.queryPermission?.({ mode: "read" });
      if (state !== "granted")
        state = await handle.requestPermission?.({ mode: "read" });
      if (state !== "granted") throw new SourceUnavailable("permission");
      const file = await handle.getFile();
      return await file.arrayBuffer();
    } catch (error) {
      if (error instanceof SourceUnavailable) throw error;
      throw new SourceUnavailable("missing");
    }
  }
  if (reference.kind === "uri") {
    try {
      const response = await fetch(Capacitor.convertFileSrc(reference.uri));
      if (!response.ok) throw new SourceUnavailable("missing");
      return await (await response.blob()).arrayBuffer();
    } catch (error) {
      if (error instanceof SourceUnavailable) throw error;
      throw new SourceUnavailable("missing");
    }
  }
  throw new SourceUnavailable("unsupported");
}

/**
 * Cheap "is this still here?" probe for the library grid. Resolves to
 * "ok" | "prompt" | "missing". Never reads the file itself.
 */
export async function sourceStatus(record) {
  const reference = record?.source;
  if (keepsCopy(reference)) return record?.data ? "ok" : "missing";
  if (reference.kind === "handle") {
    const handle = await handleFor(record.pdfHash);
    if (!handle) return "missing";
    try {
      const state = await handle.queryPermission?.({ mode: "read" });
      if (state === "granted") return "ok";
      return state === "prompt" ? "prompt" : "missing";
    } catch {
      return "missing";
    }
  }
  if (reference.kind === "uri") {
    const plugin = (await pluginBox())?.plugin;
    if (!plugin) return "ok";
    try {
      const { exists } = await plugin.stat({ uri: reference.uri });
      return exists ? "ok" : "missing";
    } catch {
      return "missing";
    }
  }
  return "missing";
}

/**
 * Bytes a book occupies inside the vault: everything except the file itself.
 * Used by the library to show what linking actually saved.
 */
export function storedBytes(record) {
  if (!record) return 0;
  const cover = record.cover ? Math.round((record.cover.length * 3) / 4) : 0;
  const data =
    keepsCopy(record.source) && record.data ? record.data.byteLength : 0;
  return cover + data;
}
