// OpenSeadragon pyramid geometry, independent of how the slide stores its
// own pyramid. OSD level L shows the slide at scale 2^(L - maxLevel); we
// translate each requested tile into a level-0 rectangle and let the tile
// loader pick whichever stored level serves that downsample best. This
// works for 2x OME-TIFF pyramids, 4x Aperio pyramids and single-level PNGs
// alike.

export interface TileRegion {
  /** Level-0 rectangle covered by the tile. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Tile bitmap size OSD expects. */
  targetWidth: number;
  targetHeight: number;
}

/** Highest OSD level (full resolution) for a slide of this size. */
export function osdMaxLevel(width: number, height: number): number {
  return Math.ceil(Math.log2(Math.max(1, width, height)));
}

/** Level-0 region for OSD tile (level, col, row), or null when the tile
 *  lies outside the image at that level. */
export function osdTileRegion(
  level: number,
  col: number,
  row: number,
  tileSize: number,
  width: number,
  height: number
): TileRegion | null {
  const scale = 2 ** (level - osdMaxLevel(width, height));
  const levelW = Math.ceil(width * scale);
  const levelH = Math.ceil(height * scale);
  const tx = col * tileSize;
  const ty = row * tileSize;
  if (tx >= levelW || ty >= levelH || tx < 0 || ty < 0) return null;
  const targetWidth = Math.min(tileSize, levelW - tx);
  const targetHeight = Math.min(tileSize, levelH - ty);
  const x = tx / scale;
  const y = ty / scale;
  return {
    x,
    y,
    width: Math.min(targetWidth / scale, width - x),
    height: Math.min(targetHeight / scale, height - y),
    targetWidth,
    targetHeight,
  };
}
