/**
 * The list of Open › Examples (lib/fs/examples.ts, issues #140 and #143):
 * one row per example, every image a real public one with its source and
 * licence in the row, sizes that are the files' real sizes, and one host.
 */
import { readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, exampleById } from '../src/lib/fs/examples';
import { openExampleOf } from '../src/lib/fs/example-open';
import { SHIPPED_EXAMPLE } from '../src/lib/fs/shipped-example';
import { STATIC_COMMANDS, bestHit, searchCommands } from '../src/lib/ui/commands';
import { downloadLabel } from '../src/lib/ui/example-copy';

describe('examples list', () => {
  it('has six rows with distinct ids and names, the shipped one first and the only one with nothing to download', () => {
    expect(EXAMPLES.map((e) => e.id)).toEqual([
      SHIPPED_EXAMPLE.id,
      'liver-vessels-ct-abdo',
      'brain-mr-mni',
      'avm-threshold',
      'avm-vessel-bandpass-model',
      'liver-vessel-band-model',
    ]);
    expect(new Set(EXAMPLES.map((e) => e.name)).size).toBe(EXAMPLES.length);
    expect(EXAMPLES.filter((e) => e.files.length === 0)).toHaveLength(1);
    expect(EXAMPLES.filter((e) => e.image?.kind === 'shipped')).toHaveLength(1);
  });

  it('writes every row in plain words within 120 characters', () => {
    for (const e of EXAMPLES) {
      for (const text of [e.summary, e.nextHelper]) {
        expect(text.length, text).toBeLessThanOrEqual(120);
        expect(text, e.id).not.toMatch(/\bkit\b|\bbundle\b/i);
        // No emoji or pictographs.
        expect(text, e.id).not.toMatch(/\p{Extended_Pictographic}/u);
      }
      expect(e.name.length, e.name).toBeLessThanOrEqual(40);
    }
  });

  it('offers no made-up image: each one is a real public image, with its source in its line', () => {
    const withImage = EXAMPLES.filter((e) => e.image !== null);
    expect(withImage.length).toBeGreaterThanOrEqual(5);
    for (const e of EXAMPLES) {
      expect(`${e.name} ${e.summary}`, e.id).not.toMatch(/synthetic|phantom|made up|drawn/i);
      expect(e.credit, e.id).toMatch(/github\.com\/(niivue\/niivue-demo-images|ArioMoniri\/semikap)|doi\.org\/10\.7937\/TCIA/);
    }
    // The shipped one is CC BY 4.0 by its own source, and its row carries the credit that licence
    // asks for: the short attribution without the "Chest CT: " the row's title already says.
    expect(SHIPPED_EXAMPLE.summary).toBe(`${EXAMPLES[0]!.name}: ${EXAMPLES[0]!.summary}`);
    expect(EXAMPLES[0]!.summary).toBe(SHIPPED_EXAMPLE.shortCredit);
    expect(EXAMPLES[0]!.summary).toMatch(/^Lung-PET-CT-Dx .*CC BY 4\.0, modified\.$/);
    expect(EXAMPLES[0]!.credit).toBe(SHIPPED_EXAMPLE.credit);
  });

  it('never puts a licence name next to an image whose own source does not state one', () => {
    // Three images were taken from niivue-demo-images. Its BSD 2-Clause licence covers that
    // repository, not the images: its README names each image's own origin (review of #173, H2).
    const LICENCE = /BSD|CC[- ]BY|CC0|MIT\b|Apache|public domain|licen[cs]ed? under/i;
    const fromNiivue = EXAMPLES.filter((e) => e.image?.kind === 'file');
    expect(fromNiivue.map((e) => e.id)).toEqual([
      'liver-vessels-ct-abdo',
      'brain-mr-mni',
      'avm-threshold',
      'avm-vessel-bandpass-model',
    ]);
    for (const e of fromNiivue) {
      // What the line says about the image: everything but the words about the model.
      const aboutImage = e.summary.replace(/ Model CC0\.$/, '');
      expect(aboutImage, e.id).not.toMatch(LICENCE);
      // The full credit names the repository's licence only to say what it does not cover.
      expect(e.credit, e.id).toContain(
        'The BSD 2-Clause licence of niivue-demo-images covers that repository; it is not a statement about this image.'
      );
      expect(e.credit.replace(/The BSD 2-Clause licence of niivue-demo-images covers[^.]*\./, ''), e.id).not.toMatch(/BSD|CC[- ]BY/i);
    }
    const line = (id: string) => EXAMPLES.find((e) => e.id === id)!.summary;
    // No terms are stated for these two by their source: the row says so.
    expect(line('liver-vessels-ct-abdo')).toBe(
      'Real abdominal CT (3D Slicer sample CTA-cardio, via niivue-demo-images). Image terms not stated. Model CC0.'
    );
    expect(line('avm-threshold')).toBe(
      'Real head CT angiogram; values are not in HU (IBIS PRISMDatabase, via niivue-demo-images). Image terms not stated.'
    );
    expect(line('avm-vessel-bandpass-model')).toContain('Image: as above.');
    // The template has terms of its own, which were not read for this list: the row names the source only.
    expect(line('brain-mr-mni')).toBe(
      'Average T1 brain (ICBM 152 2009, McConnell Brain Imaging Centre, MNI), via niivue-demo-images. Image only.'
    );
    expect(EXAMPLES.find((e) => e.id === 'brain-mr-mni')!.credit).toContain('they were not re-read for this list');
    // The models were made for TAMIAS and are CC0: that is theirs to state.
    expect(line('liver-vessel-band-model')).toContain('Made for TAMIAS, CC0.');
  });

  it('says HU only about images that are in HU, and does not call a threshold a vessel model', () => {
    // CT_AVM.nii.gz holds scaled values 0 to 563, not Hounsfield units (radiologist simulation
    // F-15): its rows say so, and never give a threshold in HU.
    const headCta = EXAMPLES.filter((x) => x.image?.kind === 'file' && x.image.name === 'CT_AVM.nii.gz');
    expect(headCta.map((e) => e.id)).toEqual(['avm-threshold', 'avm-vessel-bandpass-model']);
    expect(headCta[0]!.name).toBe('Head CT angiogram');
    expect(headCta[0]!.summary).toContain('values are not in HU');
    for (const e of headCta) {
      expect(`${e.name} ${e.nextHelper}`, e.id).not.toMatch(/\bHU\b|Hounsfield/);
      expect(e.summary.replace('values are not in HU', ''), e.id).not.toMatch(/\bHU\b|Hounsfield/);
    }
    // The chest CT is in Hounsfield units (tests/real-example-ct.test.ts), so its model's line may say 150 HU.
    expect(SHIPPED_EXAMPLE.model.helper).toMatch(/over 150 HU/);
    expect(SHIPPED_EXAMPLE.model.helper).toMatch(/bone/);
    // The band threshold marks bone as well as vessels on a real CT: the rows say so.
    for (const e of EXAMPLES.filter((x) => x.model?.kind === 'files' && x.model.onnx === 'liver_vessel_band.onnx')) {
      expect(`${e.name} ${e.summary}`, e.id).not.toMatch(/liver|vessel/i);
      expect(e.nextHelper, e.id).toMatch(/bone/);
      expect(e.nextHelper, e.id).toContain('Not a clinical model');
    }
  });

  it('downloads only from raw.githubusercontent.com, the host the examples have always used', () => {
    const urls = EXAMPLES.flatMap((e) => e.files.map((f) => f.url));
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) {
      const url = new URL(u);
      expect(url.protocol).toBe('https:');
      expect(url.host).toBe('raw.githubusercontent.com');
      expect(url.pathname).toMatch(/^\/(ArioMoniri\/semikap|niivue\/niivue-demo-images)\/main\//);
    }
  });

  it('states the real size of every file that is in this repository', () => {
    const own = EXAMPLES.flatMap((e) => e.files).filter((f) => f.url.includes('/ArioMoniri/semikap/'));
    expect(own.length).toBeGreaterThanOrEqual(8);
    for (const f of own) expect(f.bytes, f.name).toBe(statSync(`examples/${f.name}`).size);
  });

  it('states the size of the two images from niivue-demo-images as measured (curl, December 2026)', () => {
    // Not in this repository; the engine uses Content-Length once the server answers.
    const size = (name: string) => EXAMPLES.flatMap((e) => e.files).find((f) => f.name === name)!.bytes;
    expect(size('CT_Abdo.nii.gz')).toBe(7_753_434);
    expect(size('mni152.nii.gz')).toBe(4_336_029);
    expect(downloadLabel(exampleById('liver-vessels-ct-abdo')!.files.reduce((a, f) => a + f.bytes, 0))).toBe('7.4 MB download');
    expect(downloadLabel(size('mni152.nii.gz'))).toBe('4.1 MB download');
  });

  it('a file shared by two examples is the same file', () => {
    const byName = new Map<string, string>();
    for (const f of EXAMPLES.flatMap((e) => e.files)) {
      if (byName.has(f.name)) expect(byName.get(f.name)).toBe(`${f.url} ${f.bytes}`);
      byName.set(f.name, `${f.url} ${f.bytes}`);
    }
  });

  it('pairs each model with files of its own example, and their manifests parse', () => {
    for (const e of EXAMPLES) {
      if (e.model?.kind !== 'files') continue;
      const names = e.files.map((f) => f.name);
      expect(names).toContain(e.model.onnx);
      expect(names).toContain(e.model.manifest);
      expect(() => JSON.parse(readFileSync(`examples/${e.model!.kind === 'files' ? e.model!.manifest : ''}`, 'utf8'))).not.toThrow();
    }
    for (const e of EXAMPLES) if (e.image?.kind === 'file') expect(e.files.map((f) => f.name)).toContain(e.image.name);
  });

  it('still finds the example that ships with the app under its former id, and the head CT angiogram under its own', () => {
    expect(exampleById('synthetic-ct')?.id).toBe(SHIPPED_EXAMPLE.id);
    expect(exampleById('avm-threshold')?.name).toBe('Head CT angiogram');
    expect(exampleById('nope')).toBeNull();
  });
});

describe('the palette finds the examples', () => {
  const best = (query: string) => {
    const groups = searchCommands(STATIC_COMMANDS, query);
    return groups.flatMap((g) => g.items)[bestHit(groups)]?.command.id;
  };

  it('by the words a person would type', () => {
    expect(best('radiology examples')).toBe('task:more-examples');
    expect(best('example list')).toBe('task:more-examples');
    expect(best('download an example')).toBe('task:more-examples');
    expect(best('example ct')).toBe('task:open-example');
  });
});

describe('which example is open', () => {
  const study = (hint: string) => ({ source: { hint } });

  it('is the one the open study was opened as', () => {
    expect(openExampleOf(study(`example:${SHIPPED_EXAMPLE.id}`), null)?.id).toBe(SHIPPED_EXAMPLE.id);
    expect(openExampleOf(study('example:brain-mr-mni'), study('example:threshold-demo'))?.id).toBe('brain-mr-mni');
    // The same image opened as another example is that example.
    expect(openExampleOf(study('example:avm-vessel-bandpass-model'), null)?.id).toBe('avm-vessel-bandpass-model');
  });

  it('is none for a study of the user’s own, unless a model-only example is loaded on it', () => {
    expect(openExampleOf(study('scan.nii.gz'), null)).toBeNull();
    expect(openExampleOf(null, null)).toBeNull();
    expect(openExampleOf(study('scan.nii.gz'), study('example:liver-vessel-band-model'))?.id).toBe('liver-vessel-band-model');
    // The shipped example's model on someone's own scan does not make the scan an example.
    expect(openExampleOf(study('scan.nii.gz'), study('example:threshold-demo'))).toBeNull();
    expect(openExampleOf(study('scan.nii.gz'), study(`example:${SHIPPED_EXAMPLE.id}`))).toBeNull();
  });
});
