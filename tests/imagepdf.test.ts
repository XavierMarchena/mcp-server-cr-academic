import { describe, it, expect } from "vitest";
import { getDocumentProxy } from "unpdf";
import { imageToPdf, probeImage } from "../src/imagepdf.js";
import { imageSamples, makeJpeg, makePng } from "./helpers.js";

async function pageCount(pdf: Buffer): Promise<number> {
  const doc = await getDocumentProxy(new Uint8Array(pdf));
  return doc.numPages;
}

function isSolid(samples: Buffer, rgb: [number, number, number]): boolean {
  for (let i = 0; i < samples.length; i += 3) {
    if (samples[i] !== rgb[0] || samples[i + 1] !== rgb[1] || samples[i + 2] !== rgb[2]) return false;
  }
  return true;
}

describe("probeImage", () => {
  it("reads the dimensions of a PNG and a JPEG", () => {
    expect(probeImage(makePng({ width: 400, height: 250 }))).toMatchObject({ kind: "png", width: 400, height: 250, supported: true });
    expect(probeImage(makeJpeg(1200, 800))).toMatchObject({ kind: "jpeg", width: 1200, height: 800, supported: true });
    expect(probeImage(makeJpeg(64, 64, 1))).toMatchObject({ components: 1, supported: true });
  });

  it("returns null for bytes that are not an image", () => {
    expect(probeImage(Buffer.from("%PDF-1.4\n"))).toBeNull();
    expect(probeImage(Buffer.alloc(4))).toBeNull();
  });

  it("marks encodings it cannot convert", () => {
    const sixteenBit = makePng({ width: 2, height: 2 });
    sixteenBit[24] = 16; // IHDR bit depth
    expect(probeImage(sixteenBit)).toMatchObject({ kind: "png", supported: false });
    expect(probeImage(makeJpeg(100, 100, 4))).toMatchObject({ kind: "jpeg", supported: false });
  });
});

describe("imageToPdf", () => {
  it("wraps a single image as a one-page PDF", async () => {
    const pdf = imageToPdf([makePng({ width: 400, height: 250 })]);
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(await pageCount(pdf)).toBe(1);
    expect(pdf.toString("latin1")).toContain("/Width 400");
    expect(pdf.toString("latin1")).toContain("/Height 250");
  });

  it("gives one page per image", async () => {
    const pdf = imageToPdf([makePng({ width: 40, height: 20 }), makeJpeg(40, 20)]);
    expect(await pageCount(pdf)).toBe(2);
  });

  it("refuses to embed nothing", () => {
    expect(() => imageToPdf([])).toThrow();
  });

  it("refuses an encoding it cannot convert", () => {
    const sixteenBit = makePng({ width: 2, height: 2 });
    sixteenBit[24] = 16;
    expect(() => imageToPdf([sixteenBit])).toThrow();
  });

  it("round-trips flat RGB samples", () => {
    const samples = imageSamples(imageToPdf([makePng({ width: 4, height: 3, colorType: 2, rgb: [10, 20, 30] })]));
    expect(samples).toHaveLength(4 * 3 * 3);
    expect(isSolid(samples, [10, 20, 30])).toBe(true);
  });

  it("undoes each PNG row filter", () => {
    const cases: number[][] = [[1], [2], [3], [4], [0, 1, 2, 3, 4]];
    for (const filters of cases) {
      const height = filters.length;
      const samples = imageSamples(
        imageToPdf([makePng({ width: 5, height, colorType: 2, rgb: [10, 20, 30], filters })]),
      );
      expect(isSolid(samples, [10, 20, 30]), `filters ${filters.join(",")}`).toBe(true);
    }
  });

  it("expands a grayscale image to RGB", () => {
    const samples = imageSamples(imageToPdf([makePng({ width: 3, height: 2, colorType: 0, rgb: [77, 0, 0] })]));
    expect(isSolid(samples, [77, 77, 77])).toBe(true);
  });

  it("resolves a palette image through its PLTE table", () => {
    const palette = Buffer.from([255, 0, 0, 0, 255, 0]);
    const samples = imageSamples(imageToPdf([makePng({ width: 4, height: 1, colorType: 3, palette })]));
    expect([...samples]).toEqual([255, 0, 0, 0, 255, 0, 255, 0, 0, 0, 255, 0]);
  });

  it("flattens transparency onto white", () => {
    const opaque = imageSamples(imageToPdf([makePng({ width: 2, height: 1, colorType: 6, rgb: [10, 20, 30], alpha: 255 })]));
    expect(isSolid(opaque, [10, 20, 30])).toBe(true);
    const clear = imageSamples(imageToPdf([makePng({ width: 2, height: 1, colorType: 6, rgb: [10, 20, 30], alpha: 0 })]));
    expect(isSolid(clear, [255, 255, 255])).toBe(true);
  });
});
