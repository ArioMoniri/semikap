/**
 * Small image encoders for tests, pure TypeScript so vitest and Playwright
 * can both use them: 24-bit BMP from any pixels, and baseline JPEG of one
 * solid colour (DC-only blocks, so no DCT is needed).
 */

/** Bottom-up 24-bit BMP. */
export function bmp24(width: number, height: number, pixel: (x: number, y: number) => number[]): Uint8Array {
  const stride = Math.ceil((width * 3) / 4) * 4;
  const size = 54 + stride * height;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  out[0] = 0x42;
  out[1] = 0x4d;
  dv.setUint32(2, size, true);
  dv.setUint32(10, 54, true);
  dv.setUint32(14, 40, true);
  dv.setInt32(18, width, true);
  dv.setInt32(22, height, true);
  dv.setUint16(26, 1, true);
  dv.setUint16(28, 24, true);
  dv.setUint32(34, stride * height, true);
  for (let y = 0; y < height; y++) {
    const row = 54 + (height - 1 - y) * stride;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      out[row + x * 3] = b!;
      out[row + x * 3 + 1] = g!;
      out[row + x * 3 + 2] = r!;
    }
  }
  return out;
}

// Annex K luminance DC table: code lengths per category 0..11.
const DC_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

function dcCodes(): Array<[number, number]> {
  const codes: Array<[number, number]> = [];
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < DC_BITS[len - 1]!; i++) codes[DC_VALUES[k++]!] = [code++, len];
    code <<= 1;
  }
  return codes;
}

/** Baseline JFIF JPEG of one colour, 4:4:4, quantisation 1. */
export function solidJpeg(width: number, height: number, rgb: [number, number, number]): Uint8Array {
  const [r, g, b] = rgb;
  const ycc = [
    0.299 * r + 0.587 * g + 0.114 * b,
    -0.168736 * r - 0.331264 * g + 0.5 * b + 128,
    0.5 * r - 0.418688 * g - 0.081312 * b + 128,
  ].map((v) => Math.round(Math.max(0, Math.min(255, v))));
  const bytes: number[] = [0xff, 0xd8];
  const seg = (marker: number, body: number[]) =>
    bytes.push(0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body);
  seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  seg(0xdb, [0, ...new Array(64).fill(1)]);
  seg(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
  // DC table 0 (Annex K luminance) and an AC table 0 holding only EOB as "0".
  seg(0xc4, [0x00, ...DC_BITS, ...DC_VALUES, 0x10, 1, ...new Array(15).fill(0), 0x00]);
  seg(0xda, [3, 1, 0x00, 2, 0x00, 3, 0x00, 0, 63, 0]);

  const codes = dcCodes();
  let acc = 0;
  let nbits = 0;
  const put = (value: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      acc = (acc << 1) | ((value >> i) & 1);
      if (++nbits === 8) {
        bytes.push(acc);
        if (acc === 0xff) bytes.push(0);
        acc = 0;
        nbits = 0;
      }
    }
  };
  const blocks = Math.ceil(width / 8) * Math.ceil(height / 8);
  const pred = [0, 0, 0];
  for (let i = 0; i < blocks; i++) {
    for (let c = 0; c < 3; c++) {
      const dc = (ycc[c]! - 128) * 8;
      const diff = dc - pred[c]!;
      pred[c] = dc;
      const cat = diff === 0 ? 0 : Math.floor(Math.log2(Math.abs(diff))) + 1;
      const [code, len] = codes[cat]!;
      put(code, len);
      if (cat > 0) put(diff > 0 ? diff : diff + (1 << cat) - 1, cat);
      put(0, 1); // EOB
    }
  }
  if (nbits > 0) put(0xff, 8 - nbits);
  bytes.push(0xff, 0xd9);
  return Uint8Array.from(bytes);
}
