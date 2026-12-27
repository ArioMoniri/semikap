// geotiff decoders for the TIFF compressions TAMIAS adds or changes: JPEG
// with the Annex K Huffman tables as defaults, and JPEG 2000 (Aperio 33003 /
// 33005, 33004, OME 34712) through OpenJPEG. geotiff keeps one registry per
// JavaScript realm, so the page, the tile decode workers (#285) and the
// pathology inference worker each install them once.

import { addDecoder, BaseDecoder, getDecoder } from 'geotiff';
import type { GeoTIFFImage } from 'geotiff';
import { decodeJp2kOffThread } from './jp2k-pool';
import { withStandardHuffmanTables } from './jpeg-tables';

type FileDirectory = ReturnType<GeoTIFFImage['getFileDirectory']>;

/** Aperio 33003 (YCbCr) and 33005 (RGB), 33004, and OME 34712: JPEG 2000. */
export const JPEG2000_COMPRESSION = [33003, 33004, 33005, 34712];

/** Register every decoder below; safe to call more than once. */
export async function installTiffDecoders(): Promise<void> {
  await installJpegDecoder();
  installJp2kDecoder();
}

interface Jp2kDecoderParameters {
  tileWidth: number;
  tileHeight: number;
  compression: number;
  samplesPerPixel: number;
}

/** Rows in one tile or strip. RowsPerStrip may exceed ImageLength (it is
 *  often 2^32 - 1, meaning one strip); a strip then holds ImageLength rows,
 *  as in geotiff's own getTileHeight. */
async function blockRows(fd: FileDirectory, tiled: boolean): Promise<number> {
  if (tiled) return Number(await fd.loadValue('TileLength'));
  const length = Number(await fd.loadValue('ImageLength'));
  const perStrip = Number(await fd.loadValue('RowsPerStrip')) || length;
  return Math.min(perStrip, length);
}

let jp2kDecoderInstalled = false;

/** Register JPEG 2000 (OpenJPEG) for the TIFF compressions that carry it.
 *  Each tile is one codestream; Aperio 33003 tiles hold YCbCr. Tiles are
 *  padded or cropped to the TIFF tile size, as libtiff does. */
function installJp2kDecoder(): void {
  if (jp2kDecoderInstalled) return;
  jp2kDecoderInstalled = true;
  class Jp2kTiffDecoder extends BaseDecoder {
    async decodeBlock(buffer: ArrayBufferLike): Promise<ArrayBufferLike> {
      const p = this.parameters as unknown as Jp2kDecoderParameters;
      const img = await decodeJp2kOffThread(new Uint8Array(buffer), { ycbcr: p.compression === 33003 });
      if (img.components !== p.samplesPerPixel) {
        throw new Error(
          `JPEG 2000 tile has ${img.components} components, the TIFF says ${p.samplesPerPixel}.`
        );
      }
      if (img.width === p.tileWidth && img.height === p.tileHeight) return img.data.buffer;
      const Ctor = img.data instanceof Uint16Array ? Uint16Array : Uint8Array;
      const out = new Ctor(p.tileWidth * p.tileHeight * img.components);
      const rowLen = Math.min(img.width, p.tileWidth) * img.components;
      for (let y = 0; y < Math.min(img.height, p.tileHeight); y++) {
        const from = y * img.width * img.components;
        out.set(img.data.subarray(from, from + rowLen), y * p.tileWidth * img.components);
      }
      return out.buffer;
    }
  }
  addDecoder(
    JPEG2000_COMPRESSION,
    async () => Jp2kTiffDecoder,
    async (fd) => {
      const tiled = !fd.hasTag('StripOffsets');
      return {
        tileWidth: Number(await fd.loadValue(tiled ? 'TileWidth' : 'ImageWidth')),
        tileHeight: await blockRows(fd, tiled),
        planarConfiguration: Number(await fd.loadValue('PlanarConfiguration')),
        bitsPerSample: (await fd.loadValue('BitsPerSample')) as number[],
        predictor: 1,
        compression: Number(await fd.loadValue('Compression')),
        samplesPerPixel: Number((await fd.loadValue('SamplesPerPixel')) ?? 1),
      };
    },
    false
  );
}

type DecoderClass = Awaited<ReturnType<Parameters<typeof addDecoder>[1]>>;
let jpegDecoderReady: Promise<void> | null = null;

/** Register geotiff's JPEG decoder again with the JPEG Annex K Huffman
 *  tables as defaults (see jpeg-tables.ts). geotiff keeps one registry, so
 *  this applies to every TIFF opened afterwards; it runs once. */
function installJpegDecoder(): Promise<void> {
  jpegDecoderReady ??= (async () => {
    const probe = await getDecoder(7, {
      tileWidth: 1,
      tileHeight: 1,
      predictor: 1,
      bitsPerSample: 8,
      planarConfiguration: 1,
    });
    const JpegDecoder = probe.constructor as DecoderClass;
    addDecoder(
      7,
      async () => JpegDecoder,
      async (fd) => {
        const tiled = !fd.hasTag('StripOffsets');
        const params = {
          tileWidth: Number(await fd.loadValue(tiled ? 'TileWidth' : 'ImageWidth')),
          tileHeight: await blockRows(fd, tiled),
          planarConfiguration: Number(await fd.loadValue('PlanarConfiguration')),
          bitsPerSample: (await fd.loadValue('BitsPerSample')) as number[],
          predictor: Number((await fd.loadValue('Predictor')) || 1),
          JPEGTables: withStandardHuffmanTables(
            (await fd.loadValue('JPEGTables')) as Uint8Array | undefined
          ),
        };
        return params;
      }
    );
  })();
  return jpegDecoderReady;
}

/** Decode one compressed tile exactly as geotiff's readRasters would in
 *  this thread (the tile decode worker runs this). */
export async function decodeTiffTile(
  compression: number,
  params: Record<string, unknown>,
  buffer: ArrayBuffer
): Promise<ArrayBuffer> {
  await installTiffDecoders();
  const decoder = await getDecoder(compression, params as unknown as Parameters<typeof getDecoder>[1]);
  const out = await decoder.decode(buffer);
  return out instanceof ArrayBuffer ? out : new Uint8Array(out).slice().buffer;
}
