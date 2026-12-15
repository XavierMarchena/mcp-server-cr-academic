import { describe, it, expect, vi, afterEach } from "vitest";
import { lookup } from "node:dns/promises";
import { assertPublicUrl, isBlockedAddress, safeFetch, UnsafeUrlError } from "../src/netguard.js";

const lookupMock = vi.mocked(lookup);

afterEach(() => {
  vi.unstubAllGlobals();
  lookupMock.mockClear();
});

describe("isBlockedAddress", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.10",
    "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "240.0.0.1", "198.18.0.1",
    "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe",
    "2002:7f00:1::", "2002:c0a8:101::1", "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "::7f00:1",
  ])("blocks %s", ip => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each([
    "8.8.8.8", "93.184.216.34", "172.32.0.1", "2001:4860:4860::8888", "::ffff:8.8.8.8",
    "2002:0808:0808::", "64:ff9b::808:808", "64:ff9b::5db8:d822",
  ])("allows %s", ip => {
    expect(isBlockedAddress(ip)).toBe(false);
  });
});

describe("assertPublicUrl", () => {
  it.each([
    "file:///etc/passwd",
    "ftp://repo.test/file.pdf",
    "javascript:alert(1)",
    "https://user:secret@repo.test/",
    "http://127.0.0.1:8080/admin",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "not a url",
  ])("rejects %s", async url => {
    await expect(assertPublicUrl(url)).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("rejects a hostname that resolves to a private address", async () => {
    lookupMock.mockResolvedValueOnce([{ address: "10.0.0.5", family: 4 }] as never);
    await expect(assertPublicUrl("https://intranet.test/doc.pdf")).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("rejects when any resolved address is private", async () => {
    lookupMock.mockResolvedValueOnce([
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ] as never);
    await expect(assertPublicUrl("https://mixed.test/")).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("accepts a public https address", async () => {
    await expect(assertPublicUrl("https://repositorio.uned.ac.cr/server/api")).resolves.toBeUndefined();
  });
});

describe("safeFetch", () => {
  it("follows a redirect to another public address, checking each hop", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: "https://cdn.test/file.pdf" } }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const resp = await safeFetch("https://repo.test/start");
    expect(await resp.text()).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
  });

  it("refuses a redirect into the internal network without requesting it", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { Location: "http://127.0.0.1:9200/_cat" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(safeFetch("https://repo.test/start")).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops after too many redirects", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 302, headers: { Location: "https://repo.test/loop" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(safeFetch("https://repo.test/loop")).rejects.toThrow("redirects");
  });
});
