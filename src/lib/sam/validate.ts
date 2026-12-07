// Input checks for the SAM worker. A malformed request (wrong pixel count,
// missing model bytes, NaN prompt) would otherwise surface as an opaque ONNX
// Runtime shape error, or as a mask in the wrong place.

import type { SamDecodeRequest, SamEncodeRequest, SamPrompt } from './types';

const isBytes = (v: unknown): v is Uint8Array => v instanceof Uint8Array && v.byteLength > 0;
const isDim = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

function checkManifestSize(req: { manifest?: { size?: { input?: unknown } } }): void {
  const input = req.manifest?.size?.input;
  if (!Array.isArray(input) || input.length !== 2 || !input.every(isDim)) {
    throw new Error('SAM request: the manifest needs size.input as two positive integers.');
  }
}

export function validateSamEncodeRequest(req: SamEncodeRequest): void {
  if (!isBytes(req?.encoderBytes))
    throw new Error('SAM encode: the encoder model bytes are missing.');
  checkManifestSize(req);
  if (!isDim(req.width) || !isDim(req.height)) {
    throw new Error(
      `SAM encode: image size ${req.width} x ${req.height} is not a positive whole number of pixels.`
    );
  }
  const mode = req.inputMode ?? 'gray';
  if (mode !== 'gray' && mode !== 'rgb')
    throw new Error(`SAM encode: unknown input mode "${String(mode)}".`);
  const channels = mode === 'rgb' ? 4 : 1;
  const want = req.width * req.height * channels;
  if (!ArrayBuffer.isView(req.pixels) || (req.pixels as ArrayLike<number>).length !== want) {
    const got = ArrayBuffer.isView(req.pixels) ? (req.pixels as ArrayLike<number>).length : 'none';
    throw new Error(
      `SAM encode: expected ${want} ${mode === 'rgb' ? 'RGBA bytes' : 'samples'} for a ` +
        `${req.width} x ${req.height} image, got ${got}.`
    );
  }
  if (
    mode === 'rgb' &&
    !(req.pixels instanceof Uint8Array || req.pixels instanceof Uint8ClampedArray)
  ) {
    throw new Error('SAM encode: RGB input must be 8-bit RGBA.');
  }
}

export function validateSamDecodeRequest(req: SamDecodeRequest): void {
  if (!isBytes(req?.decoderBytes))
    throw new Error('SAM decode: the decoder model bytes are missing.');
  checkManifestSize(req);
  if (!isBytes(req.embedding)) throw new Error('SAM decode: encode the image before decoding.');
  if (!isDim(req.width) || !isDim(req.height)) {
    throw new Error(
      `SAM decode: image size ${req.width} x ${req.height} is not a positive whole number of pixels.`
    );
  }
  if (!Array.isArray(req.prompts)) throw new Error('SAM decode: prompts must be a list.');
  req.prompts.forEach((p, i) => checkPrompt(p, i));
}

function checkPrompt(p: SamPrompt, i: number): void {
  const finite = (vs: readonly unknown[]) =>
    vs.every((v) => typeof v === 'number' && Number.isFinite(v));
  switch (p?.kind) {
    case 'point':
      if (!Array.isArray(p.xy) || p.xy.length !== 2 || !finite(p.xy)) {
        throw new Error(`SAM decode: point prompt ${i + 1} needs two finite coordinates.`);
      }
      if (p.label !== 0 && p.label !== 1) {
        throw new Error(`SAM decode: point prompt ${i + 1} label must be 0 or 1.`);
      }
      return;
    case 'box':
      if (!Array.isArray(p.xyxy) || p.xyxy.length !== 4 || !finite(p.xyxy)) {
        throw new Error(`SAM decode: box prompt ${i + 1} needs four finite coordinates.`);
      }
      return;
    case 'text':
      if (typeof p.value !== 'string')
        throw new Error(`SAM decode: text prompt ${i + 1} is not text.`);
      return;
    default:
      throw new Error(`SAM decode: prompt ${i + 1} has an unknown kind.`);
  }
}
