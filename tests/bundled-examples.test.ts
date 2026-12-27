/**
 * Loaders for the examples that ship with the app: the real CT and the
 * threshold demo model (lib/fs/bundled-examples.ts), the pathology example,
 * and the Foundation toy demo (lib/foundation/toy-demo*.ts). Their bytes are
 * same-origin assets or inlined data, so they work offline; here fetch is
 * served from the repository files.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUNDLED_STUDY_HINT,
  BUNDLED_SLIDE_NAME,
  BUNDLED_SLIDE_SHORT_CREDIT,
  BUNDLED_STUDY_NAME,
  bundledModel,
  bundledPathologyExample,
  bundledStudy,
  ensureBundledModel,
  isBundledSlide,
  isBundledStudy,
  isExampleStudy,
} from '../src/lib/fs/bundled-examples';
import { dataUrlBytes, toyDemoFiles } from '../src/lib/foundation/toy-demo-data';
import { TOY_DATASET_NAME, isToyDemo, toyDemoManifests } from '../src/lib/foundation/toy-demo';
import { parseFoundationManifest } from '../src/lib/foundation/manifest';
import { parseImageLabels, pairImagesWithLabels } from '../src/lib/foundation/dataset';
import { SHIPPED_EXAMPLE } from '../src/lib/fs/shipped-example';
import { examplePicker, exampleOfPicker, recentEntries, requestReopen, takeExampleReopen, takeReopen, STATIC_COMMANDS } from '../src/lib/ui/commands';

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** Serve asset URLs (Vite gives /examples/... paths or data: URLs in tests) from the repository. */
function serveRepo() {
  const seen: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      seen.push(url);
      if (url.startsWith('data:')) return new Response(dataUrlBytes(url));
      const path = decodeURIComponent(url.replace(/^\/@fs/, '').replace(/^\//, '').split('?')[0]!);
      return new Response(readFileSync(path.startsWith('examples/') ? path : path.slice(path.indexOf('examples/'))));
    })
  );
  return seen;
}

/** The shipped study's file in the repository. */
const SHIPPED_FILE = `examples/real/${SHIPPED_EXAMPLE.fileName}`;

afterEach(() => vi.unstubAllGlobals());

describe('bundled radiology example', () => {
  it('reads the study from the app itself, never from another host', async () => {
    const seen = serveRepo();
    const study = await bundledStudy();
    expect(study.name).toBe(BUNDLED_STUDY_NAME);
    expect(study.hint).toBe(BUNDLED_STUDY_HINT);
    // A real CT (issue #143), the file the descriptor names.
    expect(BUNDLED_STUDY_NAME).toBe('chest_ct.nii.gz');
    expect(sha256(study.bytes)).toBe(sha256(readFileSync(SHIPPED_FILE)));
    expect(seen.every((u) => !/^https?:/.test(u))).toBe(true);
    expect(isBundledStudy({ source: { hint: study.hint } })).toBe(true);
    // The same file chosen from disk is the user's own study, not the example.
    expect(isBundledStudy({ source: { hint: 'chest_ct.nii.gz' } })).toBe(false);
    expect(isBundledStudy(null)).toBe(false);
  });

  it('can be opened under another example\'s name, and is then that example', async () => {
    serveRepo();
    const study = await bundledStudy('example:another');
    expect(study.name).toBe(BUNDLED_STUDY_NAME);
    expect(isBundledStudy({ source: { hint: study.hint } })).toBe(false);
    expect(isExampleStudy({ source: { hint: study.hint } })).toBe(true);
    expect(isExampleStudy({ source: { hint: 'chest_ct.nii.gz' } })).toBe(false);
    expect(isExampleStudy({ source: null })).toBe(false);
    expect(isExampleStudy(null)).toBe(false);
  });

  it('loads the threshold demo model and checks it against its manifest', async () => {
    serveRepo();
    const m = await bundledModel();
    expect(m.manifest.name).toBe('Example model: threshold demo');
    expect(m.hash).toBe(sha256(readFileSync('examples/threshold_seg.onnx')));
    expect(m.source.hint).toMatch(/^example:/);
  });

  it('says why when the asset cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    await expect(bundledStudy()).rejects.toThrow(/could not be read \(HTTP 404\)/);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    await expect(bundledStudy()).rejects.toThrow(/Reload the page/);
  });

  it('loads the pathology slide, its scale and the tissue model', async () => {
    serveRepo();
    const ex = await bundledPathologyExample();
    expect(ex.slide.mpp).toBe(4);
    expect(ex.slide.name).toBe(BUNDLED_SLIDE_NAME);
    expect(isBundledSlide(ex.slide)).toBe(true);
    expect(isBundledSlide({ hint: 'slides/colon_he_cptac_coad.jpg' })).toBe(false);
    expect(sha256(ex.slide.bytes)).toBe(sha256(readFileSync('examples/pathology/colon_he_cptac_coad.jpg')));
    expect(sha256(ex.model.bytes)).toBe(sha256(readFileSync('examples/pathology/tissue_mask.onnx')));
    expect(JSON.parse(new TextDecoder().decode(ex.model.manifest)).name).toBe('Tissue mask (reference manifest)');
  });
});

describe('Get started and recent files lead to the bundled example', () => {
  it('"Open the example CT" asks Review › Radiology to open the shipped example at once', () => {
    const c = STATIC_COMMANDS.find((x) => x.id === 'task:open-example')!;
    expect(c.action).toEqual({
      kind: 'reopen',
      to: { view: 'radiology', panel: 'open' },
      picker: `radiology-example:${SHIPPED_EXAMPLE.id}`,
    });
    expect(c.where).toBe('Review › Radiology');
    expect(`${c.title} ${c.description}`).not.toMatch(/synthetic|phantom/i);
  });

  it('"See all radiology examples" shows the list; "Open the example slide" asks Pathology for its example', () => {
    const more = STATIC_COMMANDS.find((x) => x.id === 'task:more-examples')!;
    expect(more.action).toEqual({ kind: 'reopen', to: { view: 'radiology', panel: 'open' }, picker: 'radiology-examples' });
    const slide = STATIC_COMMANDS.find((x) => x.id === 'task:open-example-slide')!;
    // 'pathology-example' is the request the pathology viewer honours (#141).
    expect(slide.action).toEqual({ kind: 'reopen', to: { view: 'pathology', panel: 'open' }, picker: 'pathology-example' });
    expect(slide.where).toBe('Review › Pathology');
  });

  it('a request for one example is taken once, by the examples list only', () => {
    expect(examplePicker('brain-mr-mni')).toBe('radiology-example:brain-mr-mni');
    expect(exampleOfPicker('radiology-example:brain-mr-mni')).toBe('brain-mr-mni');
    expect(exampleOfPicker('radiology-examples')).toBeNull();
    expect(exampleOfPicker(null)).toBeNull();
    // requestReopen also tells a page that is already showing (an event on window).
    vi.stubGlobal('window', new EventTarget());
    requestReopen(examplePicker('brain-mr-mni'));
    // The source switch does not swallow it.
    expect(takeReopen(['radiology-data', 'radiology-examples', 'radiology-idc'])).toBeNull();
    expect(takeExampleReopen()).toBe('brain-mr-mni');
    expect(takeExampleReopen()).toBeNull();
    // Another request is left for its own page.
    requestReopen('radiology-data');
    expect(takeExampleReopen()).toBeNull();
    expect(takeReopen(['radiology-data'])).toBe('radiology-data');
  });

  it('a recent example image opens again as that example, at once; other images from Local', () => {
    const file = (path: string) => ({
      id: `1-${path}`,
      kind: 'image' as const,
      name: 'x.nii.gz',
      path,
      bytes: 1,
      loadedAt: new Date(0).toISOString(),
      workspace: 'radiology' as const,
    });
    const [ex, downloaded, local] = recentEntries([file(BUNDLED_STUDY_HINT), file('example:brain-mr-mni'), file('scan.nii.gz')]);
    expect(ex!.command.action).toMatchObject({
      kind: 'reopen',
      to: { view: 'radiology', panel: 'open' },
      picker: `radiology-example:${SHIPPED_EXAMPLE.id}`,
    });
    // The exact example, not just the list (issue #140, flow step 9).
    expect(downloaded!.command.action).toMatchObject({ kind: 'reopen', picker: 'radiology-example:brain-mr-mni' });
    expect(local!.command.action).toMatchObject({ kind: 'reopen', picker: 'radiology-data' });
    // An example opens with no further step, so its label has no ellipsis; a file has to be chosen again.
    expect([ex!.label, downloaded!.label, local!.label]).toEqual(['Open again', 'Open again', 'Open again…']);
  });

  it('the recent example model opens again from Examples, not the model file chooser', () => {
    const model = (path: string, name: string) => ({
      id: `2-${path}`,
      kind: 'model' as const,
      name,
      path,
      bytes: 310,
      loadedAt: new Date(0).toISOString(),
      workspace: 'radiology' as const,
    });
    const [ex, own] = recentEntries([model('example:threshold-demo', 'threshold_seg.onnx'), model('mine.onnx', 'mine.onnx')]);
    expect(ex!.command.action).toMatchObject({ kind: 'reopen', to: { view: 'radiology', panel: 'open' }, picker: 'radiology-examples' });
    expect(own!.command.action).toMatchObject({ kind: 'reopen', picker: 'radiology-model' });
  });
});

describe('ensureBundledModel', () => {
  it('loads the example model once; clicking again keeps the same model', async () => {
    serveRepo();
    let current: { hash: string } | null = null;
    const set = vi.fn((m: { hash: string }) => {
      current = m;
    });
    expect(await ensureBundledModel(() => current, set)).toBe(true);
    expect(await ensureBundledModel(() => current, set)).toBe(false);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('replaces a different model', async () => {
    serveRepo();
    const set = vi.fn();
    expect(await ensureBundledModel(() => ({ hash: 'f'.repeat(64) }), set)).toBe(true);
    expect(set).toHaveBeenCalledTimes(1);
  });
});

describe('Foundation toy demo', () => {
  it('holds the toy encoders and 24 labelled real image patches, byte for byte', async () => {
    const d = toyDemoFiles();
    expect(d.images).toHaveLength(24);
    expect(d.images.map((f) => f.name)).toEqual([...d.images.map((f) => f.name)].sort());
    for (const f of d.images) {
      expect(sha256(new Uint8Array(await f.arrayBuffer()))).toBe(sha256(readFileSync(`examples/foundation/images/${f.name}`)));
    }
    const [a, b] = d.encoders;
    expect(sha256(new Uint8Array(await a.arrayBuffer()))).toBe(
      JSON.parse(readFileSync('examples/foundation/toy_encoder.json', 'utf8')).files[0].sha256
    );
    expect(sha256(new Uint8Array(await b.arrayBuffer()))).toBe(
      JSON.parse(readFileSync('examples/foundation/toy_encoder_b.json', 'utf8')).files[0].sha256
    );
    // Every image has a label: the benchmark skips none.
    const set = pairImagesWithLabels(d.images, parseImageLabels(await d.labels.text()));
    expect(set.items).toHaveLength(24);
    expect(set.classes).toEqual(['bone', 'colon', 'lung']);
  });

  it('names the toy models and dataset so exports and reports say what they are', () => {
    expect(toyDemoManifests().map((m) => m.name)).toEqual(['Toy encoder A (toy demo)', 'Toy encoder B (toy demo)']);
    expect(TOY_DATASET_NAME).toBe('Toy demo (real image patches, not real models)');
    // The benchmark takes the dataset name from the label file's name.
    expect(toyDemoFiles().labels.name).toBe(`${TOY_DATASET_NAME}.csv`);
    for (const m of toyDemoManifests()) expect(isToyDemo(m)).toBe(true);
  });

  it('tells the toy encoders from any other model', () => {
    const toy = parseFoundationManifest(JSON.parse(readFileSync('examples/foundation/toy_encoder.json', 'utf8')));
    expect(isToyDemo(toy)).toBe(true);
    expect(isToyDemo({ ...toy, name: 'Real encoder' })).toBe(false);
    expect(isToyDemo({ ...toy, license: { ...toy.license, name: 'Apache-2.0' } })).toBe(false);
  });

  it('rejects data that is not an inlined base64 file', () => {
    expect(() => dataUrlBytes('/assets/x.onnx')).toThrow(/not part of this build/);
    expect([...dataUrlBytes('data:application/octet-stream;base64,AAEC')]).toEqual([0, 1, 2]);
  });
});

describe('the example slide\'s credit, where Home offers it', () => {
  it('is one line built from the sidecar: collection, archive, licence, and that it was changed', () => {
    const sidecar = JSON.parse(readFileSync('examples/pathology/colon_he_cptac_coad.json', 'utf8')) as {
      license: string;
      attribution: string;
      source: { collection: string; archive: string };
    };
    expect(BUNDLED_SLIDE_SHORT_CREDIT).toBe('Tissue slide: CPTAC-COAD, NCI Imaging Data Commons (IDC), CC BY 4.0, modified.');
    expect(BUNDLED_SLIDE_SHORT_CREDIT).toContain(sidecar.source.collection);
    expect(sidecar.source.archive.startsWith('NCI Imaging Data Commons (IDC)')).toBe(true);
    expect(sidecar.license).toBe('CC-BY-4.0');
    // "modified": the sidecar's attribution says what was changed.
    expect(sidecar.attribution).toMatch(/Changed: /);
    expect(BUNDLED_SLIDE_SHORT_CREDIT.length).toBeLessThanOrEqual(120);
  });
});

describe('size of what ships with the app', () => {
  // Each budget is the measured size plus about 10 %, so a file cannot grow much unnoticed:
  //  - examples/real/chest_ct.nii.gz is 2,467,347 B (2,410 KiB): budget 2,650 KiB;
  //  - the other files are 590,581 B (577 KiB) together: budget 635 KiB. Of that the real H&E
  //    section (examples/pathology/colon_he_cptac_coad.jpg) is 494,156 B (483 KiB).
  it('the one real study stays within 2,650 KiB', () => {
    expect(statSync(SHIPPED_FILE).size).toBe(SHIPPED_EXAMPLE.bytes);
    expect(SHIPPED_EXAMPLE.bytes).toBeLessThanOrEqual(2650 * 1024);
  });

  it('the other bundled example files stay within 635 KiB together', () => {
    const files = [
      'examples/offline/threshold_demo_chest.json',
      'examples/threshold_seg.onnx',
      // The second model of the example comparison (#155).
      'examples/offline/vessel_band_demo_chest.json',
      'examples/liver_vessel_band.onnx',
      'examples/pathology/colon_he_cptac_coad.jpg',
      'examples/pathology/colon_he_cptac_coad.json',
      'examples/pathology/tissue_mask.onnx',
      'examples/pathology/tissue_mask.json',
      'examples/foundation/toy_encoder.json',
      'examples/foundation/toy_encoder.onnx',
      'examples/foundation/toy_encoder_b.json',
      'examples/foundation/toy_encoder_b.onnx',
      'examples/foundation/images/labels.csv',
      ...toyDemoFiles().images.map((f) => `examples/foundation/images/${f.name}`),
    ];
    const total = files.reduce((n, f) => n + statSync(f).size, 0);
    expect(total).toBeLessThanOrEqual(635 * 1024);
  });
});
