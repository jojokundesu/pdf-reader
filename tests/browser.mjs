import { chromium } from "@playwright/test";
import Chromium from "@sparticuz/chromium";
import { brotliDecompressSync } from "node:zlib";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
export async function launch() {
  const dir = "/tmp/flipvault-browser-libs";
  if (process.platform === "linux") {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      dir + "/libs.tar",
      brotliDecompressSync(
        readFileSync(
          new URL(
            "../node_modules/@sparticuz/chromium/bin/al2023.tar.br",
            import.meta.url,
          ),
        ),
      ),
    );
    execFileSync("tar", ["xf", dir + "/libs.tar", "-C", dir]);
  }
  return chromium.launch({
    executablePath:
      process.env.CHROME_PATH || (await Chromium.executablePath()),
    args: Chromium.args,
    headless: true,
    env: {
      ...process.env,
      LD_LIBRARY_PATH: dir + "/lib:" + (process.env.LD_LIBRARY_PATH || ""),
    },
  });
}
/**
 * Poll the page from Node until `fn` is true.
 *
 * Playwright's own `waitForFunction` installs its polling loop in the page, and
 * in this sandbox it intermittently never runs one, so a wait on a predicate
 * that is already true (even `() => true`) sits out its whole timeout. A Node
 * loop of `page.evaluate` calls cannot stall that way; it costs one round trip
 * every `step` ms and reports a real message when the deadline passes.
 */
export async function waitUntil(
  page,
  fn,
  { timeout = 30000, step = 150, label = "condition" } = {},
) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await page.evaluate(fn)) return true;
    if (Date.now() >= deadline)
      throw new Error(`Timed out after ${timeout} ms waiting for ${label}`);
    await page.waitForTimeout(step);
  }
}
