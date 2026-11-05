import { describe, it, expect, vi, afterEach } from "vitest";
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

async function connect() {
  const server = createServer();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function text(result: unknown): string {
  return (result as { content: { text: string }[] }).content[0].text;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("server tools", () => {
  it("lists the search and citation tools with descriptions", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(["format_citation", "search_academic_publications"]);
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
    expect(fetchMock).toHaveBeenCalledTimes(2);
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
    expect(payload.sources.UNED.status).toBe("ok");
    expect(payload.total_matches).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(payload.results.map((r: { landing_url: string }) => r.landing_url).sort()).toEqual([
      "https://repositorio.uned.ac.cr/handle/20.500.14951/1",
      "https://repositorio.uned.ac.cr/handle/20.500.14951/2",
    ]);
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
    expect(fetchMock).toHaveBeenCalledTimes(1);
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
});
