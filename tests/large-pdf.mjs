import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { launch } from "./browser.mjs";
const doc = await PDFDocument.create(),
  font = await doc.embedFont(StandardFonts.Helvetica);
for (let i = 1; i <= 1000; i++) {
  const page = doc.addPage([600, 800]);
  page.drawText(`Virtualized reading test - Page ${i}`, {
    x: 40,
    y: 740,
    size: 22,
    font,
  });
}
const buffer = Buffer.from(await doc.save());
const browser = await launch();
try {
  const page = await browser.newPage({ viewport: { width: 393, height: 830 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(process.env.TEST_URL || "http://localhost:4173");
  await page.waitForFunction(
    () => {
      const home = document.body.classList.contains("at-home");
      return (
        document.querySelector("#loading").hidden &&
        (!home || document.querySelectorAll("#homeGrid .home-book").length > 0)
      );
    },
    null,
    { timeout: 40000 },
  );
  // The guided tour is shown right after the library paints; dismiss it.
  for (let attempt = 0; attempt < 40; attempt++) {
    if (
      await page
        .locator("#tutorialSkip")
        .isVisible()
        .catch(() => false)
    ) {
      await page.locator("#tutorialSkip").click();
      await page.waitForFunction(() => !document.querySelector("#dialog").open);
      break;
    }
    if (await page.evaluate(() => !document.querySelector("#dialog").open))
      await page.waitForTimeout(150);
  }
  // The app now opens on the library; open the sample book first.
  if (await page.evaluate(() => document.body.classList.contains("at-home"))) {
    await page
      .locator("#homeContinueButton")
      .waitFor({ state: "visible", timeout: 20000 });
    await page.locator("#homeContinueButton").click();
  }
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".thumb").length === 12 &&
      document.querySelector("#loading").hidden,
    null,
    { timeout: 30000 },
  );
  const started = performance.now();
  await page.locator("#pdfFile").setInputFiles({
    name: "1000-page-study.pdf",
    mimeType: "application/pdf",
    buffer,
  });
  await page.waitForFunction(
    () =>
      document.querySelectorAll("#filmstrip .thumb").length > 0 &&
      document.querySelectorAll("#filmstrip .thumb").length <= 200 &&
      document.querySelector("#loading").hidden,
    undefined,
    { timeout: 30000 },
  );
  // A thousand buttons built synchronously was the freeze this window removes:
  // the strip holds at most 160 of them, around the page being read.
  assert.ok(
    (await page.locator("#filmstrip .thumb").count()) <= 200,
    "the filmstrip is not windowed",
  );
  for (const n of [500, 1000, 1]) {
    await page.locator("#focusTools").click();
    await page.locator("#toolGoToPage").click();
    await page.locator("#focusPageInput").fill(String(n));
    await page.locator("#goToFocusPage").click();
    await page.waitForFunction(
      (n) =>
        document.querySelector("#pageInput").value === String(n) &&
        document.querySelector("#loading").hidden,
      n,
    );
    assert.ok(
      await page
        .locator("#pdfCanvas")
        .evaluate((c) => c.width * c.height <= 4500000 + 10000),
    );
    assert.ok((await page.locator("canvas").count()) <= 6);
    // Wherever the reader lands, the strip follows and marks that page.
    assert.equal(
      await page
        .locator("#filmstrip .thumb.selected")
        .first()
        .getAttribute("data-page"),
      String(n),
      `the strip did not follow to page ${n}`,
    );
    assert.ok(
      (await page.locator("#filmstrip .thumb").count()) <= 200,
      "the strip grew past its window",
    );
  }
  /* ── the strip: a thousand pages, one window of thumbnails ───────────── */
  // Put the reader back on page 1 so a stray page turn would be obvious.
  await page.locator("#focusTools").click();
  await page.locator("#toolGoToPage").click();
  await page.locator("#focusPageInput").fill("1");
  await page.locator("#goToFocusPage").click();
  await page.waitForFunction(
    () => document.querySelector("#pageInput").value === "1",
    null,
    { timeout: 20000 },
  );
  await page.waitForTimeout(600);
  const stripGeometry = () =>
    page.evaluate(() => {
      const strip = document.querySelector("#filmstrip");
      const thumbs = [...strip.querySelectorAll(".thumb")];
      if (!thumbs.length) return null;
      const box = strip.getBoundingClientRect();
      const gap = parseFloat(getComputedStyle(strip).columnGap) || 0;
      const placed = thumbs.map((t) => {
        const r = t.getBoundingClientRect();
        return {
          page: Number(t.dataset.page),
          left: r.left - box.left + strip.scrollLeft,
        };
      });
      const first = placed[0],
        last = placed[placed.length - 1];
      const pitch =
        placed.length > 1
          ? (last.left - first.left) / (last.page - first.page)
          : first.page && thumbs[0].offsetWidth + gap;
      // The page whose thumbnail sits under the middle of the strip.
      const mid = strip.scrollLeft + strip.clientWidth / 2;
      let best = null;
      for (const item of placed) {
        const d = Math.abs(item.left + pitch / 2 - mid);
        if (!best || d < best.d) best = { d, page: item.page };
      }
      return {
        scrollLeft: strip.scrollLeft,
        scrollWidth: strip.scrollWidth,
        clientWidth: strip.clientWidth,
        count: placed.length,
        first: first.page,
        last: last.page,
        pitch,
        centre: best.page,
        baseLeft: first.left,
        basePage: first.page,
        marginTop: getComputedStyle(strip).marginTop,
        readerPage: Number(document.querySelector("#pageInput").value),
      };
    });
  const start = await stripGeometry();
  assert.ok(
    start.scrollWidth > start.clientWidth * 40,
    `a thousand pages did not build a long strip (${start.scrollWidth} px)`,
  );
  assert.ok(
    start.count > 60 && start.count <= 200,
    `${start.count} thumbnails are mounted`,
  );
  // 1,000 pages × 51 px must still be a thousand pages wide, spacer and all.
  assert.ok(
    Math.abs(start.scrollWidth / start.pitch - 1000) < 120,
    `the strip is ${start.scrollWidth} px for 1,000 pages at ${start.pitch} px each`,
  );
  for (const target of [250, 950, 0]) {
    const atStart = target === 0;
    await page.evaluate((target) => {
      const strip = document.querySelector("#filmstrip");
      const thumbs = [...strip.querySelectorAll(".thumb")];
      const box = strip.getBoundingClientRect();
      const first = thumbs[0];
      const last = thumbs[thumbs.length - 1];
      const firstPage = Number(first.dataset.page);
      const pitch =
        (last.getBoundingClientRect().left -
          first.getBoundingClientRect().left) /
        (Number(last.dataset.page) - firstPage);
      const baseLeft =
        first.getBoundingClientRect().left - box.left + strip.scrollLeft;
      const wanted = baseLeft + (target - firstPage) * pitch;
      strip.scrollLeft = wanted + pitch / 2 - strip.clientWidth / 2;
      window.__seekTarget = target;
    }, target);
    await page.waitForTimeout(120);
    await page.evaluate(() => {
      const strip = document.querySelector("#filmstrip");
      strip.dispatchEvent(new Event("scroll"));
    });
    await page.waitForTimeout(400);
    const seen = await stripGeometry();
    assert.ok(
      seen.first <= target + 2 && seen.last >= target - 2,
      `page ${target} is not inside the window ${seen.first}–${seen.last}`,
    );
    // The first page cannot sit in the middle: the strip stops at its left edge.
    assert.ok(
      atStart
        ? seen.scrollLeft === 0 && seen.first === 1 && seen.centre <= 6
        : Math.abs(seen.centre - target) <= 4,
      `seeking ${target} left the strip centred on ${seen.centre}`,
    );
    assert.ok(
      seen.count <= 200,
      `${seen.count} thumbnails were built for a seek to ${target}`,
    );
    assert.equal(
      seen.readerPage,
      1,
      `seeking the strip to ${target} turned the reader's page`,
    );
  }
  const end = await stripGeometry();
  assert.equal(
    end.readerPage,
    1,
    "the strip turned a page while it was seeked",
  );
  assert.deepEqual(errors, []);
  console.log(
    `PASS 1,000-page PDF import, random navigation and strip seeking at mobile size (${Math.round(performance.now() - started)} ms, ${Math.round(buffer.length / 1024)} KB fixture). Visible canvas count stays bounded, the strip stays windowed and a seek never turns a page.`,
  );
} finally {
  await browser.close();
}
