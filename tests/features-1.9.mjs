import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { launch } from "./browser.mjs";
import { PDFDocument, PDFName, PDFNumber, PDFString, rgb } from "pdf-lib";
mkdirSync("test-results", { recursive: true });

/* ── fixtures ───────────────────────────────────────────────────────────────*/

// A single very tall page, five times over: the shape of a webtoon chapter.
async function webtoonBook() {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 5; i += 1) {
    const page = doc.addPage([800, 2400]);
    page.drawRectangle({
      x: 0,
      y: 0,
      width: 800,
      height: 2400,
      color: rgb(0.97, 0.96, 0.94),
    });
    page.drawText(`panel ${i + 1}`, { x: 60, y: 2280, size: 42 });
  }
  return Buffer.from(await doc.save());
}

// Ordinary pages of three different shapes: no page is a column, so the strip
// layout must not be chosen for it.
async function mixedBook() {
  const doc = await PDFDocument.create();
  const shapes = [
    [595, 842],
    [400, 900],
    [300, 600],
  ];
  Array.from({ length: 10 }, (_, i) => shapes[i % 3]).forEach(([w, h], i) => {
    const page = doc.addPage([w, h]);
    page.drawText(`page ${i + 1}`, { x: 40, y: h - 60, size: 18 });
  });
  return Buffer.from(await doc.save());
}

const crcTable = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buffer) {
  let c = -1;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function pngChunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, crc]);
}
/** A 96 × 48 picture: one colour on the left half, another on the right. */
function twoTonePng(left = [220, 0, 30], right = [30, 0, 220]) {
  const width = 96,
    height = 48;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const i = row + 1 + x * 3;
      const [r, g, b] = x < width / 2 ? left : right;
      raw[i] = r;
      raw[i + 1] = g;
      raw[i + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// A dark page with white type and one photograph on it: the case "preserve
// pictures" was invented for.
async function photoBook() {
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(twoTonePng());
  const page = doc.addPage([400, 600]);
  page.drawRectangle({
    x: 0,
    y: 0,
    width: 400,
    height: 600,
    color: rgb(0.05, 0.05, 0.06),
  });
  page.drawText("NIGHT TEXT", { x: 40, y: 540, size: 24, color: rgb(1, 1, 1) });
  page.drawImage(image, { x: 40, y: 180, width: 320, height: 160 });
  const bytes = new Uint8Array(await doc.save());
  // pdf-lib cannot write an outline, and the far more interesting path is a
  // book *without* one: this page proves the button stays out of the way.
  return { bytes: Buffer.from(bytes), password: null };
}

/** A 200 × 300 scan: white paper, black rules of type, a coloured margin. */
function textbookPng() {
  const width = 200,
    height = 300,
    raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const i = row + 1 + x * 3;
      const margin = x < 14 || x >= width - 14;
      // Wide rules every twentieth row: the look of a dense page of type.
      const line = !margin && x > 26 && x < width - 26 && y % 20 < 6;
      const [r, g, b] = margin
        ? [200, 90, 40]
        : line
          ? [30, 30, 34]
          : [252, 251, 248];
      raw[i] = r;
      raw[i + 1] = g;
      raw[i + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// Three pages, three answers for the preserve layer: a photograph on a dark
// page (keep), a page of type alone (nothing to keep), and a scanned textbook
// page whose tint is paper, not a picture (keep the paper dark).
async function ghostBook() {
  const doc = await PDFDocument.create();
  const photo = await doc.embedPng(twoTonePng());
  const textbook = await doc.embedPng(textbookPng());
  const one = doc.addPage([400, 600]);
  one.drawRectangle({
    x: 0,
    y: 0,
    width: 400,
    height: 600,
    color: rgb(0.06, 0.06, 0.07),
  });
  one.drawText("NIGHT ONE", { x: 40, y: 550, size: 22, color: rgb(1, 1, 1) });
  one.drawImage(photo, { x: 50, y: 380, width: 300, height: 140 });
  const two = doc.addPage([400, 600]);
  two.drawText("page two, type alone", { x: 40, y: 550, size: 18 });
  const three = doc.addPage([400, 600]);
  three.drawImage(textbook, { x: 0, y: 0, width: 400, height: 600 });
  return Buffer.from(await doc.save());
}

// The same dark page with a *different* photograph: if anything from the last
// book survives on the stage, this is where it shows.
async function greenBook() {
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(twoTonePng([30, 200, 60], [240, 220, 40]));
  const page = doc.addPage([400, 600]);
  page.drawRectangle({
    x: 0,
    y: 0,
    width: 400,
    height: 600,
    color: rgb(0.06, 0.06, 0.07),
  });
  page.drawText("NIGHT TWO", { x: 40, y: 550, size: 22, color: rgb(1, 1, 1) });
  page.drawImage(image, { x: 50, y: 380, width: 300, height: 140 });
  return Buffer.from(await doc.save());
}

/** A PNG from a per-pixel painter: [r, g, b] for every pixel. */
function paintPng(width, height, paint) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const i = row + 1 + x * 3;
      const [r, g, b] = paint(x, y);
      raw[i] = Math.max(0, Math.min(255, Math.round(r)));
      raw[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
      raw[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Stippled, smoothly shaded pen-and-ink drawing: no colour anywhere. */
function shadedGrayscalePng(width = 320, height = 420) {
  return paintPng(width, height, (x, y) => {
    const u = x / width,
      v = y / height;
    const face = Math.hypot(u - 0.5, v - 0.45) < 0.3;
    const hair = v < 0.3 && Math.abs(u - 0.5) < 0.34;
    const shade = 40 + 170 * (0.25 + 0.6 * Math.abs(Math.sin(u * 9 + v * 6)));
    if (hair) {
      const dark = 30 + 40 * Math.abs(Math.sin(u * 60));
      return [dark, dark, dark];
    }
    if (face) {
      const tone = 90 + 120 * v + 30 * Math.sin(u * 26);
      return [tone, tone, tone];
    }
    if (y > height * 0.8) {
      const ground = 60 + 120 * Math.abs(Math.sin(u * 14));
      return [ground, ground, ground];
    }
    return [shade, shade, shade];
  });
}

/** A painted cover on white paper: rich shading, two thirds paper. */
function whiteCoverPng(width = 300, height = 420) {
  return paintPng(width, height, (x, y) => {
    const u = x / width,
      v = y / height;
    const head = Math.hypot((u - 0.5) * 1.4, v - 0.22) < 0.16;
    const body = Math.abs(u - 0.5 - (v - 0.55) * 0.18) < 0.24 && v > 0.34;
    if (head) {
      // A shaded face: every luminance from 60 to 205.
      const light =
        60 + 145 * Math.max(0, 1 - Math.hypot(u - 0.44, v - 0.18) * 5);
      return [light, light * 0.62, light * 0.5];
    }
    if (body) {
      // A painted coat, deep at the hem, bright at the shoulders.
      const light = 40 + 175 * (1 - v) + 25 * Math.sin(u * 12);
      return [light * 0.4, light * 0.55, 30 + light];
    }
    return [252, 251, 249];
  });
}

/** A flat diagram: one pale tint on white, no shading at all. */
function flatDiagramPng(width = 300, height = 200) {
  return paintPng(width, height, (x, y) => {
    const u = x / width,
      v = y / height;
    const bubble = Math.hypot(u - 0.5, v - 0.5) < 0.28;
    return bubble ? [198, 224, 244] : [253, 253, 252];
  });
}

// Six pages, six answers for the preserve layer: pen-and-ink art, a cover on
// white paper, a flat word web, a thin banner, a margin graphic lying over body
// text, and one illustration sliced into strips by the converter.
async function preserveBook() {
  const doc = await PDFDocument.create();
  const art = await doc.embedPng(shadedGrayscalePng());
  const cover = await doc.embedPng(whiteCoverPng());
  const diagram = await doc.embedPng(flatDiagramPng());
  const banner = await doc.embedPng(
    paintPng(300, 40, (x, y) =>
      y > 12 && y < 26 ? [40, 40, 40] : [253, 253, 251],
    ),
  );
  const margin = await doc.embedPng(
    paintPng(40, 200, (x) => (x < 14 ? [120, 60, 40] : [251, 251, 250])),
  );
  // A pencil drawing the converter cut into twelve bands: each band is its own
  // image object, and every tone of the drawing lives in one of them.
  const strips = [];
  for (let i = 0; i < 12; i += 1) {
    strips.push(
      await doc.embedPng(
        paintPng(240, 16, (x, y) => {
          const tone = Math.round(30 + i * 13 + (x / 240) * 18 + (y % 3));
          return [tone, tone, tone];
        }),
      ),
    );
  }

  // 1. a full-page pen-and-ink illustration
  const one = doc.addPage([400, 600]);
  one.drawImage(art, { x: 8, y: 8, width: 384, height: 584 });

  // 2. a character cover on white paper
  const two = doc.addPage([400, 600]);
  two.drawImage(cover, { x: 50, y: 80, width: 300, height: 420 });

  // 3. a flat word web on white
  const three = doc.addPage([400, 600]);
  three.drawImage(diagram, { x: 50, y: 200, width: 300, height: 200 });

  // 4. a thin banner of rasterised type
  const four = doc.addPage([400, 600]);
  four.drawText("body text above the banner", { x: 40, y: 540, size: 18 });
  four.drawImage(banner, { x: 20, y: 480, width: 360, height: 48 });
  four.drawText("body text below the banner", { x: 40, y: 440, size: 18 });

  // 5. a margin graphic whose box lies over sixteen lines of live text
  const five = doc.addPage([400, 600]);
  five.drawImage(margin, { x: 6, y: 120, width: 46, height: 230 });
  for (let i = 0; i < 16; i += 1)
    five.drawText(
      `A line of the reader's own text, set in the file, on line ${i + 1}.`,
      { x: 24, y: 330 - i * 18, size: 11 },
    );

  // 6. one drawing sliced into twelve touching strips by the converter
  const six = doc.addPage([400, 600]);
  strips.forEach((image, i) => {
    six.drawImage(image, { x: 80, y: 120 + i * 16, width: 240, height: 16 });
  });

  return Buffer.from(await doc.save());
}

const JSZip = (await import("jszip")).default;
function epubWithHeadings() {
  const epub = new JSZip();
  epub.file("mimetype", "application/epub+zip", { compression: "STORE" });
  epub.file(
    "META-INF/container.xml",
    '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>',
  );
  epub.file(
    "OPS/book.opf",
    '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Hierarchies</dc:title><dc:creator>Test Reader</dc:creator></metadata><manifest><item id="c1" href="one.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>',
  );
  const filler = (word) =>
    Array.from(
      { length: 26 },
      (_, i) =>
        `<p>${word} ${i + 1} — ${"a long line of prose that takes up room on the page. ".repeat(3)}</p>`,
    ).join("");
  epub.file(
    "OPS/one.xhtml",
    `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Part One</h1>${filler("alpha")}<h2>Section A</h2>${filler("bravo")}<h3>Detail A1</h3>${filler("charlie")}<h2>Section B</h2>${filler("delta")}</body></html>`,
  );
  epub.file(
    "OPS/two.xhtml",
    `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Part Two</h1>${filler("echo")}<h2>Section C</h2>${filler("foxtrot")}</body></html>`,
  );
  return epub.generateAsync({ type: "nodebuffer" });
}

/* ── harness ────────────────────────────────────────────────────────────────*/

const base = process.env.TEST_URL || "http://localhost:5173";
// The debug handles are opt-in: a shipped build carries no test surface.
const url = base + (base.includes("?") ? "&" : "?") + "debug=1";
const browser = await launch();
const context = await browser.newContext({
  viewport: { width: 393, height: 830 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
});
await context.addInitScript(() => {
  try {
    localStorage.setItem("flipvault.tutorialSeen", "1");
  } catch {}
});
const p = await context.newPage(),
  errors = [];
p.on("pageerror", (e) => errors.push(e.message));
let failures = 0;
const passes = [];
const pass = (message) => {
  passes.push(message);
  console.log("PASS " + message);
};
const check = async (name, fn) => {
  try {
    await fn();
    return true;
  } catch (error) {
    failures += 1;
    console.error("FAIL " + name + "\n" + (error?.stack || error));
    return false;
  }
};
async function settle(page = p) {
  await page.waitForFunction(
    () =>
      document.querySelector("#loading")?.hidden &&
      (document.body.classList.contains("at-home") ||
        document.querySelectorAll(".thumb").length > 0),
    null,
    { timeout: 40000 },
  );
  await page.waitForTimeout(250);
  await page.waitForFunction(
    () => document.querySelector("#loading")?.hidden,
    null,
    { timeout: 40000 },
  );
}
/** The reader tools live in a sheet that the reader opens and every action
 * closes: opening it has to be idempotent for a test to use it twice. */
async function openTools() {
  const open = await p.evaluate(
    () => document.querySelector("#focusPanel").hidden === false,
  );
  if (!open) {
    await p.evaluate(() => document.querySelector("#focusTools").click());
    await p.waitForFunction(
      () => document.querySelector("#focusPanel").hidden === false,
      null,
      { timeout: 10000 },
    );
  }
}
async function importBook(name, mimeType, buffer, title) {
  await p.locator("#pdfFile").setInputFiles({ name, mimeType, buffer });
  await p.waitForFunction(
    () => !document.body.classList.contains("at-home"),
    null,
    { timeout: 60000 },
  );
  await settle();
  if (title)
    await p.waitForFunction(
      (t) => document.querySelector("#bookTitle").textContent === t,
      title,
      { timeout: 30000 },
    );
}
const pageNum = () =>
  p.evaluate(() => Number(document.querySelector("#pageInput").value));
/** Put the reader in the dark theme through the toolbar, as a reader would. */
async function darkTheme() {
  const inFocus = await p.evaluate(() =>
    document.body.classList.contains("focus-mode"),
  );
  if (!inFocus) {
    await p.evaluate(() => document.querySelector("#focus").click());
    await p.waitForTimeout(400);
  }
  if (await p.evaluate(() => document.querySelector("#focusPanel").hidden))
    await p.evaluate(() => document.querySelector("#focusTools").click());
  await p.waitForFunction(
    () => document.querySelector("#focusPanel").hidden === false,
    null,
    { timeout: 10000 },
  );
  await p.evaluate(() => document.querySelector("#toolTheme").click());
  await p.waitForFunction(() => !document.querySelector("#popover").hidden);
  // The document element carries data-theme too, so the menu item is spelled out.
  await p.locator('#popover [data-theme="dark"]').click();
  await p.waitForTimeout(800);
}

const webtoon = await webtoonBook();
const mixed = await mixedBook();
const photo = (await photoBook()).bytes;
const ghost = await ghostBook();
const green = await greenBook();
const preservePages = await preserveBook();
const epub = await epubWithHeadings();

try {
  await p.goto(url);
  await settle();

  /* ── 1.1 continuous vertical scroll ─────────────────────────────────── */
  await importBook("webtoon.pdf", "application/pdf", webtoon);
  const scroll = await check(
    "a webtoon opens as a vertical strip",
    async () => {
      await p.waitForFunction(
        () =>
          document
            .querySelector("#layout span")
            .textContent.includes("Vertical scroll"),
        null,
        { timeout: 20000 },
      );
      assert.equal(
        await p.evaluate(() =>
          document
            .querySelector("#bookViewport")
            .classList.contains("scroll-mode"),
        ),
        true,
        "the viewport is in scroll mode",
      );
      assert.equal(
        await p.evaluate(() => document.querySelector("#scrollStack").hidden),
        false,
        "the stack is on screen",
      );
      assert.equal(
        await p.evaluate(() => document.querySelector("#bookSurface").hidden),
        true,
        "the fold surface is out of the way",
      );
      const slots = await p.evaluate(
        () => document.querySelectorAll("#scrollStack .scroll-page").length,
      );
      assert.equal(slots, 5, `one slot per page, got ${slots}`);
      // The first slot has a raster before anything is scrolled.
      await p.waitForFunction(
        () =>
          document.querySelectorAll("#scrollStack canvas.scroll-canvas")
            .length > 0,
        null,
        { timeout: 20000 },
      );
      const touch = await p.evaluate(
        () =>
          getComputedStyle(document.querySelector("#scrollStack")).touchAction,
      );
      assert.match(touch, /pan-y/, "the stack handles vertical pans itself");
    },
  );
  if (scroll) pass("a webtoon opens as a continuous vertical strip");

  if (
    await check(
      "scrolling moves the page number and the thumbnails",
      async () => {
        await p.evaluate(() => {
          const stack = document.querySelector("#scrollStack");
          stack.scrollTop = stack.scrollHeight;
        });
        await p.waitForFunction(
          () => Number(document.querySelector("#pageInput").value) >= 4,
          null,
          { timeout: 20000 },
        );
        assert.ok((await pageNum()) >= 4, "the reader is not at the end");
        assert.equal(
          await p.evaluate(
            () =>
              document.querySelector("#filmstrip .thumb.selected")?.dataset
                .page,
          ),
          String(await pageNum()),
          "the strip follows the reader",
        );
        await p.evaluate(() => {
          const stack = document.querySelector("#scrollStack");
          stack.scrollTop = 0;
        });
        await p.waitForFunction(
          () => document.querySelector("#pageInput").value === "1",
          null,
          { timeout: 20000 },
        );
      },
    )
  )
    pass("scrolling moves the page number and the thumbnails");

  if (
    await check(
      "the stack keeps a handful of rasters, not one per page",
      async () => {
        for (let i = 0; i < 4; i += 1) {
          await p.evaluate((n) => {
            const stack = document.querySelector("#scrollStack");
            const slot = document.querySelector(
              `.scroll-page[data-page="${n}"]`,
            );
            stack.scrollTop = slot.offsetTop;
          }, 2 + i);
          await p.waitForTimeout(320);
        }
        await p.waitForTimeout(400);
        const live = await p.evaluate(
          () =>
            document.querySelectorAll("#scrollStack canvas.scroll-canvas")
              .length,
        );
        assert.ok(live > 0 && live <= 5, `live rasters: ${live}`);
      },
    )
  )
    pass("the stack keeps a handful of rasters, not one per page");

  // A mixed book is a book: the automatic layout must not fire.
  await importBook("shapes.pdf", "application/pdf", mixed, "shapes");
  if (
    await check("a mixed-page book keeps its paper pages", async () => {
      await p.waitForTimeout(600);
      assert.doesNotMatch(
        await p.locator("#layout span").textContent(),
        /Vertical scroll/,
        "a book of ordinary pages must not become a strip",
      );
      assert.equal(
        await p.evaluate(() => document.querySelector("#scrollStack").hidden),
        true,
      );
      assert.equal(
        await p.evaluate(() => document.querySelector("#bookSurface").hidden),
        false,
      );
    })
  )
    pass("a mixed-page book keeps its paper pages");

  /* ── 1.3 invisible edge tap zones ───────────────────────────────────── */
  if (
    await check(
      "the border strips turn the page without waking the chrome",
      async () => {
        // The page controls are hidden under the focus-mode dock on a phone, so
        // the reader navigates the way a reader does: by tapping a thumbnail.
        await p.locator('.thumb[data-page="3"]').first().click();
        await p.waitForFunction(
          () => document.querySelector("#pageInput").value === "3",
          null,
          { timeout: 20000 },
        );
        assert.equal(await pageNum(), 3);
        // The chrome must be asleep before the tap for "no wake" to mean anything.
        await p.waitForTimeout(4200);
        assert.equal(
          await p.evaluate(() => document.body.classList.contains("hud-idle")),
          true,
          "the chrome was already awake",
        );
        await p.mouse.click(18, 415);
        await p.waitForFunction(
          () => document.querySelector("#pageInput").value === "2",
          null,
          { timeout: 10000 },
        );
        assert.equal(
          await p.evaluate(() => document.body.classList.contains("hud-idle")),
          true,
          "the left border woke the chrome",
        );
        await p.waitForTimeout(400);
        await p.mouse.click(375, 415);
        await p.waitForFunction(
          () => document.querySelector("#pageInput").value === "3",
          null,
          { timeout: 10000 },
        );
        assert.equal(
          await p.evaluate(() => document.body.classList.contains("hud-idle")),
          true,
          "the right border woke the chrome",
        );
      },
    )
  )
    pass("the border strips turn the page without waking the chrome");

  if (
    await check("a tap 40 px in is a tap on the page", async () => {
      const before = await pageNum();
      const zoom = await p.evaluate(() =>
        document.querySelector("#bookSurface").style.getPropertyValue("--zoom"),
      );
      await p.mouse.click(40, 415);
      await p.waitForTimeout(600);
      assert.equal(await pageNum(), before, "a tap at 40 px turned a page");
      assert.equal(
        await p.evaluate(() =>
          document
            .querySelector("#bookSurface")
            .style.getPropertyValue("--zoom"),
        ),
        zoom,
        "a border tap zoomed the page",
      );
    })
  )
    pass("a tap 40 px in is a tap on the page");

  if (
    await check("a tap beside the paper turns it too", async () => {
      // In the reading room the paper is inset: the border zone must start at
      // the edge of the screen, cross the margin and still reach a little way
      // into the page, or a thumb that lands just short of the paper does
      // nothing at all.
      const wasFocused = await p.evaluate(() =>
        document.body.classList.contains("focus-mode"),
      );
      if (wasFocused) {
        await p.evaluate(() => document.querySelector("#focus").click());
        await p.waitForFunction(
          () => !document.body.classList.contains("focus-mode"),
          null,
          { timeout: 10000 },
        );
      }
      await p.waitForTimeout(800);
      await p.locator('.thumb[data-page="1"]').first().click();
      await p.waitForFunction(
        () => document.querySelector("#pageInput").value === "1",
        null,
        { timeout: 20000 },
      );
      // Measure the paper after the jump: a different page is a different
      // shape, and the fit moves the paper.
      await p.waitForTimeout(900);
      const box = await p.locator("#rightPage").boundingBox();
      assert.ok(box.x > 40, `the paper is not inset (${box.x} px)`);
      const mid = box.y + box.height / 2;
      await p.waitForTimeout(400);
      // 22 px inside the paper's own right edge counts as the border.
      await p.mouse.click(box.x + box.width - 22, mid);
      await p.waitForFunction(
        () => document.querySelector("#pageInput").value === "2",
        null,
        { timeout: 10000 },
      );
      // A tap in the black margin beside the paper turns back.
      await p.mouse.click(box.x - 20, mid);
      await p.waitForFunction(
        () => document.querySelector("#pageInput").value === "1",
        null,
        { timeout: 10000 },
      );
      // 70 px in is the page, not the border.
      await p.mouse.click(box.x + box.width - 70, mid);
      await p.waitForTimeout(700);
      assert.equal(await pageNum(), 1, "a tap on the page turned it");
      if (wasFocused) {
        await p.evaluate(() => document.querySelector("#focus").click());
        await p.waitForFunction(
          () => document.body.classList.contains("focus-mode"),
          null,
          { timeout: 10000 },
        );
      }
    })
  )
    pass("a tap beside the paper turns it too");

  if (
    await check("a border drag still curls the sheet", async () => {
      const box = await p.locator("#rightPage").boundingBox();
      await p.mouse.move(box.x + box.width - 3, box.y + box.height * 0.5);
      await p.mouse.down();
      await p.waitForTimeout(120);
      await p.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5, {
        steps: 10,
      });
      assert.equal(
        await p
          .locator("#curlCanvas")
          .evaluate((c) => getComputedStyle(c).display),
        "block",
        "the fold never started",
      );
      await p.mouse.up();
      await p.waitForTimeout(600);
    })
  )
    pass("a border drag still curls the sheet");

  /* ── 1.2 pictures keep their own colours ────────────────────────────── */
  await importBook("photo.pdf", "application/pdf", photo);
  if (
    await check("a picture on a themed page keeps its colours", async () => {
      await p.evaluate(() => document.querySelector("#focusTools").click());
      await p.waitForFunction(
        () => document.querySelector("#focusPanel").hidden === false,
      );
      await p.evaluate(() => document.querySelector("#toolTheme").click());
      await p.waitForFunction(() => !document.querySelector("#popover").hidden);
      await p.locator('[data-theme="dark"]').click();
      await p.waitForTimeout(900);
      const filter = await p
        .locator("#pdfCanvas")
        .evaluate((c) => getComputedStyle(c).filter);
      assert.match(filter, /invert/, "the paper itself must stay themed");
      await p.waitForFunction(
        () => {
          const layer = document.querySelector("#pdfPreserve");
          return layer && !layer.hidden && layer.width > 8;
        },
        null,
        { timeout: 20000 },
      );
      const sample = await p.evaluate(() => {
        const layer = document.querySelector("#pdfPreserve");
        const ctx = layer.getContext("2d");
        const pick = (fx, fy) => {
          const d = ctx.getImageData(
            Math.round(layer.width * fx),
            Math.round(layer.height * fy),
            1,
            1,
          ).data;
          return [d[0], d[1], d[2]];
        };
        return {
          filter: getComputedStyle(layer).filter,
          left: pick(0.25, 0.55),
          right: pick(0.75, 0.55),
        };
      });
      assert.equal(
        sample.filter,
        "none",
        "the picture layer must not be filtered",
      );
      const [r1, g1, b1] = sample.left;
      assert.ok(
        r1 > 150 && b1 < 110 && g1 < 110,
        `left half of the picture is ${sample.left}`,
      );
      const [r2, , b2] = sample.right;
      assert.ok(
        b2 > 150 && r2 < 110,
        `right half of the picture is ${sample.right}`,
      );
    })
  )
    pass("a picture on a themed page keeps its colours");

  if (
    await check(
      "turning preservation off themes the whole page again",
      async () => {
        await openTools();
        await p.evaluate(() => document.querySelector("#toolPreserve").click());
        await p.waitForTimeout(1200);
        assert.equal(
          await p.evaluate(() => document.querySelector("#pdfPreserve").hidden),
          true,
          "the picture layer is still drawing",
        );
        assert.match(
          await p
            .locator("#pdfCanvas")
            .evaluate((c) => getComputedStyle(c).filter),
          /invert/,
        );
        await openTools();
        await p.evaluate(() => document.querySelector("#toolPreserve").click());
        await p.waitForTimeout(900);
      },
    )
  )
    pass("turning preservation off themes the whole page again");

  /* ── 1.4 hierarchical contents ──────────────────────────────────────── */
  await importBook(
    "hierarchies.epub",
    "application/epub+zip",
    epub,
    "Hierarchies",
  );
  const toc = await check(
    "an imported book's headings become a contents tree",
    async () => {
      await p.waitForFunction(
        () =>
          document.querySelector("#tocBtn") &&
          !document.querySelector("#tocBtn").hidden,
        null,
        { timeout: 20000 },
      );
      await p.locator("#tocBtn").click();
      await p.waitForFunction(
        () => !document.querySelector("#tocDrawer").hidden,
        null,
        {
          timeout: 10000,
        },
      );
      const rows = await p.evaluate(() =>
        [...document.querySelectorAll("#tocDrawer .toc-row")].map((el) => ({
          title: el.querySelector(".toc-title").textContent.trim(),
          page: el.querySelector(".toc-page")?.textContent || "",
          depth: Number(
            getComputedStyle(el).getPropertyValue("--toc-depth") || 0,
          ),
          active: el.classList.contains("active"),
        })),
      );
      const titles = rows.map((r) => r.title);
      for (const name of ["Part One", "Section A", "Section B", "Part Two"])
        assert.ok(
          titles.includes(name),
          `missing contents row ${name}: ${titles}`,
        );
      // A sub-section starts collapsed: nothing is hidden from the reader that
      // they did not close themselves, but a deep tree opens a level at a time.
      await p.evaluate(() => {
        const row = [...document.querySelectorAll("#tocDrawer .toc-row")].find(
          (el) =>
            el.querySelector(".toc-title").textContent.trim() === "Section A",
        );
        row.querySelector("[data-twist]").click();
      });
      await p.waitForTimeout(250);
      assert.ok(
        await p.evaluate(() =>
          [...document.querySelectorAll("#tocDrawer .toc-row")].some(
            (el) =>
              el.querySelector(".toc-title").textContent.trim() === "Detail A1",
          ),
        ),
        "expanding Section A did not reveal its own sub-section",
      );
      const detail = await p.evaluate(() => {
        const row = [...document.querySelectorAll("#tocDrawer .toc-row")].find(
          (el) =>
            el.querySelector(".toc-title").textContent.trim() === "Detail A1",
        );
        return {
          depth: Number(
            getComputedStyle(row).getPropertyValue("--toc-depth") || 0,
          ),
          page: row.querySelector(".toc-page")?.textContent || "",
        };
      });
      const part = rows.find((r) => r.title === "Part One");
      assert.ok(detail.depth > part.depth, "a sub-section must be indented");
      assert.ok(
        /^[0-9]+$/.test(detail.page),
        `page numbers read ${detail.page}`,
      );
      // A chapter is open by default, so its sections are visible.
      assert.ok(
        rows.some((r) => r.title === "Section C"),
        "Part Two's own section is missing",
      );
      // Collapsing a part hides what is under it.
      await p.evaluate(() => {
        const row = [...document.querySelectorAll("#tocDrawer .toc-row")].find(
          (el) =>
            el.querySelector(".toc-title").textContent.trim() === "Part Two",
        );
        row.querySelector("[data-twist]").click();
      });
      await p.waitForTimeout(250);
      assert.ok(
        !(await p
          .locator("#tocDrawer .toc-row")
          .allTextContents()
          .then((all) => all.join(" ").includes("Section C"))),
        "collapsing the part left its section on screen",
      );
      // A row jumps, closes the drawer, and becomes the active row.
      await p.evaluate(() => {
        const row = [...document.querySelectorAll("#tocDrawer .toc-row")].find(
          (el) =>
            el.querySelector(".toc-title").textContent.trim() === "Section A",
        );
        row.click();
      });
      await p.waitForFunction(
        () => document.querySelector("#tocDrawer").hidden,
        null,
        {
          timeout: 10000,
        },
      );
      const jumped = await pageNum();
      const target = Number(rows.find((r) => r.title === "Section A").page);
      assert.equal(jumped, target, `jumped to ${jumped}, expected ${target}`);
      await p.locator("#tocBtn").click();
      await p.waitForFunction(
        () => !document.querySelector("#tocDrawer").hidden,
      );
      assert.equal(
        await p.evaluate(
          () =>
            document.querySelector("#tocDrawer .toc-row.active .toc-title")
              ?.textContent,
        ),
        "Section A",
        "the current place is not highlighted",
      );
      await p.evaluate(() => document.querySelector("#closeToc").click());
    },
  );
  if (toc) pass("an imported book's headings become a contents tree");

  await importBook("shapes.pdf", "application/pdf", mixed, "shapes");
  if (
    await check("a book with no contents has no contents button", async () => {
      await p.waitForTimeout(900);
      assert.equal(
        await p.evaluate(() => document.querySelector("#tocBtn").hidden),
        true,
        "the Contents button is showing for a book with no map",
      );
    })
  )
    pass("a book with no contents has no contents button");

  /* ── 2.1 the shutter handle ─────────────────────────────────────────── */
  if (
    await check(
      "the shutter handle shuts the strip and pulls it back",
      async () => {
        await p.setViewportSize({ width: 393, height: 830 });
        await p.waitForTimeout(500);
        // Focus mode on a phone puts the dock on the page.
        if (
          !(await p.evaluate(() =>
            document.body.classList.contains("focus-mode"),
          ))
        ) {
          await p.evaluate(() => document.querySelector("#focus").click());
          await p.waitForTimeout(600);
        }
        await p.waitForFunction(
          () => !document.querySelector("#filmstrip").hidden,
          null,
          { timeout: 20000 },
        );
        const openHeight = await p
          .locator("#filmShutter")
          .evaluate((el) => el.getBoundingClientRect().height);
        assert.ok(openHeight > 8, `the handle is ${openHeight} px tall`);
        await p.evaluate(() => document.querySelector("#filmShutter").click());
        await p.waitForFunction(
          () => document.body.classList.contains("film-collapsed"),
          null,
          { timeout: 10000 },
        );
        await p.waitForTimeout(500);
        const tab = await p.evaluate(() => {
          const panel = document.querySelector(".bottom-panel");
          const handle = document.querySelector("#filmShutter");
          const box = panel.getBoundingClientRect();
          return {
            height: box.height,
            width: box.width,
            handle: handle.getBoundingClientRect(),
            label: handle.textContent.trim(),
            stripHidden: document.querySelector("#filmstrip").hidden,
          };
        });
        assert.equal(tab.stripHidden, true);
        assert.ok(
          tab.height <= 36,
          `the collapsed dock is ${tab.height} px tall`,
        );
        assert.ok(
          tab.width < 220,
          `the collapsed dock is ${Math.round(tab.width)} px wide`,
        );
        assert.match(tab.label, /\d+ \/ \d+/, `the tab reads "${tab.label}"`);
        assert.ok(
          tab.handle.top >= 0 && tab.handle.bottom <= 830,
          "the tab hangs off the screen",
        );
        // And it opens again from the same handle.
        await p.evaluate(() => document.querySelector("#filmShutter").click());
        await p.waitForFunction(
          () => !document.body.classList.contains("film-collapsed"),
          null,
          { timeout: 10000 },
        );
        await p.waitForTimeout(500);
        assert.equal(await p.locator("#filmstrip").isVisible(), true);
        assert.equal(
          await p.evaluate(() =>
            document.body.classList.contains("focus-filmstrip"),
          ),
          true,
        );
      },
    )
  )
    pass("the shutter handle shuts the strip and pulls it back");

  /* ── 2.2 the reference window ───────────────────────────────────────── */
  if (
    await check(
      "a small reference window keeps all five controls reachable",
      async () => {
        await p.evaluate(() => document.querySelector("#focusTools").click());
        await p.waitForTimeout(250);
        const openTools = async () => {
          if (await p.locator("#focusPanel").isVisible()) return;
          await p.evaluate(() => document.querySelector("#focusTools").click());
          await p.waitForFunction(
            () => document.querySelector("#focusPanel").hidden === false,
          );
        };
        await openTools();
        await p.evaluate(() =>
          document.querySelector("#toolReference").click(),
        );
        await p.waitForFunction(
          () => !document.querySelector("#reference").hidden,
          null,
          {
            timeout: 20000,
          },
        );
        await p.waitForTimeout(400);
        // Both grips: shrink to 155 × 170 from the two corners. The pointer
        // events are dispatched at the grip itself, so the test measures the
        // resize handlers and not the headless mouse's aim.
        const drag = async (selector, dx, dy) => {
          await p.evaluate(
            ([sel, mx, my]) => {
              const grip = document.querySelector(sel);
              const box = grip.getBoundingClientRect();
              const at = (x, y) => ({
                bubbles: true,
                cancelable: true,
                pointerId: 7,
                pointerType: "mouse",
                isPrimary: true,
                buttons: 1,
                clientX: x,
                clientY: y,
              });
              grip.setPointerCapture = () => {};
              grip.releasePointerCapture = () => {};
              const x0 = box.left + box.width / 2,
                y0 = box.top + box.height / 2;
              grip.dispatchEvent(new PointerEvent("pointerdown", at(x0, y0)));
              for (let i = 1; i <= 12; i += 1)
                grip.dispatchEvent(
                  new PointerEvent(
                    "pointermove",
                    at(x0 + (mx * i) / 12, y0 + (my * i) / 12),
                  ),
                );
              grip.dispatchEvent(
                new PointerEvent("pointerup", at(x0 + mx, y0 + my)),
              );
            },
            [selector, dx, dy],
          );
          await p.waitForTimeout(200);
        };
        let size = await p
          .locator("#reference")
          .evaluate((el) => el.getBoundingClientRect());
        await drag(
          "#referenceResize",
          -(size.width - 155),
          -(size.height - 170),
        );
        size = await p
          .locator("#reference")
          .evaluate((el) => el.getBoundingClientRect());
        await drag("#referenceResizeLeft", size.width - 155, size.height - 170);
        await p.waitForTimeout(200);
        const state = await p.evaluate(() => {
          const panel = document.querySelector("#reference");
          const body = panel.querySelector(".reference-body");
          const canvas = document.querySelector("#referenceCanvas");
          const box = panel.getBoundingClientRect(),
            bodyBox = body.getBoundingClientRect(),
            canvasBox = canvas.getBoundingClientRect();
          const controls = {};
          for (const id of [
            "refPrev",
            "refInput",
            "refNext",
            "minimizeReference",
            "closeReference",
          ]) {
            const el = panel.querySelector(`#${id}`);
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(
              r.left + r.width / 2,
              r.top + r.height / 2,
            );
            controls[id] = {
              inside:
                r.left >= box.left - 1 &&
                r.right <= box.right + 1 &&
                r.top >= box.top - 1 &&
                r.bottom <= box.bottom + 1,
              onTop: !!hit && (hit === el || el.contains(hit)),
            };
          }
          return {
            width: box.width,
            height: box.height,
            compact: panel.classList.contains("reference-compact"),
            canvasInside:
              canvasBox.left >= bodyBox.left - 1 &&
              canvasBox.right <= bodyBox.right + 1 &&
              canvasBox.top >= bodyBox.top - 1 &&
              canvasBox.bottom <= bodyBox.bottom + 1,
            controls,
          };
        });
        assert.ok(
          Math.abs(state.width - 155) <= 6,
          `the window is ${state.width} px wide`,
        );
        assert.ok(
          Math.abs(state.height - 170) <= 6,
          `the window is ${state.height} px tall`,
        );
        assert.equal(state.compact, true, "a 155 px window is not compact");
        assert.equal(
          state.canvasInside,
          true,
          "the page spills out of its window",
        );
        for (const [id, value] of Object.entries(state.controls)) {
          assert.equal(value.inside, true, `${id} is outside the window`);
          assert.equal(value.onTop, true, `${id} is covered by something`);
        }
        await p.evaluate(() =>
          document.querySelector("#closeReference").click(),
        );
        await p.waitForTimeout(200);
      },
    )
  )
    pass("a small reference window keeps all five controls reachable");

  /* ── 2.4 the collapsed counter ──────────────────────────────────────── */
  if (
    await check("the collapsed shutter counts the pages it turns", async () => {
      await importBook("mixed.pdf", "application/pdf", mixed);
      const inFocus = await p.evaluate(() =>
        document.body.classList.contains("focus-mode"),
      );
      if (!inFocus) {
        await p.evaluate(() => document.querySelector("#focus").click());
        await p.waitForTimeout(600);
      }
      await p.waitForFunction(
        () => !document.querySelector("#filmstrip").hidden,
        null,
        { timeout: 20000 },
      );
      if (
        !(await p.evaluate(() =>
          document.body.classList.contains("film-collapsed"),
        ))
      )
        await p.evaluate(() => document.querySelector("#filmShutter").click());
      await p.waitForFunction(
        () => document.body.classList.contains("film-collapsed"),
        null,
        { timeout: 10000 },
      );
      const read = () =>
        p.evaluate(() =>
          document
            .querySelector("#filmShutter .film-shutter-label")
            ?.textContent.trim(),
        );
      await p.evaluate(() => window.__flipvault.go(4));
      await p.waitForFunction(
        () =>
          document.querySelector("#pageInput").value === "4" &&
          document.querySelector("#loading").hidden,
        null,
        { timeout: 20000 },
      );
      await p.waitForTimeout(400);
      // The strip is shut, so the only way to know where you are is the tab.
      assert.equal(await read(), `4 / 10`, `the tab reads ${await read()}`);
      await p.evaluate(() => window.__flipvault.go(7));
      await p.waitForFunction(
        () =>
          document.querySelector("#pageInput").value === "7" &&
          document.querySelector("#loading").hidden,
        null,
        { timeout: 20000 },
      );
      await p.waitForTimeout(400);
      assert.equal(await read(), "7 / 10");
      // And the strip's own selection agrees when it opens again.
      await p.evaluate(() => document.querySelector("#filmShutter").click());
      await p.waitForFunction(
        () => !document.body.classList.contains("film-collapsed"),
        null,
        { timeout: 10000 },
      );
      await p.waitForTimeout(300);
      assert.equal(
        await p.evaluate(
          () =>
            document.querySelector("#filmstrip .thumb.selected")?.dataset.page,
        ),
        "7",
      );
    })
  )
    pass("the collapsed shutter counts the pages it turns");

  /* ── 2.1 jumping in a scroll book ───────────────────────────────────── */
  if (
    await check(
      "a jump in a scroll book scrolls, it does not rebuild",
      async () => {
        await importBook("webtoon.pdf", "application/pdf", webtoon);
        await p.waitForFunction(
          () => document.querySelector("#scrollStack").hidden === false,
          null,
          { timeout: 20000 },
        );
        await p.waitForTimeout(600);
        await p.evaluate(() => window.__flipvault.go(4));
        await p.waitForFunction(
          () =>
            document.querySelector("#pageInput").value === "4" &&
            document.querySelector("#loading").hidden,
          null,
          { timeout: 20000 },
        );
        await p.waitForTimeout(600);
        const jumped = await p.evaluate(() => {
          const stack = document.querySelector("#scrollStack");
          const pages = [...stack.querySelectorAll(".scroll-page")];
          const slot = pages.find((el2) => el2.dataset.page === "4");
          return {
            scrollTop: stack.scrollTop,
            offset: slot?.offsetTop ?? -1,
            pages: pages.length,
          };
        });
        // A stack that ignored the jump sat at the top of page one; the stack
        // that honours it is scrolled to the page it was asked for.
        assert.ok(
          jumped.scrollTop > 100,
          `the stack did not scroll (top ${jumped.scrollTop})`,
        );
        assert.ok(
          Math.abs(jumped.scrollTop - jumped.offset) < 120,
          `page 4 starts at ${jumped.offset}, the stack is at ${jumped.scrollTop}`,
        );
        assert.equal(jumped.pages, 5);
        // A raster wider than a few hundred pixels: a column is drawn at the
        // width of the column, not at the height of a sheet of paper.
        // A released slot keeps a 1 × 1 canvas: only the live rasters count.
        const widths = await p.evaluate(() =>
          [...document.querySelectorAll("#scrollStack canvas")]
            .map((c) => c.width)
            .filter((w) => w > 1),
        );
        assert.ok(widths.length > 0);
        assert.ok(
          widths.every((w) => w >= 380),
          `column rasters are ${widths.join(", ")} px wide`,
        );
        // Re-theming repaints the live slots instead of throwing the stack away.
        // The slot the reader is looking at must survive the theme change.
        await p.evaluate(() => {
          document
            .querySelector('#scrollStack .scroll-page[data-page="4"]')
            .setAttribute("data-probe", "kept");
        });
        await darkTheme();
        const after = await p.evaluate(() => {
          const stack = document.querySelector("#scrollStack");
          const slot = stack.querySelector('[data-probe="kept"]');
          const canvas = slot?.querySelector(".scroll-canvas");
          return {
            kept: !!slot,
            pages: stack.querySelectorAll(".scroll-page").length,
            filter: canvas ? canvas.style.filter : "",
            top: stack.scrollTop,
          };
        });
        assert.equal(after.kept, true, "the stack was rebuilt for a theme");
        assert.equal(after.pages, 5);
        assert.match(after.filter, /invert/, "the slot was not re-themed");
        assert.ok(
          after.top > 100,
          "the theme change threw the reader to the top",
        );
      },
    )
  )
    pass("a jump in a scroll book scrolls, it does not rebuild");

  /* ── 2.3 one border tap, one page ───────────────────────────────────── */
  if (
    await check(
      "one tap on the outer edge turns exactly one page",
      async () => {
        await importBook("mixed.pdf", "application/pdf", mixed);
        await p.evaluate(() => window.__flipvault.go(6));
        await p.waitForFunction(
          () =>
            document.querySelector("#pageInput").value === "6" &&
            document.querySelector("#loading").hidden,
          null,
          { timeout: 20000 },
        );
        // The chrome sleeps, so a wake is visible as well as a double turn.
        await p.waitForTimeout(4200);
        assert.equal(
          await p.evaluate(() => document.body.classList.contains("hud-idle")),
          true,
        );
        await p.mouse.click(8, 415);
        await p.waitForTimeout(1500);
        assert.equal(
          await pageNum(),
          5,
          "the left border tap turned two pages",
        );
        assert.equal(
          await p.evaluate(() => document.body.classList.contains("hud-idle")),
          true,
          "the left border woke the chrome",
        );
        await p.waitForTimeout(4200);
        await p.mouse.click(388, 415);
        await p.waitForTimeout(1500);
        assert.equal(
          await pageNum(),
          6,
          "the right border tap turned two pages",
        );
      },
    )
  )
    pass("one tap on the outer edge turns exactly one page");

  /* ── 1.2 the stage holds one book at a time ─────────────────────────── */
  if (
    await check(
      "turning the page takes the last page's pictures with it",
      async () => {
        await importBook("ghost.pdf", "application/pdf", ghost);
        await darkTheme();
        await p.waitForFunction(
          () => {
            const layer = document.querySelector("#pdfPreserve");
            return layer && !layer.hidden && layer.width > 8;
          },
          null,
          { timeout: 20000 },
        );
        const sample = () =>
          p.evaluate(() => {
            const layer = document.querySelector("#pdfPreserve");
            const ctx = layer.getContext("2d");
            const pick = (fx, fy) => {
              const d = ctx.getImageData(
                Math.round(layer.width * fx),
                Math.round(layer.height * fy),
                1,
                1,
              ).data;
              return [d[0], d[1], d[2]];
            };
            // The photograph sits a third of the way down the page.
            return { left: pick(0.25, 0.25), right: pick(0.75, 0.25) };
          });
        const first = await sample();
        assert.ok(
          first.left[0] > 150 && first.left[2] < 110,
          `the photograph is ${first.left}`,
        );
        assert.ok(
          first.right[2] > 150 && first.right[0] < 110,
          `the photograph is ${first.right}`,
        );
        const turnTo = async (n) => {
          await p.evaluate((n) => window.__flipvault.go(n), n);
          await p.waitForFunction(
            (n) =>
              document.querySelector("#pageInput").value === String(n) &&
              document.querySelector("#loading").hidden,
            n,
            { timeout: 20000 },
          );
          await p.waitForTimeout(500);
        };
        await turnTo(2);
        const gone = await p.evaluate(() => {
          const layer = document.querySelector("#pdfPreserve");
          const canvas = document.querySelector("#pdfCanvas");
          const ctx = canvas.getContext("2d");
          // Where page one's photograph was, page two is only paper.
          const d = ctx.getImageData(
            Math.round(canvas.width * 0.25),
            Math.round(canvas.height * 0.25),
            1,
            1,
          ).data;
          return {
            hidden: layer.hidden,
            width: layer.width,
            height: layer.height,
            paper: [d[0], d[1], d[2]],
          };
        });
        assert.equal(
          gone.hidden,
          true,
          "page one's pictures are still painted over page two",
        );
        assert.ok(
          gone.width === 1 && gone.height === 1,
          `the layer is still ${gone.width}×${gone.height}`,
        );
        const [pr, , pb] = gone.paper;
        assert.ok(
          !(pr > 130 && pb < 120) && !(pb > 130 && pr < 120),
          `page one ghosted onto page two: ${gone.paper}`,
        );
        // A scanned textbook page is paper, not a picture: it stays dark.
        await turnTo(3);
        await p.waitForTimeout(1200);
        assert.equal(
          await p.evaluate(() => document.querySelector("#pdfPreserve").hidden),
          true,
          "a white textbook page was preserved as if it were a photograph",
        );
        // And the pictures come back when the page that owns them does.
        await turnTo(1);
        await p.waitForFunction(
          () => document.querySelector("#pdfPreserve").hidden === false,
          null,
          { timeout: 20000 },
        );
        const back = await sample();
        assert.ok(
          back.left[0] > 150 && back.left[2] < 110,
          `the photograph did not come back: ${back.left}`,
        );
      },
    )
  )
    pass("turning the page takes the last page's pictures with it");

  if (
    await check(
      "the fold in the air keeps the pictures when margins are not trimmed",
      async () => {
        const sheet = await p.evaluate(async () => {
          const canvas = await window.__flipvault.composite(1, { curl: true });
          if (!canvas) return null;
          const ctx = canvas.getContext("2d");
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let red = 0,
            blue = 0,
            count = 0;
          for (let i = 0; i < data.length; i += 4 * 13) {
            count += 1;
            const r = data[i],
              b = data[i + 2];
            if (r > 150 && b < 110) red += 1;
            if (b > 150 && r < 110) blue += 1;
          }
          return {
            width: canvas.width,
            height: canvas.height,
            red: red / count,
            blue: blue / count,
          };
        });
        assert.ok(sheet, "the fold sheet could not be built");
        // Trim margins are off, so the sheet is the whole page: 400 × 600.
        assert.ok(
          Math.abs(sheet.width / sheet.height - 400 / 600) < 0.02,
          `the sheet is ${sheet.width}×${sheet.height}, not the whole page`,
        );
        assert.ok(
          sheet.red > 0.004 && sheet.blue > 0.004,
          `the folding sheet lost the photograph (red ${sheet.red}, blue ${sheet.blue})`,
        );
      },
    )
  )
    pass("the fold in the air keeps the pictures when margins are not trimmed");

  if (
    await check("a new book starts from a blank stage", async () => {
      // Start on the page that owns a picture, so there is something to leak.
      await importBook("ghost.pdf", "application/pdf", ghost);
      await darkTheme();
      await p.waitForFunction(
        () => {
          const layer = document.querySelector("#pdfPreserve");
          return layer && !layer.hidden && layer.width > 8;
        },
        null,
        { timeout: 20000 },
      );
      await importBook("green.pdf", "application/pdf", green);
      await darkTheme();
      await p.waitForFunction(
        () => {
          const layer = document.querySelector("#pdfPreserve");
          return layer && !layer.hidden && layer.width > 8;
        },
        null,
        { timeout: 20000 },
      );
      const colours = await p.evaluate(() => {
        const layer = document.querySelector("#pdfPreserve");
        const ctx = layer.getContext("2d");
        const data = ctx.getImageData(0, 0, layer.width, layer.height).data;
        let red = 0,
          blue = 0,
          green = 0,
          yellow = 0,
          count = 0;
        for (let i = 0; i < data.length; i += 4 * 11) {
          count += 1;
          const r = data[i],
            g = data[i + 1],
            b = data[i + 2];
          if (r > 150 && b < 110 && g < 120) red += 1;
          if (b > 150 && r < 110) blue += 1;
          if (g > 150 && r < 120 && b < 120) green += 1;
          if (r > 150 && g > 150 && b < 120) yellow += 1;
        }
        return {
          red: red / count,
          blue: blue / count,
          green: green / count,
          yellow: yellow / count,
        };
      });
      assert.ok(
        colours.green > 0.004 && colours.yellow > 0.004,
        `the new book's photograph is missing: ${JSON.stringify(colours)}`,
      );
      assert.ok(
        colours.red < 0.001 && colours.blue < 0.001,
        `the last book's photograph is still on the stage: ${JSON.stringify(colours)}`,
      );
      // Leaving the reader empties the stage as well.
      await p.evaluate(() => window.__flipvault.showHome());
      await p.waitForFunction(
        () => document.body.classList.contains("at-home"),
        null,
        {
          timeout: 20000,
        },
      );
      await p.waitForTimeout(600);
      const home = await p.evaluate(() => ({
        canvas: [
          document.querySelector("#pdfCanvas").width,
          document.querySelector("#pdfCanvas").height,
        ],
        preserve: [
          document.querySelector("#pdfPreserve").width,
          document.querySelector("#pdfPreserve").hidden,
        ],
        text: document.querySelector("#textLayer").childElementCount,
        film: document.querySelector("#filmstrip").childElementCount,
      }));
      assert.deepEqual(home.canvas, [1, 1], "the page canvas was left painted");
      assert.deepEqual(
        home.preserve,
        [1, true],
        "the picture layer was left painted",
      );
      assert.equal(home.text, 0, "the text layer kept its spans");
      assert.equal(home.film, 0, "the strip kept its buttons");
    })
  )
    pass("a new book starts from a blank stage");

  /* ── 1.1 what is a picture and what is paper ─────────────────────────── */
  if (
    await check(
      "greyscale art, white-paper covers and sliced drawings keep their ink",
      async () => {
        await importBook("preserve.pdf", "application/pdf", preservePages);
        await darkTheme();
        const turnTo = async (n) => {
          await p.evaluate((n) => window.__flipvault.go(n), n);
          await p.waitForFunction(
            (n) =>
              document.querySelector("#pageInput").value === String(n) &&
              document.querySelector("#loading").hidden,
            n,
            { timeout: 25000 },
          );
          await p.waitForTimeout(1600);
        };
        const layer = () =>
          p.evaluate(() => {
            const c = document.querySelector("#pdfPreserve");
            if (!c || c.hidden || c.width < 8) return { visible: false };
            const ctx = c.getContext("2d");
            const at = (fx, fy) => {
              const d = ctx.getImageData(
                Math.round(c.width * fx),
                Math.round(c.height * fy),
                1,
                1,
              ).data;
              return [d[0], d[1], d[2]];
            };
            let grey = 0,
              colour = 0,
              white = 0,
              count = 0;
            const data = ctx.getImageData(0, 0, c.width, c.height).data;
            for (let i = 0; i < data.length; i += 4 * 29) {
              // The layer is transparent except where a picture was kept.
              if (data[i + 3] < 10) continue;
              count += 1;
              const r = data[i],
                g = data[i + 1],
                b = data[i + 2];
              const spread = Math.max(r, g, b) - Math.min(r, g, b);
              const lum = 0.299 * r + 0.587 * g + 0.114 * b;
              if (spread <= 24 && lum > 35 && lum < 225) grey += 1;
              if (spread > 30) colour += 1;
              if (lum > 235) white += 1;
            }
            return {
              visible: true,
              grey: grey / count,
              colour: colour / count,
              white: white / count,
              centre: at(0.5, 0.5),
            };
          });
        // 1. a full-page pen-and-ink illustration: no colour in it at all, and
        //    it used to be inverted into a photo-negative.
        await turnTo(1);
        const art = await layer();
        assert.equal(art.visible, true, "the grayscale illustration is themed");
        assert.ok(
          art.grey > 0.5,
          `the illustration's midtones are missing: ${JSON.stringify(art)}`,
        );
        assert.ok(
          art.white < 0.2,
          `the illustration was pasted back as paper: ${JSON.stringify(art)}`,
        );
        // 2. a character cover on white paper.
        await turnTo(2);
        const cover = await layer();
        assert.equal(cover.visible, true, "the cover on white paper is themed");
        assert.ok(
          cover.colour > 0.02,
          `the cover lost its colours: ${JSON.stringify(cover)}`,
        );
        // 3. a flat word web: paper with one pale tint.
        await turnTo(3);
        const diagram = await layer();
        assert.equal(
          diagram.visible,
          false,
          `a flat diagram was preserved: ${JSON.stringify(diagram)}`,
        );
        // 4. a rasterised heading in a thin banner.
        await turnTo(4);
        assert.equal(
          (await layer()).visible,
          false,
          "a thin banner of type was preserved",
        );
        // 5. a margin graphic whose box lies over live body text.
        await turnTo(5);
        assert.equal(
          (await layer()).visible,
          false,
          "a margin block lying over body text was preserved",
        );
        // 6. one drawing sliced into twelve touching strips.
        await turnTo(6);
        const sliced = await layer();
        assert.equal(
          sliced.visible,
          true,
          "a sliced illustration was dropped strip by strip",
        );
        assert.ok(
          sliced.grey > 0.3,
          `the sliced illustration has no tones: ${JSON.stringify(sliced)}`,
        );
      },
    )
  )
    pass(
      "greyscale art, white-paper covers and sliced drawings keep their ink",
    );

  /* ── 3.1 the strip's rail ────────────────────────────────────────────── */
  if (
    await check("the strip's controls hide until a double-tap", async () => {
      await importBook("webtoon.pdf", "application/pdf", webtoon);
      await p.waitForFunction(
        () => document.querySelector("#scrollStack").hidden === false,
        null,
        { timeout: 25000 },
      );
      await p.waitForTimeout(800);
      const initial = await p.evaluate(() => ({
        layout: document.body.classList.contains("scroll-layout"),
        open: document.body.classList.contains("scroll-hud-open"),
        opacity: getComputedStyle(document.querySelector(".topbar")).opacity,
        thumbs: document.body.classList.contains("scroll-thumbs-open"),
        zoom: getComputedStyle(document.querySelector("#bookViewport"))
          .getPropertyValue("--scroll-zoom")
          .trim(),
      }));
      assert.equal(initial.layout, true, "the strip does not own the chrome");
      assert.equal(initial.open, false);
      assert.equal(initial.opacity, "0", "the rail is on screen by default");
      assert.equal(initial.thumbs, false);
      assert.equal(initial.zoom, "1");
      // A single tap is a tap on a page, not a request for controls.
      await p.mouse.click(200, 420);
      await p.waitForTimeout(400);
      assert.equal(
        await p.evaluate(() =>
          document.body.classList.contains("scroll-hud-open"),
        ),
        false,
        "one tap opened the rail",
      );
      // A double-tap is.
      await p.mouse.click(200, 420);
      await p.waitForTimeout(80);
      await p.mouse.click(200, 420);
      await p.waitForTimeout(500);
      const rail = await p.evaluate(() => {
        const bar = document.querySelector(".topbar");
        const box = bar.getBoundingClientRect();
        const buttons = [...bar.querySelectorAll("button")].filter(
          (el) => el.getBoundingClientRect().width > 0,
        );
        const boxes = buttons.map((el) => ({
          id: el.id,
          box: el.getBoundingClientRect(),
        }));
        let overlap = 0;
        for (let i = 0; i < boxes.length; i += 1)
          for (let j = i + 1; j < boxes.length; j += 1) {
            const a = boxes[i].box,
              b = boxes[j].box;
            if (
              a.left < b.right &&
              b.left < a.right &&
              a.top < b.bottom &&
              b.top < a.bottom
            )
              overlap += 1;
          }
        return {
          open: document.body.classList.contains("scroll-hud-open"),
          opacity: getComputedStyle(bar).opacity,
          right: box.right,
          width: box.width,
          height: box.height,
          viewport: innerWidth,
          ids: boxes.map((b) => b.id),
          overlap,
          zoom: getComputedStyle(document.querySelector("#bookViewport"))
            .getPropertyValue("--scroll-zoom")
            .trim(),
          inside: boxes.every(
            (b) => b.box.left >= box.left - 1 && b.box.right <= box.right + 1,
          ),
        };
      });
      assert.equal(rail.open, true, "a double-tap did not open the rail");
      assert.equal(rail.opacity, "1");
      assert.ok(
        rail.right >= rail.viewport - 24 && rail.width <= 72,
        `the rail is at ${rail.right} of ${rail.viewport}, ${rail.width} px wide`,
      );
      assert.ok(
        rail.height > rail.width,
        `the rail is a column, not a bar (${rail.width}×${rail.height})`,
      );
      assert.equal(rail.inside, true, "a rail button escaped the rail");
      assert.equal(rail.overlap, 0, "two rail buttons overlap");
      assert.ok(rail.ids.includes("scrollPageChip"));
      assert.ok(rail.ids.includes("focusTools"));
      assert.ok(rail.ids.includes("scrollThumbsBtn"));
      assert.equal(rail.zoom, "1", "the double-tap zoomed the strip");
      // Five seconds of not touching it and it is gone again.
      await p.waitForTimeout(5400);
      assert.equal(
        await p.evaluate(() =>
          document.body.classList.contains("scroll-hud-open"),
        ),
        false,
        "the rail never faded",
      );
    })
  )
    pass(
      "the strip's controls hide until a double-tap and fade after five seconds",
    );

  /* ── 3.3 navigation, seams and the strip's own layers ────────────────── */
  if (
    await check(
      "a key press in a strip scrolls it, it does not fold a page",
      async () => {
        await p.evaluate(() => window.__flipvault.go(1));
        await p.waitForTimeout(700);
        await p.keyboard.press("ArrowRight");
        await p.waitForFunction(
          () => document.querySelector("#pageInput").value === "2",
          null,
          { timeout: 15000 },
        );
        await p.waitForTimeout(700);
        const moved = await p.evaluate(() => ({
          top: document.querySelector("#scrollStack").scrollTop,
          page: window.__flipvault.page,
          curl: getComputedStyle(document.querySelector("#curlCanvas")).display,
          strip: document.body.dataset.strip,
          margin: getComputedStyle(
            document.querySelectorAll("#scrollStack .scroll-page")[1] ||
              document.body,
          ).marginTop,
          canvases: document.querySelectorAll(
            "#scrollStack canvas.scroll-highlights",
          ).length,
          overlays: document.querySelectorAll(
            '#scrollStack .scroll-page[data-page="1"] .text-layer',
          ).length,
        }));
        assert.ok(moved.top > 100, `the strip did not scroll (${moved.top})`);
        assert.equal(moved.page, 2);
        assert.equal(moved.curl, "none", "a fold was started in a strip");
        assert.equal(
          moved.strip,
          "on",
          "a strip kept a seam between its pages",
        );
        assert.equal(moved.margin, "0px", `the seam is ${moved.margin}`);
        assert.equal(
          moved.canvases,
          0,
          "the strip still allocates a highlight canvas per page",
        );
        assert.equal(moved.overlays, 1, "the slot has no text layer to select");
      },
    )
  )
    pass("a key press in a strip scrolls it, it does not fold a page");

  if (
    await check("a strip can search and highlight like a page", async () => {
      // Search first: the strip's own search layer has to receive the marks.
      await p.evaluate(() => document.querySelector("#focusSearch").click());
      await p.waitForFunction(
        () => !document.querySelector("#readerSearch").hidden,
        null,
        { timeout: 10000 },
      );
      await p.locator("#searchInput").fill("panel 3");
      await p.waitForTimeout(1200);
      const marked = await p.evaluate(() => ({
        hits: document.querySelectorAll(
          "#scrollStack .search-layer .search-rect",
        ).length,
        layers: document.querySelectorAll("#scrollStack .search-layer").length,
      }));
      assert.ok(marked.layers > 0, "no search layer was mounted");
      assert.ok(marked.hits > 0, "the search hit was not painted in the strip");
      await p.evaluate(() => document.querySelector("#closeSearch").click());
      // And a press-and-hold selects a word and saves a highlight.
      // A word has to be somewhere the dock and the page edge are not, so each
      // candidate is scrolled to the middle of the screen before it is used.
      const word = await p.evaluate(async () => {
        const slot = document.querySelector(
          '#scrollStack .scroll-page[data-page="2"]',
        );
        if (!slot) return null;
        const spans = [...slot.querySelectorAll(".text-layer span")];
        for (const span of spans) {
          if (!span.textContent.trim()) continue;
          span.scrollIntoView({ block: "center", behavior: "instant" });
          await new Promise((r) => setTimeout(r, 350));
          const box = span.getBoundingClientRect();
          const cy = box.top + box.height / 2;
          if (cy < 160 || cy > innerHeight - 180 || box.width < 6) continue;
          return {
            x: box.left + Math.min(10, Math.max(2, box.width / 2)),
            y: cy,
            text: span.textContent,
          };
        }
        return null;
      });
      if (!word) throw new Error("page 2 of the strip has no selectable text");
      await p.mouse.move(word.x, word.y);
      await p.mouse.down();
      await p.waitForTimeout(700);
      await p.mouse.up();
      await p.waitForFunction(
        () => document.querySelector("#selectionActions").hidden === false,
        null,
        { timeout: 8000 },
      );
      const selected = await p.evaluate(() => ({
        text: document.querySelector("#selectionCount").textContent,
        title: document.querySelector("#selectionCount").title,
      }));
      assert.match(
        selected.text,
        /^\d+w · \d+c$/,
        `the selection bar says ${JSON.stringify(selected)}`,
      );
      assert.ok(
        selected.title.trim().length > 0 &&
          word.text.includes(selected.title.trim()),
        `the selection picked “${selected.title}”, which is not in “${word.text}”`,
      );
      await p.evaluate(() =>
        document.querySelector("#highlightSelection").click(),
      );
      await p.waitForTimeout(900);
      const painted = await p.evaluate(
        () =>
          document.querySelectorAll(
            '#scrollStack .scroll-page[data-page="2"] .text-highlight[data-highlight]',
          ).length,
      );
      assert.ok(painted > 0, "the highlight was saved but not painted");
    })
  )
    pass("a strip can search and highlight like a page");

  if (
    await check(
      "the strip keeps five rasters and evicts the rest",
      async () => {
        await p.evaluate(() => window.__flipvault.go(5));
        await p.waitForTimeout(1200);
        await p.evaluate(() => window.__flipvault.go(1));
        await p.waitForTimeout(1200);
        const live = await p.evaluate(() => ({
          canvases: document.querySelectorAll(
            "#scrollStack canvas.scroll-canvas",
          ).length,
          page: window.__flipvault.page,
        }));
        assert.equal(live.page, 1);
        assert.ok(
          live.canvases <= 5,
          `${live.canvases} page rasters are alive at once`,
        );
      },
    )
  )
    pass("the strip keeps five rasters and evicts the rest");

  if (
    await check("no uncaught browser errors in the new features", () => {
      assert.deepEqual(errors, []);
    })
  )
    pass("no uncaught browser errors in the new features");
} finally {
  await browser.close();
}

console.log(`\n${passes.length} PASS, ${failures} FAIL`);
process.exit(failures ? 1 : 0);
