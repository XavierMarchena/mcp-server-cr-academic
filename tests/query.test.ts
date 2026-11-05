import { describe, it, expect } from "vitest";
import { queryTerms } from "../src/query.js";

describe("queryTerms", () => {
  it("drops stopwords and document-type words from a natural-language query", () => {
    expect(queryTerms("La tesis de Paola Aguero con el acta de los nublados")).toEqual(["paola", "aguero", "acta", "nublados"]);
  });
  it("keeps all words when every word is a stopword", () => {
    expect(queryTerms("de la")).toEqual(["de", "la"]);
  });
  it("normalizes accents and splits on punctuation", () => {
    expect(queryTerms("Agüero, Rojas-Gätjens")).toEqual(["aguero", "rojas", "gatjens"]);
  });
  it("returns nothing for an empty or punctuation-only query", () => {
    expect(queryTerms("  ?! ")).toEqual([]);
  });
});
