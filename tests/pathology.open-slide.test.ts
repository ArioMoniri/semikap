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
