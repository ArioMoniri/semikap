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
import { downloadLabel } from '../src/lib/ui/example-copy';

describe('examples list', () => {
  it('has at least five rows with distinct ids and names, the shipped one first', () => {
    expect(EXAMPLES.length).toBeGreaterThanOrEqual(5);
    expect(new Set(EXAMPLES.map((e) => e.id)).size).toBe(EXAMPLES.length);
    expect(new Set(EXAMPLES.map((e) => e.name)).size).toBe(EXAMPLES.length);
    expect(EXAMPLES[0]!.id).toBe(SHIPPED_EXAMPLE.id);
    expect(EXAMPLES.filter((e) => e.files.length === 0)).toHaveLength(1);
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

  it('offers no made-up image: each one is a real public image with source and licence in its line', () => {
    const withImage = EXAMPLES.filter((e) => e.image !== null);
    expect(withImage.length).toBeGreaterThanOrEqual(4);
    for (const e of EXAMPLES) {
      expect(`${e.name} ${e.summary}`, e.id).not.toMatch(/synthetic|phantom|made up|drawn/i);
      // Source and licence, in the row and in full.
      expect(e.summary, e.id).toMatch(/BSD 2-Clause|CC0/);
      expect(e.credit, e.id).toMatch(/github\.com\/(niivue\/niivue-demo-images|ArioMoniri\/semikap)/);
      // The licence an earlier README claimed for these images was not the repository's.
      expect(`${e.summary} ${e.credit}`, e.id).not.toMatch(/CC[- ]BY/i);
    }
    for (const e of withImage.filter((x) => x.image!.kind === 'file')) {
      expect(e.summary, e.id).toContain('niivue-demo-images, BSD 2-Clause');
      expect(e.credit, e.id).toContain('© 2022 Chris Rorden');
    }
  });

  it('never says HU about an image that is not in HU, and does not call a threshold a vessel model', () => {
    // CT_AVM.nii.gz holds scaled values 0 to 563, not Hounsfield units (radiologist simulation F-15).
    for (const e of EXAMPLES.filter((x) => x.image?.kind === 'shipped')) {
      expect(`${e.name} ${e.summary} ${e.nextHelper}`, e.id).not.toMatch(/\bHU\b|Hounsfield/);
    }
    expect(`${SHIPPED_EXAMPLE.summary} ${SHIPPED_EXAMPLE.model.helper}`).not.toMatch(/\bHU\b|Hounsfield/);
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
    expect(own.length).toBeGreaterThanOrEqual(4);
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

  it('still finds the example that ships with the app under its former ids', () => {
    expect(exampleById('synthetic-ct')?.id).toBe(SHIPPED_EXAMPLE.id);
    expect(exampleById('avm-threshold')?.id).toBe(SHIPPED_EXAMPLE.id);
    expect(exampleById('nope')).toBeNull();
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
