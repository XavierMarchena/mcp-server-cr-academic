import { describe, it, expect } from "vitest";
import { parseItem } from "../src/dspace.js";
import { REPOSITORIES } from "../src/config.js";

const uned = REPOSITORIES.UNED;

describe("parseItem", () => {
  it("maps DSpace metadata to a record", () => {
    const r = parseItem({
      uuid: "abc-123",
      handle: "20.500.14951/4740",
      name: "Nombre",
      metadata: {
        "dc.title": [{ value: "Desarrollo de un sistema" }],
        "dc.contributor.author": [{ value: "Pérez, Ana" }, { value: "Mora, Luis" }],
        "dc.date.issued": [{ value: "2015" }],
        "dc.description.abstract": [{ value: "Resumen" }],
        "dc.subject": [{ value: "Software" }],
        "dc.language.iso": [{ value: "es" }],
      },
    }, uned)!;
    expect(r.repo).toBe("UNED");
    expect(r.oai_id).toBe("abc-123");
    expect(r.handle).toBe("20.500.14951/4740");
    expect(r.title).toBe("Desarrollo de un sistema");
    expect(r.creators).toEqual(["Pérez, Ana", "Mora, Luis"]);
    expect(r.year).toBe(2015);
    expect(r.abstract).toBe("Resumen");
    expect(r.subjects).toEqual(["Software"]);
    expect(r.language).toBe("es");
  });

  it("links to the repository's own handle page", () => {
    const r = parseItem({ uuid: "u", handle: "20.500.14951/4740", metadata: { "dc.title": [{ value: "t" }] } }, uned)!;
    expect(r.landing_url).toBe("https://repositorio.uned.ac.cr/handle/20.500.14951/4740");
  });

  it("tolerates missing metadata and falls back to the item name", () => {
    const r = parseItem({ uuid: "u", handle: null, name: "Solo nombre" }, uned)!;
    expect(r.title).toBe("Solo nombre");
    expect(r.creators).toEqual([]);
    expect(r.year).toBeNull();
    expect(r.landing_url).toBeNull();
  });

  it("skips items without a uuid", () => {
    expect(parseItem({ uuid: "" } as any, uned)).toBeNull();
  });
});
