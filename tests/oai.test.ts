import { describe, it, expect, vi } from "vitest";
import { norm, parseRecord, makeRecord, HarvestCache } from "../src/oai.js";
import { REPOSITORIES } from "../src/config.js";

describe("norm", () => {
  it("lowercases and strips accents", () => {
    expect(norm("Café")).toBe("cafe");
    expect(norm("ÁÉÍÓÚ")).toBe("aeiou");
  });
  it("strips non-ascii", () => {
    expect(norm("hello world")).toBe("hello world");
  });
});

describe("parseRecord", () => {
  it("returns null for deleted", () => {
    const el = { header: { "@_status": "deleted" } };
    expect(parseRecord(el, "CONARE")).toBeNull();
  });
  it("returns null without metadata", () => {
    const el = { header: { identifier: "oai:x" } };
    expect(parseRecord(el, "CONARE")).toBeNull();
  });
  it("parses a basic record", () => {
    const el = {
      header: { identifier: "oai:repo:1" },
      metadata: {
        "oai_dc:dc": {
          "dc:title": "Test Title",
          "dc:creator": ["Alice", "Bob"],
          "dc:date": "2026-03-01",
          "dc:description": "An abstract",
          "dc:subject": "subject1",
          "dc:identifier": "https://hdl.handle.net/1234/5",
        },
      },
    };
    const r = parseRecord(el, "CONARE");
    expect(r).not.toBeNull();
    expect(r!.title).toBe("Test Title");
    expect(r!.creators).toEqual(["Alice", "Bob"]);
    expect(r!.year).toBe(2026);
    expect(r!.handle).toBe("1234/5");
    expect(r!.abstract).toBe("An abstract");
  });
  it("extracts handles with a 20.500.x prefix (CONARE)", () => {
    const el = {
      header: { identifier: "oai:repositorio.conare.ac.cr:20.500.12337/11841" },
      metadata: {
        "oai_dc:dc": {
          "dc:title": "Título",
          "dc:identifier": ["https://doi.org/10.1007/s10722-021-01291-5", "https://hdl.handle.net/20.500.12337/11841"],
        },
      },
    };
    expect(parseRecord(el, "CONARE")!.handle).toBe("20.500.12337/11841");
  });
});

describe("landing_url", () => {
  it("prefers the repository's own URL over the handle resolver", () => {
    const el = {
      header: { identifier: "oai:repositorio.sibdi.ucr.ac.cr:123456789/19868" },
      metadata: {
        "oai_dc:dc": {
          "dc:title": "Título",
          "dc:identifier": [
            "https://hdl.handle.net/123456789/19868",
            "https://repositorio.sibdi.ucr.ac.cr/handle/123456789/19868",
          ],
        },
      },
    };
    const r = parseRecord(el, "UCR");
    expect(r!.landing_url).toBe("https://repositorio.sibdi.ucr.ac.cr/handle/123456789/19868");
  });
  it("falls back to the handle when no URL is on the repository host", () => {
    const r = makeRecord({ repo: "UCR", oai_id: "id", handle: "1234/5", title: "t", creators: [], date: null, year: null, abstract: "", subjects: [], rights: null, language: null, urls: ["https://example.org/x"], host: "repositorio.sibdi.ucr.ac.cr" });
    expect(r.landing_url).toBe("https://hdl.handle.net/1234/5");
  });
});

describe("makeRecord", () => {
  it("landing_url from handle", () => {
    const r = makeRecord({ repo: "X", oai_id: "id", handle: "1234/5", title: "t", creators: [], date: null, year: null, abstract: "", subjects: [], rights: null, language: null, urls: [] });
    expect(r.landing_url).toBe("https://hdl.handle.net/1234/5");
  });
  it("landing_url falls back to urls[0]", () => {
    const r = makeRecord({ repo: "X", oai_id: "id", handle: null, title: "t", creators: [], date: null, year: null, abstract: "", subjects: [], rights: null, language: null, urls: ["http://example.com"] });
    expect(r.landing_url).toBe("http://example.com");
  });
  it("search_text joins fields", () => {
    const r = makeRecord({ repo: "X", oai_id: "id", handle: null, title: "Title", creators: ["C"], date: null, year: null, abstract: "abs", subjects: ["s"], rights: null, language: null, urls: [] });
    expect(r.search_text()).toContain("Title");
    expect(r.search_text()).toContain("C");
  });
});

describe("HarvestCache failure caching", () => {
  it("re-throws a recent failure without harvesting again", async () => {
    const harvest = vi.fn(async () => { throw new Error("host down"); });
    const cache = new HarvestCache(harvest, 60, 600);
    await expect(cache.get(REPOSITORIES.UNA)).rejects.toThrow("host down");
    await expect(cache.get(REPOSITORIES.UNA)).rejects.toThrow("host down");
    expect(harvest).toHaveBeenCalledTimes(1);
  });

  it("retries immediately when the failure TTL is 0", async () => {
    const ok = { records: [], truncated: false, fetched_at: Date.now() / 1000 };
    const harvest = vi.fn()
      .mockRejectedValueOnce(new Error("host down"))
      .mockResolvedValueOnce(ok);
    const cache = new HarvestCache(harvest, 60, 0);
    await expect(cache.get(REPOSITORIES.UNA)).rejects.toThrow("host down");
    await expect(cache.get(REPOSITORIES.UNA)).resolves.toBe(ok);
    expect(harvest).toHaveBeenCalledTimes(2);
  });
});