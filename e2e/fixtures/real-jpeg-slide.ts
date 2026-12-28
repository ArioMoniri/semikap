/**
 * The real example H&E section (examples/pathology/colon_he_cptac_coad.jpg:
 * CPTAC-COAD, NCI Imaging Data Commons, CC BY 4.0) as a JPEG-tiled pyramidal
 * TIFF in the Aperio layout: 240 px tiles, a chain of top-level IFDs, three
 * levels at its own pixels. The tiles are encoded with jpeg-js, so this
 * exercises the same JPEG decoding a scanner's SVS does. jpeg-js writes JFIF
 * (YCbCr, no chroma subsampling), so the TIFF says YCbCr, as NDPI and some
 * Aperio files do. Nothing is drawn.
 */
import jpeg from 'jpeg-js';
import { buildPyramidalOmeTiff } from './ome-tiff';
import { realSlide } from './real-slide';

export async function realJpegTiledSlide(
  opts: { levels?: number; quality?: number; iccProfile?: Uint8Array } = {}
): Promise<Uint8Array> {
  const slide = await realSlide();
  return buildPyramidalOmeTiff({
    width: slide.width,
    height: slide.height,
    levels: opts.levels ?? 3,
    tileSize: 240,
    layout: 'ifd-chain',
    mpp: 4,
    pixel: slide.pixel,
    compressionTag: 7,
    photometricTag: 6,
    ...(opts.iccProfile ? { iccProfile: opts.iccProfile } : {}),
    tileCodec: (t, size) => {
      const rgba = new Uint8Array(size * size * 4);
      for (let i = 0, o = 0; i < t.length; i += 3, o += 4) {
        rgba[o] = t[i]!;
        rgba[o + 1] = t[i + 1]!;
        rgba[o + 2] = t[i + 2]!;
        rgba[o + 3] = 255;
      }
      return new Uint8Array(jpeg.encode({ data: rgba, width: size, height: size }, opts.quality ?? 90).data);
    },
  });
}
