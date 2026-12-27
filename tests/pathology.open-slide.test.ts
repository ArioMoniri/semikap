import { describe, expect, it } from 'vitest';
import { buildPyramidalOmeTiff } from '../e2e/fixtures/ome-tiff';
import { openSlide, sniffSlideContainer } from '../src/lib/pathology/tilesources/index';

describe('openSlide', () => {
  it('sniffs the container from magic bytes', () => {
    expect(sniffSlideContainer(new Uint8Array([0x49, 0x49, 0x2a, 0x00]))).toBe('tiff');
    expect(sniffSlideContainer(new Uint8Array([0x4d, 0x4d, 0x00, 0x2a]))).toBe('tiff');
    expect(sniffSlideContainer(new Uint8Array([0x49, 0x49, 0x2b, 0x00]))).toBe('tiff');
    expect(sniffSlideContainer(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe('png');
    expect(sniffSlideContainer(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
    expect(sniffSlideContainer(new TextEncoder().encode('hello'))).toBe('unknown');
  });

  // #283: IDC's DICOM whole-slide images are dual-personality files, whose
  // 128-byte preamble holds a TIFF header, so the DICM magic at offset 128
  // must win. The header here is laid out as in the real IDC CPTAC-COAD
  // instance (BigTIFF "II+\0" preamble, "DICM", then the file meta group
  // with the VL Whole Slide Microscopy SOP class); no pixel data is needed.
  function dicomHeader(sopClass: string, preamble: number[] = [0x49, 0x49, 0x2b, 0x00, 0x08, 0x00, 0x00, 0x00]) {
    const uid = sopClass.length % 2 ? `${sopClass}\0` : sopClass;
    const b = new Uint8Array(128 + 4 + 8 + uid.length);
    b.set(preamble, 0);
    b.set(new TextEncoder().encode('DICM'), 128);
    // (0002,0002) MediaStorageSOPClassUID, UI
    b.set([0x02, 0x00, 0x02, 0x00, 0x55, 0x49, uid.length, 0x00], 132);
    b.set(new TextEncoder().encode(uid), 140);
    return b;
  }
  const WSI = '1.2.840.10008.5.1.4.1.1.77.1.6';

  it('sniffs DICOM before TIFF, also when the preamble holds a TIFF header', () => {
    expect(sniffSlideContainer(dicomHeader(WSI))).toBe('dicom');
    expect(sniffSlideContainer(dicomHeader(WSI, []))).toBe('dicom');
  });

  it('says a DICOM whole-slide image is not supported yet, without a codec error', async () => {
    const err = await openSlide({ bytes: dicomHeader(WSI), filename: 'slide.dcm' }).catch((e) => e);
    expect(err.message).toMatch(/^slide\.dcm is a DICOM whole-slide image\. TAMIAS does not open DICOM whole-slide images yet/);
    expect(err.message).not.toMatch(/JPEG 2000|compression|decoded/);
    expect(err.message).toMatch(/OME-TIFF/);
  });

  it('sends other DICOM files to Radiology', async () => {
    const ct = '1.2.840.10008.5.1.4.1.1.2';
    const err = await openSlide({ bytes: dicomHeader(ct), filename: 'ct.dcm' }).catch((e) => e);
    expect(err.message).toMatch(/^ct\.dcm is a DICOM file, not a slide\. Open it in Radiology/);
  });

  it('opens a TIFF even when the extension is not .tif', async () => {
    const bytes = buildPyramidalOmeTiff({ width: 256, height: 256, levels: 2, tileSize: 128 });
    const loader = await openSlide({ bytes, filename: 'export.svs' });
    expect(loader.meta.levels).toBe(2);
  });

  it('rejects unknown content with a message naming the supported formats', async () => {
    await expect(
      openSlide({ bytes: new TextEncoder().encode('not a slide'), filename: 'notes.png' })
    ).rejects.toThrow(/not a supported slide.*OME-TIFF/s);
  });

  it('explains undecodable JPEG 2000 SVS tiles with a re-save command', async () => {
    const bytes = buildPyramidalOmeTiff({
      width: 256,
      height: 256,
      levels: 1,
      compressionTag: 33003,
      layout: 'ifd-chain',
    });
    const err = await openSlide({ bytes, filename: 'CMU-1-JP2K-33005.svs' }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/JPEG 2000/);
    expect(err.message).toMatch(/vips|QuPath/);
  });

  it('does not tell the user to convert an OME-TIFF into an OME-TIFF', async () => {
    const bytes = new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0xff, 0xff, 0xff, 0x7f]);
    const err = await openSlide({ bytes, filename: 'broken.ome.tif' }).catch((e) => e);
    expect(err.message).toMatch(/broken\.ome\.tif/);
    expect(err.message).not.toMatch(/raw2ometiff out\.zarr out\.ome\.tif/);
  });
});
