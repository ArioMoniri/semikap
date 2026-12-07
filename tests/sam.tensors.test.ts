import { describe, expect, it } from 'vitest';
import {
  embeddingFor,
  maskGeometry,
  packEmbeddings,
  pointShapes,
  unpackEmbeddings,
} from '../src/lib/sam/tensors';

const t = (name: string, dims: number[], fill: number) => ({
  name,
  dims,
  data: new Float32Array(dims.reduce((a, b) => a * b, 1)).fill(fill),
});

describe('SAM embedding packing', () => {
  it('round-trips every SAM 2 encoder output with names and shapes', () => {
    const outputs = [
      t('image_embeddings.0', [1, 32, 8, 8], 0.5),
      t('image_embeddings.1', [1, 64, 4, 4], 1.5),
      t('image_embeddings.2', [1, 256, 2, 2], 2.5),
    ];
    const back = unpackEmbeddings(packEmbeddings(outputs));
    expect(back.map((b) => [b.name, b.dims, b.data.length, b.data[0]])).toEqual(
      outputs.map((o) => [o.name, o.dims, o.data.length, o.data[0]])
    );
  });

  it('reads a legacy single embedding buffer', () => {
    const legacy = new Uint8Array(new Float32Array(256 * 64 * 64).fill(3).buffer);
    const [only] = unpackEmbeddings(legacy);
    expect(only!.dims).toEqual([1, 256, 64, 64]);
    expect(only!.data[10]).toBe(3);
  });

  it('survives a copy to an unaligned view', () => {
    const packed = packEmbeddings([t('a', [1, 3], 7)]);
    const shifted = new Uint8Array(packed.length + 1);
    shifted.set(packed, 1);
    expect(Array.from(unpackEmbeddings(shifted.subarray(1))[0]!.data)).toEqual([7, 7, 7]);
  });
});

describe('decoder inputs', () => {
  const sam2 = [
    t('image_embeddings.0', [1, 32, 8, 8], 0),
    t('image_embeddings.2', [1, 256, 2, 2], 0),
  ];

  it('feeds SAM 2 feature maps by name and generic inputs the 64x64 map', () => {
    expect(embeddingFor('image_embeddings.0', sam2)!.dims).toEqual([1, 32, 8, 8]);
    expect(embeddingFor('image_embeddings', sam2)!.dims).toEqual([1, 256, 2, 2]);
    expect(embeddingFor('input_points', sam2)).toBeNull();
  });

  it('shapes points for rank-3 and rank-4 decoders', () => {
    expect(pointShapes(4, 3)).toEqual({ coords: [1, 1, 3, 2], labels: [1, 1, 3] });
    expect(pointShapes(3, 3)).toEqual({ coords: [1, 3, 2], labels: [1, 3] });
  });

  it('reads mask geometry from SAM 1 and SAM 2 outputs', () => {
    expect(maskGeometry([1, 4, 256, 256])).toEqual({ numMasks: 4, h: 256, w: 256 });
    expect(maskGeometry([1, 1, 3, 256, 256])).toEqual({ numMasks: 3, h: 256, w: 256 });
  });
});
