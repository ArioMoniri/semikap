// The macOS installer window (DMG): background art, window size and icon positions
// (src-tauri/tauri.conf.json bundle.macOS.dmg, art in src-tauri/dmg/, rebuilt with
// scripts/build-dmg-background.mjs). Finder itself cannot run here; this checks what can be
// checked from the files: sizes, retina pages, positions on the arrow, label contrast.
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
/** Finder's label sits under the icon: text size 16, one line, a few points of gap. */
const LABEL_TOP = ICON / 2 + 4;
const LABEL_BOTTOM = ICON / 2 + 30;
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
    expect(dmg.windowSize).toEqual({ width: 660, height: 400 });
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
  });

  it('draws one curved arrow that starts at the app icon and ends at Applications', () => {
    const svg = art('background.svg').toString('utf8');
    const num = (id: string) => {
      const d = new RegExp(`<path id="${id}" d="([^"]+)"`).exec(svg)?.[1];
      expect(d, id).toBeTruthy();
      return d!.match(/-?\d+(\.\d+)?/g)!.map(Number);
    };
    // The shaft: one cubic curve, M x0 y0 C c1 c2 tip.
    const [x0, y0, , , cx2, cy2, tx, ty] = num('arrow');
    const head = num('arrow-head');
    // The head is drawn through the tip, and points the way the curve ends.
    expect([head[2], head[3]]).toEqual([tx, ty]);
    const along = Math.atan2(ty! - cy2!, tx! - cx2!);
    for (const [hx, hy] of [
      [head[0]!, head[1]!],
      [head[4]!, head[5]!],
    ]) {
      const back = Math.atan2(ty! - hy, tx! - hx);
      expect(Math.abs(back - along)).toBeLessThan((40 * Math.PI) / 180);
    }
    const y = dmg.appPosition.y;
    expect(Math.abs(y0! - y)).toBeLessThanOrEqual(12);
    expect(Math.abs(ty! - y)).toBeLessThanOrEqual(12);
    const appEdge = dmg.appPosition.x + ICON / 2;
    const folderEdge = dmg.applicationFolderPosition.x - ICON / 2;
    // Clear of both icons, within a short gap of each, and centred between them.
    expect(x0! - appEdge).toBeGreaterThan(0);
    expect(x0! - appEdge).toBeLessThanOrEqual(40);
    expect(folderEdge - tx!).toBeGreaterThan(0);
    expect(folderEdge - tx!).toBeLessThanOrEqual(40);
    expect(Math.abs((x0! + tx!) / 2 - dmg.windowSize.width / 2)).toBeLessThanOrEqual(2);
    // The drag path under it, from icon to folder, stays above the labels' band.
    const guide = num('guide');
    expect(guide[0]! - appEdge).toBeGreaterThanOrEqual(0);
    expect(folderEdge - guide[guide.length - 2]!).toBeGreaterThanOrEqual(0);
    expect(Math.max(...guide.filter((_, i) => i % 2 === 1))).toBeLessThan(
      dmg.appPosition.y + ICON / 2
    );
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
    // Centred in the part Finder shows: the space above the heading's capitals matches the
    // space under the last line.
    const visible = dmg.windowSize.height - TITLE_BAR;
    const above = ys[0].y - ys[0].size * 0.73;
    const below = visible - ys[2].y;
    expect(below).toBeGreaterThanOrEqual(30);
    expect(Math.abs(above - below)).toBeLessThanOrEqual(8);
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
      for (let y = p.y + LABEL_TOP; y <= p.y + LABEL_BOTTOM; y += 2) {
        for (let x = p.x - 60; x <= p.x + 60; x += 4) {
          const l = luminance(img.rgb(x, y));
          worstBlack = Math.min(worstBlack, contrast(l, 0));
          worstWhite = Math.min(worstWhite, contrast(l, 1));
        }
      }
    }
    expect(worstBlack).toBeGreaterThanOrEqual(4);
    expect(worstWhite).toBeGreaterThanOrEqual(4);
  });

  it('is plain flat art in the app colours: no gradients, glow, blur or see-through layers', () => {
    const svg = art('background.svg').toString('utf8');
    expect(svg).not.toMatch(/<(linear|radial)Gradient\b|<filter\b|<mask\b|<image\b/);
    expect(svg).not.toMatch(/\b(opacity|fill-opacity|stroke-opacity)=/);
    // Light where the heading and the arrow are: the paper of the light theme (#F5F6F8).
    const img = decodePng(art('background.png'));
    for (const [x, y] of [
      [24, 24],
      [330, 120],
      [636, 200],
    ])
      expect(luminance(img.rgb(x, y))).toBeGreaterThan(0.85);
  });

  it('says what to do in one short line, with the research-use note', () => {
    const svg = art('background.svg').toString('utf8');
    const texts = [...svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    expect(texts).toEqual([
      'INSTALL',
      `Drag ${conf.productName.toUpperCase()} to Applications`,
      'Research use only. Not a medical device.',
    ]);
  });

  it('keeps its own text at AA contrast against the background beside it', () => {
    const img = decodePng(art('background.png'));
    const svg = art('background.svg').toString('utf8');
    const ink = (i: number) => {
      const fill = [...svg.matchAll(/<text\b[^>]*fill="#([0-9A-Fa-f]{6})"/g)][i]![1]!;
      return luminance([0, 2, 4].map((k) => parseInt(fill.slice(k, k + 2), 16)));
    };
    const worst = (y0: number, y1: number, text: number) => {
      let w = Infinity;
      for (let y = y0; y <= y1; y += 2)
        for (const x of [24, 100, 560, 636])
          w = Math.min(w, contrast(luminance(img.rgb(x, y)), ink(text)));
      return w;
    };
    // The overline in the accent and the heading in navy, on the light paper; the note, white on the band.
    expect(worst(30, 46, 0)).toBeGreaterThanOrEqual(4.5);
    expect(worst(52, 72, 1)).toBeGreaterThanOrEqual(7);
    expect(worst(320, 334, 2)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('macOS install guide animation', () => {
  const lottie = JSON.parse(readFileSync(join(root, 'site', 'anim', 'install-mac.json'), 'utf8'));
  const layer = (name: string) => lottie.layers.find((l: { nm: string }) => l.nm === name);
  const first = (prop: { a: number; k: unknown }) =>
    prop.a ? (prop.k as { s: number[] }[])[0]!.s : (prop.k as number[]);

  it('is the installer window, at its size, made to loop', () => {
    expect(lottie.w).toBe(dmg.windowSize.width);
    expect(lottie.h).toBe(dmg.windowSize.height - TITLE_BAR);
    expect(lottie.fr).toBe(30);
    expect(lottie.op - lottie.ip).toBeLessThanOrEqual(6 * 30);
    // Drawn from scratch, with text as outlines: no images, fonts or expressions.
    expect(lottie.assets).toEqual([]);
    expect(lottie.fonts).toBeUndefined();
    expect(JSON.stringify(lottie)).not.toMatch(/"x":"|"ty":5/);
  });

  it('starts as the still window: icon in place, nothing dragged, no caption (the reduced-motion frame)', () => {
    expect(first(layer('app icon').ks.p).slice(0, 2)).toEqual([
      dmg.appPosition.x,
      dmg.appPosition.y,
    ]);
    expect(first(layer('dragged icon').ks.o)).toEqual([0]);
    expect(first(layer('caption').ks.o)).toEqual([0]);
    // The drag ends at the folder, and the caption shows before the loop starts again.
    const path = layer('dragged icon').ks.p.k as { s: number[] }[];
    expect(path.at(-1)!.s[0]).toBe(dmg.applicationFolderPosition.x);
    const caption = (layer('caption').ks.o.k as { t: number; s: number[] }[]).map((k) => k.s[0]);
    expect(Math.max(...caption)).toBe(100);
    expect(caption.at(-1)).toBe(0);
  });

  it('is small, and the README GIF is under 1 MB', () => {
    expect(readFileSync(join(root, 'site', 'anim', 'install-mac.json')).length).toBeLessThan(
      200_000
    );
    const gif = readFileSync(join(root, 'docs', 'assets', 'screenshots', 'readme-install.gif'));
    expect(gif.subarray(0, 6).toString('latin1')).toBe('GIF89a');
    expect(gif.length).toBeLessThan(1_000_000);
    // Loops for ever (NETSCAPE2.0 application extension).
    expect(gif.includes(Buffer.from('NETSCAPE2.0'))).toBe(true);
    const readme = readFileSync(join(root, 'README.md'), 'utf8');
    expect(readme).toMatch(
      /prefers-reduced-motion: reduce\)" srcset="docs\/assets\/screenshots\/readme-dmg.png"/
    );
    expect(readme).toContain('docs/assets/screenshots/readme-install.gif');
  });

  it('on the site, stops on the still frame when less motion is asked for', () => {
    const js = readFileSync(join(root, 'site', 'install-mac.js'), 'utf8');
    expect(js).toContain("matchMedia('(prefers-reduced-motion: reduce)')");
    expect(js).toMatch(/if \(reduce\.matches\) anim\.goToAndStop\(STILL, true\)/);
    expect(js).toContain('autoplay: false');
    expect(js).not.toMatch(/https?:\/\//);
  });
});
