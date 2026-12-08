import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RANGE_CHUNK,
  RangeUnavailable,
  createRangeReader,
  middleWindow,
  turnProgress,
  withTimeout,
} from "../src/range-source.js";
import {
  fingerprint,
  fingerprintFromWindows,
  fingerprintWindows,
} from "../src/storage.js";

// A stand-in for a linked file: `read` seeks and returns exactly what a real
// provider would.
const fakeFile = (size) => {
  const bytes = new Uint8Array(size).map((_, i) => i % 251);
  const calls = [];
  return {
    bytes,
    calls,
    read: async (offset, length) => {
      calls.push({ offset, length });
      return bytes.slice(offset, offset + length);
    },
  };
};

test("a range reader assembles a whole file from chunk-sized windows", async () => {
  const file = fakeFile(2 * RANGE_CHUNK + 17);
  const reader = createRangeReader({
    read: file.read,
    size: file.bytes.length,
  });
  const all = await reader.bytes();
  assert.equal(all.length, file.bytes.length);
  assert.deepEqual(all.slice(0, 4), file.bytes.slice(0, 4));
  assert.deepEqual(
    all.slice(file.bytes.length - 4),
    file.bytes.slice(file.bytes.length - 4),
  );
  assert.equal(file.calls.length, 3, "expected three chunked reads");
  assert.deepEqual(file.calls[0], { offset: 0, length: RANGE_CHUNK });
});

test("reads are clipped to the file and never ask for more than it holds", async () => {
  const file = fakeFile(1000);
  const reader = createRangeReader({ read: file.read, size: 1000 });
  const tail = await reader.read(900, 500);
  assert.equal(tail.length, 100);
  const past = await reader.read(5000, 10);
  assert.equal(past.length, 0);
});

test("a provider that answers short is refused instead of pretended", async () => {
  const reader = createRangeReader({
    read: async () => new Uint8Array(3),
    size: 100,
  });
  await assert.rejects(
    () => reader.read(0, 10),
    (error) =>
      error instanceof RangeUnavailable && error.reason === "short-read",
  );
});

test("an aborted reader stops reading and ignores late replies", async () => {
  const file = fakeFile(500);
  const reader = createRangeReader({ read: file.read, size: 500 });
  reader.abort();
  await assert.rejects(
    () => reader.read(0, 10),
    (error) => error instanceof RangeUnavailable && error.reason === "aborted",
  );
  assert.equal(file.calls.length, 0, "a read went out after abort");
});

test("a reader without a size cannot be built on a stream", () => {
  assert.throws(() =>
    createRangeReader({ read: async () => new Uint8Array(1), size: 0 }),
  );
  assert.throws(() => createRangeReader({ size: 10 }));
});

test("the fingerprint windows are the same three windows the whole-file hash uses", async () => {
  for (const size of [10, 65536, 200_000, 1_000_000]) {
    const file = fakeFile(size);
    const whole = await fingerprint(file.bytes.buffer);
    const reader = createRangeReader({ read: file.read, size });
    const parts = await reader.fingerprintParts(fingerprintWindows(size));
    const fromWindows = await fingerprintFromWindows(size, parts);
    assert.equal(fromWindows, whole, `size ${size}`);
  }
});

test("the middle window is centred on the file", () => {
  assert.deepEqual(middleWindow(200_000), { start: 67_232, length: 65_536 });
  assert.deepEqual(middleWindow(100), { start: 0, length: 100 });
});

test("a fold's progress starts at zero on both edges", () => {
  // Forward: the sheet is peeled off the right edge, so the fold point starts
  // at the width. Backward: it lifts from the left edge and starts at zero.
  assert.equal(turnProgress(600, 600, false), 0);
  assert.equal(turnProgress(600, 0, true), 0);
  // A full drag across the page is half the normalised scale on either side.
  assert.equal(turnProgress(600, 0, false), 0.5);
  assert.equal(turnProgress(600, 600, true), 0.5);
  // The old backward formula reported half a fold before the finger moved.
  assert.ok(turnProgress(600, 0.5, true) < 0.01);
});

test("a stalled call resolves as timed out instead of hanging", async () => {
  const never = new Promise(() => {});
  const result = await withTimeout(never, 30);
  assert.equal(result.ok, false);
  assert.equal(result.timedOut, true);
  const quick = await withTimeout(Promise.resolve(7), 30);
  assert.deepEqual(quick, { ok: true, value: 7 });
  const failed = await withTimeout(Promise.reject(new Error("nope")), 30);
  assert.equal(failed.ok, false);
  assert.equal(failed.error.message, "nope");
});
