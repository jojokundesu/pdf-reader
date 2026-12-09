import { foldGeometry, clampPoint, pathPolygon } from "./geometry.js";

/**
 * How fast a released sheet comes to rest, in radians/s of a critically damped
 * spring. 22 settles in about 190 ms: fast enough to feel like paper, slow
 * enough to read as a fold rather than a cut.
 */
export const SETTLE_OMEGA = 22;

/** The longest a released sheet may animate before it is cut. */
export const SETTLE_MAX_MS = 300;

/**
 * The exact solution of a critically damped spring, in pixels from rest.
 *
 * The old release integrated `k = 2600` with explicit Euler at the frame's own
 * `dt`. At 60 fps `damping * dt = 1.70 > 1`, so the velocity flipped sign every
 * frame and the discrete system had an eigenvalue of -1.074: the sheet
 * oscillated with *growing* amplitude until the 300 ms axe fell. This has no
 * `dt` in it at all, so it is stable at any frame rate, never overshoots when
 * released from rest, and keeps the flick's own velocity exactly.
 */
export function settleOffset(x0, v0, t, omega = SETTLE_OMEGA) {
  if (t <= 0) return x0;
  const decay = Math.exp(-omega * t);
  return (x0 + (v0 + omega * x0) * t) * decay;
}

/** Keep a flick's velocity sane: a pointer cannot throw the sheet off-screen. */
export function clampVelocity(v, w, max = 12) {
  const limit = Math.abs(w) * max;
  if (!Number.isFinite(v)) return 0;
  return Math.max(-limit, Math.min(limit, v));
}

export class PageCurl {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.running = false;
    this.frame = 0;
    this.drawFrame = 0;
    this.reverse = false;
    this.paper = "#fdfbf7";
    this.sheen = 0.65;
    this.backface = 0.2;
  }

  /**
   * Start a fold.
   *
   * `options.pageLeft` is the right page's offset inside the book surface, and
   * `options.pageWidth`/`pageHeight` are that page's CSS size. The canvas is
   * placed from them rather than from a stylesheet rule, because the two fold
   * directions need the two halves of the surface on opposite sides:
   *
   * - forward: the sheet peels to the *left*, so the canvas covers
   *   `[pageLeft - pageW, pageLeft + pageW]`;
   * - backward: the sheet folds to the *right*, so it covers
   *   `[pageLeft, pageLeft + 2 * pageW]`.
   *
   * The old stylesheet pinned it to `right: 0` for both, which drew every
   * backward curl past the canvas edge and cut it off mid-fold.
   */
  begin(current, next, anchorY, reverse = false, options = {}) {
    if (!current) return false;
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.drawFrame);
    this.frame = 0;
    this.drawFrame = 0;
    this.current = current;
    this.next = next || current;
    this.w = current.width;
    this.h = current.height;
    this.canvas.width = this.w * 2;
    this.canvas.height = this.h;
    this.canvas.style.display = "block";
    this.reverse = !!reverse;
    if (options.paper) this.paper = options.paper;
    if (options.sheen != null) this.sheen = options.sheen;
    if (options.backface != null) this.backface = options.backface;
    const pageWidth = options.pageWidth || this.w;
    const pageHeight = options.pageHeight || this.h;
    const pageLeft = options.pageLeft || 0;
    // Locked while the fold runs: a page-size change (rotation, spread toggle)
    // must not stretch the sheet that is already in the air.
    this.canvas.style.width = `${pageWidth * 2}px`;
    this.canvas.style.height = `${pageHeight}px`;
    this.canvas.style.left = `${pageLeft - (this.reverse ? 0 : pageWidth)}px`;
    this.canvas.style.right = "auto";
    if (options.filter !== undefined) this.canvas.style.filter = options.filter;
    // The sheet is anchored at the outer edge it lifts from: the right edge
    // for a forward fold, the left edge for a backward fold.
    this.c = { x: this.reverse ? 0 : this.w, y: anchorY };
    this.p = { x: this.reverse ? 0.5 : this.w - 0.5, y: anchorY };
    this.running = true;
    this.draw();
    return true;
  }

  move(p) {
    if (!this.running) return;
    const next = clampPoint(p, this.w, this.h, this.c.y, this.reverse);
    // The crease is only allowed on the half of the sheet it is peeling: a
    // drag that crosses the spine (or comes back on itself) used to swing the
    // fold through 90° and read as a "calendar fold" for a few frames.
    next.x = this.reverse
      ? Math.max(0.5, next.x)
      : Math.min(this.w - 0.5, next.x);
    next.y = Math.max(0, Math.min(this.h, next.y));
    // A crease is a line from the anchor to the finger. If the finger drifts
    // mostly vertically, that line turns towards horizontal and the fold reads
    // as a wall-calendar page. Near the spine the vertical travel is bounded by
    // the horizontal one, so the crease keeps its slope.
    const spanX = Math.abs(next.x - this.c.x);
    // A fold near the spine moves almost horizontally: the crease may lean, but
    // it may never swing the corner across the page, whatever the page height
    // happens to be.
    const maxDy = Math.max(12, spanX * 0.85);
    const dy = next.y - this.c.y;
    if (Math.abs(dy) > maxDy) next.y = this.c.y + Math.sign(dy) * maxDy;
    this.p = next;
    if (!this.drawFrame)
      this.drawFrame = requestAnimationFrame(() => {
        this.drawFrame = 0;
        if (this.running) this.draw();
      });
  }

  cancel() {
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.drawFrame);
    this.frame = 0;
    this.drawFrame = 0;
    this.running = false;
    this.canvas.style.display = "none";
    this.canvas.style.width = "";
    this.canvas.style.height = "";
    this.canvas.style.filter = "";
    this.current = null;
    this.next = null;
    this.canvas.width = 1;
    this.canvas.height = 1;
  }

  /** Contain-fit, so a landscape next page is letterboxed instead of squashed. */
  page(source) {
    const ctx = this.ctx,
      w = this.w,
      h = this.h;
    const scale = Math.min(w / source.width, h / source.height);
    const dw = source.width * scale,
      dh = source.height * scale;
    ctx.drawImage(source, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }

  draw() {
    const ctx = this.ctx,
      w = this.w,
      h = this.h;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w * 2, h);
    ctx.save();
    // The page sits in the half of the canvas that its own side occupies.
    ctx.translate(this.reverse ? 0 : w, 0);
    const drawPage = (source) => this.page(source);
    const f = foldGeometry(w, h, this.c, this.p);
    ctx.save();
    pathPolygon(ctx, f.unpeeled);
    ctx.clip();
    drawPage(this.current);
    ctx.restore();
    ctx.save();
    pathPolygon(ctx, f.peeled);
    ctx.clip();
    drawPage(this.next);
    let sw = Math.max(1, f.len * 0.25);
    let grad = ctx.createLinearGradient(
      f.mid.x,
      f.mid.y,
      f.mid.x + f.n.x * sw,
      f.mid.y + f.n.y * sw,
    );
    grad.addColorStop(0, "rgba(0,0,0,.45)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
    ctx.save();
    pathPolygon(ctx, f.reflected);
    ctx.shadowColor = "rgba(0,0,0,.33)";
    ctx.shadowBlur = w * 0.025;
    ctx.shadowOffsetX = (this.reverse ? w : -w) * 0.012;
    ctx.fillStyle = this.paper;
    ctx.fill();
    ctx.restore();
    ctx.save();
    pathPolygon(ctx, f.reflected);
    ctx.clip();
    ctx.fillStyle = this.paper;
    ctx.fillRect(-w, -h, w * 3, h * 3);
    ctx.save();
    ctx.transform(...f.matrix);
    // The back of the lifted sheet carries a faint show-through of the print,
    // not a second copy of the page: drawn opaque it read as garbled mirrored
    // text sitting on top of the page that is being turned.
    ctx.globalAlpha = this.backface;
    drawPage(this.current);
    ctx.globalAlpha = 1;
    ctx.restore();
    const width = Math.max(1, f.len * 0.5);
    grad = ctx.createLinearGradient(
      f.mid.x,
      f.mid.y,
      f.mid.x - f.n.x * width,
      f.mid.y - f.n.y * width,
    );
    [
      [0, "rgba(0,0,0,.28)"],
      // The fold's sheen is the paper catching the light. On a dark theme the
      // same value is a searchlight across the page, so it comes from the
      // reader's paper shade.
      [0.12, `rgba(255,255,255,${this.sheen})`],
      [0.55, "rgba(255,255,255,0)"],
      [1, "rgba(0,0,0,.12)"],
    ].forEach(([p, c]) => grad.addColorStop(p, c));
    ctx.fillStyle = grad;
    ctx.fillRect(-w, -h, w * 3, h * 3);
    ctx.restore();
    ctx.restore();
  }

  /**
   * Let the sheet fall.
   *
   * `velocity` is in px/s along the page's x axis, taken from the flick that
   * released it. It is clamped so a single fast swipe cannot throw the paper
   * across the room, and it enters the closed-form solution directly: the
   * sheet leaves the finger at exactly the speed the finger had.
   */
  release(complete, onfinish, { velocity = 0, velocityY = 0 } = {}) {
    cancelAnimationFrame(this.drawFrame);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      this.cancel();
      onfinish(complete);
      return;
    }
    this.drawFrame = 0;
    cancelAnimationFrame(this.frame);
    const dest = {
      x: complete
        ? this.reverse
          ? this.w * 2
          : -this.w
        : this.reverse
          ? 0
          : this.w,
      y: this.c.y,
    };
    const x0 = this.p.x - dest.x,
      y0 = this.p.y - dest.y;
    const vx0 = clampVelocity(velocity, this.w),
      vy0 = clampVelocity(velocityY, this.h);
    const started = performance.now();
    const step = (now) => {
      const t = (now - started) / 1000;
      if (t * 1000 > SETTLE_MAX_MS) {
        // Never let a stalled frame leave the reader mid-fold.
        this.cancel();
        onfinish(complete);
        return;
      }
      this.p.x = dest.x + settleOffset(x0, vx0, t);
      this.p.y = dest.y + settleOffset(y0, vy0, t);
      this.draw();
      const left = Math.hypot(dest.x - this.p.x, dest.y - this.p.y);
      // A completed turn is over once the sheet has cleared the page: letting
      // it coast to SETTLE_MAX_MS kept an invisible canvas painting.
      const cleared =
        complete && (this.reverse ? this.p.x >= dest.x : this.p.x <= dest.x);
      if (cleared || left < 0.6) {
        this.cancel();
        onfinish(complete);
        return;
      }
      this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }
}
