import { Capacitor } from "@capacitor/core";
const request = (r) =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
let db;
// Bumped to 2 when book files stopped being copied into the vault: `sources`
// holds the lightweight references (a File System Access handle, or nothing at
// all for a plain content:// URI kept on the record) so the catalog itself
// stays small enough to read in one go.
const DB_VERSION = 2;
export async function openDB() {
  db = await new Promise((resolve, reject) => {
    const r = indexedDB.open("FlipVaultDB", DB_VERSION);
    r.onupgradeneeded = () => {
      const database = r.result;
      if (!database.objectStoreNames.contains("pdfFiles"))
        database.createObjectStore("pdfFiles", { keyPath: "pdfHash" });
      if (!database.objectStoreNames.contains("readingState"))
        database.createObjectStore("readingState", { keyPath: "pdfHash" });
      if (!database.objectStoreNames.contains("settings"))
        database.createObjectStore("settings");
      if (!database.objectStoreNames.contains("sources"))
        database.createObjectStore("sources", { keyPath: "pdfHash" });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return db;
}
export const get = (store, key) =>
  request(db.transaction(store).objectStore(store).get(key));
export const all = (store) =>
  request(db.transaction(store).objectStore(store).getAll());
export function put(store, value, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    key === undefined
      ? tx.objectStore(store).put(value)
      : tx.objectStore(store).put(value, key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
export function remove(store, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).delete(key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}
/**
 * The three 64 KB windows a book's identity is taken from, in file order. A
 * linked 100 MB PDF never has to be pulled through WebView memory to know which
 * book it is: these three ranges are all the fingerprint reads.
 */
export function fingerprintWindows(size) {
  const half = Math.floor(size / 2);
  return [
    { start: 0, length: Math.min(65536, size) },
    {
      start: Math.max(0, half - 32768),
      length: Math.max(0, Math.min(65536, size - Math.max(0, half - 32768))),
    },
    { start: Math.max(0, size - 65536), length: Math.min(65536, size) },
  ].map((window) => ({
    ...window,
    // The middle window is written as [half - 32 KB, half + 32 KB); clipping it
    // to the file keeps short documents honest.
    length: Math.max(0, Math.min(window.length, 65536, size - window.start)),
  }));
}
/**
 * Hash a book from the three windows rather than from its bytes: identical to
 * hashing the whole file for the fingerprint's purposes, and the only way a
 * range-only source can be identified at all.
 */
export async function fingerprintFromWindows(size, windows) {
  const sizeBytes = new TextEncoder().encode(String(size));
  const parts = [sizeBytes, ...windows];
  const joined = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    joined.set(p, offset);
    offset += p.length;
  }
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", joined))]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
}
export async function fingerprint(buffer) {
  const b = new Uint8Array(buffer);
  return fingerprintFromWindows(b.length, [
    b.slice(0, 65536),
    b.slice(
      Math.max(0, Math.floor(b.length / 2) - 32768),
      Math.floor(b.length / 2) + 32768,
    ),
    b.slice(Math.max(0, b.length - 65536)),
  ]);
}
export async function download(data, name, type = "application/json") {
  if (Capacitor.isNativePlatform()) {
    const { Filesystem, Directory } = await import("@capacitor/filesystem");
    const { Share } = await import("@capacitor/share");
    const blob = new Blob([data], { type });
    const base64 = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result.split(",")[1]);
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
    const file = await Filesystem.writeFile({
      path: "exports/" + name.replace(/[\\/:*?"<>|]/g, "_"),
      data: base64,
      directory: Directory.Cache,
      recursive: true,
    });
    await Share.share({
      title: name,
      url: file.uri,
      dialogTitle: "Save or share your FlipVault export",
    });
    return;
  }
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
export const isNative = () => Capacitor.isNativePlatform();
export async function syncNativeVault(data) {
  const { Filesystem, Directory, Encoding } =
    await import("@capacitor/filesystem");
  await Filesystem.writeFile({
    path: "FlipVault/Auto-backup.flipvault.json",
    data: JSON.stringify(data),
    directory: Directory.Documents,
    encoding: Encoding.UTF8,
    recursive: true,
  });
}
export async function vaultData() {
  return {
    format: "FlipVault",
    version: 1,
    exportedAt: new Date().toISOString(),
    states: await all("readingState"),
  };
}
export async function restoreVault(data) {
  if (
    data?.format !== "FlipVault" ||
    data.version !== 1 ||
    !Array.isArray(data.states)
  )
    throw Error("This is not a supported FlipVault backup.");
  for (const s of data.states) validateState(s);
  for (const s of data.states) await put("readingState", s);
}

export function validateState(s) {
  const finite = (n) => typeof n === "number" && Number.isFinite(n),
    validColor = (c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c),
    bad = () => {
      throw Error("Invalid reading state in backup. No changes were restored.");
    };
  if (
    !s ||
    !/^[0-9a-f]{64}$/.test(s.pdfHash) ||
    !Number.isInteger(s.lastPage) ||
    s.lastPage < 1 ||
    !Array.isArray(s.paperclips)
  )
    bad();
  const annotations = s.pageAnnotations ?? {};
  if (typeof annotations !== "object" || Array.isArray(annotations)) bad();
  const highlights = s.textHighlights ?? {};
  if (typeof highlights !== "object" || Array.isArray(highlights)) bad();
  if (
    s.zoomLevel !== undefined &&
    (!finite(s.zoomLevel) || s.zoomLevel < 1 || s.zoomLevel > 4)
  )
    bad();
  if (
    s.readingMode !== undefined &&
    !["auto", "single", "spread", "scroll"].includes(s.readingMode)
  )
    bad();
  if (
    s.theme !== undefined &&
    !["original", "sepia", "cream", "mocha", "slate", "dark", "ink"].includes(
      s.theme,
    )
  )
    bad();
  if (
    s.paperclips.length > 10000 ||
    Object.keys(annotations).length > 10000 ||
    Object.keys(highlights).length > 10000
  )
    bad();
  for (const c of s.paperclips) {
    if (
      !c ||
      typeof c.id !== "string" ||
      !/^[a-z0-9-]{1,80}$/i.test(c.id) ||
      !Number.isInteger(c.page) ||
      c.page < 1 ||
      !["top", "right", "bottom"].includes(c.edge) ||
      !finite(c.position) ||
      c.position < 0 ||
      c.position > 1 ||
      !validColor(c.color) ||
      typeof c.note !== "string" ||
      c.note.length > 10000 ||
      (c.quote !== undefined &&
        (typeof c.quote !== "string" || c.quote.length > 5000))
    )
      bad();
  }
  for (const [page, items] of Object.entries(highlights)) {
    if (
      !/^[1-9][0-9]*$/.test(page) ||
      !Array.isArray(items) ||
      items.length > 5000
    )
      bad();
    for (const item of items) {
      if (
        !item ||
        typeof item.id !== "string" ||
        item.id.length > 80 ||
        !validColor(item.color) ||
        typeof item.text !== "string" ||
        item.text.length > 5000 ||
        !Array.isArray(item.rects) ||
        item.rects.length > 4000 ||
        item.rects.some(
          (r) =>
            !r ||
            !finite(r.x) ||
            !finite(r.y) ||
            !finite(r.w) ||
            !finite(r.h) ||
            r.x < -1 ||
            r.y < -1 ||
            r.w <= 0 ||
            r.h <= 0 ||
            r.x > 1 ||
            r.y > 1 ||
            r.x + r.w > 2 ||
            r.y + r.h > 2,
        )
      )
        bad();
    }
  }
  for (const [page, strokes] of Object.entries(annotations)) {
    if (
      !/^[1-9][0-9]*$/.test(page) ||
      !Array.isArray(strokes) ||
      strokes.length > 10000
    )
      bad();
    for (const x of strokes) {
      if (
        !x ||
        !["marker", "pixel"].includes(x.tool) ||
        !validColor(x.color) ||
        !finite(x.width) ||
        x.width <= 0 ||
        x.width > 100 ||
        !finite(x.opacity) ||
        x.opacity < 0 ||
        x.opacity > 1 ||
        !Array.isArray(x.points) ||
        x.points.length > 100000 ||
        x.points.some(
          (p) =>
            !p ||
            !finite(p.x) ||
            !finite(p.y) ||
            Math.abs(p.x) > 100000 ||
            Math.abs(p.y) > 100000,
        )
      )
        bad();
    }
  }
  return true;
}
