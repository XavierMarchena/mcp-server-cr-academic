import { describe, it, expect } from "vitest";
import { KimukClient, parseEndNote, parseKimukRecord } from "../src/kimuk.js";

const SUMMARY = {
  id: "RUNA_abc123",
  title: "Administración pública municipal",
  authors: {
    primary: { "Monge Gutiérrez, María José": { role: ["author"] } },
    secondary: { "Garbanzo Núñez, Jose Antonio": { role: ["author"] } },
    corporate: [],
  },
  subjects: [["REGIÓN HUETAR NORTE (COSTA RICA)"], ["GOBIERNO LOCAL"], ["GOBIERNO LOCAL"]],
  languages: ["spa"],
  formats: [],
  urls: [{ url: "http://hdl.handle.net/11056/22977", desc: "http://hdl.handle.net/11056/22977" }],
};

const ENDNOTE = `%0 Book
%A Monge Gutiérrez, María José
%E Garbanzo Núñez, Jose Antonio
%D 2022
%G spa
%T Administración pública municipal
%U http://hdl.handle.net/11056/22977
%X Resumen de prueba del fallback
con una segunda línea.
`;

describe("parseKimukRecord", () => {
  it("maps a VuFind summary to a UNA record", () => {
    const rec = parseKimukRecord(SUMMARY);
    expect(rec).not.toBeNull();
    expect(rec!.repo).toBe("UNA");
    expect(rec!.oai_id).toBe("RUNA_abc123");
    expect(rec!.handle).toBe("11056/22977");
    expect(rec!.title).toBe("Administración pública municipal");
    expect(rec!.creators).toEqual(["Monge Gutiérrez, María José", "Garbanzo Núñez, Jose Antonio"]);
    expect(rec!.subjects).toEqual(["REGIÓN HUETAR NORTE (COSTA RICA)", "GOBIERNO LOCAL"]);
    expect(rec!.language).toBe("spa");
    expect(rec!.type).toBeNull();
    expect(rec!.year).toBeNull();
    expect(rec!.landing_url).toBe("https://hdl.handle.net/11056/22977");
  });

  it("returns null without an id", () => {
    expect(parseKimukRecord(null)).toBeNull();
    expect(parseKimukRecord({ title: "x" })).toBeNull();
  });

  it("tolerates author/subject/url shape variants", () => {
    const rec = parseKimukRecord({
      id: "RUNA_def456",
      title: "Registro con variantes",
      authors: {
        primary: ["Pérez, Ana", { name: "Sosa, Luis" }, { value: "Vargas, Carmen" }],
        secondary: "Chaves, Diego",
        corporate: { "Consejo Nacional de Rectores": { role: ["author"] } },
      },
      subjects: ["ADMINISTRACIÓN PÚBLICA", ["GOBIERNO LOCAL"]],
      formats: ["article"],
      urls: ["https://hdl.handle.net/11056/1"],
    });
    expect(rec!.creators).toEqual(["Pérez, Ana", "Sosa, Luis", "Vargas, Carmen", "Chaves, Diego", "Consejo Nacional de Rectores"]);
    expect(rec!.subjects).toEqual(["ADMINISTRACIÓN PÚBLICA", "GOBIERNO LOCAL"]);
    expect(rec!.type).toBe("article");
    expect(rec!.language).toBeNull();
    expect(rec!.handle).toBe("11056/1");
  });
});

describe("parseEndNote", () => {
  it("extracts year, language and multiline abstract", () => {
    expect(parseEndNote(ENDNOTE)).toEqual({
      year: 2022,
      abstract: "Resumen de prueba del fallback con una segunda línea.",
      language: "spa",
    });
  });

  it("tolerates a missing year", () => {
    expect(parseEndNote("%0 Book\n%T Sin año\n").year).toBeNull();
  });
});

describe("KimukClient", () => {
  it("searches with the Repositorio UNA and publishDate filters", async () => {
    const calls: string[] = [];
    const client = new KimukClient(async (url) => {
      calls.push(url);
      return JSON.stringify({ resultCount: 49, records: [SUMMARY] });
    });
    const found = await client.searchUna(["administracion", "publica"], 2020, 2026, 20);
    expect(found.resultCount).toBe(49);
    expect(found.records[0].handle).toBe("11056/22977");
    const url = new URL(calls[0]);
    expect(url.hostname).toBe("kimuk.conare.ac.cr");
    expect(url.pathname).toBe("/api/v1/search");
    expect(url.searchParams.get("lookfor")).toBe("administracion publica");
    expect(url.searchParams.get("type")).toBe("AllFields");
    expect(url.searchParams.get("limit")).toBe("20");
    expect(url.searchParams.getAll("filter[]")).toEqual([
      'reponame_str:"Repositorio UNA"',
      "publishDate:[2020 TO 2026]",
    ]);
  });

  it("uses an open-ended publishDate range when only one bound is given", async () => {
    const calls: string[] = [];
    const client = new KimukClient(async (url) => {
      calls.push(url);
      return JSON.stringify({ resultCount: 0, records: [] });
    });
    await client.searchUna(["prueba"], undefined, 2026, 5);
    expect(new URL(calls[0]).searchParams.getAll("filter[]")).toContain("publishDate:[* TO 2026]");
  });

  it("rejects an HTML response instead of treating it as an empty result", async () => {
    const client = new KimukClient(async () => "<html>Request Rejected</html>");
    await expect(client.searchUna(["prueba"])).rejects.toThrow("Kímuk search returned invalid JSON");
  });

  it("enriches a record's year and abstract from the EndNote export, keeping API authors", async () => {
    const calls: { url: string; accept: string }[] = [];
    const client = new KimukClient(async (url, accept) => {
      calls.push({ url, accept });
      return ENDNOTE;
    });
    const rec = parseKimukRecord(SUMMARY)!;
    const enriched = await client.enrich(rec);
    expect(enriched.year).toBe(2022);
    expect(enriched.date).toBe("2022");
    expect(enriched.abstract).toBe("Resumen de prueba del fallback con una segunda línea.");
    expect(enriched.creators).toEqual(["Monge Gutiérrez, María José", "Garbanzo Núñez, Jose Antonio"]);
    expect(calls[0].url).toBe("https://kimuk.conare.ac.cr/Record/RUNA_abc123/Export?style=EndNote");
    expect(calls[0].accept).toBe("text/plain");
  });
});
