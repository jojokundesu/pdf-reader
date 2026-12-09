import assert from "node:assert/strict";
import test from "node:test";
import {
  PageCurl,
  SETTLE_MAX_MS,
  SETTLE_OMEGA,
  clampVelocity,
  settleOffset,
} from "../src/curl.js";

// Node has no frame loop and no media queries; the sheet needs both. Installing
// them once keeps every test in this file independent of the test before it.
if (typeof globalThis.requestAnimationFrame !== "function")
  globalThis.requestAnimationFrame = () => 0;
if (typeof globalThis.cancelAnimationFrame !== "function")
  globalThis.cancelAnimationFrame = () => {};
if (typeof globalThis.matchMedia !== "function")
  globalThis.matchMedia = () => ({ matches: false });

/** A canvas that records what was drawn, without needing a browser. */
function fakeCanvas() {
  const calls = [];
  const ctx = new Proxy(
    {},
    {
      get(_target, key) {
        if (key === "canvas") return canvas;
        if (key === "createLinearGradient")
          return () => ({ addColorStop: () => {} });
        if (key === "measureText") return () => ({ width: 0 });
        if (typeof key === "string")
          return (...args) => calls.push({ key, args });
        return undefined;
      },
      set() {
        return true;
      },
    },
  );
  const canvas = {
    width: 1,
    height: 1,
    style: {},
    getContext: () => ctx,
    calls,
  };
  return canvas;
}

// ─── A1: the release is closed-form, so frame rate cannot destabilise it ────

test("release settles monotonically at 60, 30 and 20 fps", () => {
  for (const hz of [60, 30, 20, 12]) {
    let previous = Infinity;
    for (let t = 0; t <= 0.32; t += 1 / hz) {
      const offset = settleOffset(240, 0, t);
      assert.ok(
        offset <= previous + 1e-9,
        `${hz} fps: offset grew at t=${t.toFixed(3)} (${offset} > ${previous})`,
      );
      assert.ok(offset >= 0, `${hz} fps: released sheet overshot past rest`);
      previous = offset;
    }
    // 300 ms is the cap the reader cuts the animation at; by then the sheet is
    // within a few pixels of rest from a full page width, and release() snaps
    // it home and clears the canvas.
    assert.ok(
      settleOffset(240, 0, 0.3) < 5,
      `${hz} fps: the sheet is still ${settleOffset(240, 0, 0.3).toFixed(1)}px away after 300 ms`,
    );
  }
});

test("the old explicit-Euler spring was unstable, this one cannot be", () => {
  // The discrete system the reader used to run: v += (-k x - c v) dt; x += v dt.
  const stiffness = 2600,
    damping = 2 * Math.sqrt(stiffness);
  const euler = (dt, steps) => {
    let x = 240,
      v = 0;
    for (let i = 0; i < steps; i++) {
      v += (-stiffness * x - damping * v) * dt;
      x += v * dt;
    }
    return x;
  };
  // Explicit Euler with these constants throws the sheet further than it
  // started within a dozen 60 fps frames: |eigenvalue| is 1.074.
  // It starts at 240 px from rest and is nearly 900 px away 40 frames later.
  assert.ok(
    Math.abs(euler(1 / 60, 40)) > 480,
    "the old spring should be shown to diverge, or this test proves nothing",
  );
  // At 30 fps one frame was enough to throw it off the page entirely.
  assert.ok(Math.abs(euler(1 / 30, 4)) > 1000);
  for (const dt of [1 / 60, 1 / 30]) {
    const steps = Math.round(0.3 / dt);
    let largest = 0;
    for (let i = 0; i <= steps; i++)
      largest = Math.max(largest, Math.abs(settleOffset(240, 0, i * dt)));
    assert.ok(largest <= 240 + 1e-9, `settled sheet grew to ${largest}px`);
  }
});

test("a flick's velocity is carried into the solution and clamped", () => {
  assert.equal(Math.round(settleOffset(100, 0, 0)), 100);
  // Initial slope must equal v0.
  const v0 = -400,
    dt = 1e-6;
  const slope = (settleOffset(100, v0, dt) - 100) / dt;
  assert.ok(
    Math.abs(slope - v0) < 1,
    `initial slope was ${slope.toFixed(2)}, wanted ${v0}`,
  );
  // A wild throw cannot leave the page.
  assert.equal(clampVelocity(1e9, 300), 3600);
  assert.equal(clampVelocity(-1e9, 300), -3600);
  assert.equal(clampVelocity(Number.NaN, 300), 0);
});

test("release() runs to completion and clears itself", () => {
  const canvas = fakeCanvas();
  const curl = new PageCurl(canvas);
  const sheet = { width: 400, height: 600 };
  // The animation clock and the frame queue are process globals: leaving them
  // patched broke every test that ran after this one.
  const realMatchMedia = globalThis.matchMedia,
    realRaf = globalThis.requestAnimationFrame,
    realCancel = globalThis.cancelAnimationFrame;
  const frames = [];
  try {
    globalThis.matchMedia = () => ({ matches: false });
    globalThis.requestAnimationFrame = (fn) => {
      frames.push(fn);
      return frames.length;
    };
    globalThis.cancelAnimationFrame = () => {};

    assert.equal(
      curl.begin(sheet, sheet, 500, false, { pageWidth: 340 }),
      true,
    );
    assert.equal(canvas.style.width, "680px");
    let finished = null;
    curl.release(true, (complete) => (finished = complete), { velocity: -600 });
    // Drive the animation by hand. Each step schedules the next one, so the
    // queue is drained from the front with a clock that actually moves: a fixed
    // `now` means the sheet never arrives and the loop never ends.
    const started = performance.now();
    for (let i = 0; i < 40 && curl.running; i++) {
      const frame = frames.shift();
      if (!frame) break;
      frame(started + 16 * (i + 1));
    }
    assert.equal(
      finished,
      true,
      "the release should call back with the result",
    );
    assert.equal(curl.running, false);
    assert.ok(SETTLE_OMEGA > 10 && SETTLE_MAX_MS >= 250);
  } finally {
    if (realMatchMedia === undefined) delete globalThis.matchMedia;
    else globalThis.matchMedia = realMatchMedia;
    globalThis.requestAnimationFrame = realRaf;
    globalThis.cancelAnimationFrame = realCancel;
  }
});

// ─── A2: the fold canvas is placed per direction ────────────────────────────

test("backward folds put the canvas to the right of the page", () => {
  const canvas = fakeCanvas();
  const curl = new PageCurl(canvas);
  const sheet = { width: 400, height: 600 };
  const geometry = { pageLeft: 40, pageWidth: 300, pageHeight: 450 };

  curl.begin(sheet, sheet, 300, false, geometry);
  assert.equal(canvas.style.left, "-260px", "forward fold covers [-w .. +w]");
  assert.equal(canvas.style.width, "600px");

  curl.cancel();
  curl.begin(sheet, sheet, 300, true, geometry);
  assert.equal(canvas.style.left, "40px", "backward fold covers [0 .. +2w]");
  assert.equal(canvas.style.width, "600px");
  assert.equal(canvas.style.right, "auto");
  curl.cancel();
  assert.equal(curl.running, false);
  assert.equal(canvas.width, 1);
});

test("a begin without a sheet is refused rather than thrown", () => {
  const curl = new PageCurl(fakeCanvas());
  assert.equal(curl.begin(null, null, 0), false);
  assert.equal(curl.running, false);
});

// ─── A4: the crease stays on the half it is peeling ─────────────────────────

test("the fold point never crosses the spine", () => {
  const curl = new PageCurl(fakeCanvas());
  const sheet = { width: 400, height: 600 };
  globalThis.requestAnimationFrame = () => 1;
  curl.begin(sheet, sheet, 300, false, { pageWidth: 300 });
  curl.move({ x: 900, y: 300 });
  assert.ok(curl.p.x <= 400 - 0.5, `forward crease escaped to ${curl.p.x}`);
  curl.cancel();
  curl.begin(sheet, sheet, 300, true, { pageWidth: 300 });
  curl.move({ x: -500, y: 300 });
  assert.ok(curl.p.x >= 0.5, `backward crease escaped to ${curl.p.x}`);
  curl.cancel();
});

// ─── A3: the sheet is painted in the reader's paper ─────────────────────────

test("the fold's back face uses the paper it is given", () => {
  const canvas = fakeCanvas();
  const curl = new PageCurl(canvas);
  const sheet = { width: 200, height: 300 };
  curl.begin(sheet, sheet, 150, false, { paper: "#0d1210" });
  curl.draw();
  const fills = canvas.calls.filter((c) => c.key === "fill");
  assert.ok(fills.length >= 1);
  const style = curl.paper;
  assert.equal(style, "#0d1210");
  curl.cancel();
});

// ─── 1.9: a grab near the spine cannot swing the ceiling ────────────────────

test("a horizontal grab on a tall page keeps the crease level", () => {
  const curl = new PageCurl(fakeCanvas());
  // A webtoon panel: 800 × 2400. The old bound was 12 % of the page height
  // (288 px), so pulling one pixel sideways let the fold point run to the top
  // of the sheet and the page appeared to fold in half diagonally.
  const sheet = { width: 800, height: 2400 };
  globalThis.requestAnimationFrame = () => 1;
  curl.begin(sheet, sheet, 0, false, { pageWidth: 800 });
  curl.move({ x: 800 - 1, y: 0 });
  assert.ok(
    Math.abs(curl.p.y - curl.c.y) <= 16,
    `the crease moved ${Math.round(curl.p.y - curl.c.y)} px vertically`,
  );
  curl.cancel();
});
