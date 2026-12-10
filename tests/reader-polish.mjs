import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { launch, waitUntil } from "./browser.mjs";
import { PDFDocument, rgb } from "pdf-lib";
mkdirSync("test-results", { recursive: true });

// A book whose pages are deliberately not the same shape: the reader sizes
// every page from its own aspect ratio, and this proves it.
async function otherBook(title, pages) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1)
    doc
      .addPage([595, 842])
      .drawText(`${title} ${i + 1}`, { x: 40, y: 780, size: 16 });
  return Buffer.from(await doc.save());
}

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

// A scan-like page for the margin-trimming checks: a block of content inside a
// generous white margin, plus a registration square in each corner. The squares
// are the whole point — a crop that hugs the outermost dark pixel would keep all
// four and trim nothing.
async function trimmedBook() {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i += 1) {
    const page = doc.addPage([595, 842]);
    // Registration squares: 8 pt of ink tucked into each corner, outside the
    // content block. A crop that hugs the outermost dark pixel keeps all four.
    for (const [x, y] of [
      [8, 8],
      [579, 8],
      [8, 826],
      [579, 826],
    ])
      page.drawRectangle({ x, y, width: 8, height: 8, color: rgb(0, 0, 0) });
    for (let line = 0; line < 7; line += 1)
      page.drawText(`Trimmed page ${i + 1}, line ${line + 1}`, {
        x: 110,
        y: 700 - line * 85,
        size: 24,
        color: rgb(0, 0, 0),
      });
  }
  return Buffer.from(await doc.save());
}

const fixture = await mixedBook();
const fixture64 = fixture.toString("base64");
// The two books the Android picker returns must differ from each other and from
// the fixture the reader section imports, or the catalog dedupes them by hash.
const nativePayloads = {
  "content://test/alpha.pdf": (await otherBook("alpha", 3)).toString("base64"),
  "content://test/beta.pdf": (await otherBook("beta", 5)).toString("base64"),
};
const trimFixture = await trimmedBook();
const browser = await launch();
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

const url = process.env.TEST_URL || "http://localhost:5173";
const NO_TOUR = () => {
  try {
    localStorage.setItem("flipvault.tutorialSeen", "1");
  } catch {}
};

// Only one context exists for the whole run: this headless build is a single
// process, and a second context takes the browser down with it.
const context = await browser.newContext({
  viewport: { width: 393, height: 830 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
  acceptDownloads: true,
});
await context.addInitScript(NO_TOUR);

async function settle(p) {
  await p.waitForFunction(
    () =>
      document.querySelector("#loading")?.hidden &&
      (document.body.classList.contains("at-home") ||
        document.querySelectorAll(".thumb").length > 0),
    null,
    { timeout: 40000 },
  );
  // The veil is a full-screen overlay now: it is down before the app resumes a
  // book and up again while that book opens, so "hidden" seen once proves
  // nothing. Wait until it stays down.
  await p.waitForTimeout(250);
  await p.waitForFunction(
    () => document.querySelector("#loading")?.hidden,
    null,
    { timeout: 40000 },
  );
}
/**
 * Click something that lives under the veil, waiting for the veil to settle
 * instead of losing 30 seconds to an intercepted click.
 */
async function tapUnder(p, selector) {
  await p.waitForFunction(() => document.querySelector("#loading")?.hidden);
  await p.waitForTimeout(200);
  await p
    .locator(selector)
    .click({ timeout: 15000 })
    .catch(async () => {
      await settle(p);
      await p.locator(selector).click({ timeout: 15000 });
    });
}

// ─── the Android picker, which is how a phone adds a book ──────────────────
async function nativePage(mode) {
  await context.addInitScript((payloads) => {
    window.__nativePayloads = payloads;
  }, nativePayloads);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.goto(url);
  await settle(page);
  await page.evaluate((impl) => {
    const C = window.Capacitor;
    C.isNativePlatform = () => true;
    C.getPlatform = () => "android";
    C.PluginHeaders = [
      {
        name: "SourceFiles",
        methods: ["pick", "stat", "persist", "release"].map((n) => ({
          name: n,
          rtype: "promise",
        })),
      },
    ];
    window.__nativeCalls = [];
    C.nativePromise = (plugin, method) => {
      window.__nativeCalls.push(method);
      if (method === "pick") {
        if (impl === "throw") return Promise.reject(new Error("bridge failed"));
        return Promise.resolve({
          files: [
            {
              uri: "content://test/alpha.pdf",
              name: "alpha.pdf",
              size: 8,
              persisted: true,
            },
            {
              uri: "content://test/beta.pdf",
              name: "beta.pdf",
              size: 8,
              persisted: true,
            },
          ],
        });
      }
      if (method === "stat")
        return Promise.resolve({ exists: true, size: 8, name: "x.pdf" });
      if (method === "persist") return Promise.resolve({ persisted: true });
      return Promise.resolve({});
    };
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const href = typeof input === "string" ? input : input?.url || "";
      const match = Object.keys(window.__nativePayloads || {}).find((key) =>
        href.includes(key),
      );
      if (match) {
        const binary = atob(window.__nativePayloads[match]);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1)
          bytes[i] = binary.charCodeAt(i);
        return Promise.resolve(new Response(bytes, { status: 200 }));
      }
      return original(input, init);
    };
  }, mode);
  return { page, pageErrors };
}

// ─── the reader, on a phone ────────────────────────────────────────────────
const p = await context.newPage(),
  errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const cdp = await context.newCDPSession(p);
const touch = (type, points) =>
  cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
const waitPage = (n) =>
  p.waitForFunction(
    (n) =>
      document.querySelector("#pageInput").value === String(n) &&
      document.querySelector("#loading").hidden,
    n,
    { timeout: 30000 },
  );

try {
  await p.goto(url);
  await settle(p);
  await p.locator("#pdfFile").setInputFiles({
    name: "shapes.pdf",
    mimeType: "application/pdf",
    buffer: fixture,
  });
  await p.waitForFunction(
    () => !document.body.classList.contains("at-home"),
    null,
    {
      timeout: 40000,
    },
  );
  await settle(p);
  await waitPage(1);
  pass("mixed-page-size book opened");

  // ─── a page turn is a page turn, not half a second of animation ─────────
  await p.evaluate(() => {
    window.__veil = [];
    const el = document.querySelector("#loading");
    const sample = () => {
      if (!el.hidden) window.__veil.push(el.textContent.trim());
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    window.__turns = [];
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        const t0 = performance.now();
        const before = +document.querySelector("#rightPage").dataset.page;
        const wait = () => {
          if (+document.querySelector("#rightPage").dataset.page !== before)
            window.__turns.push(performance.now() - t0);
          else requestAnimationFrame(wait);
        };
        requestAnimationFrame(wait);
      },
      true,
    );
  });
  // Warm up: the very first turn of a freshly opened book also builds the
  // neighbour's raster, which is not what this measurement is about.
  for (let i = 0; i < 2; i++) {
    await p.keyboard.press("ArrowRight");
    await p.waitForTimeout(400);
  }
  await p.evaluate(() => {
    window.__turns = [];
  });
  for (let i = 0; i < 5; i++) {
    await p.keyboard.press("ArrowRight");
    await p.waitForTimeout(400);
  }
  await p.waitForTimeout(400);
  const veil = await p.evaluate(() => window.__veil);
  const turns = await p.evaluate(() => window.__turns);
  if (
    await check("page turns never raise the veil", () => {
      assert.deepEqual(
        veil,
        [],
        `veil frames during a turn: ${veil.join(" | ")}`,
      );
    })
  )
    pass("page turns never raise the veil or a stale import label");
  if (
    await check("a page turn lands in a few milliseconds", () => {
      assert.ok(turns.length >= 4, `only ${turns.length} turns measured`);
      const sorted = [...turns].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      assert.ok(
        median < 150,
        `median turn ${median.toFixed(0)} ms (${turns
          .map((t) => t.toFixed(0))
          .join(", ")})`,
      );
    })
  )
    pass(`page turns land in ${turns.map((t) => t.toFixed(0)).join("/")} ms`);

  const label = await p.locator("#loading").textContent();
  if (
    await check("import label is scoped to the import", () => {
      assert.ok(
        !/Reading .* on this device/.test(label),
        `stale label still in the DOM: ${label.trim()}`,
      );
    })
  )
    pass("“Reading … on this device” stays inside the import");

  // ─── each page keeps its own shape ──────────────────────────────────────
  for (let i = 0; i < 8; i++) {
    await p.keyboard.press("ArrowLeft");
    await p.waitForTimeout(250);
  }
  await waitPage(1);
  const shapes = [];
  for (const n of [1, 2, 3]) {
    if (n > 1) {
      await p.keyboard.press("ArrowRight");
      await waitPage(n);
    }
    await p.waitForTimeout(500);
    shapes.push(
      await p.evaluate(() => {
        const c = document.querySelector("#pdfCanvas");
        const box = c.getBoundingClientRect();
        return {
          page: +document.querySelector("#pageInput").value,
          css: box.width / box.height,
          raster: c.width / c.height,
        };
      }),
    );
  }
  if (
    await check("each page is fitted to its own aspect ratio", () => {
      const expected = [595 / 842, 400 / 900, 300 / 600];
      shapes.forEach((s, i) => {
        assert.equal(s.page, i + 1, "measured the wrong page");
        assert.ok(
          Math.abs(s.css - expected[i]) < 0.02,
          `page ${s.page}: css aspect ${s.css.toFixed(3)} vs ${expected[
            i
          ].toFixed(3)}`,
        );
        assert.ok(
          Math.abs(s.raster - s.css) < 0.02,
          `page ${s.page}: raster aspect ${s.raster.toFixed(
            3,
          )} disagrees with css ${s.css.toFixed(3)}`,
        );
      });
    })
  )
    pass("pages 1–3 of a mixed-size book all land at their own shape");

  // ─── the thumbnail strip stays where it is, numbers and all ─────────────
  await p.waitForTimeout(4600); // past the idle timer
  const strip = await p.evaluate(() => {
    const panel = document.querySelector(".bottom-panel");
    const film = document.querySelector("#filmstrip");
    const number = document.querySelector(".thumb-number");
    const filmBox = film.getBoundingClientRect();
    const numBox = number.getBoundingClientRect();
    return {
      idle: document.body.classList.contains("hud-idle"),
      opacity: +getComputedStyle(panel).opacity,
      pointer: getComputedStyle(panel).pointerEvents,
      stripH: filmBox.height,
      numberText: number.textContent,
      numberSize: parseFloat(getComputedStyle(number).fontSize),
      numberClipped: numBox.bottom > filmBox.bottom + 1,
      numberVisible: numBox.height > 0 && numBox.width > 0,
    };
  });
  if (
    await check("thumbnails stay pinned and keep their page numbers", () => {
      assert.ok(strip.idle, "reader never went idle");
      assert.equal(strip.opacity, 1, "thumbnail strip faded out");
      assert.equal(
        strip.pointer,
        "auto",
        "thumbnail strip stopped taking taps",
      );
      assert.ok(strip.stripH > 0, "thumbnail strip has no height");
      assert.match(
        strip.numberText,
        /^\d+$/,
        "no page number on the thumbnail",
      );
      assert.ok(strip.numberSize >= 9, `number is ${strip.numberSize}px`);
      assert.ok(!strip.numberClipped, "page number is clipped by the strip");
      assert.ok(strip.numberVisible, "page number has no box");
    })
  )
    pass("thumbnail strip stays visible when idle, page numbers legible");

  // ─── a swipe does not wake the chrome; a tap does ───────────────────────
  await p.keyboard.press("ArrowLeft");
  await waitPage(2);
  await p.waitForTimeout(4300);
  const idleNow = () =>
    p.evaluate(() => document.body.classList.contains("hud-idle"));
  const before = await idleNow();
  await touch("touchStart", [{ x: 330, y: 420 }]);
  await touch("touchMove", [{ x: 240, y: 422 }]);
  await touch("touchMove", [{ x: 120, y: 424 }]);
  await touch("touchEnd", []);
  await waitPage(3);
  await p.waitForTimeout(400);
  const afterSwipe = await idleNow();
  if (
    await check("a swipe turns the page without waking the chrome", () => {
      assert.ok(before, "chrome was not idle before the swipe");
      assert.ok(afterSwipe, "the swipe woke the chrome");
    })
  )
    pass("swipe turns the page and leaves the chrome asleep");

  await touch("touchStart", [{ x: 200, y: 430 }]);
  await touch("touchEnd", []);
  await p.waitForTimeout(300);
  const afterTap = await idleNow();
  if (
    await check("a deliberate tap wakes the chrome", () => {
      assert.equal(afterTap, false, "tap did not wake the chrome");
    })
  )
    pass("a non-drag tap brings the chrome back");

  // ─── a linked book exports through its source bytes ─────────────────────
  await p.evaluate(async (b64) => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open("FlipVaultDB");
      request.onsuccess = () => resolve(request.result);
    });
    const record = await new Promise((resolve) => {
      const request = db
        .transaction("pdfFiles")
        .objectStore("pdfFiles")
        .getAll();
      request.onsuccess = () =>
        resolve(request.result.find((b) => b.title === "shapes"));
    });
    record.source = {
      kind: "uri",
      uri: "content://test/shapes.pdf",
      name: "shapes.pdf",
    };
    delete record.data;
    await new Promise((resolve) => {
      const request = db
        .transaction("pdfFiles", "readwrite")
        .objectStore("pdfFiles")
        .put(record);
      request.onsuccess = () => resolve();
    });
    window.__linkedBytes = b64;
  }, fixture64);
  await p.addInitScript((b64) => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const href = typeof input === "string" ? input : input?.url || "";
      if (href.startsWith("content://")) {
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1)
          bytes[i] = binary.charCodeAt(i);
        return Promise.resolve(new Response(bytes, { status: 200 }));
      }
      return original(input, init);
    };
  }, fixture64);
  await p.reload();
  await settle(p);
  if (await p.evaluate(() => document.body.classList.contains("at-home"))) {
    await p
      .locator(".home-book", { hasText: "shapes" })
      .locator("button.home-book-open")
      .first()
      .click();
    await p.waitForFunction(
      () => !document.body.classList.contains("at-home"),
      null,
      { timeout: 30000 },
    );
  }
  // A linked book opens in a few hundred ms; the veil is the only thing that
  // has to come down before the export taps, and waiting for it from Node keeps
  // a stalled in-page poller from failing an open that already succeeded.
  await waitUntil(p, () => document.querySelector("#loading").hidden, {
    label: "the veil to come down after a linked open",
  });
  // A rejected event wait is a crash, not a message, if it lands while the test
  // is busy elsewhere: hold its outcome and report it where it is awaited.
  const downloadPromise = p
    .waitForEvent("download", { timeout: 60000 })
    .then((download) => ({ ok: true, download }))
    .catch((error) => ({ ok: false, error }));
  await p.evaluate(() => document.querySelector("#export").click());
  await waitUntil(p, () => document.querySelector("#exportPDF") !== null, {
    label: "the export menu to open",
  });
  await p.evaluate(() => document.querySelector("#exportPDF").click());
  const handed = await downloadPromise;
  if (!handed.ok) throw handed.error;
  const download = handed.download;
  const exported = await PDFDocument.load(
    new Uint8Array(await readFile(await download.path())),
  );
  if (
    await check("a linked book exports from its source bytes", () => {
      assert.equal(exported.getPageCount(), 10);
    })
  )
    pass("annotated export reads a linked book through readBookBytes");

  // The notes/highlights panel must be one deliberate tap away, and every entry
  // must name its page. On a phone the rail is hidden, so the topbar control and
  // the reader-tools tile are the two ways in.
  await p.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("FlipVaultDB");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise((resolve, reject) => {
      const request = db
        .transaction("readingState")
        .objectStore("readingState")
        .getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const row = rows[0];
    if (!row) return;
    row.paperclips = [
      {
        id: "c1",
        page: 2,
        edge: "top",
        color: "#c9dda6",
        note: "A clipped thought",
        quote: "Hello page 2",
      },
    ];
    row.textHighlights = {
      2: [{ id: "h1", text: "Hello page 2 lorem ipsum", color: "#f2d16b" }],
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction("readingState", "readwrite");
      tx.objectStore("readingState").put(row);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  });
  await p.reload();
  await p.waitForFunction(
    () => document.querySelector("#loading")?.hidden,
    null,
    {
      timeout: 30000,
    },
  );
  await settle(p);
  await p.waitForTimeout(1600);
  await p.mouse.click(196, 420);
  await p.waitForTimeout(600);
  await tapUnder(p, "#clipsTop");
  await p.waitForTimeout(700);
  const notes = await p.evaluate(() => ({
    open: !document.querySelector("#drawer").hidden,
    cards: [...document.querySelectorAll("#drawer .note-card")].map((card) =>
      (card.querySelector("small")?.textContent || "").trim(),
    ),
  }));
  if (
    await check(
      "notes & highlights open in one tap, each entry names its page",
      () => {
        assert.ok(notes.open, "the panel did not open");
        assert.equal(
          notes.cards.length,
          2,
          `saw ${notes.cards.length} entries`,
        );
        for (const label of notes.cards)
          assert.match(
            label,
            /^PAGE \d+/,
            `entry lost its page number: ${label}`,
          );
      },
    )
  )
    pass("notes & highlights open in one tap, each entry names its page");
  {
    await p.evaluate(() => document.querySelector("#closeDrawer").click());
    await p.waitForTimeout(400);
    await p.evaluate(() => document.querySelector("#focusTools").click());
    await p.waitForTimeout(600);
    const tile = await p.evaluate(() => {
      const el = document.querySelector("#toolClips");
      if (!el) return false;
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    });
    if (
      await check("reader tools offers the same entry on a phone", () =>
        assert.ok(tile),
      )
    ) {
      await p.evaluate(() => document.querySelector("#toolClips").click());
      await p.waitForTimeout(700);
      const opened = await p.evaluate(
        () => !document.querySelector("#drawer").hidden,
      );
      if (
        await check("the reader-tools entry really reveals the panel", () =>
          assert.ok(opened, "reader tools tile did not open the panel"),
        )
      )
        pass("reader tools offers the notes entry on a phone, and it opens");

      await p.evaluate(() => document.querySelector("#closeDrawer").click());
    }
  }

  // ─── 1.8.4: focus mode, the shutter, trimmed margins and warm paper ─────
  {
    const closeAll = async () => {
      await p.evaluate(() => {
        document.querySelector("#popover").hidden = true;
        document.querySelector("#focusPanel").hidden = true;
        document.querySelector("#drawer").hidden = true;
        document.querySelector("#drawerBackdrop").hidden = true;
      });
      await p.waitForTimeout(150);
    };
    const setFocus = async (on) => {
      const now = await p.evaluate(() =>
        document.body.classList.contains("focus-mode"),
      );
      if (now === on) return;
      await p.evaluate(() => document.querySelector("#focus").click());
      await p.waitForFunction(
        (want) => document.body.classList.contains("focus-mode") === want,
        on,
        { timeout: 20000 },
      );
      await p.waitForTimeout(700);
    };
    const bookHash = () =>
      p.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
          const request = indexedDB.open("FlipVaultDB");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const books = await new Promise((resolve, reject) => {
          const request = db
            .transaction("pdfFiles")
            .objectStore("pdfFiles")
            .getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        return books.find((b) => b.title === "margins")?.pdfHash || null;
      });
    // Everything the trim checks need, measured in one trip: the page box, the
    // text on it, the saved highlight, and whether the corner registration
    // squares are still on screen.
    const measure = () =>
      p.evaluate(() => {
        const page = document.querySelector("#rightPage");
        const canvas = document.querySelector("#pdfCanvas");
        const pageBox = page.getBoundingClientRect();
        const spans = [...document.querySelectorAll("#textLayer span")]
          .map((s) => s.getBoundingClientRect())
          .filter((b) => b.width > 0 && b.height > 0);
        const union = spans.length
          ? spans.reduce(
              (a, b) => ({
                left: Math.min(a.left, b.left),
                top: Math.min(a.top, b.top),
                right: Math.max(a.right, b.right),
                bottom: Math.max(a.bottom, b.bottom),
              }),
              {
                left: Infinity,
                top: Infinity,
                right: -Infinity,
                bottom: -Infinity,
              },
            )
          : null;
        const mark = document
          .querySelector(".text-highlight")
          ?.getBoundingClientRect();
        const ctx = canvas.getContext("2d");
        const { data, width, height } = ctx.getImageData(
          0,
          0,
          canvas.width,
          canvas.height,
        );
        // Ink, ignoring the outer 5% of the sheet where the registration
        // squares live, in canvas pixels. A trimmed sheet has no outer band
        // left to ignore: its canvas *is* the content.
        const trimmed = document.body.classList.contains("trim-margins");
        const insetX = trimmed ? 0 : Math.round(width * 0.05),
          insetY = trimmed ? 0 : Math.round(height * 0.05);
        let minX = Infinity,
          minY = Infinity,
          maxX = -1,
          maxY = -1;
        for (let y = insetY; y < height - insetY; y += 2)
          for (let x = insetX; x < width - insetX; x += 2) {
            const i = (y * width + x) * 4;
            if (
              0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2] >
              150
            )
              continue;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        const toCss = (x, y) => ({
          x: pageBox.left + (x / width) * pageBox.width,
          y: pageBox.top + (y / height) * pageBox.height,
        });
        const topLeft = maxX < 0 ? null : toCss(minX, minY);
        const bottomRight = maxX < 0 ? null : toCss(maxX + 1, maxY + 1);
        const probe = (x, y) => {
          const px = Math.round(x * width),
            py = Math.round(y * height),
            size = Math.max(2, Math.round(width * 0.04));
          const slice = ctx.getImageData(
            Math.min(px, width - size),
            Math.min(py, height - size),
            size,
            size,
          ).data;
          let dark = 0;
          for (let i = 0; i < slice.length; i += 4)
            if (
              0.299 * slice[i] + 0.587 * slice[i + 1] + 0.114 * slice[i + 2] <
              150
            )
              dark += 1;
          return dark;
        };
        return {
          trim: document.body.classList.contains("trim-margins"),
          page: {
            w: pageBox.width,
            h: pageBox.height,
            aspect: pageBox.width / pageBox.height,
            left: pageBox.left,
            top: pageBox.top,
            right: pageBox.right,
            bottom: pageBox.bottom,
          },
          text: union
            ? { h: union.bottom - union.top, w: union.right - union.left }
            : null,
          mark: mark
            ? {
                left: mark.left,
                top: mark.top,
                right: mark.right,
                bottom: mark.bottom,
              }
            : null,
          ink: topLeft
            ? {
                left: topLeft.x,
                top: topLeft.y,
                right: bottomRight.x,
                bottom: bottomRight.y,
                // The same box, expressed against the whole page: what a
                // highlight saved without trimming would use.
                norm: {
                  x: minX / width,
                  y: minY / height,
                  w: (maxX + 1 - minX) / width,
                  h: (maxY + 1 - minY) / height,
                },
              }
            : null,
          corners: [
            probe(0, 0),
            probe(0.96, 0),
            probe(0, 0.96),
            probe(0.96, 0.96),
          ],
        };
      });

    await closeAll();
    await p.locator("#pdfFile").setInputFiles({
      name: "margins.pdf",
      mimeType: "application/pdf",
      buffer: trimFixture,
    });
    await p.waitForFunction(
      () => document.querySelector("#bookTitle").textContent === "margins",
      null,
      { timeout: 40000 },
    );
    await settle(p);
    await waitPage(1);
    await p.waitForTimeout(1200);
    pass("a scanned-looking book with corner registration squares opened");

    const plain = await measure();
    if (
      await check(
        "an untrimmed page keeps its margins and its corner marks",
        () => {
          assert.equal(plain.trim, false, "trimming was on by default");
          assert.ok(
            Math.abs(plain.page.aspect - 595 / 842) < 0.03,
            `page aspect ${plain.page.aspect.toFixed(3)} is not the paper's`,
          );
          assert.ok(
            plain.corners.every((dark) => dark > 0),
            `corner squares not visible: ${plain.corners.join(",")}`,
          );
          assert.ok(plain.ink, "no ink found on the page at all");
        },
      )
    )
      pass("margins are kept by default, registration squares and all");

    // Save a highlight over exactly what the page shows as ink, in whole-page
    // coordinates — which, untrimmed, is what the ink is.
    const hash = await bookHash();
    await p.evaluate(
      async ({ hash, rect }) => {
        const db = await new Promise((resolve, reject) => {
          const request = indexedDB.open("FlipVaultDB");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const rows = await new Promise((resolve, reject) => {
          const request = db
            .transaction("readingState")
            .objectStore("readingState")
            .getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const row = {
          ...(rows[0] || {}),
          pdfHash: hash,
          lastPage: 1,
          paperclips: [],
          textHighlights: {
            1: [
              {
                id: "h-184",
                color: "#f2d16b",
                text: "Trimmed page 1",
                rects: [rect],
                createdAt: Date.now(),
              },
            ],
          },
        };
        await new Promise((resolve, reject) => {
          const tx = db.transaction("readingState", "readwrite");
          tx.objectStore("readingState").put(row);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      },
      { hash, rect: plain.ink.norm },
    );
    await p.reload();
    await settle(p);
    if (await p.evaluate(() => document.body.classList.contains("at-home"))) {
      await p.locator(".home-book", { hasText: "margins" }).first().click();
      await p.waitForFunction(
        () => !document.body.classList.contains("at-home"),
        null,
        { timeout: 30000 },
      );
      await settle(p);
    }
    await waitPage(1);
    await p.waitForTimeout(1400);
    const saved = await measure();
    if (
      await check(
        "the saved highlight lands on the ink it was drawn over",
        () => {
          assert.ok(saved.mark && saved.ink, "no highlight or no ink");
          const close = (a, b) => Math.abs(a - b) < 12;
          assert.ok(
            close(saved.mark.left, saved.ink.left) &&
              close(saved.mark.top, saved.ink.top) &&
              close(saved.mark.right, saved.ink.right) &&
              close(saved.mark.bottom, saved.ink.bottom),
            `highlight ${JSON.stringify(saved.mark)} vs ink ${JSON.stringify(saved.ink)}`,
          );
        },
      )
    )
      pass("a saved highlight sits exactly on the text it marks");

    // Turn trimming on the way a reader would.
    await p.evaluate(() => document.querySelector("#theme").click());
    await p.waitForTimeout(400);
    await p.evaluate(() => {
      const box = document.querySelector("#trimMargins");
      box.checked = true;
      box.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await p.waitForTimeout(1600);
    await p.evaluate(() => {
      document.querySelector("#popover").hidden = true;
    });
    await p.waitForTimeout(600);
    const trimmed = await measure();
    if (
      await check(
        "trimming the margins magnifies the page and drops the marks",
        () => {
          assert.equal(trimmed.trim, true, "the trim setting never took");
          assert.ok(
            trimmed.page.aspect < plain.page.aspect - 0.02,
            `trimmed aspect ${trimmed.page.aspect.toFixed(3)} vs paper ${plain.page.aspect.toFixed(3)}`,
          );
          assert.ok(
            trimmed.corners.every((dark) => dark === 0),
            `registration squares survived the crop: ${trimmed.corners.join(",")}`,
          );
          assert.ok(
            trimmed.text && saved.text && trimmed.text.h > saved.text.h * 1.05,
            `text did not grow: ${saved.text?.h.toFixed(1)} → ${trimmed.text?.h.toFixed(1)} px`,
          );
        },
      )
    )
      pass(
        `trimming grows the text ${((trimmed.text.h / saved.text.h - 1) * 100).toFixed(0)}% and hides the corner marks`,
      );
    if (
      await check(
        "a highlight saved untrimmed stays on its words when trimmed",
        () => {
          const { mark, ink, page } = trimmed;
          assert.ok(mark && ink, "no highlight or no ink to compare");
          const close = (a, b) => Math.abs(a - b) < 12;
          assert.ok(
            close(mark.left, ink.left) &&
              close(mark.top, ink.top) &&
              close(mark.right, ink.right) &&
              close(mark.bottom, ink.bottom),
            `highlight ${JSON.stringify(mark)} does not cover the block ${JSON.stringify(ink)}`,
          );
          assert.ok(
            mark.left >= page.left - 2 && mark.right <= page.right + 2,
            "the highlight slid outside the page",
          );
        },
      )
    )
      pass("a highlight saved against the whole page stays on its words");

    // ─── warm paper: sepia must not be a lightbox ─────────────────────────
    await p.evaluate(() => document.querySelector("#theme").click());
    await p.waitForTimeout(400);
    await p.evaluate(() =>
      document.querySelector('#popover [data-theme="sepia"]').click(),
    );
    await p.waitForTimeout(500);
    const sepia = await p.evaluate(() => {
      const canvas = document.querySelector(".page > canvas:first-child");
      const filter = getComputedStyle(canvas).filter;
      const probe = document.createElement("canvas");
      probe.width = 2;
      probe.height = 2;
      const ctx = probe.getContext("2d");
      ctx.filter = filter;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, 2, 2);
      const pixel = ctx.getImageData(0, 0, 1, 1).data;
      return { filter, r: pixel[0], g: pixel[1], b: pixel[2] };
    });
    if (
      await check("sepia turns white into dim warm paper", () => {
        assert.match(
          sepia.filter,
          /brightness\(0\.72\) sepia\(0\.58\) saturate\(1\.25\) contrast\(0\.94\)/,
        );
        assert.ok(
          sepia.r > sepia.g && sepia.g > sepia.b,
          `white became rgb(${sepia.r},${sepia.g},${sepia.b}) - not warm`,
        );
        assert.ok(sepia.r <= 230, `white is still ${sepia.r} - too bright`);
        assert.ok(
          sepia.r - sepia.b >= 40,
          `only ${sepia.r - sepia.b} of warmth between red and blue`,
        );
      })
    )
      pass(`sepia white → rgb(${sepia.r},${sepia.g},${sepia.b})`);
    await p.evaluate(() => document.querySelector("#theme").click());
    await p.waitForTimeout(300);
    await p.evaluate(() =>
      document.querySelector('#popover [data-theme="original"]').click(),
    );
    await p.waitForTimeout(300);

    // ─── the study summary keeps its pages the size of paper ─────────────
    await closeAll();
    const studyDownload = p
      .waitForEvent("download", { timeout: 60000 })
      .then((download) => ({ ok: true, download }))
      .catch((error) => ({ ok: false, error }));
    await p.evaluate(() => document.querySelector("#export").click());
    await waitUntil(p, () => document.querySelector("#studyPDF") !== null, {
      label: "the study summary menu to open",
    });
    await p.evaluate(() => document.querySelector("#studyPDF").click());
    const handedStudy = await studyDownload;
    if (!handedStudy.ok) throw handedStudy.error;
    const study = handedStudy.download;
    const studyPdf = await PDFDocument.load(
      new Uint8Array(await readFile(await study.path())),
    );
    if (
      await check(
        "study summary pages are real pages, not 1×66 pt slivers",
        () => {
          assert.ok(studyPdf.getPageCount() >= 1, "the summary has no pages");
          for (const [index, page] of studyPdf.getPages().entries()) {
            const { width, height } = page.getSize();
            assert.ok(
              width > 200 && height > 200,
              `page ${index + 1} is ${width}×${height} pt`,
            );
          }
        },
      )
    )
      pass(
        `study summary page is ${studyPdf.getPages()[0].getSize().width.toFixed(0)}×${studyPdf
          .getPages()[0]
          .getSize()
          .height.toFixed(0)} pt`,
      );

    // ─── the shutter: closing it gives the page the room ──────────────────
    // A page is only ever as tall as its own width allows on a phone, so this
    // needs a viewport where height is the binding side.
    await setFocus(false);
    await p.setViewportSize({ width: 900, height: 820 });
    await p.waitForTimeout(1200);
    const shutterOpen = () =>
      p.evaluate(() => ({
        hidden: document.querySelector("#filmstrip").hidden,
        height: document.querySelector("#rightPage").getBoundingClientRect()
          .height,
        width: document.querySelector("#rightPage").getBoundingClientRect()
          .width,
      }));
    await p.evaluate(() => {
      const strip = document.querySelector("#filmstrip");
      if (strip.hidden) document.querySelector("#filmToggle").click();
    });
    await p.waitForTimeout(1200);
    const openShutter = await shutterOpen();
    await p.evaluate(() => document.querySelector("#filmToggle").click());
    await p.waitForTimeout(1400);
    const shuttered = await shutterOpen();
    const storedShutter = await p.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("FlipVaultDB");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return new Promise((resolve, reject) => {
        const request = db
          .transaction("settings")
          .objectStore("settings")
          .get("filmstripCollapsed");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    });
    if (
      await check(
        "shutting the thumbnail shutter grows the page and sticks",
        () => {
          assert.equal(
            openShutter.hidden,
            false,
            "the shutter was already shut",
          );
          assert.equal(shuttered.hidden, true, "the shutter stayed open");
          assert.equal(
            storedShutter,
            true,
            "the shutter state was not remembered",
          );
          assert.ok(
            shuttered.height > openShutter.height + 8,
            `page is ${shuttered.height.toFixed(0)} px, was ${openShutter.height.toFixed(0)} px`,
          );
        },
      )
    )
      pass(
        `shutting the shutter grows the page by ${(shuttered.height - openShutter.height).toFixed(0)} px`,
      );
    await p.evaluate(() => document.querySelector("#filmToggle").click());
    await p.setViewportSize({ width: 393, height: 830 });
    await p.waitForTimeout(1000);

    // ─── focus mode is edge to edge, and its panels stay reachable ────────
    await closeAll();
    const plainWidth = await p.evaluate(
      () => document.querySelector("#rightPage").getBoundingClientRect().width,
    );
    await setFocus(true);
    const focus = await p.evaluate(() => ({
      padding: getComputedStyle(document.querySelector("main")).padding,
      width: document.querySelector("#rightPage").getBoundingClientRect().width,
    }));
    await p.evaluate(() => document.querySelector("#clips").click());
    await p.waitForFunction(() => !document.querySelector("#drawer").hidden);
    await p.waitForTimeout(500);
    const close = await p.evaluate(() => {
      const button = document.querySelector("#closeDrawer");
      const box = button.getBoundingClientRect();
      const x = box.left + box.width / 2,
        y = box.top + box.height / 2;
      const hit = document.elementFromPoint(x, y);
      const head = document.querySelector(".drawer-head");
      const style = getComputedStyle(head);
      return {
        width: box.width,
        height: box.height,
        left: box.left,
        top: box.top,
        right: box.right,
        onTop: hit === button || button.contains(hit),
        hit: hit?.id || hit?.className || hit?.tagName || "nothing",
        gap: style.justifyContent,
        paddingTop: style.paddingTop,
      };
    });
    if (
      await check(
        "the drawer's close button is reachable in focus mode",
        () => {
          assert.match(focus.padding, /^0px/, `main padding ${focus.padding}`);
          assert.ok(
            focus.width >= plainWidth - 1,
            `the page got narrower in focus mode: ${plainWidth.toFixed(0)} → ${focus.width.toFixed(0)}`,
          );
          assert.ok(
            close.width >= 30 && close.height >= 30,
            `close button is ${close.width}×${close.height}`,
          );
          assert.ok(
            close.top >= 0 && close.right <= 394 && close.left >= 0,
            `close button sits at ${close.left.toFixed(0)},${close.top.toFixed(0)}`,
          );
          assert.ok(
            close.onTop,
            `something else is on top of the close button: ${close.hit}`,
          );
          assert.equal(close.gap, "space-between");
        },
      )
    )
      pass(
        "focus mode is edge to edge and its drawer closes from the top right",
      );
    await p.evaluate(() => document.querySelector("#closeDrawer").click());
    await setFocus(false);
    await p.waitForTimeout(400);

    // ─── a fresh install still gets its reading rooms ────────────────────
    // "Never chosen" is what a fresh install looks like: the settings key is
    // simply absent, which is exactly what this deletes.
    await p.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("FlipVaultDB");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction("settings", "readwrite");
        tx.objectStore("settings").delete("backgroundLibrary");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    });
    await p.reload();
    await settle(p);
    await p.waitForTimeout(900);
    const fresh = await p.evaluate(() => ({
      home: getComputedStyle(document.documentElement).getPropertyValue(
        "--home-art",
      ),
      reader: getComputedStyle(document.documentElement).getPropertyValue(
        "--reader-art",
      ),
    }));
    if (
      await check(
        "a fresh install opens onto the built-in reading rooms",
        () => {
          assert.match(fresh.home, /url\(/, "the library has no artwork");
          assert.match(
            fresh.reader,
            /url\(/,
            "the reading room has no artwork",
          );
        },
      )
    )
      pass("a fresh install defaults to the candlelit stacks and the oak desk");
    // "No background" is a choice, not an absence: it is made the way a reader
    // makes it, by tapping the tile, and it has to survive a restart.
    await p.locator("#focusTools").click();
    await p.locator("#toolBackground").click();
    await p.waitForFunction(() => document.querySelector("#dialog")?.open);
    await p.locator("#backgroundGrid .background-none").click();
    await p.waitForTimeout(250);
    // The library keeps its own choice, so it gets its own "No background".
    await p.locator("#artworkForHome").click();
    await p.waitForFunction(() => document.querySelector("#dialog")?.open);
    await p.locator("#backgroundGrid .background-none").click();
    await p.waitForTimeout(250);
    await p.locator("#closeBackgrounds").click();
    await p.waitForTimeout(250);
    await p.reload();
    await settle(p);
    await p.waitForTimeout(900);
    const refused = await p.evaluate(() => ({
      home: getComputedStyle(document.documentElement).getPropertyValue(
        "--home-art",
      ),
      reader: getComputedStyle(document.documentElement).getPropertyValue(
        "--reader-art",
      ),
    }));
    if (
      await check(
        "choosing no background keeps the app plain after a restart",
        () => {
          assert.equal(refused.home.trim(), "none");
          assert.equal(refused.reader.trim(), "none");
        },
      )
    )
      pass("an explicit “no background” survives a restart as plain paper");
  }

  if (
    await check("no uncaught browser errors", () => {
      assert.deepEqual(errors, []);
    })
  )
    pass("no uncaught browser errors in the reader");
  {
    const { page, pageErrors } = await nativePage("files");
    const chooser = page
      .waitForEvent("filechooser", { timeout: 3000 })
      .then(() => true)
      .catch(() => false);
    await page.locator("#homeImport").click();
    await page
      .waitForFunction(
        () => document.querySelectorAll("#homeGrid .home-book").length >= 2,
        null,
        { timeout: 30000 },
      )
      .catch(() => {});
    await page
      .waitForFunction(
        () => document.querySelector("#bookTitle").textContent === "alpha",
        null,
        { timeout: 20000 },
      )
      .catch(() => {});
    const imported = await page.evaluate(() => ({
      books: document.querySelectorAll("#homeGrid .home-book").length,
      calls: window.__nativeCalls,
      title: document.querySelector("#bookTitle").textContent,
    }));
    const alsoFallback = await chooser;
    if (
      await check("the Android picker really adds books", () => {
        assert.ok(imported.calls.includes("pick"), "pick was never called");
        assert.ok(imported.books >= 2, `imported ${imported.books} books`);
        assert.equal(imported.title, "alpha");
        assert.equal(alsoFallback, false, "a second chooser opened on top");
        assert.deepEqual(pageErrors, []);
      })
    )
      pass("native picker imports every selected book (no thenable crash)");
  }

  {
    const { page } = await nativePage("throw");
    const chooser = page
      .waitForEvent("filechooser", { timeout: 4000 })
      .then(() => true)
      .catch(() => false);
    await page.locator("#homeImport").click();
    const opened = await chooser;
    if (
      await check("a failing picker still opens a file chooser", () => {
        assert.equal(opened, true, "tapping Add a book did nothing");
      })
    )
      pass("a picker that refuses falls back to the file chooser");
  }
} finally {
  await browser.close();
}

console.log(`\n${passes.length} PASS, ${failures} FAIL`);
if (failures) process.exit(1);
