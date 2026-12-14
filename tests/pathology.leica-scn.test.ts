import { describe, expect, it } from 'vitest';
import { buildPyramidalOmeTiff, hePattern } from '../e2e/fixtures/ome-tiff';
import { openSlide } from '../src/lib/pathology/tilesources/index';
import { isLeicaScn, parseLeicaScn } from '../src/lib/pathology/tilesources/leica-scn';

const NS = 'http://www.leica-microsystems.com/scn/2010/10/01';

interface ImageSpec {
  view: [number, number, number, number]; // sizeX, sizeY, offsetX, offsetY (nm)
  dims: Array<{ ifd: number; w: number; h: number; z?: number; c?: number }>;
  source?: string;
}

function scnXml(images: ImageSpec[], ns = NS): string {
  const image = (im: ImageSpec, i: number) =>
    `<image name="image${i}" uuid="u${i}"><creationDate>2012-01-01T00:00:00Z</creationDate>` +
    `<device model="Leica SCN400;Leica SCN" version="1.4"/>` +
    `<pixels sizeX="${im.dims[0]!.w}" sizeY="${im.dims[0]!.h}">` +
    im.dims
      .map(
        (d, r) =>
          `<dimension sizeX="${d.w}" sizeY="${d.h}" r="${r}" ifd="${d.ifd}"` +
          `${d.z !== undefined ? ` z="${d.z}"` : ''}${d.c !== undefined ? ` c="${d.c}"` : ''}/>`
      )
      .join('') +
    `</pixels><view sizeX="${im.view[0]}" sizeY="${im.view[1]}" offsetX="${im.view[2]}" offsetY="${im.view[3]}" spacingZ="0"/>` +
    `<scanSettings><objectiveSettings><objective>20</objective></objectiveSettings>` +
    `<illuminationSettings><numericalAperture>0.4</numericalAperture>` +
    `<illuminationSource>${im.source ?? 'brightfield'}</illuminationSource></illuminationSettings></scanSettings></image>`;
  return (
    `<?xml version="1.0" encoding="UTF-8"?><scn xmlns="${ns}">` +
    `<collection name="slide" uuid="c" sizeX="76000000" sizeY="25000000"><barcode>MTIz</barcode>` +
    images.map(image).join('') +
    `</collection></scn>`
  );
}

const MACRO: ImageSpec = {
  view: [76000000, 25000000, 0, 0],
  dims: [{ ifd: 3, w: 3000, h: 1000 }],
};
const MAIN: ImageSpec = {
  view: [256000, 192000, 1000000, 2000000],
  dims: [
    { ifd: 0, w: 512, h: 384 },
    { ifd: 1, w: 256, h: 192 },
    { ifd: 2, w: 128, h: 96 },
  ],
};

/** Main image pyramid in IFDs 0 to 2, a larger macro image in IFD 3. */
function scnFile(xml: string): Uint8Array {
  return buildPyramidalOmeTiff({
    width: 512,
    height: 384,
    levels: 3,
    tileSize: 128,
    layout: 'ifd-chain',
    description: xml,
    associated: [{ width: 3000, height: 1000 }],
  });
}

describe('Leica SCN', () => {
  it('shows the main image pyramid the XML names, not the larger macro image', async () => {
    const loader = await openSlide({ bytes: scnFile(scnXml([MACRO, MAIN])), filename: 'Leica-1.scn' });
    expect(loader.meta.vendor).toBe('Leica');
    expect(loader.meta.levelDims).toEqual([
      [512, 384],
      [256, 192],
      [128, 96],
    ]);
    // 256 000 nm across 512 px.
    expect(loader.meta.mppX).toBeCloseTo(0.5);
    expect(loader.meta.mppY).toBeCloseTo(0.5);
    const tile = await loader.readRegion(64, 64, 128, 128, 64, 64);
    const o = (3 * 64 + 9) * 4;
    expect(Array.from(tile.rgba.subarray(o, o + 4))).toEqual([...hePattern(64 + 18, 64 + 6), 255]);
  });

  it('uses z-plane 0 and channel 0 only, and reads the 2010/03/10 namespace', () => {
    const main: ImageSpec = {
      ...MAIN,
      dims: [...MAIN.dims, { ifd: 4, w: 512, h: 384, z: 1 }, { ifd: 5, w: 512, h: 384, c: 1 }],
    };
    const xml = scnXml([MACRO, main], 'http://www.leica-microsystems.com/scn/2010/03/10');
    expect(isLeicaScn(xml)).toBe(true);
    const layout = parseLeicaScn(xml, 'old.scn');
    expect(layout.levels.map((l) => l.ifd)).toEqual([0, 1, 2]);
    expect(layout.mainImages).toBe(1);
    expect(layout.device).toBe('Leica SCN400;Leica SCN');
  });

  it('refuses fluorescence-only files and names the format', async () => {
    const xml = scnXml([MACRO, { ...MAIN, source: 'fluorescence' }]);
    await expect(openSlide({ bytes: scnFile(xml), filename: 'fluo.scn' })).rejects.toThrow(
      /Leica SCN file fluo\.scn could not be opened: it has no brightfield image/
    );
  });

  it('refuses XML that names a directory the file does not have', async () => {
    const xml = scnXml([MACRO, { ...MAIN, dims: [{ ifd: 9, w: 512, h: 384 }] }]);
    await expect(openSlide({ bytes: scnFile(xml), filename: 'bad.scn' })).rejects.toThrow(
      /Leica SCN file bad\.scn .*TIFF directory 9/
    );
  });

  it('refuses a file with only a macro image', () => {
    expect(() => parseLeicaScn(scnXml([MACRO]), 'macro.scn')).toThrow(/only a macro image/);
  });
});
