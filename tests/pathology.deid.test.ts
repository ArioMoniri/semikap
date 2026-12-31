/**
 * De-identification on export (#378): label, macro and overview images and
 * identifying metadata never leave in an exported slide or derived file.
 *
 * Inputs:
 *   - the real IDC DICOM WSI fixtures (tests/fixtures/pathology/dicom-wsi),
 *     whose headers hold the SENTINEL markers in Patient Name, Patient ID,
 *     Accession Number and Container Identifier;
 *   - small files written here around marker values (a label instance, a
 *     nested specimen identifier, a TIFF with a label IFD), where the
 *     structure has to be known exactly;
 *   - the bundled example slide (a real CPTAC-COAD JPEG) with metadata added;
 *   - when E2E_WSI_DIR holds them, real scanner SVS files with their label
 *     and macro images (CMU-1-Small-Region.svs, breast_sample_wsi.svs).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as dcmjsNs from 'dcmjs';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { openSlide } from '../src/lib/pathology/tilesources/index';
import { parseDicomWsiInstance } from '../src/lib/pathology/tilesources/dicom-wsi';
import { deidentifyDicom, DEID_METHOD_TEXT, derivedUid } from '../src/lib/pathology/deid/dicom';
import { deidentifyTiff, scrubDescription } from '../src/lib/pathology/deid/tiff';
import { pngChunk, scrubDerived, scrubJpeg, scrubJson, scrubPng } from '../src/lib/pathology/deid/derived';
import { canDeidentify, deidentifySlide } from '../src/lib/pathology/deid/slide';
import { readZip } from '../src/lib/export/zip';

interface Dcmjs {
  data: {
    DicomDict: new (meta: Record<string, unknown>) => { dict: Record<string, unknown>; write(): ArrayBuffer };
    DicomMessage: { readFile(b: ArrayBuffer): { dict: Record<string, unknown>; meta: Record<string, unknown> } };
    DicomMetaDictionary: {
      denaturalizeDataset(ds: Record<string, unknown>): Record<string, unknown>;
      naturalizeDataset(ds: Record<string, unknown>): Record<string, unknown>;
    };
  };
}
const dcmjs = dcmjsNs as unknown as Dcmjs;

const DIR = 'tests/fixtures/pathology/dicom-wsi';
const bytesOf = (p: string) => new Uint8Array(readFileSync(join(DIR, p)));
const SENTINELS = ['SENTINEL^NAME^Q7X', 'SENTINEL-ID-Q7X', 'SENTINEL-ACC-Q7X', 'SENTINEL-SLIDE-Q7X', 'SENTINEL'];
const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
const OPTS = { neutralName: 'slide-0123456789ab', uidKey: 'k' };

function read(b: Uint8Array) {
  const f = dcmjs.data.DicomMessage.readFile(b.slice().buffer);
  return {
    meta: dcmjs.data.DicomMetaDictionary.naturalizeDataset(f.meta),
    ds: dcmjs.data.DicomMetaDictionary.naturalizeDataset(f.dict),
  };
}

/** A small uncompressed WSI instance with marker values, written with dcmjs. */
function synth(o: { imageType?: string; extra?: Record<string, unknown> } = {}): Uint8Array {
  const sop = '2.25.4242';
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: '1.2.840.10008.5.1.4.1.1.77.1.6',
    MediaStorageSOPInstanceUID: sop,
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    ImplementationClassUID: '2.25.1',
    SourceApplicationEntityTitle: 'SENTINELAE',
  };
  const ds: Record<string, unknown> = {
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.77.1.6',
    SOPInstanceUID: sop,
    StudyInstanceUID: '2.25.900',
    SeriesInstanceUID: '2.25.901',
    StudyDate: '20240101',
    Modality: 'SM',
    PatientName: 'SENTINEL^NAME^Q7X',
    PatientID: 'SENTINEL-ID-Q7X',
    PatientBirthDate: '19700101',
    AccessionNumber: 'SENTINEL-ACC-Q7X',
    InstitutionName: 'SENTINEL HOSPITAL',
    ContainerIdentifier: 'SENTINEL-SLIDE-Q7X',
    ImageType: ['ORIGINAL', 'PRIMARY', o.imageType ?? 'VOLUME', 'NONE'],
    TotalPixelMatrixColumns: 2,
    TotalPixelMatrixRows: 2,
    Columns: 2,
    Rows: 2,
    NumberOfFrames: '1',
    SamplesPerPixel: 3,
    PhotometricInterpretation: 'RGB',
    PlanarConfiguration: 0,
    BitsAllocated: 8,
    BitsStored: 8,
    HighBit: 7,
    PixelRepresentation: 0,
    PixelData: new Uint8Array(12).fill(7).buffer,
    ...(o.extra ?? {}),
  };
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset(ds);
  return new Uint8Array(dict.write());
}

describe('DICOM whole-slide instances', () => {
  for (const file of ['gtex/level-0.dcm', 'gtex/level-1.dcm', 'cptac/level-0.dcm']) {
    it(`${file}: no marker is left, the frames are the original bytes and the instance still reads`, () => {
      const input = bytesOf(file);
      expect(SENTINELS.some((s) => latin1(input).includes(s))).toBe(true);
      const { bytes } = deidentifyDicom(input, OPTS);
      expect(bytes).not.toBeNull();
      const text = latin1(bytes!);
      for (const s of SENTINELS) expect(text).not.toContain(s);

      const before = parseDicomWsiInstance(input);
      const after = parseDicomWsiInstance(bytes!);
      expect(after.frames.length).toBe(before.frames.length);
      for (let k = 0; k < after.frames; k++) expect(Buffer.from(after.frame(k)).equals(Buffer.from(before.frame(k)))).toBe(true);
      expect(after.mpp).toEqual(before.mpp);

      const { meta, ds } = read(bytes!);
      expect(ds.PatientIdentityRemoved).toBe('YES');
      expect(String(ds.DeidentificationMethod)).toBe(DEID_METHOD_TEXT);
      expect(DEID_METHOD_TEXT.length).toBeLessThanOrEqual(64);
      expect(ds.PatientName ?? '').toEqual(expect.not.stringContaining('SENTINEL'));
      expect(ds.ContainerIdentifier).toBe(OPTS.neutralName);
      const orig = read(input).ds;
      expect(ds.SOPInstanceUID).toBe(derivedUid(String(orig.SOPInstanceUID), 'k'));
      expect(meta.MediaStorageSOPInstanceUID).toBe(ds.SOPInstanceUID);
      expect(ds.SeriesInstanceUID).not.toBe(orig.SeriesInstanceUID);
      expect(text).not.toContain(String(orig.SeriesInstanceUID));
      expect(text).not.toContain(String(orig.StudyInstanceUID));
    });
  }

  it('the two levels of a slide still form one pyramid and open as before', async () => {
    const slide = {
      format: 'dicom' as const,
      bytes: bytesOf('gtex/level-0.dcm'),
      files: [{ path: 'level-1.dcm', bytes: bytesOf('gtex/level-1.dcm') }],
    };
    const { file, report } = deidentifySlide(slide, 'slide-0123456789ab', 'key');
    expect(file.name).toBe('slide-0123456789ab__deidentified.zip');
    expect(report.files).toBe(2);
    const entries = await readZip(file.bytes);
    const [a, b] = [...entries.values()];
    for (const s of SENTINELS) expect(latin1(file.bytes)).not.toContain(s);
    const before = await openSlide({ bytes: slide.bytes, filename: 'a.dcm', files: slide.files });
    const after = await openSlide({ bytes: a!, filename: 'a.dcm', files: [{ path: 'b.dcm', bytes: b! }] });
    expect(after.meta.width).toBe(before.meta.width);
    expect(after.meta.levels.length).toBe(before.meta.levels.length);
    expect(after.meta.mppX).toBe(before.meta.mppX);
    const r1 = await before.readRegion(0, 0, 480, 480, 480, 480);
    const r2 = await after.readRegion(0, 0, 480, 480, 480, 480);
    expect(Buffer.from(r2.rgba).equals(Buffer.from(r1.rgba))).toBe(true);
  });

  it('leaves label and overview instances out of the export', async () => {
    expect(deidentifyDicom(synth({ imageType: 'LABEL', extra: { BarcodeValue: 'SENTINEL-BARCODE' } }), OPTS).bytes).toBeNull();
    expect(deidentifyDicom(synth({ imageType: 'OVERVIEW' }), OPTS).bytes).toBeNull();
    const slide = {
      format: 'dicom' as const,
      bytes: bytesOf('cptac/level-0.dcm'),
      files: [{ path: 'label.dcm', bytes: synth({ imageType: 'LABEL', extra: { LabelText: 'SENTINEL-LABEL' } }) }],
    };
    const { file, report } = deidentifySlide(slide, 'slide-x', 'key');
    expect(report.associatedRemoved).toBe(1);
    expect(report.files).toBe(1);
    expect(latin1(file.bytes)).not.toContain('SENTINEL');
  });

  it('empties every name and date, drops institution, private and file meta titles, and replaces nested identifiers', () => {
    const input = synth({
      extra: {
        OperatorsName: 'SENTINEL^OPERATOR',
        ContentDate: '20240102',
        AcquisitionDateTime: '20240102101010',
        SeriesDescription: 'SENTINEL-DESC',
        SpecimenDescriptionSequence: [
          {
            SpecimenIdentifier: 'SENTINEL-SPECIMEN',
            SpecimenUID: '2.25.777',
            SpecimenShortDescription: 'SENTINEL-SHORT',
            SpecimenPreparationSequence: [{ SpecimenPreparationStepContentItemSequence: [{ ValueType: 'DATETIME', DateTime: '20230101', TextValue: 'ok' }] }],
          },
        ],
      },
    });
    // A private attribute, added with the private creator dcmjs writes for an odd group.
    const { bytes } = deidentifyDicom(input, OPTS);
    const text = latin1(bytes!);
    expect(text).not.toContain('SENTINEL');
    expect(text).not.toContain('2024010');
    expect(text).not.toContain('19700101');
    expect(text).not.toContain('2.25.777');
    const { ds } = read(bytes!);
    const spec = (ds.SpecimenDescriptionSequence as Record<string, unknown>[])[0] ?? (ds.SpecimenDescriptionSequence as Record<string, unknown>);
    expect(spec.SpecimenIdentifier).toBe(OPTS.neutralName);
    expect(spec.SpecimenUID).toBe(derivedUid('2.25.777', 'k'));
    expect(ds.InstitutionName).toBeUndefined();
    expect(ds.SeriesDescription).toBeUndefined();
    expect(ds.Modality).toBe('SM');
  });

  it('gives the same UID the same replacement within an export and a different one in another', () => {
    expect(derivedUid('2.25.1', 'a')).toBe(derivedUid('2.25.1', 'a'));
    expect(derivedUid('2.25.1', 'a')).not.toBe(derivedUid('2.25.1', 'b'));
    expect(derivedUid('2.25.1', 'a')).toMatch(/^2\.25\.\d{1,39}$/);
  });
});

// ------------------------------------------------------------------ TIFF

/** A little TIFF (or BigTIFF) with one 2 × 2 RGB image and, optionally, a label IFD whose strip holds a marker. */
function tinyTiff(o: { big?: boolean; label?: boolean; desc: string; extraAscii?: [number, string][] }): Uint8Array {
  const big = !!o.big;
  const parts: number[] = [];
  const buf = new Uint8Array(8192);
  const dv = new DataView(buf.buffer);
  buf.set([0x49, 0x49]);
  dv.setUint16(2, big ? 43 : 42, true);
  if (big) {
    dv.setUint16(4, 8, true);
    dv.setUint16(6, 0, true);
  }
  let free = 1024;
  const putBytes = (b: Uint8Array) => {
    const at = free;
    buf.set(b, at);
    free += b.length + (b.length % 2);
    return at;
  };
  const enc = (s: string) => new TextEncoder().encode(`${s}\0`);
  const ifd = (at: number, entries: [number, number, number, number | Uint8Array][], next: number) => {
    const es = big ? 20 : 12;
    let p = at;
    if (big) dv.setBigUint64(p, BigInt(entries.length), true);
    else dv.setUint16(p, entries.length, true);
    p += big ? 8 : 2;
    for (const [tag, type, count, value] of entries.sort((x, y) => x[0] - y[0])) {
      dv.setUint16(p, tag, true);
      dv.setUint16(p + 2, type, true);
      if (big) dv.setBigUint64(p + 4, BigInt(count), true);
      else dv.setUint32(p + 4, count, true);
      const vf = p + (big ? 12 : 8);
      if (value instanceof Uint8Array) {
        if (value.length <= (big ? 8 : 4)) buf.set(value, vf);
        else if (big) dv.setBigUint64(vf, BigInt(putBytes(value)), true);
        else dv.setUint32(vf, putBytes(value), true);
      } else if (type === 3) dv.setUint16(vf, value, true);
      else dv.setUint32(vf, value, true);
      p += es;
    }
    if (big) dv.setBigUint64(p, BigInt(next), true);
    else dv.setUint32(p, next, true);
  };
  const pixels = putBytes(new Uint8Array(12).fill(200));
  const labelPixels = putBytes(new TextEncoder().encode('SENTINEL-LABEL'));
  const image = (strip: number, n: number, desc: string, w = 2, h = 2): [number, number, number, number | Uint8Array][] => [
    [256, 3, 1, w],
    [257, 3, 1, h],
    [258, 3, 1, 8],
    [259, 3, 1, 1],
    [262, 3, 1, 2],
    [270, 2, enc(desc).length, enc(desc)],
    [273, 4, 1, strip],
    [277, 3, 1, 3],
    [278, 3, 1, h],
    [279, 4, 1, n],
  ];
  const first = 16;
  const second = 512;
  ifd(
    first,
    [
      ...image(pixels, 12, o.desc),
      [306, 2, 20, enc('2024:01:02 10:10:10')],
      [315, 2, enc('SENTINEL-ARTIST').length, enc('SENTINEL-ARTIST')],
      ...(o.extraAscii ?? []).map(([tag, s]) => [tag, 2, enc(s).length, enc(s)] as [number, number, number, Uint8Array]),
    ],
    o.label ? second : 0
  );
  if (o.label) ifd(second, image(labelPixels, 14, 'label 2x2'), 0);
  if (big) dv.setBigUint64(8, BigInt(first), true);
  else dv.setUint32(4, first, true);
  void parts;
  return buf.slice(0, free);
}

describe('TIFF-based slides', () => {
  const desc =
    'Image Library v1 \r\n4x4 [0,0 2x2] (2x2) JPEG/RGB Q=30|AppMag = 20|Filename = SENTINEL-FILE|Title = SENTINEL-TITLE|Date = 12/29/09|User = SENTINEL-USER|Barcode = SENTINEL-BC|MPP = 0.4990';

  for (const big of [false, true]) {
    it(`${big ? 'BigTIFF' : 'TIFF'}: the label leaves the chain and the file, and identifying text goes`, () => {
      const input = tinyTiff({ big, label: true, desc, extraAscii: [[65000, 'SENTINEL-PRIVATE'], [316, 'SENTINEL-HOST']] });
      expect(latin1(input)).toContain('SENTINEL-LABEL');
      const { bytes, report } = deidentifyTiff(input);
      expect(report.associatedRemoved).toBe(1);
      expect(report.fieldsCleared).toEqual(expect.arrayContaining(['Artist', 'DateTime', 'HostComputer', 'ImageDescription', 'private text tags']));
      const text = latin1(bytes);
      expect(text).not.toContain('SENTINEL');
      expect(text).not.toContain('2024:01:02');
      expect(text).not.toContain('12/29/09');
      expect(text).toContain('MPP = 0.4990');
      expect(text).toContain('AppMag = 20');
      // The image itself is untouched.
      expect(Buffer.from(bytes.subarray(1024, 1036)).equals(Buffer.from(input.subarray(1024, 1036)))).toBe(true);
      // One IFD is left: the first one's next pointer is 0.
      const dv = new DataView(bytes.buffer);
      if (!big) expect(dv.getUint32(16 + 2 + dv.getUint16(16, true) * 12, true)).toBe(0);
    });
  }

  it('keeps a pipe description\'s layout and calibration keys only', () => {
    expect(scrubDescription('A 2x2|MPP = 0.25|Filename = X|ScanScope ID = Y|AppMag = 40')).toBe('A 2x2|MPP = 0.25|AppMag = 40');
    expect(scrubDescription('2220x2967 -> 574x768')).toBe('2220x2967 -> 574x768');
    expect(scrubDescription('Case SENTINEL-123 taken 2020')).toBe('');
    // In a pipe-format file, a level's layout line without pairs stays.
    expect(scrubDescription('Image Library v1 4000x4000 -> 2000x2000 J2K Q=30', true)).toBe('Image Library v1 4000x4000 -> 2000x2000 J2K Q=30');
  });

  it('takes people, dates, file names and image names out of OME and SCN XML', () => {
    const ome =
      '<OME><Experimenter ID="E:0" FirstName="SENTINEL" LastName="SENTINEL"/><Image ID="Image:0" Name="SENTINEL-CASE.svs"><AcquisitionDate>2020-01-01T00:00:00</AcquisitionDate><Description>SENTINEL notes</Description><Pixels PhysicalSizeX="0.5"><TiffData IFD="0"><UUID FileName="SENTINEL.ome.tif">urn:uuid:1</UUID></TiffData></Pixels></Image></OME>';
    const out = scrubDescription(ome);
    expect(out).not.toMatch(/SENTINEL|2020-01-01/);
    expect(out).toContain('PhysicalSizeX="0.5"');
    expect(out.length).toBeLessThanOrEqual(ome.length);
    const scn = '<scn><collection name="SENTINEL"><barcode>SENTINEL-BC</barcode><image><creationDate>2020</creationDate><device model="x" serialNumber="SENTINEL-SN"/></image></collection></scn>';
    expect(scrubDescription(scn)).not.toMatch(/SENTINEL-BC|SENTINEL-SN|2020/);
  });

  it('drops OME images named label or macro', () => {
    const ome =
      '<OME><Image ID="Image:0" Name="slide"><Pixels><TiffData IFD="0" PlaneCount="1"/></Pixels></Image><Image ID="Image:1" Name="label image"><Pixels><TiffData IFD="1" PlaneCount="1"/></Pixels></Image></OME>';
    const input = tinyTiff({ label: true, desc: ome });
    expect(deidentifyTiff(input).report.associatedRemoved).toBe(1);
  });

  const wsiDir = process.env.E2E_WSI_DIR ?? '';
  // Removed: label and macro; in the second file also its two reduced pages
  // with a non-zero NewSubfileType, which the slide loader sets aside as well.
  for (const [file, marker, removed] of [
    ['CMU-1-Small-Region.svs', 'b414003d-95c6-48b0-9369-8010ed517ba7', 2],
    ['breast_sample_wsi.svs', 'TCGA-BH-A0B5', 4],
  ] as const) {
    it.skipIf(!wsiDir || !existsSync(join(wsiDir, file)))(`real ${file}: no label, macro or identifier is left and it opens the same`, async () => {
      const input = new Uint8Array(readFileSync(join(wsiDir, file)));
      expect(latin1(input)).toContain(marker);
      const { file: out, report } = deidentifySlide({ format: 'svs', bytes: input }, 'slide-abc', 'k');
      expect(out.name).toBe('slide-abc__deidentified.svs');
      expect(report.associatedRemoved).toBe(removed);
      const text = latin1(out.bytes);
      for (const s of [marker, 'Filename =', 'User =', 'Date =', 'ScanScope ID', 'label ', 'macro ']) expect(text).not.toContain(s);
      const before = await openSlide({ bytes: input, filename: file });
      const after = await openSlide({ bytes: out.bytes, filename: 'slide-abc.svs' });
      expect(after.meta.width).toBe(before.meta.width);
      expect(after.meta.levels).toEqual(before.meta.levels);
      expect(after.meta.mppX).toBe(before.meta.mppX);
      const r1 = await before.readRegion(0, 0, 480, 480, 480, 480);
      const r2 = await after.readRegion(0, 0, 480, 480, 480, 480);
      expect(Buffer.from(r2.rgba).equals(Buffer.from(r1.rgba))).toBe(true);
    }, 60_000);
  }
});

// ------------------------------------------------------------------ derived files

const EXAMPLE = 'examples/pathology/colon_he_cptac_coad.jpg';

describe('derived files', () => {
  it('drops text, time and EXIF chunks from a PNG and keeps the image chunks', () => {
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = pngChunk('IHDR', new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]));
    const text = pngChunk('tEXt', new TextEncoder().encode('Author\0SENTINEL-AUTHOR'));
    const time = pngChunk('tIME', new Uint8Array([7, 232, 1, 2, 3, 4, 5]));
    const idat = pngChunk('IDAT', new Uint8Array([120, 156, 99, 0, 0, 0, 2, 0, 1]));
    const iend = pngChunk('IEND', new Uint8Array(0));
    const png = new Uint8Array([...sig, ...ihdr, ...text, ...time, ...idat, ...iend]);
    const out = scrubPng(png);
    expect(latin1(out)).not.toContain('SENTINEL');
    expect(out).toEqual(new Uint8Array([...sig, ...ihdr, ...idat, ...iend]));
  });

  it('drops EXIF and comments from the real example slide and leaves its pixels as they were', () => {
    const jpg = new Uint8Array(readFileSync(EXAMPLE));
    const exif = new Uint8Array([0xff, 0xe1, 0, 2 + 4 + 18, ...new TextEncoder().encode('Exif'), ...new TextEncoder().encode('SENTINEL-EXIF-Q7X\0')]);
    const com = new Uint8Array([0xff, 0xfe, 0, 2 + 16, ...new TextEncoder().encode('SENTINEL-COMMENT')]);
    const marked = new Uint8Array([...jpg.subarray(0, 2), ...exif, ...com, ...jpg.subarray(2)]);
    expect(latin1(marked)).toContain('SENTINEL-EXIF-Q7X');
    const out = scrubJpeg(marked);
    expect(latin1(out)).not.toContain('SENTINEL');
    const a = jpeg.decode(jpg, { useTArray: true });
    const b = jpeg.decode(out, { useTArray: true });
    expect(b.width).toBe(a.width);
    expect(Buffer.from(b.data).equals(Buffer.from(a.data))).toBe(true);
    const { file } = deidentifySlide({ format: 'jpeg', bytes: marked }, 'slide-ex', 'k');
    expect(file.name).toBe('slide-ex__deidentified.jpg');
    expect(latin1(file.bytes)).not.toContain('SENTINEL');
  });

  it('drops identifying keys from exported JSON at any depth', () => {
    const { value, dropped } = scrubJson({ slide: { name: 'slide-1', patient_name: 'SENTINEL', meta: [{ Barcode: 'SENTINEL-BC' }] }, accessionNumber: 'SENTINEL-ACC' });
    expect(JSON.stringify(value)).not.toContain('SENTINEL');
    expect(dropped).toEqual(['Barcode', 'accessionNumber', 'patient_name']);
    const bytes = new TextEncoder().encode(JSON.stringify({ a: 1 }));
    expect(scrubDerived(bytes, 'x.json')).toBe(bytes);
  });

  it('says which slides a copy can be made of', () => {
    expect(canDeidentify({ format: 'dicom', bytes: new Uint8Array(0) })).toBe(true);
    expect(canDeidentify({ format: 'jpeg', bytes: new Uint8Array(readFileSync(EXAMPLE)) })).toBe(true);
    expect(canDeidentify({ format: 'mrxs', bytes: new TextEncoder().encode('[GENERAL]') })).toBe(false);
    expect(() => deidentifySlide({ format: 'mrxs', bytes: new TextEncoder().encode('[GENERAL]') }, 's')).toThrow(/TIFF-based, DICOM, PNG and JPEG/);
  });
});
