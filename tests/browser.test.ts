import { describe, it, expect, afterEach } from "vitest";
import { browserPdf, browserRequested } from "../src/browser.js";

afterEach(() => {
  delete process.env.CR_ACADEMIC_BROWSER;
});

describe("optional headless browser", () => {
  it("stays off unless the operator opts in", () => {
    expect(browserRequested()).toBe(false);
    process.env.CR_ACADEMIC_BROWSER = "";
    expect(browserRequested()).toBe(false);
    for (const off of ["0", "false", "off", "no"]) {
      process.env.CR_ACADEMIC_BROWSER = off;
      expect(browserRequested()).toBe(false);
    }
  });

  it("turns on for a browser package name", () => {
    for (const on of ["playwright", "puppeteer", "1", "anything"]) {
      process.env.CR_ACADEMIC_BROWSER = on;
      expect(browserRequested()).toBe(true);
    }
  });

  it("renders nothing when no browser is configured", async () => {
    expect(await browserPdf("https://public.tableau.com/views/x/y")).toBeNull();
  });

  it("renders nothing when the opted-in package is not installed", async () => {
    process.env.CR_ACADEMIC_BROWSER = "playwright";
    expect(await browserPdf("https://public.tableau.com/views/x/y")).toBeNull();
  });
});
