import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { launch } from "./browser.mjs";
import { PDFDocument } from "pdf-lib";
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

const fixture = await mixedBook();
const fixture64 = fixture.toString("base64");
// The two books the Android picker returns must differ from each other and from
// the fixture the reader section imports, or the catalog dedupes them by hash.
const nativePayloads = {
  "content://test/alpha.pdf": (await otherBook("alpha", 3)).toString("base64"),
  "content://test/beta.pdf": (await otherBook("beta", 5)).toString("base64"),
};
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
  await p.waitForFunction(() => document.querySelector("#loading").hidden);
  const downloadPromise = p.waitForEvent("download", { timeout: 30000 });
  await p.evaluate(() => document.querySelector("#export").click());
  await p.waitForFunction(() => document.querySelector("#exportPDF") !== null);
  await p.evaluate(() => document.querySelector("#exportPDF").click());
  const download = await downloadPromise;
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
