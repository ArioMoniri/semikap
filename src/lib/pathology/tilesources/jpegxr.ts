// JPEG XR (ITU-T T.832), the usual compression of Zeiss slide scanners in
// CZI and of some 3DHISTECH MRXS scans. Decoded by jxrlib, Microsoft's
// reference codec (BSD 2-Clause), compiled to WebAssembly by the `jpegxr`
// package (BSD-3-Clause), loaded only when a slide holds JPEG XR.
//
// Output: interleaved samples in the order the CZI reader expects (B, G, R
// for colour, as CZI stores them), 8 or 16 bits per sample.

import type { JpegXrCodec } from 'jpegxr';

let codec: Promise<JpegXrCodec> | null = null;
function jxr(): Promise<JpegXrCodec> {
  codec ??= import('jpegxr').then((m) => {
    const factory = (m as unknown as { default?: () => Promise<JpegXrCodec> }).default ?? (m as unknown as () => Promise<JpegXrCodec>);
    return factory();
  });
  codec.catch(() => (codec = null));
  return codec;
}

export interface JpegXrSamples {
  width: number;
  height: number;
  /** 1 (grey), 3 (B, G, R) or 4 (B, G, R, A). */
  samples: number;
  /** Interleaved, row-major, colour in B, G, R order. */
  data: Uint8Array | Uint16Array;
}

/** Decode one JPEG XR image. Throws for pixel formats other than 8- or 16-bit grey, BGR/RGB and BGRA/RGBA. */
export async function decodeJpegXr(bytes: Uint8Array): Promise<JpegXrSamples> {
  const img = (await jxr()).decode(bytes);
  const { channels, bitDepth, bitsPerPixel, bgr, colorFormat } = img.pixelInfo;
  const depth = bitDepth === '8' ? 8 : bitDepth === '16' ? 16 : 0;
  if (!depth || ![1, 3, 4].includes(channels)) {
    throw new Error(`JPEG XR pixel format ${colorFormat} ${bitDepth} with ${channels} channels is not read`);
  }
  // Rows may be padded to a whole number of bytes per pixel group.
  const bpp = bitsPerPixel / 8;
  const stride = img.width * bpp;
  const n = img.width * img.height;
  const out = depth === 8 ? new Uint8Array(n * channels) : new Uint16Array(n * channels);
  const src16 = depth === 16 ? new DataView(img.bytes.buffer, img.bytes.byteOffset, img.bytes.byteLength) : null;
  const pixelBytes = (channels * depth) / 8;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const s = y * stride + x * (bpp >= pixelBytes ? bpp : pixelBytes);
      const o = (y * img.width + x) * channels;
      for (let c = 0; c < channels; c++) {
        // To B, G, R order.
        const from = channels >= 3 && c < 3 && !bgr ? 2 - c : c;
        out[o + c] = src16 ? src16.getUint16(s + from * 2, true) : img.bytes[s + from]!;
      }
    }
  }
  return { width: img.width, height: img.height, samples: channels, data: out };
}
