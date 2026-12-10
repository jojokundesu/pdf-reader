import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { launch, waitUntil } from "./browser.mjs";
import { PDFDocument } from "pdf-lib";

mkdirSync("test-results", { recursive: true });

// ─── fixtures ────────────────────────────────────────────────────────────────
async function book(title, pages, [w, h] = [595, 842]) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1)
    doc
      .addPage([w, h])
      .drawText(`${title} ${i + 1}`, { x: 40, y: h - 60, size: 16 });
  return Buffer.from(await doc.save());
}

const first = await book("honeycomb", 14);
const second = await book("xam", 12);
// Large enough that PDF.js cannot have the whole document in one window.
const linked = await book("linked", 400);

const fail = [];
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
    fail.push(name);
    console.error("FAIL " + name + "\n" + (error?.stack || error));
    return false;
  }
};

const url = process.env.TEST_URL || "http://localhost:5173";
const settle = async (target) => {
  await target.waitForFunction(
    () => document.querySelector("#loading")?.hidden,
    null,
    { timeout: 40000 },
  );
  // The veil is a full-screen overlay raised again while a book opens, so one
  // "hidden" proves nothing: wait until it stays down.
  await target.waitForTimeout(250);
  await target.waitForFunction(
    () => document.querySelector("#loading")?.hidden,
    null,
    { timeout: 40000 },
  );
};

const browser = await launch();
const context = await browser.newContext({
  viewport: { width: 393, height: 830 },
  isMobile: true,
  hasTouch: true,
  acceptDownloads: true,
});
await context.addInitScript(() => {
  try {
    localStorage.setItem("flipvault.tutorialSeen", "1");
  } catch {
    /* private mode */
  }
});
await context.addInitScript(
  (payloads) => {
    window.__bookPayloads = payloads;
  },
  {
    "content://docs/honeycomb.pdf": first.toString("base64"),
    "content://docs/xam.pdf": second.toString("base64"),
  },
);

const errors = [];
const page = await context.newPage();
page.on("pageerror", (e) => errors.push(e.message));

/** Make this page behave like an Android phone with the SourceFiles plugin. */
async function becomeAndroid({ withRange }) {
  await page.evaluate(
    ({ withRange }) => {
      const C = window.Capacitor;
      C.isNativePlatform = () => true;
      C.getPlatform = () => "android";
      const methods = ["pick", "stat", "persist", "release"];
      if (withRange) methods.push("readRange");
      C.PluginHeaders = [
        {
          name: "SourceFiles",
          methods: methods.map((name) => ({ name, rtype: "promise" })),
        },
      ];
      window.__reads = [];
      window.__contentFetches = 0;
      C.nativePromise = (plugin, method, options) => {
        if (method === "pick")
          return Promise.resolve({
            files: [
              {
                uri: "content://docs/honeycomb.pdf",
                name: "honeycomb.pdf",
                size: 4096,
                persisted: true,
              },
              {
                uri: "content://docs/xam.pdf",
                name: "xam.pdf",
                size: 4096,
                persisted: true,
              },
            ],
          });
        if (method === "stat") {
          const uri = options?.uri || "";
          const key = Object.keys(window.__bookPayloads).find((k) =>
            uri.includes(k.split("/").pop()),
          );
          const binary = atob(window.__bookPayloads[key] || "");
          return Promise.resolve({
            exists: true,
            size: binary.length,
            name: key,
          });
        }
        if (method === "persist") return Promise.resolve({ persisted: true });
        if (method === "readRange") {
          // A real provider: seek to the offset and hand back the window.
          const { uri, offset, length } = options || {};
          const key = Object.keys(window.__bookPayloads).find((k) =>
            uri.includes(k.split("/").pop()),
          );
          const binary = atob(window.__bookPayloads[key] || "");
          const start = Math.max(0, Math.min(binary.length, offset || 0));
          const take = Math.max(0, Math.min(length, binary.length - start));
          window.__reads.push({ uri, offset: start, length: take });
          let out = "";
          for (let i = start; i < start + take; i += 1) out += binary[i];
          return Promise.resolve({ data: btoa(out), bytesRead: take });
        }
        return Promise.resolve({});
      };
      const original = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const href = typeof input === "string" ? input : input?.url || "";
        if (/content:|_capacitor_file_/.test(href)) {
          window.__contentFetches += 1;
          // Without range support the reader falls back to one-shot reads, so
          // the payload has to be reachable that way; with range support it
          // must never be needed.
          if (withRange) return Promise.reject(new TypeError("no full read"));
          const key = Object.keys(window.__bookPayloads).find((k) =>
            href.includes(k.split("/").pop()),
          );
          if (!key) return Promise.reject(new TypeError("no such file"));
          const binary = atob(window.__bookPayloads[key]);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i += 1)
            bytes[i] = binary.charCodeAt(i);
          return Promise.resolve(new Response(bytes, { status: 200 }));
        }
        return original(input, init);
      };
    },
    { withRange },
  );
}

/** Park the Android plugin and open a book through the picker. */
async function openFirstBook({ withRange = false } = {}) {
  await page.goto(url + "/?debug=1");
  await settle(page);
  await becomeAndroid({ withRange });
  await page.evaluate(() => document.querySelector("#homeImport").click());
  await page.waitForFunction(
    () => !document.body.classList.contains("at-home"),
    null,
    { timeout: 40000 },
  );
  await settle(page);
  await page.waitForTimeout(600);
}

// ─── 1. a dead worker can never block the next book ──────────────────────────
await openFirstBook();
{
  const before = await page.evaluate(() => ({
    title: document.querySelector("#bookTitle").textContent,
    page: window.__flipvault.page,
  }));
  // Android suspended the worker while the app was away: `destroy()` now waits
  // for a reply that will never come. This is the exact shape of the freeze.
  await page.evaluate(() => {
    window.__flipvault.pdfTask.destroy = () => new Promise(() => {});
  });
  await page.evaluate(() => document.querySelector("#crumbHome").click());
  const homeIn = await page
    .waitForFunction(() => document.body.classList.contains("at-home"), null, {
      timeout: 6000,
    })
    .then(() => true)
    .catch(() => false);
  if (
    await check("going Home never waits on a wedged worker", () => {
      assert.ok(homeIn, "Home never arrived: destroy() was awaited");
      assert.ok(before.title, "the book was never open");
    })
  )
    pass("going Home survives a destroy() that never settles");

  // The shelf's book cards must open the next book, not hang on the dead one.
  // The shelf paints after Home does, so the tap must wait for its card: a tap
  // on a card that is not there yet proves nothing about the worker.
  const cardReady = await waitUntil(
    page,
    () => {
      const card = [...document.querySelectorAll("#homeGrid .home-book")].find(
        (el) => el.textContent.includes("honeycomb"),
      );
      return (
        !!card?.querySelector("[data-open]") &&
        document.querySelector("#loading").hidden
      );
    },
    { label: "the honeycomb card to appear on the shelf" },
  )
    .then(() => true)
    .catch(() => false);
  if (cardReady)
    await page
      .locator("#homeGrid .home-book", { hasText: "honeycomb" })
      .first()
      .locator("[data-open]")
      .click();
  // A wedged worker has to be retired and a fresh one started before the book
  // can open, which is seconds of work on a loaded machine.
  const openedIn = await waitUntil(
    page,
    () => document.querySelector("#bookTitle").textContent === "honeycomb",
    { label: "honeycomb to open after a wedged worker" },
  )
    .then(() => true)
    .catch(() => false);
  if (
    await check("a book opens from Home after a wedged worker", () => {
      assert.ok(openedIn, "the tap on the shelf never opened the book");
    })
  )
    pass("tapping a book on Home opens it after a wedged destroy()");
}

// ─── 2. the shelf's own buttons survive a cold start ─────────────────────────
{
  await page.evaluate(() => window.__flipvault.showHome());
  await page.waitForTimeout(500);
  const state = await page.evaluate(async () => {
    const before = document.querySelector("#toast").textContent;
    document.querySelector("#clips").click();
    await new Promise((r) => setTimeout(r, 250));
    const clipsToast = document.querySelector("#toast").textContent;
    document.querySelector("#search").click();
    await new Promise((r) => setTimeout(r, 250));
    const searchToast = document.querySelector("#toast").textContent;
    return {
      before,
      clipsToast,
      searchToast,
      dialog: document.querySelector("#dialog").open === true,
      searchOpen: !document.querySelector("#readerSearch").hidden,
    };
  });
  if (
    await check("paperclips and search on the shelf explain themselves", () => {
      assert.match(state.clipsToast, /Open a book first/);
      assert.match(state.searchToast, /Open a book first/);
      assert.equal(state.dialog, false, "a dialog opened on the shelf");
      assert.equal(
        state.searchOpen,
        false,
        "the search bar opened with no book",
      );
    })
  )
    pass("paperclips and search on the shelf show a message, not a crash");
}

// ─── 3. restoring a vault on the shelf has no book to reopen ────────────────
{
  const before = errors.length;
  await page.evaluate(() => document.querySelector("#vault").click());
  await page.waitForTimeout(400);
  const restored = await page.evaluate(async () => {
    const data = {
      format: "FlipVault",
      version: 1,
      exportedAt: new Date().toISOString(),
      states: [
        {
          pdfHash: "a".repeat(64),
          lastPage: 4,
          paperclips: [],
          textHighlights: {},
        },
      ],
    };
    const file = new File([JSON.stringify(data)], "backup.flipvault", {
      type: "application/json",
    });
    const input = document.querySelector("#vaultFile");
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 900));
    return {
      atHome: document.body.classList.contains("at-home"),
      title: document.querySelector("#bookTitle").textContent,
      dialog: document.querySelector("#dialog").open === true,
      toast: document.querySelector("#toast").textContent,
    };
  });
  if (
    await check(
      "a vault restores on the shelf without a book to reopen",
      () => {
        assert.equal(
          errors.length,
          before,
          `page errors: ${errors.join(" | ")}`,
        );
        assert.ok(restored.atHome, "the shelf was left");
        assert.equal(
          restored.dialog,
          false,
          "the relink dialog opened for no book",
        );
        assert.match(restored.toast, /restored/i);
      },
    )
  )
    pass("restoring a vault on the shelf lands back on the shelf");
}

// ─── 4. the veil is a real overlay, and it covers the shelf ────────────────
{
  const shape = await page.evaluate(() => {
    const veil = document.querySelector("#loading");
    const style = getComputedStyle(veil);
    return {
      position: style.position,
      zIndex: Number(style.zIndex),
      parent: veil.parentElement.id || veil.parentElement.className,
      inStage: !!veil.closest("#stage"),
    };
  });
  // Seen from the shelf: tap a book and the veil must be visible immediately.
  const veilOnShelf = await page.evaluate(async () => {
    const veil = document.querySelector("#loading");
    veil.hidden = false;
    const style = getComputedStyle(veil);
    const box = veil.getBoundingClientRect();
    const visible = box.width > 0 && box.height > 0 && style.display !== "none";
    veil.hidden = true;
    return visible;
  });
  if (
    await check("the loading veil is a fixed overlay above the shelf", () => {
      assert.equal(shape.position, "fixed");
      assert.ok(shape.zIndex >= 60, `z-index ${shape.zIndex}`);
      assert.equal(shape.inStage, false, "the veil is still inside #stage");
      assert.ok(veilOnShelf, "the veil has no size on the shelf");
    })
  )
    pass("the veil covers the shelf, not just the reading stage");
}

// ─── 5. a worker that stops answering is rebuilt in place ───────────────────
{
  await page.evaluate(() => window.__flipvault.showHome());
  await page.waitForTimeout(400);
  await page.evaluate(async () => {
    const card = [...document.querySelectorAll("#homeGrid .home-book")].find(
      (el) => el.textContent.includes("honeycomb"),
    );
    card.querySelector("[data-open]").click();
  });
  await page.waitForFunction(
    () => document.querySelector("#bookTitle").textContent === "honeycomb",
    null,
    { timeout: 20000 },
  );
  await settle(page);
  await page.evaluate(() => window.__flipvault.go(6));
  await page.waitForTimeout(700);
  const beforePage = await page.evaluate(() => window.__flipvault.page);
  // Every page request now hangs, exactly like a suspended worker.
  await page.evaluate(() => {
    window.__flipvault.pdf.getPage = () => new Promise(() => {});
  });
  const probed = await page.evaluate(async () => {
    const started = performance.now();
    const healed = await window.__flipvault.heal();
    return {
      healed,
      ms: Math.round(performance.now() - started),
      page: window.__flipvault.page,
      responsive: await window.__flipvault.probe(),
    };
  });
  await settle(page);
  await page.waitForTimeout(500);
  const after = await page.evaluate(() => ({
    page: window.__flipvault.page,
    title: document.querySelector("#bookTitle").textContent,
    veil: window.__flipvault.veilVisible,
  }));
  if (
    await check(
      "a stalled worker is replaced and the reader keeps its place",
      () => {
        assert.equal(probed.healed, true, "the probe did not notice the stall");
        assert.equal(
          probed.responsive,
          true,
          "the fresh worker does not answer",
        );
        assert.equal(
          after.page,
          beforePage,
          `page moved ${beforePage}→${after.page}`,
        );
        assert.equal(after.title, "honeycomb");
        assert.equal(after.veil, false, "the veil was left up after healing");
      },
    )
  )
    pass(`a stalled worker heals in ${probed.ms} ms, on the same page`);
}

// ─── 6. linked reads never pull the whole file ─────────────────────────────
// The last three checks run on a fresh page: the first one has been deliberately
// wedged and healed, and a linked read deserves a clean catalog.
let ranged = null;
let linkedHash = "";
{
  await page.close();
  ranged = await context.newPage();
  ranged.on("pageerror", (e) => errors.push(e.message));
  await ranged.goto(url + "/?debug=1");
  await settle(ranged);
  await ranged.evaluate((payload) => {
    const bytes = atob(payload);
    const C = window.Capacitor;
    C.isNativePlatform = () => true;
    C.getPlatform = () => "android";
    C.PluginHeaders = [
      {
        name: "SourceFiles",
        methods: ["pick", "stat", "persist", "release", "readRange"].map(
          (name) => ({ name, rtype: "promise" }),
        ),
      },
    ];
    window.__reads = [];
    window.__fullFetches = 0;
    C.nativePromise = (plugin, method, options) => {
      if (method === "pick")
        return Promise.resolve({
          files: [
            {
              uri: "content://docs/linked.pdf",
              name: "linked.pdf",
              size: bytes.length,
              persisted: true,
            },
          ],
        });
      if (method === "stat")
        return Promise.resolve({
          exists: true,
          size: bytes.length,
          name: "linked.pdf",
        });
      if (method === "persist") return Promise.resolve({ persisted: true });
      if (method === "readRange") {
        const start = Math.max(0, Math.min(bytes.length, options.offset));
        const take = Math.max(
          0,
          Math.min(options.length, bytes.length - start),
        );
        window.__reads.push({ offset: start, length: take });
        return Promise.resolve({
          data: btoa(bytes.slice(start, start + take)),
          bytesRead: take,
        });
      }
      return Promise.resolve({});
    };
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const href = typeof input === "string" ? input : input?.url || "";
      if (/content:|_capacitor_file_/.test(href)) {
        window.__fullFetches += 1;
        return Promise.reject(new TypeError("must not fetch the whole file"));
      }
      return original(input, init);
    };
  }, linked.toString("base64"));
  await ranged.evaluate(() => document.querySelector("#homeImport").click());
  await ranged.waitForFunction(
    () => !document.body.classList.contains("at-home"),
    null,
    { timeout: 40000 },
  );
  await settle(ranged);
  await ranged.waitForTimeout(900);
  const reading = await ranged.evaluate(() => ({
    mode: window.__flipvault.lastOpen?.mode,
    autoFetch: window.__flipvault.lastOpen?.disableAutoFetch,
    stream: window.__flipvault.lastOpen?.disableStream,
    reads: window.__reads.length,
    largest: Math.max(0, ...window.__reads.map((r) => r.length)),
    fetches: window.__fullFetches,
    size: window.__reads.length ? window.__flipvault.lastOpen?.size : 0,
    title: document.querySelector("#bookTitle").textContent,
  }));
  linkedHash = await ranged.evaluate(
    () => window.__flipvault.book?.pdfHash || "",
  );
  if (
    await check(
      "a linked PDF is read in bounded windows, never fetched whole",
      () => {
        assert.equal(reading.title, "linked");
        assert.equal(reading.mode, "range", `opened as ${reading.mode}`);
        assert.equal(reading.autoFetch, true);
        assert.equal(reading.stream, true);
        // A 400-page book is far larger than one 64 KB window, so this only
        // passes if the reader really is windowing the file.
        assert.ok(
          reading.size > 65536,
          `the fixture is only ${reading.size} B: nothing to window`,
        );
        assert.ok(
          reading.reads >= 3,
          `only ${reading.reads} range reads for ${reading.size} B`,
        );
        assert.equal(
          reading.largest,
          65536,
          `the largest read was ${reading.largest} B, not one full chunk`,
        );
        assert.equal(reading.fetches, 0, "the whole file was fetched anyway");
      },
    )
  )
    pass(
      `linked open: ${reading.reads} range reads, largest ${reading.largest} B of ${reading.size} B, 0 full fetches`,
    );
}

// ─── 7. the last book can be removed from the shelf ────────────────────────
{
  await ranged.evaluate(() => window.__flipvault.showHome());
  await ranged.waitForTimeout(600);
  ranged.on("dialog", (dialog) => dialog.accept());
  const removed = await ranged.evaluate(async (hash) => {
    const before = document.querySelectorAll("#homeGrid .home-book").length;
    const card = document.querySelector(
      `#homeGrid .home-book[data-hash="${hash}"]`,
    );
    if (!card) return { missing: true, before };
    card.querySelector(".home-book-remove").click();
    await new Promise((r) => setTimeout(r, 1000));
    return {
      missing: false,
      before,
      count: document.querySelectorAll("#homeGrid .home-book").length,
      stillListed: !!document.querySelector(
        `#homeGrid .home-book[data-hash="${hash}"]`,
      ),
      toast: document.querySelector("#toast").textContent,
    };
  }, linkedHash);
  if (
    await check("the book you last read can be removed from the shelf", () => {
      assert.equal(removed.missing, false, "no book on the shelf to remove");
      assert.equal(
        removed.count,
        removed.before - 1,
        `${removed.count} of ${removed.before} books left`,
      );
      assert.equal(
        removed.stillListed,
        false,
        "the book is still on the shelf",
      );
      assert.doesNotMatch(removed.toast, /You are reading this book/);
    })
  )
    pass("removing the last-read book from the shelf works");
}

// ─── 8. an unstarted book shows no progress ────────────────────────────────
{
  await ranged.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open("FlipVaultDB");
      request.onsuccess = () => resolve(request.result);
    });
    await new Promise((resolve) => {
      const tx = db.transaction("pdfFiles", "readwrite");
      tx.objectStore("pdfFiles").put({
        pdfHash: "c".repeat(64),
        title: "Unread",
        pageCount: 12,
        fileSize: 2048,
        cover: "data:image/webp;base64,AAAA",
        importedAt: Date.now(),
        source: { kind: "uri", uri: "content://docs/xam.pdf", name: "xam.pdf" },
      });
      tx.oncomplete = resolve;
    });
    window.__flipvault.showHome();
  });
  await ranged.waitForTimeout(800);
  const card = await ranged.evaluate(() => {
    const el = [...document.querySelectorAll("#homeGrid .home-book")].find(
      (n) => n.textContent.includes("Unread"),
    );
    if (!el) return null;
    return {
      label: el.querySelector(".home-progress-label")?.textContent,
      width: el.querySelector(".home-progress span")?.style.width,
    };
  });
  if (
    await check("an unstarted book shows no progress bar at all", () => {
      assert.ok(card, "the unread book is not on the shelf");
      assert.equal(card.label, "Not started");
      assert.equal(card.width, "0%", `bar filled to ${card.width}`);
    })
  )
    pass("“Not started” renders as 0%, not 8% of page one");
}

// ─── 9. a failed open never leaves the veil nailed over the shelf ──────────
{
  // Every read of the "Unread" book now fails the way a deleted file does:
  // the plugin says SOURCE_MISSING. Opening it must end on the shelf with the
  // veil down and an explanation, not behind a full-screen "Preparing…".
  await ranged.evaluate(() => {
    const C = window.Capacitor;
    C.nativePromise = (plugin, method, options) => {
      if (method === "readRange")
        return Promise.reject(
          Object.assign(new Error("That file is no longer on this device"), {
            code: "SOURCE_MISSING",
          }),
        );
      if (method === "stat")
        return Promise.resolve({ exists: true, size: 4096 });
      if (method === "persist") return Promise.resolve({ persisted: true });
      return Promise.resolve({});
    };
    window.__flipvault.showHome();
  });
  await ranged.waitForTimeout(700);
  const failedOpen = await ranged.evaluate(async () => {
    const card = [...document.querySelectorAll("#homeGrid .home-book")].find(
      (el) => el.textContent.includes("Unread"),
    );
    if (!card) return { missing: true };
    card.querySelector("[data-open], .home-book-open").click();
    await new Promise((resolve) => setTimeout(resolve, 6000));
    return {
      missing: false,
      veil: !document.querySelector("#loading").hidden,
      atHome: document.body.classList.contains("at-home"),
      dialogOpen: document.querySelector("#dialog").open === true,
      text: document.querySelector("#dialog").textContent.slice(0, 200),
    };
  });
  if (
    await check("a failed open takes the veil down", () => {
      assert.equal(failedOpen.missing, false, "no unread book on the shelf");
      assert.equal(
        failedOpen.veil,
        false,
        "the veil is still covering the app",
      );
      assert.equal(failedOpen.atHome, true, "the reader stayed half-open");
    })
  )
    pass(
      `a failed open lands on the shelf${failedOpen.dialogOpen ? " with a relink offer" : ""}`,
    );
}

// ─── 10. cancelling a render is not a stalled worker ───────────────────────
{
  // Zooming and turning quickly supersedes renders that are already running.
  // Those cancellations used to be reported as a dead worker, which healed the
  // reader (a full reopen) for no reason at all.
  await ranged.evaluate(() => {
    document.querySelector("#dialog").open &&
      document.querySelector("#dialog").close();
  });
  // A healthy bridge again: the reader needs to open a real book for this.
  await ranged.evaluate((payload) => {
    const bytes = atob(payload);
    const C = window.Capacitor;
    C.nativePromise = (plugin, method, options) => {
      if (method === "stat")
        return Promise.resolve({ exists: true, size: bytes.length });
      if (method === "persist") return Promise.resolve({ persisted: true });
      if (method === "readRange") {
        const start = Math.max(0, Math.min(bytes.length, options.offset));
        const take = Math.max(
          0,
          Math.min(options.length, bytes.length - start),
        );
        return Promise.resolve({
          data: btoa(bytes.slice(start, start + take)),
          bytesRead: take,
        });
      }
      return Promise.resolve({});
    };
    window.__flipvault.showHome();
  }, second.toString("base64"));
  await ranged.waitForTimeout(700);
  const book = await ranged.evaluate(() => {
    const card = [...document.querySelectorAll("#homeGrid .home-book")].find(
      (el) => el.textContent.includes("xam"),
    );
    card?.querySelector("[data-open], .home-book-open")?.click();
    return !!card;
  });
  if (book) {
    await ranged.waitForFunction(
      () => !document.body.classList.contains("at-home"),
      null,
      { timeout: 40000 },
    );
    await settle(ranged);
    const before = await ranged.evaluate(() => window.__flipvault.page);
    await ranged.evaluate(async () => {
      // Three zooms in a row: each one supersedes the render before it.
      for (const z of [2, 3, 4]) {
        document
          .querySelector("#bookSurface")
          .style.setProperty("--zoom", String(z));
        await new Promise((r) => setTimeout(r, 40));
      }
      document.querySelector("#bookSurface").style.setProperty("--zoom", "1");
    });
    await ranged.evaluate(() => window.__flipvault.go(3));
    await settle(ranged);
    const after = await ranged.evaluate(() => ({
      page: window.__flipvault.page,
      toast: document.querySelector("#toast").textContent,
      veil: !document.querySelector("#loading").hidden,
    }));
    if (
      await check("a superseded render does not heal a healthy worker", () => {
        assert.equal(after.veil, false, "the veil is up after a zoom");
        assert.equal(after.page, 3, `page ${after.page} after navigating to 3`);
        assert.doesNotMatch(after.toast, /Reconnecting/);
        assert.ok(before >= 1);
      })
    )
      pass("a cancelled render is not reported as a stalled worker");
  }
}

// ─── 9. an Android cold start reaches the shelf ────────────────────────────
// Capacitor's registerPlugin() returns a Proxy whose every property — `then`
// included — is a native bridge call. `await` on anything that *returns* that
// proxy probes `then`, the probe never settles, and init() waits for ever: the
// reader is left on the blank 1 / 12 shell with no settings and no background.
if (
  await check("an Android cold start reaches the shelf", async () => {
    const native = await browser.newContext({
      viewport: { width: 393, height: 830 },
      isMobile: true,
      hasTouch: true,
    });
    await native.addInitScript(() => {
      try {
        localStorage.setItem("flipvault.tutorialSeen", "1");
      } catch {
        /* private mode */
      }
      // A WebView on Android: the bridge exists, so Capacitor reports the
      // native platform and every plugin call goes through nativePromise.
      window.androidBridge = {};
      window.Capacitor = {
        PluginHeaders: [
          {
            name: "App",
            methods: ["addListener", "getLaunchUrl", "minimizeApp"].map(
              (name) => ({ name, rtype: "promise" }),
            ),
          },
        ],
        nativePromise(plugin, method) {
          if (method === "then") return new Promise(() => {});
          if (method === "addListener")
            return Promise.resolve({ callbackId: "t" });
          return Promise.resolve({});
        },
      };
    });
    const phone = await native.newPage();
    const nativeErrors = [];
    phone.on("pageerror", (e) => nativeErrors.push(e.message));
    await phone.goto(url);
    // The shelf is the first screen; the reader shell never gets painted over it.
    await phone.waitForFunction(
      () => document.body.classList.contains("at-home"),
      null,
      { timeout: 25000 },
    );
    await phone.waitForFunction(
      () => document.querySelector("#homeGrid")?.childElementCount > 0,
      null,
      { timeout: 25000 },
    );
    const looked = await phone.evaluate(() => {
      const root = document.documentElement;
      return {
        stage: getComputedStyle(document.querySelector("#stage")).display,
        homeArt: root.style.getPropertyValue("--home-art"),
        readerArt: root.style.getPropertyValue("--reader-art"),
        dim: root.style.getPropertyValue("--art-dim"),
        home: root.dataset.homeArt,
        reader: root.dataset.readerArt,
        error: document.querySelector("#errorBar")?.textContent || "",
      };
    });
    assert.equal(looked.stage, "none", "the blank reader shell is on screen");
    assert.match(looked.homeArt, /url\(/, "no library background");
    assert.match(looked.readerArt, /url\(/, "no reading-room background");
    assert.equal(looked.home, "on");
    assert.equal(looked.reader, "on");
    assert.equal(looked.dim, "0.44", "the default room is not its bright self");
    assert.deepEqual(nativeErrors, []);
    // Best effort: a context whose page has gone away is already closed.
    await native.close().catch(() => {});
  })
)
  pass("an Android cold start reaches the shelf with its room and settings");

// ─── 10. nothing threw along the way ───────────────────────────────────────
if (
  await check("no uncaught errors anywhere in the stability run", () =>
    assert.deepEqual(errors, []),
  )
)
  pass("no uncaught errors in the stability run");

await browser.close();
console.log(`\n${passes.length} PASS, ${fail.length} FAIL`);
process.exit(fail.length ? 1 : 0);
