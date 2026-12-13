/**
 * How a slide that cannot be opened is said (issue #141, finding E-03): the
 * message once, the file name once, the long explanation behind a disclosure.
 * Pure text handling; the messages are the ones lib/pathology/tilesources writes.
 */
import { describe, expect, it } from 'vitest';
import { middleEllipsis, slideProblem } from '../src/components/pathology/slide-problem';

const UNSUPPORTED = (name: string) =>
  `${name} is not a supported slide. TAMIAS opens OME-TIFF, pyramidal TIFF, ` +
  `Aperio SVS, Hamamatsu NDPI, Leica SCN, 3DHISTECH MRXS, Zeiss CZI, JPEG 2000, PNG and ` +
  `JPEG. DICOM whole-slide images are not opened in this view. Other vendor formats need ` +
  `converting to OME-TIFF first, for example with bioformats2raw and raw2ometiff.`;

const count = (text: string, part: string) => text.split(part).length - 1;

describe('slideProblem', () => {
  it('says an unsupported file once, with the formats behind "Supported formats"', () => {
    const p = slideProblem('notes.txt', UNSUPPORTED('notes.txt'));
    expect(p.before + p.shownName + p.after).toBe('notes.txt is not a supported slide.');
    expect(p.detailLabel).toBe('Supported formats');
    expect(p.detail).toMatch(/^TAMIAS opens OME-TIFF/);
    expect(count(p.before + p.shownName + p.after + p.detail, 'notes.txt')).toBe(1);
  });

  it('keeps the reason of a damaged file in the summary and the advice behind "What to try"', () => {
    const message =
      'Aperio SVS file broken.svs could not be opened: Invalid byte order value.\n\n' +
      'Common causes are NDPI files over 4 GB or a damaged file. Convert it to OME-TIFF offline:\n\n' +
      '  bioformats2raw "broken.svs" out.zarr && raw2ometiff out.zarr out.ome.tif\n\nor in QuPath: File > Export > OME-TIFF.';
    const p = slideProblem('broken.svs', message);
    expect(p.before + p.shownName + p.after).toBe('Aperio SVS file broken.svs could not be opened: Invalid byte order value.');
    expect(p.detailLabel).toBe('What to try');
    expect(p.detail).toMatch(/^Common causes/);
    expect(p.detail).toContain('bioformats2raw "broken.svs"');
  });

  it('names the file itself when the message does not', () => {
    const p = slideProblem('scan.jpg', 'A JPEG tile could not be decoded (bad marker). The file may be damaged.');
    expect(p.before + p.shownName + p.after).toBe('Could not open scan.jpg. A JPEG tile could not be decoded (bad marker).');
    expect(p.detail).toBe('The file may be damaged.');
  });

  it('a message about no single file has no name and no disclosure when it is one sentence', () => {
    const p = slideProblem(null, 'The example could not be read.');
    expect(p.before).toBe('The example could not be read.');
    expect(p.shownName).toBe('');
    expect(p.detail).toBeNull();
  });

  it('shortens a long file name in the middle and keeps the whole name for the tooltip', () => {
    const name = 'PATIENT_0000123456_ABDOMEN_PELVIS_W_CONTRAST_PORTAL_VENOUS_PHASE_2.5MM_AXIAL_RECON_series_0000000042_reprocessed_final_v3_anonymised.tif';
    const p = slideProblem(name, UNSUPPORTED(name));
    expect(p.name).toBe(name);
    expect(p.shownName).toBe('PATIENT_0000123456_ABDOM…ssed_final_v3_anonymised.tif');
    expect(p.shownName.length).toBe(24 + 1 + 28);
    expect(p.after).toBe(' is not a supported slide.');
    // The explanation does not repeat the name.
    expect(p.detail).not.toContain(name);
  });

  it('a dot inside the file name does not end the sentence', () => {
    const p = slideProblem('a. b.c.tif', UNSUPPORTED('a. b.c.tif'));
    expect(p.before + p.shownName + p.after).toBe('a. b.c.tif is not a supported slide.');
  });
});

describe('direction controls in a file name', () => {
  // U+202A to U+202E (embeddings and overrides), U+2066 to U+2069 (isolates), U+200E and U+200F (marks).
  const CONTROLS = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x200e, 0x200f].map((c) =>
    String.fromCharCode(c)
  );

  it('an override cannot turn the sentence around: each control shows as a placeholder', () => {
    const name = `a${'\u202e'}gpj.exe.txt`;
    const p = slideProblem(name, UNSUPPORTED(name));
    expect(p.before + p.shownName + p.after).toBe('a\ufffdgpj.exe.txt is not a supported slide.');
    expect(p.name).toBe('a\ufffdgpj.exe.txt');
    expect(p.after).toBe(' is not a supported slide.');
  });

  it('none of them is left anywhere in what is shown', () => {
    for (const c of CONTROLS) {
      const name = `x${c}y.svs`;
      const message = `Aperio SVS file ${name} could not be opened: bad.\n\n  bioformats2raw "${name}" out.zarr`;
      const p = slideProblem(name, message);
      for (const part of [p.name!, p.before, p.shownName, p.after, p.detail!]) {
        expect(part, `U+${c.charCodeAt(0).toString(16)}`).not.toContain(c);
      }
      expect(p.before + p.shownName + p.after).toBe('Aperio SVS file x\ufffdy.svs could not be opened: bad.');
      expect(p.detail).toContain('"x\ufffdy.svs"');
    }
    // A message with no file name is cleaned too.
    expect(slideProblem(null, `Bad ${'\u202e'}input.`).before).toBe('Bad \ufffdinput.');
  });
});

describe('middleEllipsis', () => {
  it('leaves short text alone', () => {
    expect(middleEllipsis('slide.svs', 24, 28)).toBe('slide.svs');
  });
  it('keeps the start and the end', () => {
    expect(middleEllipsis('a'.repeat(30) + 'b'.repeat(30), 4, 4)).toBe('aaaa…bbbb');
  });
});
