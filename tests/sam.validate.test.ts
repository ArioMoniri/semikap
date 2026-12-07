import { describe, expect, it } from 'vitest';
import { validateSamDecodeRequest, validateSamEncodeRequest } from '../src/lib/sam/validate';
import type { SamDecodeRequest, SamEncodeRequest } from '../src/lib/sam/types';

const samManifest = { size: { input: [1024, 1024] } };

describe('validateSamEncodeRequest', () => {
  const enc = (over: Partial<SamEncodeRequest> = {}) =>
    validateSamEncodeRequest({
      kind: 'encode',
      manifest: samManifest,
      encoderBytes: new Uint8Array([1]),
      pixels: new Uint8ClampedArray(2 * 3 * 4),
      inputMode: 'rgb',
      width: 2,
      height: 3,
      ...over,
    } as never);

  it('accepts matching RGBA pixels', () => {
    expect(() => enc()).not.toThrow();
  });

  it.each([
    [{ encoderBytes: new Uint8Array() }, /encoder model bytes/],
    [{ width: 0 }, /positive whole number/],
    [{ pixels: new Uint8ClampedArray(5) }, /expected 24 RGBA bytes.*got 5/],
    [{ inputMode: 'gray' as const }, /expected 6 samples/],
    [{ pixels: new Float32Array(24) }, /8-bit RGBA/],
  ])('rejects %j', (over, message) => {
    expect(() => enc(over as Partial<SamEncodeRequest>)).toThrow(message);
  });
});

describe('validateSamDecodeRequest', () => {
  const dec = (over: Partial<SamDecodeRequest> = {}) =>
    validateSamDecodeRequest({
      kind: 'decode',
      manifest: samManifest,
      decoderBytes: new Uint8Array([1]),
      embedding: new Uint8Array([1]),
      prompts: [{ kind: 'point', xy: [1, 2], label: 1 }],
      width: 10,
      height: 10,
      ...over,
    } as never);

  it('accepts a point prompt', () => {
    expect(() => dec()).not.toThrow();
  });

  it.each([
    [{ embedding: new Uint8Array() }, /encode the image/],
    [{ prompts: [{ kind: 'lasso' }] }, /unknown kind/],
    [{ prompts: [{ kind: 'point', xy: [NaN, 1], label: 1 }] }, /two finite/],
    [{ prompts: [{ kind: 'box', xyxy: [5, 5, 5] }] }, /four finite/],
    [{ prompts: [{ kind: 'point', xy: [1, 1], label: 2 }] }, /0 or 1/],
  ])('rejects %j', (over, message) => {
    expect(() => dec(over as Partial<SamDecodeRequest>)).toThrow(message);
  });
});
