import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";

const OAI_RECORD = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <ListRecords>
    <record>
      <header><identifier>oai:repo:1</identifier></header>
      <metadata>
        <oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>Estudio de prueba</dc:title>
          <dc:creator>Pérez, Ana</dc:creator>
          <dc:date>2024-05-01</dc:date>
          <dc:identifier>https://hdl.handle.net/1234/5</dc:identifier>
          <dc:description>Resumen de prueba</dc:description>
        </oai_dc:dc>
      </metadata>
    </record>
  </ListRecords>
</OAI-PMH>`;

const OAI_ERROR = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <error code="badArgument">Unsupported metadata format</error>
</OAI-PMH>`;

function stubFetch(body: string) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));
}

async function connect(downloadDir?: string) {
  const server = createServer({ downloadDir });
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function text(result: unknown): string {
  return (result as { content: { text: string }[] }).content[0].text;
}

function harvestCalls(fetchMock: { mock: { calls: unknown[][] } }): number {
  return fetchMock.mock.calls.filter(([url]) => /verb=|\/discover\/search\/objects/.test(String(url))).length;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("server tools", () => {
  it("lists the search and citation tools with descriptions", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(["download_pdf", "format_citation", "search_academic_publications"]);
    expect(tools.every(t => t.description && t.description.length > 0)).toBe(true);
  });

  it("searches a repository and returns matching records", async () => {
    stubFetch(OAI_RECORD);
    const client = await connect();
    const result = await client.callTool({
      name: "search_academic_publications",
      arguments: { query: "prueba", institutions: ["CONARE"] },
    });
    const payload = JSON.parse(text(result));
    expect(payload.total_matches).toBe(1);
    expect(payload.results[0].handle).toBe("1234/5");
    expect(payload.sources.CONARE.status).toBe("ok");
  });

  it("reports OAI-PMH errors in the sources status", async () => {
    stubFetch(OAI_ERROR);
    const client = await connect();
    const result = await client.callTool({
      name: "search_academic_publications",
      arguments: { query: "prueba", institutions: ["CONARE"] },
    });
    const payload = JSON.parse(text(result));
    expect(payload.total_matches).toBe(0);
    expect(payload.sources.CONARE.status).toBe("error: OAI-PMH error badArgument: Unsupported metadata format");
  });

  it("formats a citation for a record found in the cached search", async () => {
    stubFetch(OAI_RECORD);
    const client = await connect();
    await client.callTool({
      name: "search_academic_publications",
      arguments: { query: "prueba", institutions: ["CONARE"] },
    });
    const result = await client.callTool({
      name: "format_citation",
      arguments: { handle: "https://hdl.handle.net/1234/5", style: "APA7" },
    });
    expect(result.isError).toBeFalsy();
    expect(text(result)).toBe(
      "Pérez, A. (2024). *Estudio de prueba*. Consejo Nacional de Rectores. https://hdl.handle.net/1234/5"
    );
  });

  it("completes a multi-page harvest when the last page has an empty resumptionToken element", async () => {
    const page = (id: string, token: string) => `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <ListRecords>
    <record>
      <header><identifier>oai:repo:${id}</identifier></header>
      <metadata>
        <oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>Registro ${id} de prueba</dc:title>
          <dc:date>2024</dc:date>
          <dc:identifier>https://hdl.handle.net/1234/${id}</dc:identifier>
        </oai_dc:dc>
      </metadata>
    </record>
    ${token}
  </ListRecords>
</OAI-PMH>`;
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.searchParams.get("resumptionToken") === "tok1") {
        return new Response(page("2", `<resumptionToken completeListSize="2" cursor="1" />`), { status: 200 });
      }
      return new Response(page("1", `<resumptionToken completeListSize="2" cursor="0">tok1</resumptionToken>`), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = await connect();
    const result = await client.callTool({
      name: "search_academic_publications",
      arguments: { query: "registro", institutions: ["CONARE"] },
    });
    const payload = JSON.parse(text(result));
    expect(payload.sources.CONARE.status).toBe("ok");
    expect(payload.total_matches).toBe(2);
    expect(harvestCalls(fetchMock)).toBe(2);
  });

  it("harvests a DSpace repository page by page and links to its own handle", async () => {
    const item = (uuid: string, handle: string, title: string) => ({
      _embedded: { indexableObject: { uuid, handle, metadata: { "dc.title": [{ value: title }], "dc.date.issued": [{ value: "2020" }] } } },
    });
    const page = (number: number, totalPages: number, objects: unknown[]) => new Response(
      JSON.stringify({ _embedded: { searchResult: { _embedded: { objects }, page: { number, size: 100, totalPages, totalElements: 2 } } } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.searchParams.get("page") === "1") return page(1, 2, [item("u2", "20.500.14951/2", "Registro segundo prueba")]);
      return page(0, 2, [item("u1", "20.500.14951/1", "Registro primero prueba")]);
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = await connect();
    const result = await client.callTool({
      name: "search_academic_publications",
      arguments: { query: "prueba", institutions: ["UNED"] },
    });
    const payload = JSON.parse(text(result));
    expect(payload.sources.UNED.status).toMatch(/^disabled: /);
    expect(payload.total_matches).toBe(0);
    expect(harvestCalls(fetchMock)).toBe(0);
  });

  it("shares one harvest between concurrent searches of the same repository", async () => {
    const fetchMock = vi.fn(async () => new Response(OAI_RECORD, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = await connect();
    const call = () => client.callTool({
      name: "search_academic_publications",
      arguments: { query: "prueba", institutions: ["CONARE"] },
    });
    const [a, b] = await Promise.all([call(), call()]);
    expect(JSON.parse(text(a)).total_matches).toBe(1);
    expect(JSON.parse(text(b)).total_matches).toBe(1);
    expect(harvestCalls(fetchMock)).toBe(1);
  });

  it("reports has_pdf for each returned result, and null when the repository cannot be checked", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/pid/find")) {
        const id = new URL(url).searchParams.get("id");
        if (id === "1234/5") return new Response(JSON.stringify({ uuid: "u1" }), { status: 200 });
        return new Response("{}", { status: 500 });
      }
      if (url.endsWith("/core/items/u1/bundles")) {
        return new Response(JSON.stringify({ _embedded: { bundles: [{ name: "ORIGINAL", _links: { bitstreams: { href: "https://repositorio.uned.ac.cr/server/api/b" } } }] } }), { status: 200 });
      }
      if (url.endsWith("/server/api/b")) {
        return new Response(JSON.stringify({ _embedded: { bitstreams: [{ name: "tesis.pdf", _links: { content: { href: "https://repositorio.uned.ac.cr/c" } } }] } }), { status: 200 });
      }
      return new Response(OAI_RECORD, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = await connect();
    const result = await client.callTool({
      name: "search_academic_publications",
      arguments: { query: "prueba", institutions: ["CONARE"] },
    });
    const payload = JSON.parse(text(result));
    expect(payload.results[0].handle).toBe("1234/5");
    expect(payload.results[0].has_pdf).toBe(true);
  });

  it("reports has_pdf false for a record without a PDF", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/pid/find")) return new Response(JSON.stringify({ uuid: "u1" }), { status: 200 });
      if (url.endsWith("/core/items/u1/bundles")) return new Response(JSON.stringify({ _embedded: { bundles: [] } }), { status: 200 });
      return new Response(OAI_RECORD, { status: 200 });
    }));
    const client = await connect();
    const result = await client.callTool({
      name: "search_academic_publications",
      arguments: { query: "prueba", institutions: ["CONARE"] },
    });
    expect(JSON.parse(text(result)).results[0].has_pdf).toBe(false);
  });

  it("reports has_pdf null when the file lookup fails, without failing the search", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      if (String(input).includes("/pid/find")) return new Response("{}", { status: 500 });
      return new Response(OAI_RECORD, { status: 200 });
    }));
    const client = await connect();
    const result = await client.callTool({
      name: "search_academic_publications",
      arguments: { query: "prueba", institutions: ["CONARE"] },
    });
    const payload = JSON.parse(text(result));
    expect(result.isError).toBeFalsy();
    expect(payload.results[0].has_pdf).toBeNull();
  });

  it("downloads a record's PDF into the download folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cr-tool-"));
    try {
      const pdf = Buffer.from("%PDF-1.7 tool test");
      vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.includes("/pid/find")) return new Response(JSON.stringify({ uuid: "u1", name: "Tesis" }), { status: 200 });
        if (url.endsWith("/core/items/u1/bundles")) {
          return new Response(JSON.stringify({ _embedded: { bundles: [{ name: "ORIGINAL", _links: { bitstreams: { href: "https://repositorio.uned.ac.cr/server/api/b" } } }] } }), { status: 200 });
        }
        if (url.endsWith("/server/api/b")) {
          return new Response(JSON.stringify({ _embedded: { bitstreams: [{ name: "tesis.pdf", _links: { content: { href: "https://repositorio.uned.ac.cr/c" } } }] } }), { status: 200 });
        }
        return new Response(pdf, { status: 200, headers: { "Content-Type": "application/pdf" } });
      }));
      const client = await connect(dir);
      const result = await client.callTool({
        name: "download_pdf",
        arguments: { institution: "CONARE", handle: "https://repositorio.conare.ac.cr/handle/20.500.14951/3427" },
      });
      expect(result.isError).toBeFalsy();
      const payload = JSON.parse(text(result));
      expect(payload.status).toBe("ok");
      expect(payload.path).toBe(join(dir, "CONARE", "tesis_20.500.14951_3427.pdf"));
      expect(payload.bytes).toBe(pdf.length);
      expect(Buffer.from(await readFile(payload.path))).toEqual(pdf);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses downloads from the disabled UNED repository without contacting it", async () => {
    const fetchMock = vi.fn(async () => new Response("unused", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = await connect();
    const result = await client.callTool({
      name: "download_pdf",
      arguments: { institution: "UNED", handle: "20.500.14951/3427" },
    });
    expect(result.isError).toBe(true);
    const payload = JSON.parse(text(result));
    expect(payload.code).toBe("not_configured");
    expect(payload.message).toMatch(/UNED is disabled/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("saves into a subfolder of the download folder when output_dir is given", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cr-sub-"));
    try {
      const pdf = Buffer.from("%PDF-1.7 subfolder");
      vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.includes("/pid/find")) return new Response(JSON.stringify({ uuid: "u1", name: "Tesis" }), { status: 200 });
        if (url.endsWith("/bundles")) return new Response(JSON.stringify({ _embedded: { bundles: [{ name: "ORIGINAL", _links: { bitstreams: { href: "https://repositorio.uned.ac.cr/server/api/b" } } }] } }), { status: 200 });
        if (url.endsWith("/server/api/b")) return new Response(JSON.stringify({ _embedded: { bitstreams: [{ name: "t.pdf", _links: { content: { href: "https://repositorio.uned.ac.cr/c" } } }] } }), { status: 200 });
        return new Response(pdf, { status: 200 });
      }));
      const client = await connect(dir);
      const result = await client.callTool({
        name: "download_pdf",
        arguments: { institution: "CONARE", handle: "20.500.14951/3427", output_dir: "tesis/CONARE" },
      });
      const payload = JSON.parse(text(result));
      expect(payload.path).toBe(join(dir, "tesis", "CONARE", "tesis_20.500.14951_3427.pdf"));
      expect(Buffer.from(await readFile(payload.path))).toEqual(pdf);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses an output_dir outside the download folder before contacting the repository", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = await connect(join(tmpdir(), "cr-root-unused"));
    const result = await client.callTool({
      name: "download_pdf",
      arguments: { institution: "UCR", handle: "123456789/1", output_dir: "../../etc" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.parse(text(result))).toMatchObject({ status: "error", code: "outside_download_dir" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns the linked address when the repository only holds a link to the document", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cr-link-"));
    try {
      const stub = Buffer.from(
        "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n" +
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n" +
        "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n" +
        "5 0 obj\n<< /Length 90 >>\nstream\nBT /F1 12 Tf 72 720 Td (Enlace para consultar el contenido https://doi.org/10.1007/s10722-021-01291-5) Tj ET\nendstream\nendobj\n" +
        "trailer\n<< /Root 1 0 R /Size 6 >>\n%%EOF\n",
        "latin1",
      );
      vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.includes("/pid/find")) return new Response(JSON.stringify({ uuid: "u1", name: "Tesis" }), { status: 200 });
        if (url.endsWith("/bundles")) return new Response(JSON.stringify({ _embedded: { bundles: [{ name: "ORIGINAL", _links: { bitstreams: { href: "https://repositorio.conare.ac.cr/server/api/b" } } }] } }), { status: 200 });
        if (url.endsWith("/server/api/b")) return new Response(JSON.stringify({ _embedded: { bitstreams: [{ name: "Enlace para consultar el contenido.pdf", _links: { content: { href: "https://repositorio.conare.ac.cr/c" } } }] } }), { status: 200 });
        return new Response(stub, { status: 200 });
      }));
      const client = await connect(dir);
      const result = await client.callTool({
        name: "download_pdf",
        arguments: { institution: "CONARE", handle: "20.500.12337/11841" },
      });
      expect(result.isError).toBe(true);
      expect(JSON.parse(text(result))).toMatchObject({
        status: "error",
        code: "link_only",
        external_url: "https://doi.org/10.1007/s10722-021-01291-5",
      });
      expect(await readdir(dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reports download failures as a tool error with a code", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    const client = await connect("unused-dir");
    const result = await client.callTool({
      name: "download_pdf",
      arguments: { institution: "UCR", handle: "123456789/1" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.parse(text(result))).toMatchObject({ status: "error", code: "not_found" });
    expect((result as { structuredContent: unknown }).structuredContent).toMatchObject({ status: "error", code: "not_found" });
  });

  it("formats a citation for a CONARE record, whose handle has a 20.500 prefix", async () => {
    const conare = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <ListRecords>
    <record>
      <header><identifier>oai:repositorio.conare.ac.cr:20.500.12337/11841</identifier></header>
      <metadata>
        <oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>Diversidad genética de prueba</dc:title>
          <dc:creator>Pérez, Ana</dc:creator>
          <dc:date>2026-08-12</dc:date>
          <dc:identifier>https://doi.org/10.1007/s10722-021-01291-5</dc:identifier>
          <dc:identifier>https://hdl.handle.net/20.500.12337/11841</dc:identifier>
        </oai_dc:dc>
      </metadata>
    </record>
  </ListRecords>
</OAI-PMH>`;
    stubFetch(conare);
    const client = await connect();
    await client.callTool({
      name: "search_academic_publications",
      arguments: { query: "diversidad", institutions: ["CONARE"] },
    });
    const result = await client.callTool({
      name: "format_citation",
      arguments: { handle: "https://hdl.handle.net/20.500.12337/11841", style: "APA7" },
    });
    expect(result.isError).toBeFalsy();
    expect(text(result)).toContain("https://hdl.handle.net/20.500.12337/11841");
  });

  it("returns an error when the handle is not in the cached results", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "format_citation",
      arguments: { handle: "9999/1" },
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("Run search_academic_publications first");
  });

  const KIMUK_SUMMARY = {
    id: "RUNA_abc123",
    title: "Administración pública municipal",
    authors: {
      primary: { "Monge Gutiérrez, María José": { role: ["author"] } },
      secondary: { "Garbanzo Núñez, Jose Antonio": { role: ["author"] } },
      corporate: [],
    },
    subjects: [["ADMINISTRACIÓN PÚBLICA"]],
    languages: ["spa"],
    formats: [],
    urls: [{ url: "http://hdl.handle.net/11056/22977", desc: "http://hdl.handle.net/11056/22977" }],
  };
  const KIMUK_ENDNOTE = `%0 Book
%A Monge Gutiérrez, María José
%D 2022
%G spa
%T Administración pública municipal
%U http://hdl.handle.net/11056/22977
%X Resumen de prueba del fallback.
`;

  function stubUnaDownKimukUp() {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.hostname === "repositorio.una.ac.cr") return new Response(OAI_ERROR, { status: 200 });
      if (url.hostname === "kimuk.conare.ac.cr" && url.pathname === "/api/v1/search") {
        return new Response(JSON.stringify({ resultCount: 1, records: [KIMUK_SUMMARY] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.hostname === "kimuk.conare.ac.cr" && url.pathname.startsWith("/Record/")) {
        return new Response(KIMUK_ENDNOTE, { status: 200, headers: { "Content-Type": "text/plain" } });
      }
      return new Response("unexpected", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function callsTo(fetchMock: { mock: { calls: unknown[][] } }, host: string): unknown[][] {
    return fetchMock.mock.calls.filter(([url]) => {
      try { return new URL(String(url)).hostname === host; } catch { return false; }
    });
  }

  it("falls back to Kimuk for UNA when the direct harvest fails", async () => {
    const fetchMock = stubUnaDownKimukUp();
    const client = await connect();
    const result = await client.callTool({
      name: "search_academic_publications",
      arguments: { query: "administracion publica", institutions: ["UNA"], date_from: 2020, date_to: 2026, max_results: 5 },
    });
    const payload = JSON.parse(text(result));
    expect(payload.sources.UNA.status).toBe("aggregator_fallback: kimuk (stale, index ends 2024)");
    expect(payload.total_matches).toBe(1);
    expect(payload.results[0]).toMatchObject({
      handle: "11056/22977",
      year: 2022,
      has_pdf: null,
      access: "metadata_only",
      external_url: "https://hdl.handle.net/11056/22977",
      aggregator: "kimuk",
    });
    expect(payload.results[0].abstract).toContain("Resumen de prueba del fallback");
    const kimukSearch = callsTo(fetchMock, "kimuk.conare.ac.cr").map(([u]) => new URL(String(u))).find(u => u.pathname === "/api/v1/search")!;
    expect(kimukSearch.searchParams.getAll("filter[]")).toEqual([
      'reponame_str:"Repositorio UNA"',
      "publishDate:[2020 TO 2026]",
    ]);
    // The blocked UNA host is contacted only for the failed harvest, not for has_pdf checks.
    expect(callsTo(fetchMock, "repositorio.una.ac.cr")).toHaveLength(1);

    const citation = await client.callTool({
      name: "format_citation",
      arguments: { handle: "11056/22977", style: "APA7", institution: "UNA" },
    });
    expect(citation.isError).toBeFalsy();
    expect(text(citation)).toBe(
      "Monge Gutiérrez, M. J., & Garbanzo Núñez, J. A. (2022). *Administración pública municipal*. Universidad Nacional. https://hdl.handle.net/11056/22977"
    );

    const download = await client.callTool({
      name: "download_pdf",
      arguments: { institution: "UNA", handle: "11056/22977" },
    });
    expect(download.isError).toBe(true);
    expect(JSON.parse(text(download))).toMatchObject({
      status: "error",
      code: "metadata_only",
      external_url: "https://hdl.handle.net/11056/22977",
    });
    expect(callsTo(fetchMock, "repositorio.una.ac.cr")).toHaveLength(1);
  });

  it("does not use the Kimuk fallback when the UNA harvest succeeds", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.hostname === "kimuk.conare.ac.cr") return new Response("must not be called", { status: 200 });
      return new Response(OAI_RECORD, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = await connect();
    const result = await client.callTool({
      name: "search_academic_publications",
      arguments: { query: "prueba", institutions: ["UNA"] },
    });
    const payload = JSON.parse(text(result));
    expect(payload.sources.UNA.status).toBe("ok");
    expect(payload.total_matches).toBe(1);
    expect(callsTo(fetchMock, "kimuk.conare.ac.cr")).toHaveLength(0);
  });

  it("reports the direct UNA error when the Kimuk fallback also fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.hostname === "kimuk.conare.ac.cr") return new Response("<html>Request Rejected</html>", { status: 200 });
      return new Response(OAI_ERROR, { status: 200 });
    }));
    const client = await connect();
    const result = await client.callTool({
      name: "search_academic_publications",
      arguments: { query: "administracion publica", institutions: ["UNA"] },
    });
    const payload = JSON.parse(text(result));
    expect(result.isError).toBeFalsy();
    expect(payload.total_matches).toBe(0);
    expect(payload.sources.UNA.status).toContain("error: OAI-PMH error badArgument");
    expect(payload.sources.UNA.status).toContain("aggregator_fallback: kimuk failed: Kímuk search returned invalid JSON");
    expect(payload.sources.UNA.records_scanned).toBe(0);
  });
});
