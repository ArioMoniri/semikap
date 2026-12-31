/**
 * DICOM whole-slide images in every transfer syntax besides JPEG baseline,
 * JPEG 2000 and Explicit/Implicit VR Little Endian, and with 16-bit samples.
 *
 * IDC publishes slide microscopy only in those four syntaxes, so the
 * fixtures (tests/fixtures/pathology/dicom-wsi/codecs, built by
 * scripts/build_dicom_wsi_fixture.py --codecs) hold real pixels of two IDC
 * slides re-encoded with reference encoders: a GTEx H&E slide (CC BY 4.0) in
 * each syntax, and one level of an HTAN-OHSU 16-bit immunofluorescence slide
 * (CC BY 4.0) uncompressed (its own bytes) and in five lossless syntaxes.
 * codecs.json records what a reference decoder makes of each file: the
 * SHA-256 of the source samples of each frame, which every lossless decode
 * must give back exactly, and for the lossy files the reference decoder's
 * frame means and largest difference from the source, which ours must match.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  createDicomWsiTileLoader,
  decodeWsiFrameSamples,
  readDicomWsiInstance,
} from '../src/lib/pathology/tilesources/dicom-wsi';
import type { FrameSamples } from '../src/lib/pathology/tilesources/frame-image';
import { openSlide } from '../src/lib/pathology/tilesources/index';

const DIR = 'tests/fixtures/pathology/dicom-wsi/codecs';

interface CodecFixture {
  file: string;
  source: 'gtex' | 'htan';
  transfer_syntax: string;
  tile: [number, number];
  size: [number, number];
  frames: number;
  samples: number;
  bits: number;
  photometric: string;
  lossless: boolean;
  bytes: number;
  sha256: string;
  source_frames_sha256: string[];
  source_frame_mean: number[][];
  reference_frame_mean: number[][];
  reference_max_abs_diff: number;
}
const FIXTURES = (
  JSON.parse(readFileSync(`${DIR}/codecs.json`, 'utf8')) as { fixtures: CodecFixture[] }
).fixtures;
const fixture = (file: string) => FIXTURES.find((f) => f.file === file)!;
const bytesOf = (file: string) => new Uint8Array(readFileSync(`${DIR}/${file}`));
const SENTINELS = ['SENTINEL^NAME^Q7X', 'SENTINEL-ID-Q7X', 'SENTINEL-ACC-Q7X', 'SENTINEL-SLIDE-Q7X'];

/** SHA-256 of samples as codecs.json hashes them: 8-bit as bytes, 16-bit little-endian. */
function sampleHash(s: FrameSamples): string {
  const b =
    s.data instanceof Uint16Array
      ? new Uint8Array(s.data.buffer, s.data.byteOffset, s.data.byteLength)
      : s.data;
  return createHash('sha256').update(b).digest('hex');
}

function means(s: FrameSamples): number[] {
  const sum = new Array<number>(s.components).fill(0);
  for (let i = 0; i < s.data.length; i++) sum[i % s.components]! += s.data[i]!;
  return sum.map((v) => v / (s.data.length / s.components));
}

async function allFrames(file: string): Promise<FrameSamples[]> {
  const inst = await readDicomWsiInstance(bytesOf(file));
  const out: FrameSamples[] = [];
  for (let k = 0; k < inst.frames; k++) out.push(await decodeWsiFrameSamples(inst, k));
  return out;
}

const NAMES: Record<string, string> = {
  '1.2.840.10008.1.2.4.80': 'JPEG-LS lossless',
  '1.2.840.10008.1.2.4.81': 'JPEG-LS near-lossless',
  '1.2.840.10008.1.2.4.57': 'JPEG lossless (selection value 6)',
  '1.2.840.10008.1.2.4.70': 'JPEG lossless, first-order prediction',
  '1.2.840.10008.1.2.5': 'RLE Lossless',
  '1.2.840.10008.1.2.1.99': 'Deflated Explicit VR Little Endian',
  '1.2.840.10008.1.2.2': 'Explicit VR Big Endian',
  '1.2.840.10008.1.2.4.201': 'High-Throughput JPEG 2000 lossless',
  '1.2.840.10008.1.2.4.202': 'High-Throughput JPEG 2000 lossless RPCL',
  '1.2.840.10008.1.2.4.203': 'High-Throughput JPEG 2000 (lossy)',
  '1.2.840.10008.1.2.4.110': 'JPEG XL lossless',
  '1.2.840.10008.1.2.4.111': 'JPEG XL JPEG recompression',
  '1.2.840.10008.1.2.4.112': 'JPEG XL (lossy)',
  '1.2.840.10008.1.2.4.90': 'JPEG 2000 lossless',
  '1.2.840.10008.1.2.1': 'Explicit VR Little Endian',
};
const label = (f: CodecFixture) => `${NAMES[f.transfer_syntax] ?? f.transfer_syntax}, ${f.file}`;

describe('the codec fixtures', () => {
  it('are the files codecs.json describes, from the two recorded sources, under 2 MB together', () => {
    let total = 0;
    for (const f of FIXTURES) {
      const b = bytesOf(f.file);
      total += b.length;
      expect(b.length).toBe(f.bytes);
      expect(createHash('sha256').update(b).digest('hex')).toBe(f.sha256);
    }
    expect(total).toBeLessThan(2 * 1024 * 1024);
    const sources = JSON.parse(readFileSync(`${DIR}/../SOURCES.json`, 'utf8')) as {
      sources: Record<string, { license: { short_name: string } }>;
      codec_files: { file: string; sha256: string }[];
    };
    expect(sources.sources.htan?.license.short_name).toBe('CC BY 4.0');
    expect(sources.sources.gtex?.license.short_name).toBe('CC BY 4.0');
    for (const f of FIXTURES) {
      expect(sources.codec_files.find((s) => s.file === `codecs/${f.file}`)?.sha256).toBe(f.sha256);
    }
  });

  it('cover every transfer syntax the loader newly reads', () => {
    const covered = new Set(FIXTURES.map((f) => f.transfer_syntax));
    for (const uid of Object.keys(NAMES)) expect(covered, uid).toContain(uid);
  });
});

describe('lossless transfer syntaxes decode to exactly the source samples', () => {
  for (const f of FIXTURES.filter((x) => x.lossless)) {
    it(label(f), async () => {
      const frames = await allFrames(f.file);
      expect(frames).toHaveLength(f.frames);
      for (const [k, s] of frames.entries()) {
        expect([s.width, s.height, s.components]).toEqual([...f.tile, f.samples]);
        expect(sampleHash(s), `frame ${k}`).toBe(f.source_frames_sha256[k]);
      }
    });
  }
});

describe('lossy transfer syntaxes decode as the reference decoder does', () => {
  // The H&E source samples, from a lossless file (checked exactly above).
  const source = () => allFrames('he/rle.dcm');
  for (const f of FIXTURES.filter((x) => !x.lossless)) {
    it(label(f), async () => {
      const frames = await allFrames(f.file);
      const src = f.file.startsWith('he/') ? await source() : null;
      for (const [k, s] of frames.entries()) {
        expect([s.width, s.height, s.components]).toEqual([...f.tile, f.samples]);
        means(s).forEach((m, c) =>
          expect(Math.abs(m - f.reference_frame_mean[k]![c]!), `frame ${k} channel ${c}`).toBeLessThan(0.5)
        );
        if (src) {
          let worst = 0;
          for (let i = 0; i < s.data.length; i++) worst = Math.max(worst, Math.abs(s.data[i]! - src[k]!.data[i]!));
          // JPEG-LS near-lossless guarantees its NEAR value (2); the others
          // stay within a level of the reference decoder's largest difference.
          const bound = f.transfer_syntax === '1.2.840.10008.1.2.4.81' ? 2 : f.reference_max_abs_diff + 1;
          expect(worst, `frame ${k}`).toBeLessThanOrEqual(bound);
        }
      }
    });
  }
});

describe('opening the codec fixtures as slides', () => {
  for (const f of FIXTURES.filter((x) => x.source === 'gtex' && x.lossless)) {
    it(`${label(f)}: one level of the header's size; tiles put in place and cropped at the edges`, async () => {
      const loader = await openSlide({ bytes: bytesOf(f.file), filename: 'slide.dcm' });
      expect(loader.meta).toMatchObject({ width: f.size[0], height: f.size[1], levels: 1, mppX: 0.4942 });
      expect(loader.display).toBeUndefined();
      const [tw, th] = f.tile;
      // The top left frame, whole, is the source frame.
      const t0 = await loader.readRegion(0, 0, tw, th, tw, th);
      const rgb = new Uint8Array(tw * th * 3);
      for (let i = 0; i < tw * th; i++) rgb.set(t0.rgba.subarray(i * 4, i * 4 + 3), i * 3);
      expect(createHash('sha256').update(rgb).digest('hex')).toBe(f.source_frames_sha256[0]);
      // The bottom right frame is cut at the image's edge.
      const edge = await loader.readRegion(tw, th, tw, th, tw, th);
      const inside = (f.size[0] - tw - 1 + (f.size[1] - th - 1) * tw) * 4;
      expect(edge.rgba[inside + 3]).toBe(255);
      expect(edge.rgba[(tw * th - 1) * 4 + 3]).toBe(0);
    });
  }
});

describe('16-bit samples', () => {
  const plain = fixture('fl16/uncompressed.dcm');

  it('show through one display window for the slide, from the 0.5th to 99.5th percentile', async () => {
    const loader = await openSlide({ bytes: bytesOf(plain.file), filename: 'fl.dcm' });
    expect(loader.meta).toMatchObject({ width: 265, height: 175, levels: 1 });
    expect(loader.display).toBeDefined();
    const [s] = await allFrames(plain.file);
    const sorted = Float64Array.from(s!.data).sort();
    const at = (q: number) => sorted[Math.floor(q * (sorted.length - 1))]!;
    expect(loader.display!.auto).toEqual({ low: at(0.005), high: at(0.995) });
    const { low, high } = loader.display!.auto;
    const t = await loader.readRegion(0, 0, 265, 175, 265, 175);
    for (const i of [0, 1234, 20000, 265 * 175 - 1]) {
      const expected = Math.min(255, Math.max(0, Math.round(((s!.data[i]! - low) * 255) / (high - low))));
      expect(Math.abs(t.rgba[i * 4]! - expected), `pixel ${i}`).toBeLessThanOrEqual(1);
      expect(t.rgba[i * 4 + 1]).toBe(t.rgba[i * 4]);
    }
  });

  it('a manual window applies to tiles read after it, from every lossless codec alike', async () => {
    const ref = await openSlide({ bytes: bytesOf(plain.file), filename: 'fl.dcm' });
    ref.display!.set({ low: 0, high: 4000 });
    const want = await ref.readRegion(0, 0, 265, 175, 265, 175);
    for (const f of FIXTURES.filter((x) => x.source === 'htan' && x !== plain)) {
      const loader = await openSlide({ bytes: bytesOf(f.file), filename: 'fl.dcm' });
      expect(loader.display!.auto, f.file).toEqual(ref.display!.auto);
      const before = await loader.readRegion(0, 0, 265, 175, 265, 175);
      loader.display!.set({ low: 0, high: 4000 });
      const after = await loader.readRegion(0, 0, 265, 175, 265, 175);
      expect(Buffer.from(after.rgba).equals(Buffer.from(want.rgba)), f.file).toBe(true);
      expect(Buffer.from(after.rgba).equals(Buffer.from(before.rgba)), f.file).toBe(false);
    }
  });
});

describe('refused, with the reason', () => {
  it('a transfer syntax it does not know is named by its UID with the list of those it reads', async () => {
    const b = bytesOf('he/rle.dcm');
    // Same length as the RLE UID (1.2.840.10008.1.2.5): an unknown 1.2.840.10008.1.2.9.
    const text = new TextDecoder('latin1').decode(b.subarray(0, 400));
    const at = text.indexOf('1.2.840.10008.1.2.5');
    const copy = b.slice();
    copy[at + 18] = '9'.charCodeAt(0);
    const err = (await createDicomWsiTileLoader(copy, 'x.dcm', [], { decodePool: null }).catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/x\.dcm is a DICOM whole-slide image in a transfer syntax TAMIAS does not know \(1\.2\.840\.10008\.1\.2\.9\)/);
    expect(err.message).toMatch(/JPEG-LS, JPEG 2000, High-Throughput JPEG 2000, JPEG XL, RLE and uncompressed/);
  });

  it('never puts a patient attribute in what it says or logs', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
    const said: string[] = [];
    for (const f of FIXTURES) {
      const loader = await openSlide({ bytes: bytesOf(f.file), filename: 'slide.dcm' });
      await loader.readRegion(0, 0, f.tile[0], f.tile[1], 64, 64);
      said.push(JSON.stringify(loader.meta));
    }
    said.push(...spies.flatMap((s) => s.mock.calls.map((c) => c.map(String).join(' '))));
    for (const s of SENTINELS) expect(said.join('\n')).not.toContain(s);
    vi.restoreAllMocks();
  });
});
