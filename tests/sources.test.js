import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import * as store from "../src/storage.js";

// fake-indexeddb serialises values with structuredClone, which cannot carry the
// methods of a File System Access handle. A real handle is a platform object
// that survives the trip; for these stand-ins we keep the reference itself.
const clone = globalThis.structuredClone;
globalThis.structuredClone = (value) => {
  try {
    return clone(value);
  } catch {
    return value;
  }
};
import * as sources from "../src/sources.js";
import {
  fingerprint,
  fingerprintFromWindows,
  fingerprintWindows,
} from "../src/storage.js";

const hash = "b".repeat(64);

const fakeHandle = (bytes = 12) => ({
  calls: { permission: 0, read: 0 },
  queryPermission: async () => "granted",
  requestPermission: async () => "granted",
  getFile: async () => ({
    arrayBuffer: async () => new ArrayBuffer(bytes),
  }),
});

beforeEach(async () => {
  await store.openDB();
  await store.remove("sources", hash).catch(() => {});
  await store.remove("pdfFiles", hash).catch(() => {});
});

test("a reference only keeps a copy when the platform cannot reopen the file", () => {
  assert.equal(sources.keepsCopy(undefined), true);
  assert.equal(sources.keepsCopy({ kind: "stored" }), true);
  assert.equal(sources.keepsCopy({ kind: "handle" }), false);
  assert.equal(sources.keepsCopy({ kind: "uri", uri: "content://x/1" }), false);
});

test("referenceFrom strips a File System Access handle down to something JSON-safe", () => {
  const reference = sources.referenceFrom({
    kind: "handle",
    name: "Atlas.pdf",
    handle: fakeHandle(),
  });
  assert.deepEqual(reference, { kind: "handle", name: "Atlas.pdf" });
  assert.deepEqual(sources.referenceFrom(null), { kind: "stored" });
  assert.deepEqual(
    sources.referenceFrom({ kind: "uri", uri: "content://a/b", name: "a.pdf" }),
    { kind: "uri", uri: "content://a/b", name: "a.pdf" },
  );
});

test("a linked book reads its bytes from the original file, not from the vault", async () => {
  const handle = fakeHandle(2048);
  await store.put("pdfFiles", {
    pdfHash: hash,
    title: "Atlas",
    cover: "data:image/webp;base64,AAAA",
    source: { kind: "handle", name: "Atlas.pdf" },
  });
  await sources.rememberSource(
    hash,
    { kind: "handle" },
    {
      kind: "handle",
      handle,
      name: "Atlas.pdf",
    },
  );
  const record = await store.get("pdfFiles", hash);
  assert.equal(record.data, undefined, "no second copy is kept");
  assert.equal(sources.storedBytes(record) < 100, true);
  const bytes = await sources.readBookBytes(record);
  assert.equal(bytes.byteLength, 2048);
  assert.equal(await sources.sourceStatus(record), "ok");
});

test("a file that disappeared fails softly so the reader can relink it", async () => {
  await store.put("pdfFiles", {
    pdfHash: hash,
    title: "Atlas",
    source: { kind: "handle", name: "Atlas.pdf" },
  });
  const record = await store.get("pdfFiles", hash);
  await assert.rejects(
    () => sources.readBookBytes(record),
    (error) => error instanceof sources.SourceUnavailable,
  );
  assert.equal(await sources.sourceStatus(record), "missing");
});

test("a lapsed permission is reported instead of looking like a lost file", async () => {
  const handle = {
    queryPermission: async () => "prompt",
    requestPermission: async () => "denied",
    getFile: async () => ({ arrayBuffer: async () => new ArrayBuffer(4) }),
  };
  await store.put("pdfFiles", {
    pdfHash: hash,
    title: "Atlas",
    source: { kind: "handle" },
  });
  await store.put("sources", { pdfHash: hash, handle });
  const record = await store.get("pdfFiles", hash);
  assert.equal(await sources.sourceStatus(record), "prompt");
  await assert.rejects(
    () => sources.readBookBytes(record),
    (error) =>
      error instanceof sources.SourceUnavailable &&
      error.reason === "permission",
  );
});

test("books stored inside the vault still open the old way", async () => {
  const data = new ArrayBuffer(64);
  await store.put("pdfFiles", { pdfHash: hash, title: "Old book", data });
  const record = await store.get("pdfFiles", hash);
  assert.equal(sources.keepsCopy(record.source), true);
  assert.equal((await sources.readBookBytes(record)).byteLength, 64);
  assert.equal(sources.storedBytes(record), 64);
});

test("a linked file can be read a window at a time", async () => {
  const bytes = new Uint8Array(4096).map((_, i) => i % 251);
  const handle = {
    queryPermission: async () => "granted",
    requestPermission: async () => "granted",
    getFile: async () => ({
      size: bytes.length,
      slice: (start, end) => ({
        arrayBuffer: async () => bytes.slice(start, end).buffer,
      }),
      arrayBuffer: async () => bytes.buffer,
    }),
  };
  await store.put("pdfFiles", {
    pdfHash: hash,
    title: "Atlas",
    source: { kind: "handle", name: "Atlas.pdf" },
  });
  await store.put("sources", { pdfHash: hash, handle });
  const record = await store.get("pdfFiles", hash);
  const info = await sources.rangeInfo(record);
  assert.deepEqual(info, { size: 4096 });
  const window = await sources.readRange(record, 100, 50);
  assert.deepEqual(window, bytes.slice(100, 150));
  const reader = await sources.rangeReader(record);
  const windows = await reader.fingerprintParts(fingerprintWindows(4096));
  assert.equal(
    await fingerprintFromWindows(4096, windows),
    await fingerprint(bytes.buffer),
  );
});

test("a book stored inside the vault has no range to read", async () => {
  await store.put("pdfFiles", {
    pdfHash: hash,
    title: "Old book",
    data: new ArrayBuffer(64),
  });
  const record = await store.get("pdfFiles", hash);
  assert.equal(await sources.rangeInfo(record), null);
  await assert.rejects(
    () => sources.rangeReader(record),
    (error) => error.name === "RangeUnavailable",
  );
});

test("the whole-file read still works when a provider cannot seek", async () => {
  const handle = {
    queryPermission: async () => "granted",
    requestPermission: async () => "granted",
    getFile: async () => ({
      size: 32,
      slice: () => ({
        arrayBuffer: async () => {
          throw new Error("no random access here");
        },
      }),
      arrayBuffer: async () => new ArrayBuffer(32),
    }),
  };
  await store.put("pdfFiles", {
    pdfHash: hash,
    title: "Atlas",
    source: { kind: "handle" },
  });
  await store.put("sources", { pdfHash: hash, handle });
  const record = await store.get("pdfFiles", hash);
  assert.equal((await sources.readBookBytes(record)).byteLength, 32);
});
