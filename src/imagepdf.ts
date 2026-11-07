/**
 * Wraps raster images in a PDF.
 *
 * Link-only records often resolve to a picture rather than to text: a Tableau dashboard
 * render or a figure inside a web article. Those are still worth handing back through
 * `download_pdf`, so this module embeds them as single-page (or multi-page) PDFs.
 *
 * JPEGs are embedded as they arrive (`DCTDecode`). PNGs are decoded to raw RGB so that
 * palette, grayscale and alpha images all become plain `/DeviceRGB` samples.
 */

import { deflateSync, inflateSync } from "node:zlib";

export interface ImageProbe {
  kind: "png" | "jpeg";
  width: number;
  height: number;
  /** Colour components in the file: 1 = grayscale/indexed, 3 = RGB, 4 = RGBA. */
  components: number;
  /** False when `imageToPdf` cannot convert this particular encoding. */
  supported: boolean;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function probePng(data: Buffer): ImageProbe | null {
  if (data.length < 33) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) if (data[i] !== PNG_SIGNATURE[i]) return null;
  if (data.toString("latin1", 12, 16) !== "IHDR") return null;
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  const bitDepth = data[24];
  const colorType = data[25];
  const interlace = data[28];
  const components = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const supported =
    width > 0 && height > 0 && bitDepth === 8 && interlace === 0 && (colorType === 0 || colorType === 2 || colorType === 3 || colorType === 6);
  return { kind: "png", width, height, components, supported };
}

function probeJpeg(data: Buffer): ImageProbe | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < data.length) {
    if (data[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = data[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const length = data.readUInt16BE(i + 2);
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      const precision = data[i + 4];
      const height = data.readUInt16BE(i + 5);
      const width = data.readUInt16BE(i + 7);
      const components = data[i + 9];
      const supported = precision === 8 && width > 0 && height > 0 && (components === 1 || components === 3);
      return { kind: "jpeg", width, height, components, supported };
    }
    if (length < 2) break;
    i += 2 + length;
  }
  return null;
}

/** Reads an image's dimensions and encoding, or null when the bytes are not a PNG or JPEG. */
export function probeImage(data: Buffer): ImageProbe | null {
  return probePng(data) ?? probeJpeg(data);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function unfilter(raw: Buffer, height: number, stride: number, bpp: number): Buffer {
  const out = Buffer.alloc(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const row = out.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const value = raw[pos + x];
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= bpp ? prev[x - bpp] : 0;
      let v: number;
      switch (filter) {
        case 0: v = value; break;
        case 1: v = value + a; break;
        case 2: v = value + b; break;
        case 3: v = value + ((a + b) >> 1); break;
        case 4: v = value + paeth(a, b, c); break;
        default: throw new Error(`unsupported PNG filter ${filter}`);
      }
      row[x] = v & 0xff;
    }
    pos += stride;
  }
  return out;
}

interface DecodedPng {
  width: number;
  height: number;
  rgb: Buffer;
}

function decodePng(data: Buffer): DecodedPng {
  const probe = probePng(data);
  if (!probe) throw new Error("not a PNG");
  if (!probe.supported) throw new Error("unsupported PNG encoding (needs 8-bit, non-interlaced gray, RGB, palette or RGBA)");

  const width = probe.width;
  const height = probe.height;
  let palette: Buffer | null = null;
  let transparency: Buffer | null = null;
  const idat: Buffer[] = [];

  let pos = 8;
  while (pos + 8 <= data.length) {
    const length = data.readUInt32BE(pos);
    const type = data.toString("latin1", pos + 4, pos + 8);
    const start = pos + 8;
    if (type === "PLTE") palette = data.subarray(start, start + length);
    else if (type === "tRNS") transparency = data.subarray(start, start + length);
    else if (type === "IDAT") idat.push(data.subarray(start, start + length));
    else if (type === "IEND") break;
    pos = start + length + 4;
  }
  if (!idat.length) throw new Error("PNG has no image data");

  const channels = probe.components;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < height * (stride + 1)) throw new Error("PNG image data is truncated");
  const pixels = unfilter(raw, height, stride, channels);

  const rgb = Buffer.alloc(width * height * 3);
  const composite = (value: number, alpha: number) => Math.round((value * alpha + 255 * (255 - alpha)) / 255);

  for (let i = 0, p = 0; i < width * height; i++, p += channels) {
    let r: number;
    let g: number;
    let b: number;
    let a = 255;
    if (probe.components === 4) {
      r = pixels[p];
      g = pixels[p + 1];
      b = pixels[p + 2];
      a = pixels[p + 3];
    } else if (probe.components === 3) {
      r = pixels[p];
      g = pixels[p + 1];
      b = pixels[p + 2];
    } else if (palette) {
      const index = pixels[p];
      r = palette[index * 3] ?? 0;
      g = palette[index * 3 + 1] ?? 0;
      b = palette[index * 3 + 2] ?? 0;
      a = transparency && index < transparency.length ? transparency[index] : 255;
    } else {
      r = g = b = pixels[p];
    }
    const out = i * 3;
    rgb[out] = a === 255 ? r : composite(r, a);
    rgb[out + 1] = a === 255 ? g : composite(g, a);
    rgb[out + 2] = a === 255 ? b : composite(b, a);
  }
  return { width, height, rgb };
}

interface PageImage {
  width: number;
  height: number;
  bytes: Buffer;
  filter: "/FlateDecode" | "/DCTDecode";
  colorSpace: "/DeviceRGB" | "/DeviceGray";
}

function toPageImage(data: Buffer): PageImage {
  const probe = probeImage(data);
  if (!probe) throw new Error("not a PNG or JPEG");
  if (!probe.supported) throw new Error("unsupported image encoding");
  if (probe.kind === "jpeg") {
    return {
      width: probe.width,
      height: probe.height,
      bytes: data,
      filter: "/DCTDecode",
      colorSpace: probe.components === 1 ? "/DeviceGray" : "/DeviceRGB",
    };
  }
  const decoded = decodePng(data);
  return { width: decoded.width, height: decoded.height, bytes: deflateSync(decoded.rgb), filter: "/FlateDecode", colorSpace: "/DeviceRGB" };
}

/** The longest page side, in points. Scaling to it keeps a dashboard render readable. */
const PAGE_LONG_SIDE = 792;

function buildPdf(images: PageImage[]): Buffer {
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let position = 0;
  const write = (chunk: Buffer | string) => {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "latin1") : chunk;
    parts.push(buf);
    position += buf.length;
  };
  const beginObject = (number: number) => {
    offsets[number] = position;
    write(`${number} 0 obj\n`);
  };

  write("%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n");

  const kids = images.map((_, i) => `${3 + i * 3} 0 R`).join(" ");
  beginObject(1);
  write("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  beginObject(2);
  write(`<< /Type /Pages /Kids [${kids}] /Count ${images.length} >>\nendobj\n`);

  images.forEach((image, index) => {
    const pageObject = 3 + index * 3;
    const contentObject = pageObject + 1;
    const imageObject = pageObject + 2;
    const scale = PAGE_LONG_SIDE / Math.max(image.width, image.height);
    const pageWidth = round(image.width * scale);
    const pageHeight = round(image.height * scale);
    const content = `q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/Im${index} Do\nQ\n`;

    beginObject(pageObject);
    write(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] ` +
        `/Resources << /XObject << /Im${index} ${imageObject} 0 R >> >> /Contents ${contentObject} 0 R >>\nendobj\n`,
    );
    beginObject(contentObject);
    write(`<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj\n`);
    beginObject(imageObject);
    write(
      `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ` +
        `/ColorSpace ${image.colorSpace} /BitsPerComponent 8 /Filter ${image.filter} /Length ${image.bytes.length} >>\nstream\n`,
    );
    write(image.bytes);
    write("\nendstream\nendobj\n");
  });

  const startxref = position;
  const size = images.length * 3 + 3;
  write(`xref\n0 ${size}\n0000000000 65535 f \n`);
  for (let object = 1; object < size; object++) {
    write(`${String(offsets[object]).padStart(10, "0")} 00000 n \n`);
  }
  write(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`);

  return Buffer.concat(parts);
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Embeds one or more images as a PDF, one page per image, each page scaled to fit. */
export function imageToPdf(images: Buffer[]): Buffer {
  if (!images.length) throw new Error("no images to embed");
  return buildPdf(images.map(toPageImage));
}
