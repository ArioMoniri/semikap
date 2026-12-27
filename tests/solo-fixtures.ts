/** The saved SOLO-family model outputs of tests/fixtures/solo/, back to their full shapes (scripts/build_solo_reference.py). */
import { readFileSync } from 'node:fs';
import type { SoloDecoder, SoloTensor } from '../src/lib/instances/solo';

const DIR = 'tests/fixtures/solo';
interface RefOutput {
  file: string;
  dims: number[];
  layout: 'dense' | 'sparse' | 'channels' | 'cells';
  fill?: number;
  count?: number;
  indexFile?: string;
  channels?: number[];
  cells?: number[];
}
const REF = JSON.parse(readFileSync(`${DIR}/solo-reference.json`, 'utf8')) as { variants: Record<SoloDecoder, { outputs: Record<string, RefOutput> }> };

/** IEEE half → number. */
function half(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}
function f16(file: string): Float32Array {
  const b = readFileSync(`${DIR}/${file}`);
  const out = new Float32Array(b.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = half(b.readUInt16LE(i * 2));
  return out;
}

/** The stored tensors, back to their full shape. */
export function tensors(variant: SoloDecoder): Record<string, SoloTensor> {
  const out: Record<string, SoloTensor> = {};
  for (const [name, o] of Object.entries(REF.variants[variant].outputs)) {
    const size = o.dims.reduce((a, b) => a * b, 1);
    const data = new Float32Array(size);
    const v = f16(o.file);
    if (o.layout === 'dense') data.set(v);
    else if (o.layout === 'sparse') {
      data.fill(o.fill!);
      const b = readFileSync(`${DIR}/${o.indexFile}`);
      for (let i = 0; i < o.count!; i++) data[b.readInt32LE(i * 4)] = v[i]!;
    } else if (o.layout === 'channels') {
      const per = o.dims[2]! * o.dims[3]!;
      o.channels!.forEach((c, i) => data.set(v.subarray(i * per, (i + 1) * per), c * per));
    } else {
      // cells: one kernel of E values per cell, for the cells listed.
      const E = o.dims[1]!;
      const plane = o.dims[2]! * o.dims[3]!;
      o.cells!.forEach((cell, i) => {
        for (let e = 0; e < E; e++) data[e * plane + cell] = v[i * E + e]!;
      });
    }
    out[name] = { data, dims: o.dims };
  }
  return out;
}

