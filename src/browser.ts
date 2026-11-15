/**
 * Optional last-resort renderer for pages that refuse a plain HTTP fetch.
 *
 * Some targets sit behind a JavaScript challenge (Tableau Public is behind AWS WAF, and
 * several OJS installations front their downloads with a CAPTCHA). When
 * `CR_ACADEMIC_BROWSER` is set and a browser package happens to be installed, we render
 * the page in headless Chromium and print it to PDF. Nothing is installed by default, so
 * the server stays dependency-free and this always resolves to `null` unless opted in.
 *
 * The browser follows redirects and subresources on its own, so the target is checked
 * with the same public-address rule as plain fetches before navigation starts. Subresource
 * requests are not re-checked, which is a known limit of this opt-in path.
 */

import { assertPublicUrl } from "./netguard.js";

export function browserRequested(): boolean {
  const raw = (process.env.CR_ACADEMIC_BROWSER ?? "").trim().toLowerCase();
  return raw !== "" && raw !== "0" && raw !== "false" && raw !== "off" && raw !== "no";
}

interface BrowserPage {
  goto(url: string, options: Record<string, unknown>): Promise<unknown>;
  pdf(options: Record<string, unknown>): Promise<Uint8Array>;
  close(): Promise<void>;
}

interface Browser {
  newPage(): Promise<BrowserPage>;
  close(): Promise<void>;
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Loads Playwright or Puppeteer if the caller asked for a browser and it is installed. */
async function loadBrowser(): Promise<Browser | null> {
  const choice = (process.env.CR_ACADEMIC_BROWSER ?? "").trim().toLowerCase();
  const names = choice === "puppeteer" ? ["puppeteer"] : choice === "playwright" ? ["playwright"] : ["playwright", "puppeteer"];
  for (const name of names) {
    try {
      const loaded = (await import(name)) as Record<string, any>;
      const launcher = loaded.chromium ?? loaded.default?.chromium ?? loaded.default;
      if (typeof launcher?.launch !== "function") continue;
      return (await launcher.launch({ headless: true })) as Browser;
    } catch {
      // Not installed, or no browser binary available: fall through to the next option.
    }
  }
  return null;
}

/**
 * Renders `url` to a PDF through a headless browser, or returns null when no browser is
 * configured, none is installed, or the page did not produce a PDF.
 */
export async function browserPdf(url: string, timeoutMs = 45000): Promise<Buffer | null> {
  if (!browserRequested()) return null;
  try {
    await assertPublicUrl(url);
  } catch {
    return null;
  }
  const browser = await loadBrowser();
  if (!browser) return null;
  try {
    const page = await browser.newPage();
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
      // Give the challenge script time to mint its cookie, then let the page render.
      await wait(2500);
      const printed = await page.pdf({ printBackground: true, landscape: true, timeout: timeoutMs });
      const buffer = Buffer.from(printed);
      return buffer.subarray(0, 5).toString("latin1") === "%PDF-" ? buffer : null;
    } finally {
      await page.close().catch(() => {});
    }
  } catch {
    return null;
  } finally {
    await browser.close().catch(() => {});
  }
}
