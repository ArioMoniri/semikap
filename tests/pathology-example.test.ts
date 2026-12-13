/**
 * The tissue slide that comes with the app (issues #141 and #143): a real,
 * public, openly licensed H&E image, never a drawn one; nothing in the file
 * but pixels; and the example model gives a sensible tissue mask on it.
 *
 * The image is real, so nothing here is hand-computed from made-up pixels:
 * the expected tissue share was measured with onnxruntime (Python, CPU) on the
 * same file and is checked within the difference two JPEG decoders can make.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as ort from 'onnxruntime-web';
import { parsePathologyManifest } from '../src/lib/pathology/manifest';
import { runTileInference } from '../src/lib/pathology/tile-inference';
import { decodeRasterImage } from '../src/lib/pathology/tilesources/raster';
import { BUNDLED_SLIDE, BUNDLED_SLIDE_CREDIT, BUNDLED_SLIDE_NAME } from '../src/lib/fs/bundled-examples';
import { STATIC_COMMANDS, recentEntries } from '../src/lib/ui/commands';
import { CONNECT_ONCE } from '../src/lib/offline/assets';
import { pathologyRunError } from '../src/components/pathology/run-state';

const DIR = 'examples/pathology';
const SLIDE = join(DIR, 'colon_he_cptac_coad.jpg');
const sidecar = JSON.parse(readFileSync(join(DIR, 'colon_he_cptac_coad.json'), 'utf8')) as {
  mpp: number;
  width: number;
  height: number;
  sha256: string;
  license: string;
  licenseUrl: string;
  attribution: string;
  derivation: string;
  generator: string;
  source: Record<string, string | number>;
};
const bytes = new Uint8Array(readFileSync(SLIDE));

/** SHA-256 of the drawn tile this image replaced (examples/pathology/synthetic_he_512.png). */
const DRAWN_SHA256 = 'a906d3273995089e97a183e10f9b0817475c9a02cd063f50e0f3c24cf5519471';

interface Segment {
  marker: number;
  data: Uint8Array;
}

/** The marker segments of a JPEG file up to the end of the image, without the entropy-coded data. */
function jpegSegments(b: Uint8Array): Segment[] {
  expect([b[0], b[1]]).toEqual([0xff, 0xd8]);
  const out: Segment[] = [];
  let p = 2;
  while (p < b.length) {
    expect(b[p]).toBe(0xff);
    const marker = b[p + 1]!;
    if (marker === 0xd9) {
      out.push({ marker, data: new Uint8Array() });
      // Nothing may follow the end-of-image marker (appended data would be hidden content).
      expect(p + 2).toBe(b.length);
      break;
    }
    const len = (b[p + 2]! << 8) | b[p + 3]!;
    out.push({ marker, data: b.subarray(p + 4, p + 2 + len) });
    p += 2 + len;
    if (marker === 0xda) {
      // Skip the scan: up to the next marker that is not a stuffed 0xFF00 or a restart.
      while (p < b.length && !(b[p] === 0xff && b[p + 1] !== 0x00 && !(b[p + 1]! >= 0xd0 && b[p + 1]! <= 0xd7))) p++;
    }
  }
  return out;
}

describe('the example slide is a real, public image', () => {
  it('is the file its sidecar describes', () => {
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(sidecar.sha256);
    const sof = jpegSegments(bytes).find((s) => s.marker >= 0xc0 && s.marker <= 0xc2)!;
    const height = (sof.data[1]! << 8) | sof.data[2]!;
    const width = (sof.data[3]! << 8) | sof.data[4]!;
    expect([width, height]).toEqual([sidecar.width, sidecar.height]);
    expect([width, height]).toEqual([2560, 1024]);
    expect(sidecar.mpp).toBe(4);
    expect(BUNDLED_SLIDE_NAME).toBe('colon_he_cptac_coad.jpg');
  });

  it('is small enough to ship with the app', () => {
    expect(statSync(SLIDE).size).toBeLessThanOrEqual(512 * 1024);
  });

  it('names its source, licence, credit and how it was derived', () => {
    expect(sidecar.source.collection).toBe('CPTAC-COAD');
    expect(String(sidecar.source.archive)).toMatch(/Imaging Data Commons/);
    expect(String(sidecar.source.seriesInstanceUID)).toMatch(/^[\d.]+$/);
    expect(sidecar.license).toBe('CC-BY-4.0');
    expect(sidecar.licenseUrl).toBe('https://creativecommons.org/licenses/by/4.0/');
    expect(sidecar.attribution).toContain('https://doi.org/10.5281/zenodo.12666784');
    expect(sidecar.attribution).toMatch(/CC BY 4\.0/);
    expect(sidecar.attribution).toMatch(/Changed:/);
    expect(sidecar.derivation).toMatch(/cropped/i);
    expect(existsSync(sidecar.generator)).toBe(true);
    // The row in the app says the same.
    expect(BUNDLED_SLIDE.source).toBe('CPTAC-COAD, NCI Imaging Data Commons (IDC)');
    expect(BUNDLED_SLIDE.license).toBe('CC BY 4.0');
    expect(BUNDLED_SLIDE.attribution).toBe(sidecar.attribution);
    expect(BUNDLED_SLIDE.summary.length).toBeLessThanOrEqual(120);
    // The README records it too.
    const readme = readFileSync(join(DIR, 'README.md'), 'utf8');
    for (const part of ['CPTAC-COAD', 'CC BY 4.0', '10.5281/zenodo.12666784', String(sidecar.source.seriesInstanceUID), sidecar.sha256]) {
      expect(readme, part).toContain(part);
    }
  });

  it('has a source record in the layout of examples/real/SOURCES.json that agrees with the sidecar', () => {
    const record = JSON.parse(readFileSync(join(DIR, 'SOURCES.json'), 'utf8')) as {
      schema: string;
      images: Array<{
        file: string;
        license: { short_name: string; url: string; evidence: string[] };
        attribution: { text: string; changes: string; dataset_citation: string };
        source: Record<string, string | number>;
        derived: { built_by: string; dims: number[]; mpp: number; bytes: number; sha256: string };
        idc: { omitted: string; series_index_row: Record<string, unknown>; collection: { sources: Array<{ license: Record<string, string> }> } };
      }>;
    };
    expect(record.schema).toBe('tamias.example-sources.v1');
    expect(record.images.map((i) => i.file)).toEqual(['colon_he_cptac_coad.jpg']);
    const image = record.images[0]!;
    // The licence is the one the archive gives for this series and for the collection's slides.
    expect(image.license.short_name).toBe('CC BY 4.0');
    expect(image.license.url).toBe(sidecar.licenseUrl);
    expect(image.license.evidence.length).toBeGreaterThan(0);
    expect(image.idc.series_index_row.license_short_name).toBe(image.license.short_name);
    expect(image.idc.series_index_row.SeriesInstanceUID).toBe(image.source.SeriesInstanceUID);
    expect(image.idc.collection.sources[0]!.license.license_url).toBe(image.license.url);
    // Same file, same source, same credit as the sidecar the app reads.
    expect(image.source.SeriesInstanceUID).toBe(sidecar.source.seriesInstanceUID);
    expect(image.source.SOPInstanceUID).toBe(sidecar.source.sopInstanceUID);
    expect(image.source.source_DOI).toBe(sidecar.source.doi);
    expect(image.attribution.text).toBe(sidecar.attribution);
    expect(image.attribution.text).toContain(image.attribution.dataset_citation);
    expect(image.attribution.text).toContain(image.attribution.changes);
    expect(image.derived).toMatchObject({
      built_by: sidecar.generator,
      dims: [sidecar.width, sidecar.height],
      mpp: sidecar.mpp,
      bytes: bytes.length,
      sha256: sidecar.sha256,
    });
  });

  it('records nothing about the person: no case id, age, sex or date of the examination', () => {
    const texts = [join(DIR, 'SOURCES.json'), join(DIR, 'colon_he_cptac_coad.json'), join(DIR, 'README.md')].map((f) =>
      readFileSync(f, 'utf8')
    );
    const record = JSON.parse(texts[0]!) as { images: Array<{ idc: { omitted: string; series_index_row: Record<string, unknown> } }> };
    const row = record.images[0]!.idc.series_index_row;
    for (const field of ['PatientID', 'PatientAge', 'PatientSex', 'PatientBirthDate', 'StudyDate', 'SeriesDate', 'StudyTime']) {
      expect(Object.keys(row), field).not.toContain(field);
      expect(record.images[0]!.idc.omitted).toContain(field === 'PatientBirthDate' || field === 'StudyTime' ? 'Patient' : field);
    }
    // No key anywhere in the records names such a field.
    const keys: string[] = [];
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') {
        for (const [k, child] of Object.entries(v)) {
          keys.push(k);
          walk(child);
        }
      }
    };
    walk(JSON.parse(texts[0]!));
    walk(JSON.parse(texts[1]!));
    expect(keys.filter((k) => /patient|age$|sex|birth|date|time/i.test(k))).toEqual([]);
    // Nor any identifier of the person's container, specimen, accession or study.
    expect(keys.filter((k) => /container|specimen|accession|patient|study.?instance/i.test(k))).toEqual([]);
    // The slide is cited by its series; the archive's storage ids are not needed for that.
    expect(keys.filter((k) => /crdc|aws_url|download/i.test(k))).toEqual([]);
    expect(texts[0]).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    expect(texts[0]).not.toMatch(/"2\.25\.\d+"/);
  });

  it('no file of this feature writes down a case id of the collection', () => {
    // Case ids in this collection are two digits, the letters C and O, then three
    // digits. The pattern is put together from parts so that this file does not match it.
    const caseId = new RegExp(['\\b\\d{2}', 'C', 'O', '\\d{3}\\b'].join(''));
    const files = [
      ...readdirSync(DIR)
        .filter((f) => /\.(json|md)$/.test(f))
        .map((f) => join(DIR, f)),
      ...readdirSync('tests')
        .filter((f) => /^pathology/.test(f))
        .map((f) => join('tests', f)),
      ...readdirSync('e2e')
        .filter((f) => /^pathology/.test(f))
        .map((f) => join('e2e', f)),
      ...readdirSync('scripts')
        .filter((f) => /pathology|tissue_mask/.test(f))
        .map((f) => join('scripts', f)),
      ...readdirSync('src/components/pathology').map((f) => join('src/components/pathology', f)),
      'src/lib/fs/bundled-examples.ts',
      'docs/PATHOLOGY.md',
      'CHANGELOG.md',
    ];
    expect(files).toContain('tests/pathology-example.test.ts');
    expect(files).toContain('scripts/build_pathology_example.py');
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(caseId);
  });

  it('is not the drawn image, and no drawn image is left in the kit', () => {
    expect(createHash('sha256').update(bytes).digest('hex')).not.toBe(DRAWN_SHA256);
    const files = readdirSync(DIR);
    expect(files.filter((f) => /synthetic/i.test(f))).toEqual([]);
    expect(files.filter((f) => /\.(png|jpe?g|tiff?|svs|dcm)$/i.test(f))).toEqual(['colon_he_cptac_coad.jpg']);
    expect(readFileSync('src/lib/fs/bundled-examples.ts', 'utf8')).not.toMatch(/synthetic_he/);
    for (const text of [BUNDLED_SLIDE.title, BUNDLED_SLIDE.summary]) expect(text).not.toMatch(/synthetic|made.up|drawn/i);
  });
});

describe('the example slide carries nothing but pixels', () => {
  const segments = jpegSegments(bytes);

  it('has no EXIF, XMP, ICC, IPTC or comment segment', () => {
    // SOI is implicit. APP0 (JFIF), quantisation and Huffman tables, the frame
    // header, the scans and EOI are all a decoder needs; anything else could carry text.
    const allowed = new Set([0xe0, 0xdb, 0xc4, 0xc2, 0xda, 0xd9]);
    expect([...new Set(segments.map((s) => s.marker))].filter((m) => !allowed.has(m))).toEqual([]);
    const app0 = segments.filter((s) => s.marker === 0xe0);
    expect(app0).toHaveLength(1);
    expect(new TextDecoder('latin1').decode(app0[0]!.data.subarray(0, 5))).toBe('JFIF\0');
    // A JFIF header without a thumbnail is 14 bytes.
    expect(app0[0]!.data.length).toBe(14);
  });

  it('has no patient-like field or identifier of the source file anywhere in its headers', () => {
    // Everything outside the compressed scans, as text.
    const headers = segments
      .filter((s) => s.marker !== 0xda)
      .map((s) => new TextDecoder('latin1').decode(s.data))
      .join('\n');
    for (const word of [
      /patient/i,
      /name/i,
      /birth/i,
      /accession/i,
      /institution/i,
      /physician/i,
      /\b(19|20)\d{6}\b/, // a DICOM date
      /1\.3\.6\.1\.4\.1\.5962/, // the source UIDs
      new RegExp(['\\b\\d{2}', 'C', 'O', '\\d{3}\\b'].join('')), // a collection case id
    ]) {
      expect(headers, String(word)).not.toMatch(word);
    }
  });
});

describe('the example model on the example slide', () => {
  it('marks the tissue section and leaves bare glass alone', async () => {
    const manifest = parsePathologyManifest(JSON.parse(readFileSync(join(DIR, 'tissue_mask.json'), 'utf8')));
    expect(manifest.mpp).toBe(sidecar.mpp);
    const image = await decodeRasterImage(bytes, 'jpeg', 'example');
    expect([image.width, image.height]).toEqual([2560, 1024]);
    const session = await ort.InferenceSession.create(new Uint8Array(readFileSync(join(DIR, 'tissue_mask.onnx'))), {
      executionProviders: ['wasm'],
    });
    const result = await runTileInference({
      manifest,
      slideMpp: sidecar.mpp,
      roi: { x: 0, y: 0, width: image.width, height: image.height },
      loader: {
        // Slide and model share a resolution, so a patch is a plain copy of the pixels.
        async readRegion(x0, y0, w, h, tw, th) {
          expect([w, h]).toEqual([tw, th]);
          const rgba = new Uint8ClampedArray(tw * th * 4);
          for (let y = 0; y < th; y++) {
            const from = ((y0 + y) * image.width + x0) * 4;
            rgba.set(image.rgba.subarray(from, from + tw * 4), y * tw * 4);
          }
          return { width: tw, height: th, rgba };
        },
      },
      async runPatch(input, dims) {
        const out = await session.run({ image: new ort.Tensor('float32', input, dims) });
        const seg = out.seg!;
        return { data: seg.data as Float32Array, dims: seg.dims };
      },
    });
    expect([result.resultWidth, result.resultHeight]).toEqual([2560, 1024]);
    const tissue = (x0: number, y0: number, w: number, h: number) => {
      let n = 0;
      for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) n += result.buffer[y * 2560 + x]!;
      return n / (w * h);
    };
    // 941,569 of 2,621,440 pixels (35.9 %) with onnxruntime 1.29 on libjpeg-turbo's decode.
    expect(tissue(0, 0, 2560, 1024)).toBeGreaterThan(0.354);
    expect(tissue(0, 0, 2560, 1024)).toBeLessThan(0.364);
    // Bare glass, top left; the middle of the section; bare glass under it.
    expect(tissue(0, 0, 256, 256)).toBeLessThan(0.001);
    expect(tissue(1200, 300, 512, 384)).toBeGreaterThan(0.75);
    expect(tissue(0, 800, 768, 224)).toBeLessThan(0.01);
  }, 60_000);
});

describe('asking for the example', () => {
  it('the palette command opens the slide and its model directly', () => {
    const c = STATIC_COMMANDS.find((x) => x.id === 'task:open-example-slide')!;
    expect(c.title).toBe('Open the example tissue slide');
    expect(c.action).toEqual({ kind: 'reopen', to: { view: 'pathology', panel: 'open' }, picker: 'pathology-example' });
    expect(c.where).toBe('Review › Pathology');
    expect(c.description).not.toMatch(/synthetic|made.up/i);
  });

  it('a recent example slide opens again by itself; another slide from its file picker', () => {
    const slide = (path: string) => ({
      id: `1-${path}`,
      kind: 'image' as const,
      name: 'x.jpg',
      path,
      bytes: 1,
      loadedAt: new Date(0).toISOString(),
      workspace: 'pathology' as const,
    });
    const [ex, local] = recentEntries([slide('example:colon-he'), slide('slides/x.svs')]);
    expect(ex!.command.action).toMatchObject({ kind: 'reopen', to: { view: 'pathology', panel: 'open' }, picker: 'pathology-example' });
    expect(local!.command.action).toMatchObject({ kind: 'reopen', picker: 'pathology-slide' });
  });
});

describe('the credit that goes with the example', () => {
  it('names title, creators, DOI, licence and what was changed, read from the sidecar', () => {
    expect(BUNDLED_SLIDE_CREDIT).toEqual({
      title: 'DICOM converted Slide Microscopy images for the CPTAC-COAD collection',
      creators: 'Clunie, D., Clifford, W., Pot, D., Wagner, U., Farahani, K., Kim, E., & Fedorov, A.',
      year: 2024,
      doi: '10.5281/zenodo.12666784',
      license: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      changes: 'Changed: one pyramid level cropped to 2560 x 1024 px and saved as JPEG.',
      attribution: sidecar.attribution,
    });
    expect(BUNDLED_SLIDE.licenseUrl).toBe(sidecar.licenseUrl);
  });

  it('is precached by name: the service worker does not take every JPEG in the build', () => {
    const config = readFileSync('vite.config.ts', 'utf8');
    const globs = [...(config.match(/globPatterns:\s*\[([^\]]*)\]/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    expect(globs).toContain('assets/colon_he_cptac_coad-*.jpg');
    expect(globs.filter((g) => /\bjpe?g\b/.test(g))).toEqual(['assets/colon_he_cptac_coad-*.jpg']);
  });
});

describe('a run that cannot start offline', () => {
  it('names only the model runtime: the pathology viewer comes with the app', () => {
    const offline = pathologyRunError(CONNECT_ONCE, new Error('Failed to fetch'));
    expect(offline).toBe('Connect once to download the model runtime, then this works offline.');
    expect(offline).not.toMatch(/viewer/);
    expect(pathologyRunError(null, new Error('bad model'))).toBe('Inference failed: bad model');
  });
});
