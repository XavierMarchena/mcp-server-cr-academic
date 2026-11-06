import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdir, symlink } from "node:fs/promises";
import { downloadPdf, DownloadError, fileNameFor, linkOnlyUrl, pickPdf, resolveOutputDir } from "../src/pdf.js";
import { REPOSITORIES, MAX_PDF_BYTES, restBase } from "../src/config.js";

const ucr = REPOSITORIES.UCR;
const PDF = Buffer.from("%PDF-1.4\n% test file\n%%EOF\n");

function makePdf(pages: string[]): Buffer {
  const n = pages.length;
  const objects: string[] = [];
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(" ")}] /Count ${n} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pages.forEach((text, i) => {
    const lines = text.split("\n").map(line => `(${line.replace(/[()\\]/g, "\\$&")}) Tj 0 -14 Td`);
    const content = text ? `BT /F1 12 Tf 72 720 Td ${lines.join(" ")} ET` : "";
    objects[4 + 2 * i] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`;
    objects[5 + 2 * i] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });
  let out = "%PDF-1.4\n";
  objects.forEach((o, i) => { out += `${i} 0 obj\n${o}\nendobj\n`; });
  out += `trailer\n<< /Root 1 0 R /Size ${objects.length} >>\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface Scenario {
  pid?: number;
  files?: { name: string; sizeBytes?: number; mimeType?: string }[] | "no-bundle";
  content?: Buffer;
  contentStatus?: number;
  contentHeaders?: Record<string, string>;
}

function stubRepository(s: Scenario = {}) {
  const files = s.files ?? [{ name: "tesis.pdf", sizeBytes: PDF.length, mimeType: "application/pdf" }];
  const fetchMock = vi.fn(async (input: string | URL) => {
    const url = String(input);
    if (url.includes("/pid/find")) {
      return s.pid === undefined ? json({ uuid: "item-1", name: "Tesis de prueba", handle: "123456789/28901" }) : json({}, s.pid);
    }
    if (url.endsWith("/core/items/item-1/bundles")) {
      const bundles = files === "no-bundle" ? [] : [{ name: "ORIGINAL", _links: { bitstreams: { href: "https://repo.test/bundles/b1/bitstreams" } } }];
      return json({ _embedded: { bundles } });
    }
    if (url === "https://repo.test/bundles/b1/bitstreams") {
      const list = files === "no-bundle" ? [] : files;
      return json({ _embedded: { bitstreams: list.map((f, i) => ({ ...f, _links: { content: { href: `https://repo.test/files/${i}/content` } } })) } });
    }
    if (url.includes("/files/")) {
      return new Response(s.content ?? PDF, { status: s.contentStatus ?? 200, headers: s.contentHeaders ?? { "Content-Type": "application/pdf" } });
    }
    throw new Error(`unexpected URL ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cr-pdf-"));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof DownloadError) return e.code;
    throw e;
  }
  throw new Error("expected a DownloadError");
}

describe("downloadPdf", () => {
  it("saves the PDF of a record and reports its path and checksum", async () => {
    stubRepository();
    const r = await downloadPdf(ucr, "123456789/28901", dir);
    expect(r.file_name).toBe("UCR_123456789_28901.pdf");
    expect(r.path).toBe(join(dir, "UCR_123456789_28901.pdf"));
    expect(r.bytes).toBe(PDF.length);
    expect(r.title).toBe("Tesis de prueba");
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.from(await readFile(r.path))).toEqual(PDF);
    expect(await readdir(dir)).toEqual(["UCR_123456789_28901.pdf"]);
  });

  it("looks the item up through the repository REST API", async () => {
    const fetchMock = stubRepository();
    await downloadPdf(ucr, "123456789/28901", dir);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://repositorio.sibdi.ucr.ac.cr/server/api/pid/find?id=123456789%2F28901",
    );
  });

  it("reports a record without any files", async () => {
    stubRepository({ files: "no-bundle" });
    expect(await codeOf(downloadPdf(ucr, "123456789/28901", dir))).toBe("no_files");
  });

  it("reports a record whose files include no PDF", async () => {
    stubRepository({ files: [{ name: "datos.xlsx" }, { name: "LICENSE.txt" }] });
    const error = await downloadPdf(ucr, "123456789/28901", dir).catch(e => e as DownloadError);
    expect(error.code).toBe("no_pdf");
    expect(error.message).toContain("datos.xlsx");
  });

  it("reports a record that the repository does not know", async () => {
    stubRepository({ pid: 404 });
    expect(await codeOf(downloadPdf(ucr, "9999/1", dir))).toBe("not_found");
  });

  it("reports a file the repository restricts to logged-in users", async () => {
    stubRepository({ contentStatus: 403 });
    expect(await codeOf(downloadPdf(ucr, "123456789/28901", dir))).toBe("restricted");
  });

  it("rejects a file that is not a PDF and writes nothing", async () => {
    stubRepository({ content: Buffer.from("<html>Login</html>") });
    expect(await codeOf(downloadPdf(ucr, "123456789/28901", dir))).toBe("invalid_pdf");
    expect(await readdir(dir)).toEqual([]);
  });

  it("does not save a one-page link stub; it reports the linked address instead", async () => {
    stubRepository({ content: makePdf(["Enlace para consultar el contenido https://doi.org/10.1007/s10722-021-01291-5"]) });
    const error = await downloadPdf(ucr, "123456789/28901", dir).catch(e => e as DownloadError);
    expect(error.code).toBe("link_only");
    expect(error.externalUrl).toBe("https://doi.org/10.1007/s10722-021-01291-5");
    expect(await readdir(dir)).toEqual([]);
  });

  it("saves a multi-page article even when it cites a URL", async () => {
    const pages = [
      "Introduction. " + "Biodiversity studies in Costa Rica. ".repeat(10) + "https://doi.org/10.1000/xyz",
      "Methods and results follow in detail on this page.",
    ];
    stubRepository({ content: makePdf(pages) });
    const r = await downloadPdf(ucr, "123456789/28901", dir);
    expect(r.bytes).toBeGreaterThan(0);
  });

  it("saves a one-page document that has no extractable text", async () => {
    stubRepository({ content: makePdf([""]) });
    const r = await downloadPdf(ucr, "123456789/28901", dir);
    expect(r.file_name).toBe("UCR_123456789_28901.pdf");
  });

  it("saves a one-page document that has a lot of text, even with a URL in it", async () => {
    stubRepository({ content: makePdf(["Resumen. " + "La investigación analiza ecosistemas tropicales. ".repeat(12) + "https://example.org/fuente"]) });
    const r = await downloadPdf(ucr, "123456789/28901", dir);
    expect(r.file_name).toBe("UCR_123456789_28901.pdf");
  });

  it("rejoins a linked address that the PDF wraps onto the next line", async () => {
    expect(await linkOnlyUrl(makePdf(["Enlace para consultar el contenido\nhttps://example.org/uploads/tainacan-\nitems/31476/276.pdf"]))).toBe("https://example.org/uploads/tainacan-items/31476/276.pdf");
  });

  it("keeps parentheses inside the linked address", async () => {
    expect(await linkOnlyUrl(makePdf(["Disponible en: http://example.org/20%20(05)%202013/a.pdf"]))).toBe("http://example.org/20%20(05)%202013/a.pdf");
  });

  it("refuses a file that the repository declares as larger than the limit", async () => {
    stubRepository({ files: [{ name: "grande.pdf", sizeBytes: MAX_PDF_BYTES + 1 }] });
    expect(await codeOf(downloadPdf(ucr, "123456789/28901", dir))).toBe("too_large");
  });

  it("stops reading a file that grows past the limit", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/pid/find")) return json({ uuid: "item-1", name: "t" });
      if (url.endsWith("/bundles")) return json({ _embedded: { bundles: [{ name: "ORIGINAL", _links: { bitstreams: { href: "https://repo.test/bs" } } }] } });
      if (url === "https://repo.test/bs") return json({ _embedded: { bitstreams: [{ name: "a.pdf", _links: { content: { href: "https://repo.test/c" } } }] } });
      const chunk = new Uint8Array(1024 * 1024);
      chunk.set(Buffer.from("%PDF-"));
      let sent = 0;
      const stream = new ReadableStream({
        pull(controller) {
          if (sent > MAX_PDF_BYTES + 1024 * 1024) return controller.close();
          sent += chunk.length;
          controller.enqueue(chunk);
        },
      });
      return new Response(stream, { status: 200 });
    }));
    expect(await codeOf(downloadPdf(ucr, "123456789/28901", dir))).toBe("too_large");
    expect(await readdir(dir)).toEqual([]);
  });

  it("refuses repositories that are not verified", async () => {
    const fetchMock = stubRepository();
    const unverified = { ...REPOSITORIES.UNA, verified: false };
    expect(await codeOf(downloadPdf(unverified, "1/2", dir))).toBe("not_configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("resolving a link-only record", () => {
  const DOI = "10.1000/abc-123";
  const TITLE = "Estudio de prueba sobre biodiversidad tropical";
  const stub = () => makePdf([`Enlace para consultar el contenido https://doi.org/${DOI}`]);
  const article = () => makePdf([`${TITLE}. Resumen del artículo ${DOI}`, "Segunda página con el texto completo del artículo."]);
  const ucrApi = "https://repositorio.sibdi.ucr.ac.cr/server/api";
  const conareApi = "https://repositorio.conare.ac.cr/server/api";
  const SELF = "123456789/1";
  type Route = { body: Buffer | string; status?: number; type?: string };

  function recordRoutes(api: string, handle: string, name: string, pdf: Buffer, contentUrl: string): Record<string, Route> {
    const uuid = `uuid-${handle.replace(/\W/g, "")}`;
    return {
      [`${api}/pid/find?id=${encodeURIComponent(handle)}`]: { body: JSON.stringify({ uuid, name: TITLE }), type: "application/json" },
      [`${api}/core/items/${uuid}/bundles`]: {
        body: JSON.stringify({ _embedded: { bundles: [{ name: "ORIGINAL", _links: { bitstreams: { href: `${api}/bundles/${uuid}/bitstreams` } } }] } }),
        type: "application/json",
      },
      [`${api}/bundles/${uuid}/bitstreams`]: {
        body: JSON.stringify({ _embedded: { bitstreams: [{ name, _links: { content: { href: contentUrl } } }] } }),
        type: "application/json",
      },
      [contentUrl]: { body: pdf, type: "application/pdf" },
    };
  }

  function serve(routes: Record<string, Route>) {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      const route = routes[url];
      if (!route) return new Response("{}", { status: 404 });
      return new Response(route.body, { status: route.status ?? 200, headers: { "Content-Type": route.type ?? "application/pdf" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  const selfRoutes = (content: Buffer) => recordRoutes(ucrApi, SELF, "Enlace para consultar el contenido.pdf", content, "https://repositorio.sibdi.ucr.ac.cr/c/self");

  it("uses a copy of the same DOI from another repository", async () => {
    const copy = article();
    serve({
      ...selfRoutes(stub()),
      ...recordRoutes(conareApi, "20.500.12337/9", "articulo.pdf", copy, "https://repositorio.conare.ac.cr/c/copy"),
    });
    const r = await downloadPdf(ucr, SELF, dir, () => [{ repo: REPOSITORIES.CONARE, handle: "20.500.12337/9" }]);
    expect(r.via).toBe("repository");
    expect(r.source_url).toBe("https://repositorio.conare.ac.cr/c/copy");
    expect(r.file_name).toBe("UCR_123456789_1.pdf");
    expect(Buffer.from(await readFile(r.path))).toEqual(copy);
  });

  it("follows the DOI to an open-access copy found through OpenAlex", async () => {
    const copy = article();
    serve({
      ...selfRoutes(stub()),
      [`https://doi.org/${DOI}`]: { body: "<html>landing</html>", type: "text/html" },
      [`https://api.openalex.org/works/doi:${encodeURIComponent(DOI)}`]: {
        body: JSON.stringify({ best_oa_location: { pdf_url: "https://oa.test/articulo.pdf" }, locations: [] }),
        type: "application/json",
      },
      "https://oa.test/articulo.pdf": { body: copy, type: "application/pdf" },
    });
    const r = await downloadPdf(ucr, SELF, dir);
    expect(r.via).toBe("openalex");
    expect(r.source_url).toBe("https://oa.test/articulo.pdf");
    expect(Buffer.from(await readFile(r.path))).toEqual(copy);
  });

  it("uses the link itself when it points directly to the PDF", async () => {
    const link = `https://doi.org/${DOI}`;
    const direct = makePdf([`${TITLE}. ${link}`, "Texto del artículo en la segunda página."]);
    serve({
      ...selfRoutes(makePdf([`Enlace para consultar el contenido ${"https://files.test/a.pdf"}`])),
      "https://files.test/a.pdf": { body: direct, type: "application/pdf" },
    });
    const r = await downloadPdf(ucr, SELF, dir);
    expect(r.via).toBe("link");
    expect(r.source_url).toBe("https://files.test/a.pdf");
  });

  it("uses the record's DOI metadata when the stub link points to a wrong DOI", async () => {
    const copy = article();
    const routes = selfRoutes(makePdf(["Enlace para consultar el contenido https://doi.org/10.1000/wrong-999"]));
    const uuid = `uuid-${SELF.replace(/\W/g, "")}`;
    routes[`${ucrApi}/pid/find?id=${encodeURIComponent(SELF)}`] = {
      body: JSON.stringify({ uuid, name: TITLE, metadata: { "dc.identifier.doi": [{ value: `doi: ${DOI}` }] } }),
      type: "application/json",
    };
    serve({
      ...routes,
      [`https://api.openalex.org/works/doi:${encodeURIComponent(DOI)}`]: {
        body: JSON.stringify({ best_oa_location: { pdf_url: "https://oa.test/articulo.pdf" }, locations: [] }),
        type: "application/json",
      },
      "https://oa.test/articulo.pdf": { body: copy, type: "application/pdf" },
    });
    const r = await downloadPdf(ucr, SELF, dir);
    expect(r.via).toBe("openalex");
    expect(Buffer.from(await readFile(r.path))).toEqual(copy);
  });

  it("reports the DOI from the record metadata when no copy is found", async () => {
    const routes = selfRoutes(stub());
    const uuid = `uuid-${SELF.replace(/\W/g, "")}`;
    routes[`${ucrApi}/pid/find?id=${encodeURIComponent(SELF)}`] = {
      body: JSON.stringify({ uuid, name: TITLE, metadata: { "dc.identifier.doi": [{ value: `doi: ${DOI}` }] } }),
      type: "application/json",
    };
    serve(routes);
    const error = await downloadPdf(ucr, SELF, dir).catch(e => e as DownloadError);
    expect(error.code).toBe("link_only");
    expect(error.externalUrl).toBe(`https://doi.org/${DOI}`);
  });

  it("does not accept an open copy that is a different document", async () => {
    const other = makePdf(["Geología marina y sedimentos oceánicos del Pacífico.", "Otra página sin relación con el registro."]);
    serve({
      ...selfRoutes(stub()),
      [`https://api.openalex.org/works/doi:${encodeURIComponent(DOI)}`]: {
        body: JSON.stringify({ best_oa_location: { pdf_url: "https://oa.test/otro.pdf" }, locations: [] }),
        type: "application/json",
      },
      "https://oa.test/otro.pdf": { body: other, type: "application/pdf" },
    });
    const error = await downloadPdf(ucr, SELF, dir).catch(e => e as DownloadError);
    expect(error.code).toBe("link_only");
    expect(error.externalUrl).toBe(`https://doi.org/${DOI}`);
    expect(error.message).toContain("a different document");
    expect(await readdir(dir)).toEqual([]);
  });

  it("does not take a whole journal issue for the article when its title appears only in the contents", async () => {
    const issue = makePdf([
      "Editorial del número",
      "Contenido de la revista",
      `${TITLE} página 12`,
      "Otro artículo distinto",
    ]);
    serve({
      ...selfRoutes(makePdf(["Enlace para consultar el contenido https://files.test/issue.pdf"])),
      "https://files.test/issue.pdf": { body: issue, type: "application/pdf" },
    });
    const error = await downloadPdf(ucr, SELF, dir).catch(e => e as DownloadError);
    expect(error.code).toBe("link_only");
    expect(await readdir(dir)).toEqual([]);
  });

  it("reports the attempts when no copy is found", async () => {
    serve(selfRoutes(stub()));
    const error = await downloadPdf(ucr, SELF, dir).catch(e => e as DownloadError);
    expect(error.code).toBe("link_only");
    expect(error.message).toContain("No open copy was found");
    expect(error.message).toContain("openalex");
    expect(await readdir(dir)).toEqual([]);
  });
});

describe("resolveOutputDir", () => {
  it("uses the download folder when no output_dir is given", async () => {
    expect(await resolveOutputDir(dir)).toBe(resolve(dir));
  });

  it("accepts subfolders, including ones that do not exist yet", async () => {
    expect(await resolveOutputDir(dir, "tesis/UCR")).toBe(join(resolve(dir), "tesis", "UCR"));
    expect(await resolveOutputDir(dir, join(dir, "inside"))).toBe(join(resolve(dir), "inside"));
  });

  it("rejects paths that climb out of the download folder", async () => {
    await expect(resolveOutputDir(dir, "..")).rejects.toMatchObject({ code: "outside_download_dir" });
    await expect(resolveOutputDir(dir, "a/../../escape")).rejects.toMatchObject({ code: "outside_download_dir" });
    await expect(resolveOutputDir(dir, tmpdir())).rejects.toMatchObject({ code: "outside_download_dir" });
  });

  it("rejects a subfolder that is a link pointing outside the download folder", async () => {
    const outside = await mkdtemp(join(tmpdir(), "cr-outside-"));
    try {
      await symlink(outside, join(dir, "link"), "junction");
      await expect(resolveOutputDir(dir, "link/sub")).rejects.toMatchObject({ code: "outside_download_dir" });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("does not create folders while checking the path", async () => {
    await expect(resolveOutputDir(join(dir, "missing-root"), "x")).resolves.toBeTruthy();
    expect(await readdir(dir)).toEqual([]);
  });
});

describe("helpers", () => {
  it("prefers a file named .pdf and falls back to its MIME type", () => {
    expect(pickPdf([{ name: "a.docx", _links: { content: { href: "x" } } }, { name: "b.PDF", _links: { content: { href: "y" } } }])?.name).toBe("b.PDF");
    expect(pickPdf([{ name: "scan", mimeType: "application/pdf", _links: { content: { href: "z" } } }])?.name).toBe("scan");
    expect(pickPdf([{ name: "a.docx", _links: { content: { href: "x" } } }])).toBeUndefined();
  });

  it("builds a safe file name from the repository and handle", () => {
    expect(fileNameFor("CONARE", "20.500.12337/11841")).toBe("CONARE_20.500.12337_11841.pdf");
  });

  it("maps OAI endpoints to their REST API base", () => {
    expect(restBase(REPOSITORIES.CONARE)).toBe("https://repositorio.conare.ac.cr/server/api");
    expect(restBase(REPOSITORIES.UNED)).toBe("https://repositorio.uned.ac.cr/server/api");
    expect(restBase(REPOSITORIES.UNA)).toBe("https://repositorio.una.ac.cr/server/api");
    expect(restBase({ ...REPOSITORIES.UNA, base: null })).toBeNull();
  });
});
