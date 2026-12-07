// Encoder output packing and decoder input shaping for SAM exports.
//
// SAM 1 ONNX exports produce one image embedding (1×256×64×64). SAM 2.x
// exports (onnx-community) produce three feature maps, image_embeddings.0/1/2,
// and the decoder needs all of them, fed by name. The embedding travels
// between the worker and the UI as one byte buffer, so every encoder output
// is packed into it with a small header.

export interface NamedTensor {
  name: string;
  dims: number[];
  data: Float32Array;
}

const MAGIC = 0x314d4153; // "SAM1" little-endian

/** Pack encoder outputs into one buffer: magic, header length, JSON header
 *  ({name, dims, offset, length}[]), then the float32 data, 4-byte aligned. */
export function packEmbeddings(tensors: readonly NamedTensor[]): Uint8Array {
  const entries: Array<{ name: string; dims: number[]; offset: number; length: number }> = [];
  let floats = 0;
  for (const t of tensors) {
    entries.push({ name: t.name, dims: [...t.dims], offset: floats, length: t.data.length });
    floats += t.data.length;
  }
  const header = new TextEncoder().encode(JSON.stringify(entries));
  const headerPadded = Math.ceil(header.length / 4) * 4;
  const out = new Uint8Array(8 + headerPadded + floats * 4);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, header.length, true);
  out.set(header, 8);
  const body = new Float32Array(out.buffer, 8 + headerPadded, floats);
  for (const [i, t] of tensors.entries()) body.set(t.data, entries[i]!.offset);
  return out;
}

/** Inverse of packEmbeddings. A buffer without the header is a legacy
 *  single embedding of shape 1×256×64×64. */
export function unpackEmbeddings(bytes: Uint8Array): NamedTensor[] {
  const aligned = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
  const dv = new DataView(aligned.buffer, aligned.byteOffset, aligned.byteLength);
  if (aligned.byteLength < 8 || dv.getUint32(0, true) !== MAGIC) {
    return [
      {
        name: 'image_embeddings',
        dims: [1, 256, 64, 64],
        data: new Float32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 4),
      },
    ];
  }
  const headerLength = dv.getUint32(4, true);
  const entries = JSON.parse(
    new TextDecoder().decode(aligned.subarray(8, 8 + headerLength))
  ) as Array<{ name: string; dims: number[]; offset: number; length: number }>;
  const bodyStart = aligned.byteOffset + 8 + Math.ceil(headerLength / 4) * 4;
  return entries.map((e) => ({
    name: e.name,
    dims: e.dims,
    data: new Float32Array(aligned.buffer, bodyStart + e.offset * 4, e.length),
  }));
}

/** The embedding a decoder input called `inputName` should receive: the
 *  output with the same name, or, for a generic "image_embeddings" input,
 *  the lowest-resolution map (the 256-channel 64×64 one). */
export function embeddingFor(
  inputName: string,
  tensors: readonly NamedTensor[]
): NamedTensor | null {
  const exact = tensors.find((t) => t.name === inputName);
  if (exact) return exact;
  if (!inputName.toLowerCase().includes('image_embed')) return null;
  const spatial = (t: NamedTensor) => (t.dims.at(-1) ?? 0) * (t.dims.at(-2) ?? 0);
  return [...tensors].sort((a, b) => spatial(a) - spatial(b))[0] ?? null;
}

/** Decoder point tensors: rank 4 ([1, 1, n, 2]) for SAM 2 / transformers.js
 *  exports, rank 3 ([1, n, 2]) for the original SAM export. */
export function pointShapes(rank: number, n: number): { coords: number[]; labels: number[] } {
  return rank >= 4
    ? { coords: [1, 1, n, 2], labels: [1, 1, n] }
    : { coords: [1, n, 2], labels: [1, n] };
}

/** Mask output geometry. SAM 1 returns [1, M, H, W]; SAM 2 returns
 *  [1, prompts, M, H, W]. */
export function maskGeometry(dims: readonly number[]): { numMasks: number; h: number; w: number } {
  const h = dims.at(-2) ?? 256;
  const w = dims.at(-1) ?? 256;
  const total = dims.reduce((a, b) => a * b, 1);
  return { numMasks: Math.max(1, Math.round(total / (h * w))), h, w };
}
