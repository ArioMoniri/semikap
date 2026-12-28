// The macOS installer window (DMG): background art, window size and icon positions
// (src-tauri/tauri.conf.json bundle.macOS.dmg, art in src-tauri/dmg/, rebuilt with
// src-tauri/dmg/gen.mjs, run by scripts/build-dmg-background.mjs). Finder itself cannot run
// here; this checks what can be checked from the files: sizes, retina pages, positions on the
// line, label contrast.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const tauri = join(root, 'src-tauri');
const conf = JSON.parse(readFileSync(join(tauri, 'tauri.conf.json'), 'utf8'));
const dmg = conf.bundle?.macOS?.dmg;
const art = (name: string) => readFileSync(join(tauri, 'dmg', name));

/** Finder's icon size for the window (bundle_dmg.sh default, Tauri does not change it). */
const ICON = 128;
/**
 * Finder's label under the icon, from the icon centre: it starts at about +68, and one line at
 * 12 to 16 pt is 15 to 20 px tall. The art's label band covers rows +67 up to +89.
 */
const LABEL_TOP = ICON / 2 + 3;
const LABEL_BOTTOM = ICON / 2 + 25;
/**
 * Finder counts its title bar in the window size (a real capture from the desktop build
 * check: a 660 x 400 window whose title bar is about 32 pt), so only the top part of the
 * background shows.
 */
const TITLE_BAR = 32;

function pngSize(buf: Buffer) {
  expect(buf.subarray(1, 4).toString('latin1')).toBe('PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** Decodes an 8-bit, non-interlaced RGB or RGBA PNG to RGB rows. */
function decodePng(buf: Buffer) {
  const { width, height } = pngSize(buf);
  const depth = buf[24];
  const colour = buf[25];
  expect(depth).toBe(8);
  expect(buf[28]).toBe(0);
  const bpp = colour === 6 ? 4 : colour === 2 ? 3 : 0;
  expect(bpp).toBeGreaterThan(0);
  const idat: Buffer[] = [];
  for (let at = 8; at < buf.length; ) {
    const len = buf.readUInt32BE(at);
    const type = buf.subarray(at + 4, at + 8).toString('latin1');
    if (type === 'IDAT') idat.push(buf.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= bpp ? out[y * stride + i - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + i] : 0;
      const c = i >= bpp && y > 0 ? out[(y - 1) * stride + i - bpp] : 0;
      let v = x;
      if (f === 1) v = x + a;
      else if (f === 2) v = x + b;
      else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      out[y * stride + i] = v & 255;
    }
  }
  return {
    width,
    height,
    rgb: (px: number, py: number) => [0, 1, 2].map((k) => out[py * stride + px * bpp + k]),
  };
}

/** Width, height and dpi of every page of a TIFF (either byte order). */
function tiffPages(buf: Buffer) {
  const le = buf.toString('latin1', 0, 2) === 'II';
  const u16 = (o: number) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o: number) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  expect(u16(2)).toBe(42);
  const pages: { width: number; height: number; dpi: number }[] = [];
  for (let ifd = u32(4); ifd; ) {
    const n = u16(ifd);
    const tag: Record<number, number> = {};
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      const id = u16(e);
      const type = u16(e + 2);
      if (type === 3) tag[id] = u16(e + 8);
      else if (type === 4) tag[id] = u32(e + 8);
      else if (type === 5) {
        const off = u32(e + 8);
        tag[id] = u32(off) / u32(off + 4);
      }
    }
    pages.push({ width: tag[256], height: tag[257], dpi: Math.round(tag[282]) });
    ifd = u32(ifd + 2 + n * 12);
  }
  return pages;
}

/**
 * The steps of a workflow's jobs, read line by line (no YAML library is a dependency): each
 * step's own scalar keys and its env map, comments dropped.
 */
function workflowSteps(file: string) {
  const lines = readFileSync(join(root, '.github', 'workflows', file), 'utf8').split('\n');
  const steps: { keys: Record<string, string>; env: Record<string, string> }[] = [];
  let step: (typeof steps)[number] | null = null;
  let indent = -1;
  let inEnv = false;
  for (const raw of lines) {
    const line = raw.replace(/\s+#.*$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const pad = line.length - line.trimStart().length;
    const dash = /^(\s*)- (\w[\w-]*):\s*(.*)$/.exec(line);
    if (
      dash &&
      (indent < 0 || dash[1].length === indent) &&
      /^(name|uses|run|if|id)$/.test(dash[2])
    ) {
      indent = dash[1].length;
      step = { keys: { [dash[2]]: dash[3] }, env: {} };
      steps.push(step);
      inEnv = false;
      continue;
    }
    if (!step) continue;
    if (pad <= indent) {
      step = null;
      continue;
    }
    const kv = /^\s*([\w-]+):\s*(.*)$/.exec(line);
    if (pad === indent + 2 && kv) {
      inEnv = kv[1] === 'env';
      if (!inEnv) step.keys[kv[1]] = kv[2];
    } else if (inEnv && pad === indent + 4 && kv) {
      step.env[kv[1]] = kv[2];
    } else if (pad === indent + 4 && step.keys.run === '|') {
      step.keys.run = line.trim();
    }
  }
  return steps;
}

function luminance([r, g, b]: number[]) {
  const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
const contrast = (l1: number, l2: number) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);

describe('macOS installer window', () => {
  it('is configured with a background, a window size and both icon positions', () => {
    expect(dmg).toBeDefined();
    expect(dmg.background).toBe('dmg/background.tiff');
    expect(dmg.windowSize).toEqual({ width: 720, height: 420 });
    expect(dmg.appPosition).toEqual({ x: 200, y: 196 });
    expect(dmg.applicationFolderPosition).toEqual({ x: 520, y: 196 });
    expect(Object.keys(dmg).sort()).toEqual([
      'appPosition',
      'applicationFolderPosition',
      'background',
      'windowSize',
    ]);
  });

  it('places both icons and their labels fully inside the window, side by side', () => {
    const { width, height } = dmg.windowSize;
    for (const p of [dmg.appPosition, dmg.applicationFolderPosition]) {
      expect(p.x - ICON / 2).toBeGreaterThanOrEqual(0);
      expect(p.x + ICON / 2).toBeLessThanOrEqual(width);
      expect(p.y - ICON / 2).toBeGreaterThanOrEqual(0);
      expect(p.y + LABEL_BOTTOM).toBeLessThanOrEqual(height - TITLE_BAR - 40);
    }
    expect(dmg.appPosition.y).toBe(dmg.applicationFolderPosition.y);
    expect(dmg.appPosition.x + dmg.applicationFolderPosition.x).toBe(width);
    // The icon row sits on the middle of the part Finder shows under its title bar.
    expect(Math.abs(dmg.appPosition.y - (height - TITLE_BAR) / 2)).toBeLessThanOrEqual(4);
  });

  it('draws one line with an arrowhead that starts at the app icon and ends at Applications', () => {
    const svg = art('background.svg').toString('utf8');
    const shaft = /<path d="M(\d+) (\d+) H (\d+)"\/>/.exec(svg);
    const head = /<path d="M(\d+) (\d+) L (\d+) (\d+) L (\d+) (\d+)"\/>/.exec(svg);
    expect(shaft && head).toBeTruthy();
    const [, x0, y0, x1] = shaft!.map(Number);
    const [, hx0, hy0, tx, ty, hx1, hy1] = head!.map(Number);
    const y = dmg.appPosition.y;
    expect(y0).toBe(y);
    expect(ty).toBe(y);
    expect(tx).toBeGreaterThanOrEqual(x1!);
    // The head points along the line, to the right, and is symmetric about it.
    expect(hx0).toBeLessThan(tx!);
    expect(hx1).toBe(hx0);
    expect(y - hy0!).toBe(hy1! - y);
    const appEdge = dmg.appPosition.x + ICON / 2;
    const folderEdge = dmg.applicationFolderPosition.x - ICON / 2;
    // Clear of both icons, within a short gap of each, and centred between them.
    expect(x0! - appEdge).toBeGreaterThan(0);
    expect(x0! - appEdge).toBeLessThanOrEqual(40);
    expect(folderEdge - tx!).toBeGreaterThan(0);
    expect(folderEdge - tx!).toBeLessThanOrEqual(40);
    expect(Math.abs((x0! + tx!) / 2 - dmg.windowSize.width / 2)).toBeLessThanOrEqual(2);
    // A dimension tick at each end: one where the line starts, one just past the tip.
    const ticks = [...svg.matchAll(/<path d="M(\d+) (\d+) V (\d+)"\/>/g)]
      .map((m) => m.slice(1).map(Number))
      .filter(([, t, b]) => t! < y && b! > y && b! - t! <= 20);
    expect(ticks.map(([x]) => x)).toEqual([x0, expect.any(Number)]);
    const end = ticks[1]![0]!;
    expect(end).toBeGreaterThanOrEqual(tx!);
    expect(end).toBeLessThan(folderEdge);
  });

  it('frames the Applications folder as the drop target, clear of the icon and its label', () => {
    const svg = art('background.svg').toString('utf8');
    const f = dmg.applicationFolderPosition;
    const marks = [...svg.matchAll(/<path d="M(\d+) (\d+) V (\d+) H (\d+)"\/>/g)].map((m) =>
      m.slice(1).map(Number)
    );
    // Four corner marks, each at a corner (x, y) of one box around the folder.
    expect(marks).toHaveLength(4);
    const xs = [...new Set(marks.map(([x]) => x))].sort((p, q) => p! - q!);
    const ys = [...new Set(marks.map(([, , y]) => y))].sort((p, q) => p! - q!);
    expect(xs).toHaveLength(2);
    expect(ys).toHaveLength(2);
    // Centred on the folder, outside the icon, and above the label band.
    expect(xs[0]! + xs[1]!).toBe(2 * f.x);
    expect(ys[0]! + ys[1]!).toBe(2 * f.y);
    expect(f.x - xs[0]!).toBeGreaterThan(ICON / 2);
    expect(f.y - ys[0]!).toBeGreaterThan(ICON / 2 - 10);
    expect(ys[1]!).toBeLessThan(f.y + LABEL_TOP);
  });

  it('keeps the text clear of the icons and their labels', () => {
    const svg = art('background.svg').toString('utf8');
    const ys = [...svg.matchAll(/<text x="\d+" y="(\d+)" font-size="(\d+)"/g)].map((m) => ({
      y: Number(m[1]),
      size: Number(m[2]),
    }));
    // The overline, the heading and the note.
    expect(ys).toHaveLength(3);
    const iconTop = dmg.appPosition.y - ICON / 2;
    const labelBottom = dmg.appPosition.y + LABEL_BOTTOM;
    expect(ys[0].y).toBeLessThan(ys[1].y - ys[1].size);
    expect(ys[1].y).toBeLessThan(iconTop - 20);
    expect(ys[2].y - ys[2].size).toBeGreaterThan(labelBottom + 20);
    // Centred in the part Finder shows: every line on the middle of the window, and the
    // corner marks as far from its top as from the bottom of what shows.
    const { width } = dmg.windowSize;
    const visible = dmg.windowSize.height - TITLE_BAR;
    const xs = [...svg.matchAll(/<text x="(\d+)"[^>]*>/g)].map((m) => Number(m[1]));
    expect(xs).toEqual([width / 2, width / 2, width / 2]);
    expect(svg.match(/text-anchor="middle"/g)!.length).toBeGreaterThanOrEqual(2);
    const corners = [...svg.matchAll(/<path d="M(\d+) (\d+) V (\d+) H (\d+)" \/>/g)].map((m) =>
      Number(m[3])
    );
    expect(corners).toHaveLength(4);
    const top = Math.min(...corners);
    const bottom = Math.max(...corners);
    expect(top).toBe(visible - bottom);
    // The note sits inside the marks, at least 30 px above the bottom of what shows.
    const below = visible - ys[2].y;
    expect(below).toBeGreaterThanOrEqual(30);
    expect(ys[2].y).toBeLessThan(bottom);
    // The heading stands 40 px above the icons.
    expect(iconTop - ys[1].y).toBe(40);
    expect(svg).toContain('Not a medical device');
    // The app icon comes from the bundle at build time, never from the art.
    expect(svg).not.toMatch(/<image\b/);
  });

  it('ships 1x and retina images that match the window size', () => {
    const { width, height } = dmg.windowSize;
    expect(pngSize(art('background.png'))).toEqual({ width, height });
    expect(pngSize(art('background@2x.png'))).toEqual({ width: width * 2, height: height * 2 });
    const svg = art('background.svg').toString('utf8');
    expect(svg).toContain(`width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"`);
  });

  it('has a README preview of the whole window, at 2x', () => {
    const { width, height } = dmg.windowSize;
    const shot = readFileSync(join(root, 'docs', 'assets', 'screenshots', 'readme-dmg.png'));
    expect(pngSize(shot)).toEqual({ width: width * 2, height: height * 2 });
    expect(readFileSync(join(root, 'README.md'), 'utf8')).toContain(
      'docs/assets/screenshots/readme-dmg.png'
    );
  });

  it('packs both into one TIFF Finder can pick the retina page from', () => {
    const { width, height } = dmg.windowSize;
    expect(tiffPages(art('background.tiff'))).toEqual([
      { width, height, dpi: 72 },
      { width: width * 2, height: height * 2, dpi: 144 },
    ]);
  });

  it('runs the Finder layout step on CI, where the bundler skips it by default', () => {
    // bundle_dmg.sh gets --skip-jenkins when CI=true, which drops the background and
    // positions; TAURI_BUNDLER_DMG_IGNORE_CI in the bundling step's env keeps them.
    const release = workflowSteps('tauri-release.yml');
    const check = workflowSteps('desktop-build-check.yml');
    const tauriAction = release.filter((st) =>
      /^tauri-apps\/tauri-action@/.test(st.keys.uses ?? '')
    );
    const tauriBuild = check.filter((st) => /^npx tauri build\b/.test(st.keys.run ?? ''));
    expect(tauriAction).toHaveLength(1);
    expect(tauriBuild).toHaveLength(1);
    for (const st of [...tauriAction, ...tauriBuild]) {
      expect(st.env.TAURI_BUNDLER_DMG_IGNORE_CI).toBe("'true'");
    }
    // The retina TIFF is rebuilt with tiffutil on macOS before each of those steps.
    for (const [steps, bundling] of [
      [release, tauriAction[0]],
      [check, tauriBuild[0]],
    ] as const) {
      const tiff = steps.findIndex(
        (st) => st.keys.run === 'node scripts/build-dmg-background.mjs --tiff'
      );
      expect(tiff).toBeGreaterThanOrEqual(0);
      expect(steps[tiff].keys.if).toBe("runner.os == 'macOS'");
      expect(tiff).toBeLessThan(steps.indexOf(bundling));
    }
  });

  it('keeps Finder labels readable in light mode (black) and dark mode (white)', () => {
    const img = decodePng(art('background.png'));
    let worstBlack = Infinity;
    let worstWhite = Infinity;
    for (const p of [dmg.appPosition, dmg.applicationFolderPosition]) {
      for (let y = p.y + LABEL_TOP; y < p.y + LABEL_BOTTOM; y += 1) {
        for (let x = p.x - 60; x <= p.x + 60; x += 4) {
          const l = luminance(img.rgb(x, y));
          worstBlack = Math.min(worstBlack, contrast(l, 0));
          worstWhite = Math.min(worstWhite, contrast(l, 1));
        }
      }
    }
    expect(worstBlack).toBeGreaterThanOrEqual(4.5);
    expect(worstWhite).toBeGreaterThanOrEqual(4.5);
  });

  it('lays one band under both labels, covering the label zone', () => {
    const svg = art('background.svg').toString('utf8');
    const band =
      /<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)" fill="#[0-9A-Fa-f]{6}"\/>/.exec(svg);
    expect(band).toBeTruthy();
    const [, bx, by, bw, bh] = band!.map(Number);
    const y = dmg.appPosition.y;
    expect(by).toBe(y + LABEL_TOP);
    expect(by! + bh!).toBe(y + LABEL_BOTTOM);
    // Wide enough for "Applications" at 16 pt (about 94 px) under each icon, and centred.
    expect(bx).toBeLessThanOrEqual(dmg.appPosition.x - 60);
    expect(bx! + bw!).toBeGreaterThanOrEqual(dmg.applicationFolderPosition.x + 60);
    expect(bx! + bw! / 2).toBe(dmg.windowSize.width / 2);
  });

  it('is plain flat art in the app colours: no gradients, glow, blur or see-through layers', () => {
    const svg = art('background.svg').toString('utf8');
    expect(svg).not.toMatch(/<(linear|radial)Gradient\b|<filter\b|<mask\b|<image\b/);
    expect(svg).not.toMatch(/\b(opacity|fill-opacity|stroke-opacity)=/);
    // Light paper round the heading and the line: near the top corner, between the heading and
    // the icons, and beside the folder.
    const { width } = dmg.windowSize;
    const img = decodePng(art('background.png'));
    for (const [x, y] of [
      [30, 30],
      [width / 2, dmg.appPosition.y - ICON / 2 - 10],
      [width - 40, dmg.appPosition.y],
    ])
      expect(luminance(img.rgb(x!, y!))).toBeGreaterThan(0.85);
  });

  it('says what to do in one short line, with the research-use note', () => {
    const svg = art('background.svg').toString('utf8');
    const texts = [...svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    expect(texts).toEqual([
      `${conf.productName.toUpperCase()}  ·  INSTALL`,
      `Drag ${conf.productName.toUpperCase()} to Applications`,
      'Research use only. Not a medical device.',
    ]);
  });

  it('keeps its own text at AA contrast against the paper beside it', () => {
    const img = decodePng(art('background.png'));
    const svg = art('background.svg').toString('utf8');
    const { width } = dmg.windowSize;
    const lines = [
      ...svg.matchAll(/<text\b[^>]*\by="(\d+)" font-size="(\d+)"[^>]*fill="#([0-9A-Fa-f]{6})"/g),
    ].map((m) => ({
      y: Number(m[1]),
      size: Number(m[2]),
      ink: luminance([0, 2, 4].map((k) => parseInt(m[3]!.slice(k, k + 2), 16))),
    }));
    expect(lines).toHaveLength(3);
    // Each line against the paper on both sides of it, over the line's own height.
    const worst = ({ y: base, size, ink }: (typeof lines)[number]) => {
      let w = Infinity;
      for (let y = base - size; y <= base; y += 2)
        for (const x of [30, 100, width - 100, width - 30])
          w = Math.min(w, contrast(luminance(img.rgb(x, y)), ink));
      return w;
    };
    // The overline and the note in slate, the heading in navy.
    expect(worst(lines[0]!)).toBeGreaterThanOrEqual(4.5);
    expect(worst(lines[1]!)).toBeGreaterThanOrEqual(7);
    expect(worst(lines[2]!)).toBeGreaterThanOrEqual(4.5);
  });
});
