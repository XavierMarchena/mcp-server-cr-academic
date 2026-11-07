import { deflateSync, inflateSync } from "node:zlib";

/** Minimal PNG/JPEG builders so image handling can be tested without real media files. */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const name = Buffer.from(type, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface PngOptions {
  width: number;
  height: number;
  /** 0 = grayscale, 2 = RGB, 3 = indexed, 6 = RGBA. Default 2. */
  colorType?: 0 | 2 | 3 | 6;
  rgb?: [number, number, number];
  /** Only used for colorType 6. Default 255 (fully opaque). */
  alpha?: number;
  /** Required for colorType 3: three bytes per entry. */
  palette?: Buffer;
  /**
   * Per-row PNG filter type to apply (0 none, 1 Sub, 2 Up, 3 Average, 4 Paeth).
   * Defaults to 0 for every row.
   */
  filters?: number[];
}

/** Builds a valid 8-bit, non-interlaced PNG filled with a flat colour. */
export function makePng(options: PngOptions): Buffer {
  const { width, height, colorType = 2, rgb = [30, 120, 200], palette, filters, alpha = 255 } = options;
  const channels = colorType === 2 ? 3 : colorType === 6 ? 4 : 1;
  const stride = width * channels;
  const filterOf = (y: number) => filters?.[y] ?? 0;

  // Rows are written already filtered, then run through the inverse of the chosen filter so
  // the decoder has something non-trivial to undo.
  const raw = Buffer.alloc(height * (stride + 1));
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const plain = Buffer.alloc(stride);
    for (let x = 0; x < width; x++) {
      const p = x * channels;
      if (colorType === 3) plain[p] = x % (palette ? palette.length / 3 : 1);
      else if (colorType === 0) plain[p] = rgb[0];
      else {
        plain[p] = rgb[0];
        plain[p + 1] = rgb[1];
        plain[p + 2] = rgb[2];
        if (colorType === 6) plain[p + 3] = alpha;
      }
    }
    const filter = filterOf(y);
    const row = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      // PNG defines the predictors over the unfiltered bytes, so `a` comes from `plain`.
      const a = x >= channels ? plain[x - channels] : 0;
      const b = previous[x];
      const c = x >= channels ? previous[x - channels] : 0;
      const value = plain[x];
      row[x] =
        filter === 1 ? value - a : filter === 2 ? value - b : filter === 3 ? value - ((a + b) >> 1) : filter === 4 ? value - paeth(a, b, c) : value;
    }
    row.copy(raw, y * (stride + 1) + 1);
    raw[y * (stride + 1)] = filter;
    previous = plain;
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const parts = [PNG_SIGNATURE, chunk("IHDR", ihdr)];
  if (colorType === 3) parts.push(chunk("PLTE", palette ?? Buffer.from([255, 0, 0, 0, 255, 0])));
  parts.push(chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * A syntactically valid JPEG header: SOI, a baseline SOF0 declaring `width` x `height`, then EOI.
 * Enough for dimension probing and for embedding, which needs no decoding.
 */
export function makeJpeg(width: number, height: number, components: 1 | 3 | 4 = 3): Buffer {
  const sof = Buffer.alloc(2 + 8 + 3 * components);
  sof[0] = 0xff;
  sof[1] = 0xc0;
  sof.writeUInt16BE(2 + 6 + 3 * components, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = components;
  for (let i = 0; i < components; i++) {
    sof[10 + i * 3] = i + 1;
    sof[11 + i * 3] = 0x11;
    sof[12 + i * 3] = 0;
  }
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.from([0xff, 0xd9])]);
}

/** Inflates the first `/FlateDecode` image stream out of a PDF built by `imageToPdf`. */
export function imageSamples(pdf: Buffer): Buffer {
  const marker = pdf.indexOf(Buffer.from("/Filter /FlateDecode"));
  if (marker < 0) throw new Error("no FlateDecode image in the PDF");
  const dictEnd = pdf.indexOf(Buffer.from(">>"), marker);
  const dict = pdf.subarray(marker, dictEnd + 2).toString("latin1");
  const length = Number(/\/Length (\d+)/.exec(dict)?.[1]);
  const streamStart = pdf.indexOf(Buffer.from("stream\n"), marker) + "stream\n".length;
  return inflateSync(pdf.subarray(streamStart, streamStart + length));
}
