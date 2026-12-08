/**
 * Random-access helpers for books that stay where the reader saved them.
 *
 * A linked PDF on Android is a `content://` URI, not a file in the app. Pulling
 * it through the WebView in one piece costs the whole document in RAM twice
 * over — once as the fetch response, once as the blob — which is exactly what
 * killed a 4 GB phone on a 524-page book. Everything here exists so the reader
 * can ask for the few kilobytes PDF.js actually needs.
 */

/** Bytes per random-access read. One range per megabyte keeps every call small. */
export const RANGE_CHUNK = 1 << 20;

/** A read that the platform refused, was cancelled, or could not seek to. */
export class RangeUnavailable extends Error {
  constructor(reason = "unavailable") {
    super("That book’s file could not be read in place.");
    this.name = "RangeUnavailable";
    this.reason = reason;
  }
}

/**
 * Wrap a `read(offset, length) -> Uint8Array` primitive in the little file API
 * the rest of the app wants: whole ranges, whole files, fingerprint windows.
 *
 * `abort()` is sticky and is checked before every read and between chunks, and
 * a reply that lands after an abort is discarded rather than delivered to a
 * reader that has moved on.
 */
export function createRangeReader({ read, size, chunk = RANGE_CHUNK }) {
  if (typeof read !== "function") throw new RangeUnavailable("no-reader");
  if (!Number.isFinite(size) || size <= 0)
    throw new RangeUnavailable("no-size");
  let aborted = false;
  const state = {
    size,
    get aborted() {
      return aborted;
    },
    abort() {
      aborted = true;
    },
    /** Exactly `length` bytes from `offset`, clipped to the end of the file. */
    async read(offset, length) {
      if (aborted) throw new RangeUnavailable("aborted");
      const start = Math.max(0, Math.min(size, Math.floor(offset) || 0));
      const take = Math.max(0, Math.min(length, size - start));
      if (!take) return new Uint8Array(0);
      const bytes = await read(start, take);
      if (aborted) throw new RangeUnavailable("aborted");
      if (!bytes) throw new RangeUnavailable("empty");
      const out = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      // A provider that answers with fewer bytes than asked for cannot be a
      // range reader: PDF.js would retry the same window forever. Failing here
      // is what makes the fallback to a one-shot read immediate rather than a
      // twelve-second hang behind the veil.
      if (out.length < take) throw new RangeUnavailable("short-read");
      return out;
    },
    /** A whole range, assembled from `chunk`-sized reads. */
    async bytes(start = 0, end = size) {
      const from = Math.max(0, Math.min(size, Math.floor(start) || 0));
      const to = Math.max(from, Math.min(size, Math.floor(end) || 0));
      const out = new Uint8Array(to - from);
      for (let offset = from; offset < to; offset += chunk) {
        if (aborted) throw new RangeUnavailable("aborted");
        const piece = await state.read(offset, Math.min(chunk, to - offset));
        out.set(piece, offset - from);
      }
      return out;
    },
    /** The three windows a book's fingerprint is taken from. */
    async fingerprintParts(windows) {
      const parts = [];
      for (const window of windows)
        parts.push(await state.read(window.start, window.length));
      return parts;
    },
  };
  return state;
}

/** The middle of a file, as `[start, end)`. */
export function middleWindow(size, width = 65536) {
  const start = Math.max(0, Math.floor(size / 2) - Math.floor(width / 2));
  return { start, length: Math.max(0, Math.min(width, size - start)) };
}

/**
 * How far a page-fold drag has travelled, as a fraction of a full fold.
 *
 * The sheet is drawn from the edge it is peeled off: a forward drag draws its
 * fold point in from the right edge, a backward drag lifts from the left edge
 * and its fold point starts at zero. Measuring both with the forward formula
 * made a backward drag read as half-finished the instant it began, so any
 * release — even a nudge — completed the turn.
 */
export function turnProgress(width, foldX, reverse) {
  if (!(width > 0)) return 0;
  const travelled = reverse ? foldX : width - foldX;
  return Math.max(0, Math.min(1, travelled / (2 * width)));
}

/** Resolve `{ ok, value }`, or `{ ok: false }` after `ms`. Never rejects. */
export function withTimeout(promise, ms) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve({ ok: false, timedOut: true });
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ ok: true, value });
      },
      (error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ ok: false, error });
      },
    );
  });
}
