import { describe, it, expect } from "vitest";
import { format_citation } from "../src/citations.js";
import { makeRecord } from "../src/oai.js";

const base = {
  repo: "UNED",
  oai_id: "oai:repo:1",
  handle: "1234/5",
  title: "Estudio {de} prueba",
  creators: ["Pérez, Ana"],
  date: "2024-05-01",
  year: 2024,
  abstract: "",
  subjects: [],
  rights: null,
  language: null,
  urls: [],
};

describe("format_citation", () => {
  it("formats APA7 with initials and landing URL", () => {
    const rec = makeRecord(base);
    expect(format_citation(rec, "APA7")).toBe(
      "Pérez, A. (2024). *Estudio {de} prueba*. Universidad Estatal a Distancia. https://hdl.handle.net/1234/5"
    );
  });

  it("uses n.d. and no author when metadata is missing", () => {
    const rec = makeRecord({ ...base, creators: [], year: null });
    expect(format_citation(rec, "APA7")).toContain("(n.d.)");
  });

  it("formats BibTeX with a cleaned title", () => {
    const out = format_citation(makeRecord(base), "BibTeX");
    expect(out).toContain("@misc{Perez2024,");
    expect(out).toContain("title = {Estudio de prueba},");
    expect(out).toContain("url = {https://hdl.handle.net/1234/5},");
  });

  it("escapes LaTeX control characters in BibTeX fields", () => {
    const rec = makeRecord({ ...base, title: "Costos 100% & \\input{/etc/passwd} $x^2$ #1 a_b", creators: ["Pérez, Ana"] });
    const out = format_citation(rec, "BibTeX");
    expect(out).toContain("title = {Costos 100\\% \\& \\textbackslash{}input/etc/passwd \\$x\\textasciicircum{}2\\$ \\#1 a\\_b},");
  });

  it("omits the BibTeX url when the record has no address", () => {
    const rec = makeRecord({ ...base, handle: null, urls: [] });
    expect(format_citation(rec, "BibTeX")).not.toContain("url = {");
    const hostile = makeRecord({ ...base, urls: ["https://x.test/a}, note={evil"], handle: null, host: null });
    expect(format_citation(hostile, "BibTeX")).not.toContain("evil");
  });

  it("formats IEEE with multiple authors", () => {
    const rec = makeRecord({ ...base, creators: ["Pérez, Ana", "Rojas, Luis", "Mora, Eva"] });
    expect(format_citation(rec, "IEEE")).toBe(
      'A. Pérez, L. Rojas, and E. Mora, "Estudio {de} prueba," Universidad Estatal a Distancia, 2024. [Online]. Available: https://hdl.handle.net/1234/5'
    );
  });

  it("rejects unknown styles", () => {
    expect(() => format_citation(makeRecord(base), "MLA")).toThrow("unsupported style");
  });
});
