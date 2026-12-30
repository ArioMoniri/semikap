// The slide's embedded colour profile (#286): TIFF tag 34675
// (InterColorProfile), as Aperio and other scanners write it.
//
// `readIccInfo` reads the header and the description in plain JavaScript,
// for the slide details. `createSrgbTransform` converts pixels from the
// profile to sRGB with LittleCMS 2.16 (lcms-wasm, MIT, WebAssembly). The
// slide view runs it in the tile decode workers, for display only: model
// input and exports never go through it. The rendering intent is the one the
// profile's header names, as the scanner wrote it.

import type * as LcmsTypes from 'lcms-wasm';
import type { ColourProfileInfo } from '../../types';

/** Colour transforms one decode worker keeps; it drops the oldest beyond this. */
export const MAX_WORKER_PROFILES = 4;

/** TIFF tag of an embedded ICC profile. */
export const ICC_PROFILE_TAG = 34675;

const ascii = (b: Uint8Array, at: number, n: number) =>
  String.fromCharCode(...b.subarray(at, at + n)).replace(/\0+$/, '').trim();

/** Header and description of an ICC profile, or null when the bytes are not one. */
export function readIccInfo(bytes: Uint8Array): ColourProfileInfo | null {
  if (bytes.length < 132 || ascii(bytes, 36, 4) !== 'acsp') return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const major = bytes[8]!;
  const minor = bytes[9]! >> 4;
  const intent = dv.getUint32(64) & 0xffff;
  return {
    bytes: bytes.length,
    version: `${major}.${minor}`,
    profileClass: ascii(bytes, 12, 4),
    colourSpace: ascii(bytes, 16, 4),
    intent: intent <= 3 ? (['perceptual', 'relative colorimetric', 'saturation', 'absolute colorimetric'] as const)[intent]! : 'perceptual',
    description: readDescription(bytes, dv),
  };
}

/** The 'desc' tag: textDescriptionType (v2) or multiLocalizedUnicodeType (v4). */
function readDescription(b: Uint8Array, dv: DataView): string | null {
  const count = dv.getUint32(128);
  for (let i = 0; i < count && 132 + i * 12 + 12 <= b.length; i++) {
    const at = 132 + i * 12;
    if (ascii(b, at, 4) !== 'desc') continue;
    const off = dv.getUint32(at + 4);
    const size = dv.getUint32(at + 8);
    if (off + Math.min(size, 12) > b.length || size < 12) return null;
    const type = ascii(b, off, 4);
    if (type === 'desc') {
      const n = dv.getUint32(off + 8);
      return clean(ascii(b, off + 12, Math.min(n, b.length - off - 12)));
    }
    if (type === 'mluc') {
      const records = dv.getUint32(off + 8);
      if (records < 1 || off + 28 > b.length) return null;
      const len = dv.getUint32(off + 20);
      const start = off + dv.getUint32(off + 24);
      if (start + len > b.length) return null;
      let s = '';
      for (let j = 0; j + 1 < len; j += 2) s += String.fromCharCode(dv.getUint16(start + j));
      return clean(s);
    }
    return null;
  }
  return null;
}

/** Printable text only, at most 120 characters. */
function clean(s: string): string | null {
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, 120) : null;
}

const INTENTS: Record<ColourProfileInfo['intent'], number> = {
  perceptual: 0,
  'relative colorimetric': 1,
  saturation: 2,
  'absolute colorimetric': 3,
};

type LcmsModule = typeof LcmsTypes;
type Lcms = Awaited<ReturnType<LcmsModule['instantiate']>>;

let lcmsReady: Promise<{ lcms: Lcms; mod: LcmsModule }> | null = null;

/** Load LittleCMS once per thread. `wasmUrl` is where the page serves lcms.wasm (none in Node). */
function loadLcms(wasmUrl?: string) {
  lcmsReady ??= (async () => {
    const mod = await import('lcms-wasm');
    const lcms = await mod.instantiate(wasmUrl ? { locateFile: () => wasmUrl } : undefined);
    return { lcms, mod };
  })();
  return lcmsReady;
}

export interface SrgbTransform {
  /** Convert RGBA pixels to sRGB; alpha is kept. Returns a new array. */
  apply(rgba: Uint8Array | Uint8ClampedArray): Uint8ClampedArray;
  dispose(): void;
}

/** A transform from an RGB profile to sRGB, at the profile's own rendering intent. */
export async function createSrgbTransform(profile: Uint8Array, opts: { wasmUrl?: string } = {}): Promise<SrgbTransform> {
  const info = readIccInfo(profile);
  if (!info) throw new Error('The colour profile could not be read.');
  if (info.colourSpace !== 'RGB') throw new Error(`The colour profile is for ${info.colourSpace}, not RGB.`);
  const { lcms, mod } = await loadLcms(opts.wasmUrl);
  const src = lcms.cmsOpenProfileFromMem(profile, profile.length);
  if (!src) throw new Error('LittleCMS could not open the colour profile.');
  const dst = lcms.cmsCreate_sRGBProfile();
  const transform = lcms.cmsCreateTransform(
    src,
    mod.TYPE_RGBA_8,
    dst,
    mod.TYPE_RGBA_8,
    INTENTS[info.intent],
    mod.cmsFLAGS_COPY_ALPHA
  );
  lcms.cmsCloseProfile(src);
  lcms.cmsCloseProfile(dst);
  if (!transform) throw new Error('LittleCMS could not make a transform from the colour profile.');
  return {
    apply(rgba) {
      const out = lcms.cmsDoTransform(transform, rgba, rgba.length / 4) as Uint8Array;
      return new Uint8ClampedArray(out.buffer, out.byteOffset, out.length);
    },
    dispose() {
      lcms.cmsDeleteTransform(transform);
    },
  };
}
