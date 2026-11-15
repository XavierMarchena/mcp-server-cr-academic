import { describe, it, expect, vi, afterEach } from "vitest";
import { fetchText } from "../src/http.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("fetchText", () => {
  it("retries a dropped connection and returns the next response", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const pending = fetchText("https://example.test/oai", "text/xml");
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries a server error", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 500 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const pending = fetchText("https://example.test/oai", "text/xml");
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refuses an internal address without sending a request or retrying", async () => {
    const fetchMock = vi.fn(async () => new Response("secret", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchText("http://169.254.169.254/latest/meta-data/", "text/xml")).rejects.toThrow("not public");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a response larger than the API cap", async () => {
    const big = Buffer.alloc(20 * 1024 * 1024 + 1, "a");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(big, { status: 200 })));
    await expect(fetchText("https://example.test/oai", "text/xml")).rejects.toThrow("larger than");
  });

  it("does not retry a client error", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchText("https://example.test/oai", "text/xml")).rejects.toThrow("HTTP 404");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
