import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { launch } from "./browser.mjs";
import { PDFDocument } from "pdf-lib";
mkdirSync("test-results", { recursive: true });

// A book whose pages are deliberately not the same shape: the reader used to
// size every page from the one that happened to be open, which threw away a
// neighbour's bitmap the moment it landed and flashed the loading veil.
async function mixedBook() {
  const doc = await PDFDocument.create();
  const shapes = [
    [595, 842],
    [400, 900],
    [300, 600],
  ];
  shapes.forEach(([w, h], i) => {
    const page = doc.addPage([w, h]);
    page.drawText(`page ${i + 1}`, { x: 40, y: h - 60, size: 18 });
  });
  return Buffer.from(await doc.save());
}

const fixture = await mixedBook();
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
const context = await browser.newContext({
  viewport: { width: 393, height: 830 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
  acceptDownloads: true,
});
const p = await context.newPage(),
  errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const cdp = await context.newCDPSession(p);
const touch = (type, points) =>
  cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });

async function settle() {
  await p.waitForFunction(
    () =>
      document.querySelector("#loading")?.hidden &&
      (document.body.classList.contains("at-home") ||
        document.querySelectorAll(".thumb").length > 0),
    null,
    { timeout: 40000 },
  );
  for (let i = 0; i < 20; i++) {
    if (!(await p.evaluate(() => document.querySelector("#dialog")?.open)))
      break;
    if (
      await p
        .locator("#tutorialSkip")
        .isVisible()
        .catch(() => false)
    )
      await p.locator("#tutorialSkip").click();
    await p.waitForTimeout(100);
  }
}
async function openLibraryBook(title) {
  if (!(await p.evaluate(() => document.body.classList.contains("at-home"))))
    return; // the reader resumed the book by itself
  await p.waitForFunction(() => document.body.classList.contains("at-home"));
  await p
    .locator(`.home-book`, { hasText: title })
    .locator("button.home-book-open")
    .first()
    .click();
  await p.waitForFunction(
    () => !document.body.classList.contains("at-home"),
    null,
    {
      timeout: 40000,
    },
  );
  await settle();
}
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
  await settle();

  // --- import ------------------------------------------------------------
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
  await settle();
  await waitPage(1);
  pass("mixed-page-size book opened");

  // --- 1. no veil and no stale import label on a page turn ----------------
  await p.evaluate(() => {
    window.__veil = [];
    const el = document.querySelector("#loading");
    const sample = () => {
      if (!el.hidden) window.__veil.push(el.textContent.trim());
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await p.keyboard.press("ArrowRight");
  await waitPage(2);
  await p.waitForTimeout(500);
  const veil = await p.evaluate(() => window.__veil);
  await check("page turns never raise the veil", () => {
    assert.deepEqual(
      veil,
      [],
      `veil frames during a turn: ${veil.join(" | ")}`,
    );
  });
  if (!failures)
    pass("page turns never raise the veil or a stale import label");

  // the import label must not survive into the reader at all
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

  // --- 2. every page keeps its own aspect ratio ---------------------------
  await p.keyboard.press("ArrowLeft"); // back to page 1 for the shape sweep
  await waitPage(1);
  const shapes = [];
  for (const n of [1, 2, 3]) {
    if (n > 1) {
      await p.keyboard.press("ArrowRight");
      await waitPage(n);
    }
    await p.waitForTimeout(600);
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
  const aspectOk = await check(
    "each page is fitted to its own aspect ratio",
    () => {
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
    },
  );
  if (aspectOk)
    pass("pages 1–3 of a mixed-size book all land at their own shape");

  // --- 3. swipes do not wake the HUD, a tap does --------------------------
  await p.keyboard.press("ArrowLeft"); // page 2, so the swipe has somewhere to go
  await waitPage(2);
  await p.waitForTimeout(4200); // let the chrome go idle
  const idle = await p.evaluate(() => ({
    idle: document.body.classList.contains("hud-idle"),
    opacity: +getComputedStyle(document.querySelector(".bottom-panel")).opacity,
  }));
  await check("chrome starts idle", () => {
    assert.ok(idle.idle, "reader never went idle");
    assert.ok(idle.opacity < 0.2, `panel opacity ${idle.opacity}`);
  });

  await touch("touchStart", [{ x: 330, y: 420 }]);
  await touch("touchMove", [{ x: 240, y: 422 }]);
  await touch("touchMove", [{ x: 120, y: 424 }]);
  await touch("touchEnd", []);
  await p.waitForFunction(
    () => document.querySelector("#pageInput").value === "3",
    null,
    { timeout: 20000 },
  );
  await p.waitForTimeout(400);
  const afterSwipe = await p.evaluate(() => ({
    idle: document.body.classList.contains("hud-idle"),
    opacity: +getComputedStyle(document.querySelector(".bottom-panel")).opacity,
  }));
  if (
    await check("a swipe turns the page without waking the chrome", () => {
      assert.ok(afterSwipe.idle, "swipe woke the HUD");
      assert.ok(
        afterSwipe.opacity < 0.2,
        `panel opacity ${afterSwipe.opacity}`,
      );
    })
  )
    pass("swipe turns the page and leaves HUD + strip asleep");

  await touch("touchStart", [{ x: 200, y: 430 }]);
  await touch("touchEnd", []);
  await p.waitForTimeout(300);
  const afterTap = await p.evaluate(() => ({
    idle: document.body.classList.contains("hud-idle"),
    opacity: +getComputedStyle(document.querySelector(".bottom-panel")).opacity,
  }));
  if (
    await check("a deliberate tap wakes the chrome", () => {
      assert.equal(afterTap.idle, false, "tap did not wake the HUD");
      assert.ok(afterTap.opacity > 0.5, `panel opacity ${afterTap.opacity}`);
    })
  )
    pass("a non-drag tap brings the chrome back");

  // --- 4. every import trigger goes through the platform picker -----------
  await p.evaluate(() => {
    document.querySelector("#crumbHome").click();
  });
  await p.waitForFunction(
    () => document.body.classList.contains("at-home"),
    null,
    {
      timeout: 30000,
    },
  );
  await p.evaluate(() => {
    window.__pickerCalls = 0;
    window.showOpenFilePicker = () => {
      window.__pickerCalls += 1;
      return Promise.reject(
        new DOMException("not allowed here", "NotAllowedError"),
      );
    };
  });
  const chooser = p
    .waitForEvent("filechooser", { timeout: 10000 })
    .catch(() => null);
  await p.locator("#homeImport").click();
  const picked = await chooser;
  const calls = await p.evaluate(() => window.__pickerCalls);
  if (
    await check("the home import button asks the platform first", () => {
      assert.equal(calls, 1, "showOpenFilePicker was never consulted");
      assert.ok(picked, "no file chooser fallback when the picker refused");
    })
  )
    pass("home import → picker, with a file-input fallback only when it fails");

  // --- 5. a linked book still exports through its source ------------------
  await p.waitForFunction(
    () => document.querySelectorAll("#homeGrid .home-book").length > 0,
    null,
    { timeout: 30000 },
  );
  const base64 = fixture.toString("base64");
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
      request.onsuccess = () => resolve(request.result[0]);
    });
    // Turn the book into a linked one: no bytes in the vault, a content:// URI
    // that only the (stubbed) platform can resolve.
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
  }, base64);
  // The link only resolves through the platform, so stand in for Android's
  // local-file handler. An init script keeps the stand-in across the reload.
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
  }, base64);
  await p.reload();
  await settle();
  await openLibraryBook("shapes");
  const downloadPromise = p.waitForEvent("download", { timeout: 30000 });
  // The mobile reader keeps its chrome asleep; the controls still work.
  await p.evaluate(() => document.querySelector("#export").click());
  await p.waitForFunction(() => document.querySelector("#exportPDF") !== null);
  await p.evaluate(() => document.querySelector("#exportPDF").click());
  const download = await downloadPromise;
  const exported = await PDFDocument.load(
    new Uint8Array(await readFile(await download.path())),
  );
  await check("a linked book exports from its source bytes", () => {
    assert.equal(exported.getPageCount(), 3);
  });
  if (!failures)
    pass("annotated export reads a linked book through readBookBytes");

  await check("no uncaught browser errors", () => {
    assert.deepEqual(errors, []);
  });
} finally {
  await browser.close();
}

console.log(`\n${passes.length} PASS, ${failures} FAIL`);
if (failures) process.exit(1);
