/**
 * Ventana BIF. Unit: the serpentine tile numbering and joint placement on a
 * small stitching XML written here (hand-computed positions). Real slide
 * (opt-in): Ventana-1.bif, human liver, trichrome, VENTANA DP 200, CC0 1.0
 * (credit PathAI; OpenSlide test data, mirrored at
 * huggingface.co/datasets/erikgabr/wsi-testdata, SHA-256 2eb05cd8…bbb6,
 * 227 MB, not committed). Set TAMIAS_REAL_SLIDES to the folder holding
 * hf-erikgabr/ventana_bif/Ventana-1.bif and the reference files that
 * scripts/real-slides/bif_ref.py writes from it with tifffile.
 *
 * Its level 0 has 23 x 21 camera tiles of 1024 px; every fourth column
 * boundary overlaps by 24 px (OverlapX="24"). Checked: a crop inside a tile
 * is the tile's pixels as tifffile decodes them, and across an overlap the
 * stitched slide is as continuous as inside a tile, where the unstitched TIFF
 * jumps.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseBifLayout, serpentine } from '../src/lib/pathology/tilesources/ventana-bif';
import { openSlide } from '../src/lib/pathology/tilesources/index';

describe('BIF stitching XML', () => {
  it('numbers tiles in a serpentine from the bottom left', () => {
    // 3 across, 2 down: bottom row 1 2 3 (left to right), top row 6 5 4.
    expect([1, 2, 3, 4, 5, 6].map((n) => serpentine(n, 3, 2))).toEqual([
      { col: 0, row: 1 },
      { col: 1, row: 1 },
      { col: 2, row: 1 },
      { col: 2, row: 0 },
      { col: 1, row: 0 },
      { col: 0, row: 0 },
    ]);
  });

  it('places each tile by the joints to its left and above', () => {
    const xml = `<?xml version="1.0"?><EncodeInfo Ver="2"><SlideStitchInfo>
      <ImageInfo AOIScanned="1" AOIIndex="0" NumRows="2" NumCols="3" Width="100" Height="100" Pos-X="0" Pos-Y="0">
        <TileJointInfo FlagJoined="1" Confidence="100" Direction="LEFT" Tile1="1" Tile2="2" OverlapX="10" OverlapY="0"/>
        <TileJointInfo FlagJoined="1" Confidence="100" Direction="LEFT" Tile1="2" Tile2="3" OverlapX="0" OverlapY="0"/>
        <TileJointInfo FlagJoined="1" Confidence="100" Direction="LEFT" Tile1="5" Tile2="6" OverlapX="10" OverlapY="0"/>
        <TileJointInfo FlagJoined="1" Confidence="100" Direction="LEFT" Tile1="4" Tile2="5" OverlapX="0" OverlapY="0"/>
        <TileJointInfo FlagJoined="1" Confidence="100" Direction="UP" Tile1="1" Tile2="6" OverlapX="0" OverlapY="4"/>
      </ImageInfo></SlideStitchInfo><AoiOrigin><AOI0 OriginX="0" OriginY="0"/></AoiOrigin></EncodeInfo>`;
    const l = parseBifLayout(xml, 100, 100)!;
    // Top row (tiles 6 5 4), then the bottom row 4 px higher than 100 below.
    expect(l.areas[0]!.x).toEqual([0, 90, 190, 0, 90, 190]);
    expect(l.areas[0]!.y).toEqual([0, 0, 0, 96, 96, 96]);
    expect([l.width, l.height]).toEqual([290, 196]);
    expect(() => parseBifLayout(xml, 256, 256)).toThrow(/tiles are 256 × 256 px/);
    expect(parseBifLayout('<Metadata/>', 100, 100)).toBeNull();
  });
});

const ROOT = process.env.TAMIAS_REAL_SLIDES;
const FILE = ROOT ? join(ROOT, 'hf-erikgabr/ventana_bif/Ventana-1.bif') : '';
const real = !!ROOT && existsSync(FILE);

describe.skipIf(!real)('a real Ventana BIF (DP 200, CC0)', () => {
  const ref = () => JSON.parse(readFileSync(join(ROOT!, 'hf-erikgabr/bif_ref.json'), 'utf8')) as { naive_seam_jump: number; stitched_seam_jump: number; inner_jump: number };
  const open = () => openSlide({ bytes: new Uint8Array(readFileSync(FILE)), filename: 'Ventana-1.bif' });
  /** Mean absolute difference between two columns of an RGBA tile, over its rows. */
  const columnJump = (rgba: Uint8ClampedArray, w: number, h: number, x: number) => {
    let s = 0;
    for (let y = 0; y < h; y++) for (let c = 0; c < 3; c++) s += Math.abs(rgba[(y * w + x) * 4 + c]! - rgba[(y * w + x + 1) * 4 + c]!);
    return s / (h * 3);
  };

  it('opens stitched: 23 columns less 5 overlaps of 24 px, 8 levels, 0.25 µm/px', async () => {
    const l = await open();
    expect([l.meta.width, l.meta.height]).toEqual([23 * 1024 - 5 * 24, 21 * 1024]);
    expect(l.meta.levels).toBe(8);
    expect(l.meta.downsamples).toEqual([1, 2, 4, 8, 16, 32, 64, 128]);
    expect([l.meta.mppX, l.meta.mppY, l.meta.vendor]).toEqual([0.25, 0.25, 'Ventana']);
  }, 120_000);

  it('gives a camera tile its own pixels, where the joints place it', async () => {
    const l = await open();
    // Tile (6, 10) starts at 6 x 1024 - 24 (one overlap to its left), 10 x 1024.
    const want = new Uint8Array(readFileSync(join(ROOT!, 'hf-erikgabr/bif_tile_6_10_crop.rgb')));
    const diff = async (dx: number) => {
      const t = await l.readRegion(6 * 1024 - 24 + 100 + dx, 10 * 1024 + 100, 256, 256, 256, 256);
      let d = 0;
      for (let i = 0; i < 256 * 256; i++) for (let c = 0; c < 3; c++) d += Math.abs(t.rgba[i * 4 + c]! - want[i * 3 + c]!);
      return d / (256 * 256 * 3);
    };
    const here = await diff(0);
    // Two JPEG decoders (geotiff's and libjpeg, chroma upsampled differently): under 2.5 levels on average;
    // two pixels off, or where the unstitched TIFF has it (24 px right), it is far worse.
    expect(here).toBeLessThan(2.5);
    expect(await diff(2)).toBeGreaterThan(3 * here);
    expect(await diff(24)).toBeGreaterThan(5 * here);
  }, 120_000);

  it('is continuous across an overlap, where the unstitched TIFF jumps', async () => {
    const r = ref();
    expect(r.naive_seam_jump).toBeGreaterThan(4 * r.inner_jump);
    const l = await open();
    // Tile column 4 starts at 4 x 1024 - 24 = 4072; read 16 px either side, row 10.
    const t = await l.readRegion(4072 - 16, 10 * 1024, 32, 1024, 32, 1024);
    const seam = columnJump(t.rgba, 32, 1024, 15);
    const inside = columnJump(t.rgba, 32, 1024, 20);
    expect(seam).toBeLessThan(2 * r.inner_jump);
    expect(seam).toBeLessThan(r.naive_seam_jump / 3);
    expect(inside).toBeLessThan(2 * r.inner_jump);
    // The same at half resolution: level 1 is placed by the same joints.
    const h = await l.readRegion(4072 - 32, 10 * 1024, 64, 1024, 32, 512);
    expect(columnJump(h.rgba, 32, 512, 15)).toBeLessThan(2 * r.inner_jump);
  }, 120_000);
});
