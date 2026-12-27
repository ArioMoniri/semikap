// The macOS installer (DMG) window art, drawn from one place.
//
//   node src-tauri/dmg/gen.mjs            write background.svg, background.png (1x),
//                                         background@2x.png (retina) and background.tiff
//   node src-tauri/dmg/gen.mjs --tiff     only rebuild background.tiff from the PNGs
//   node src-tauri/dmg/gen.mjs --preview  render the whole window as Finder shows it, for the
//                                         README and docs (docs/assets/screenshots/)
//
// scripts/build-dmg-background.mjs runs this file with the same options (CI calls it with --tiff
// on macOS before bundling). The window size and both icon positions come from
// src-tauri/tauri.conf.json (bundle.macOS.dmg); tests/dmg-background.test.ts checks the result.
//
// The art: a light paper with a faint 24 px grid, corner marks for the visible window, an
// eyebrow line and the heading centred above the icons, a measuring line from the app to the
// Applications folder, corner marks around the folder (the drop target), one slate band under
// both icons for Finder's labels, and the research-use note. Finder draws the app icon and the
// Applications link on top, so neither is drawn here.
//
// Finder's labels are black in light mode and white in dark mode. The band's colour (#607797,
// relative luminance 0.179) is where both pass best: about 4.58:1 each, the most any one colour
// can give both. The band covers the label zone for 12 to 16 pt text: +67 to +89 from the icon
// centre (ZONE below).
//
// Text is set in Inter from node_modules, so the output does not depend on system fonts. Uses the
// Playwright Chromium installed for the e2e tests. The TIFF is made with macOS
// `tiffutil -cathidpicheck` when available, otherwise with ImageMagick (72 and 144 dpi pages, the
// same layout tiffutil writes). The previews' folder is a plain stand-in drawn here, not Apple's
// icon; the desktop build check uploads a real Finder capture (dmg-window-screenshot) to compare.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const shots = join(root, 'docs', 'assets', 'screenshots');
const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const layout = conf.bundle.macOS.dmg;
const { width: W, height: H } = layout.windowSize;
const app = layout.appPosition;
const folder = layout.applicationFolderPosition;

/** Finder counts its title bar in windowSize: about 32 pt in a real capture from the desktop build check. */
const TITLE = 32;
/** Finder's icon size in this window (bundle_dmg.sh default). */
const ICON = 128;
/** The label band, from the icon centre: Finder draws the label from about +68; 16 pt is about 20 px tall. */
const ZONE = { top: 67, bottom: 89 };
/** The band colour: the luminance (0.175 to 0.183) where black and white text both pass; 4.58:1 each. */
const PLATE = '#607797';
const NOTE = 'Research use only. Not a medical device.';

const font = pathToFileURL(
  join(root, 'node_modules', '@fontsource-variable', 'inter', 'files', 'inter-latin-wght-normal.woff2')
).href;
const fontFace = `@font-face { font-family: 'Inter Variable'; src: url('${font}') format('woff2'); font-weight: 100 900; }`;
const FONT = `font-family="Inter Variable, Inter, -apple-system, Helvetica Neue, Arial, sans-serif"`;
const dataUrl = (f) => `data:image/png;base64,${readFileSync(f).toString('base64')}`;
const say = (f, what) => console.log(`wrote ${relative(root, f)}${what ? ` (${what})` : ''}`);

function art() {
  let grid = '';
  for (let x = 24; x < W; x += 24) grid += `<path d="M${x} 0 V ${H}" />`;
  for (let y = 24; y < H; y += 24) grid += `<path d="M0 ${y} H ${W}" />`;
  const c = H - TITLE; // the part of the art Finder shows under its title bar
  const corner = (x, y, sx, sy) => `<path d="M${x} ${y + sy * 14} V ${y} H ${x + sx * 14}" />`;
  const y = app.y;
  const x0 = app.x + 84;
  const x1 = folder.x - 84;
  const [fx, fy, rx, ry, a] = [folder.x, folder.y, 66, 58, 10];
  const target = [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ]
    .map(
      ([sx, sy]) =>
        `<path d="M${fx + sx * rx} ${fy + sy * (ry - a)} V ${fy + sy * ry} H ${fx + sx * (rx - a)}"/>`
    )
    .join('');
  const by = app.y + ZONE.top;
  const bh = ZONE.bottom - ZONE.top;
  const labels = `<rect x="44" y="${by}" width="${W - 88}" height="${bh}" fill="${PLATE}"/>
  <g stroke="#9AA3B2" stroke-width="1" fill="none"><path d="M43.5 ${by - 4} V ${by + bh + 4}"/><path d="M${W - 43.5} ${by - 4} V ${by + bh + 4}"/></g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#FCFCFD"/>
  <g stroke="#F0F2F5" stroke-width="1" fill="none">${grid}</g>
  <g stroke="#9AA3B2" stroke-width="1.25" fill="none" stroke-linecap="square">
    ${corner(20, 20, 1, 1)}${corner(W - 20, 20, -1, 1)}${corner(20, c - 20, 1, -1)}${corner(W - 20, c - 20, -1, -1)}
  </g>
  <g ${FONT} text-anchor="middle">
    <text x="${W / 2}" y="62" font-size="11" font-weight="600" letter-spacing="1.4" fill="#5B6475">${conf.productName.toUpperCase()}  ·  INSTALL</text>
    <text x="${W / 2}" y="92" font-size="22" font-weight="600" letter-spacing="-0.3" fill="#0B1D3A">Drag ${conf.productName.toUpperCase()} to Applications</text>
  </g>
  ${labels}
  <g stroke="#1F62D0" stroke-width="1.5" fill="none" stroke-linecap="butt">
    <path d="M${x0} ${y} H ${x1 - 8}"/><path d="M${x0} ${y - 7} V ${y + 7}"/><path d="M${x1} ${y - 7} V ${y + 7}"/>
  </g>
  <g fill="#1F62D0"><path d="M${x1 - 9} ${y - 5} L ${x1 - 1} ${y} L ${x1 - 9} ${y + 5}"/></g>
  <g stroke="#9AA3B2" stroke-width="1" fill="none" stroke-linecap="square">${target}</g>
  <text x="${W / 2}" y="${c - 34}" font-size="11" font-weight="500" fill="#5B6475" text-anchor="middle" ${FONT}>${NOTE}</text>
</svg>`;
}

const svgPage = (svg) =>
  `<!doctype html><style>${fontFace} html,body{margin:0} svg{display:block}</style>${svg}`;

function lum([r, g, b]) {
  const f = (c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

async function renderArt(browser) {
  const svg = art();
  const file = join(here, 'background.svg');
  writeFileSync(file, svg);
  say(file);
  for (const [scale, name] of [
    [1, 'background.png'],
    [2, 'background@2x.png'],
  ]) {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: scale });
    await page.setContent(svgPage(svg));
    await page.evaluate(() => document.fonts.ready);
    await page.locator('svg').screenshot({ path: join(here, name) });
    await page.close();
    say(join(here, name), `${W * scale} x ${H * scale}`);
  }
  // The worst label contrast over the label zone for 12 to 16 pt (Tamias.app ±44 px, Applications ±48 px).
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.setContent(svgPage(svg));
  const samples = await page.evaluate(
    async ({ pts, Z, W, H }) => {
      const img = new Image();
      const blob = new Blob([new XMLSerializer().serializeToString(document.querySelector('svg'))], {
        type: 'image/svg+xml',
      });
      await new Promise((r) => {
        img.onload = r;
        img.src = URL.createObjectURL(blob);
      });
      const cv = document.createElement('canvas');
      cv.width = W;
      cv.height = H;
      const g = cv.getContext('2d');
      g.drawImage(img, 0, 0);
      const out = [];
      for (const [x0, half, y0] of pts)
        for (let y = y0 + Z.top + 2; y <= y0 + Z.bottom - 2; y++)
          for (let x = x0 - half; x <= x0 + half; x++)
            out.push(Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3)));
      return out;
    },
    { pts: [[app.x, 44, app.y], [folder.x, 48, folder.y]], Z: ZONE, W, H }
  );
  await page.close();
  const ls = samples.map(lum);
  const black = Math.min(...ls.map((l) => (l + 0.05) / 0.05));
  const white = Math.min(...ls.map((l) => 1.05 / (l + 0.05)));
  console.log(
    `worst label contrast over the 12-16 pt zone: black ${black.toFixed(2)}:1, white ${white.toFixed(2)}:1`
  );
}

function hasTool(cmd) {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function buildTiff() {
  const one = join(here, 'background.png');
  const two = join(here, 'background@2x.png');
  const out = join(here, 'background.tiff');
  if (!existsSync(one) || !existsSync(two)) throw new Error('render the PNGs first');
  if (process.platform === 'darwin' && hasTool('tiffutil')) {
    execFileSync('tiffutil', ['-cathidpicheck', one, two, '-out', out], { stdio: 'inherit' });
  } else if (hasTool('convert')) {
    // Each page keeps the density it was written with; setting it in one command applies
    // the last value to every page.
    const tmp = mkdtempSync(join(tmpdir(), 'dmg-bg-'));
    try {
      const a = join(tmp, '1x.tif');
      const b = join(tmp, '2x.tif');
      execFileSync('convert', ['-units', 'PixelsPerInch', one, '-density', '72', a]);
      execFileSync('convert', ['-units', 'PixelsPerInch', two, '-density', '144', b]);
      execFileSync('convert', [a, b, '-compress', 'zip', out]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  } else {
    throw new Error('need tiffutil (macOS) or ImageMagick convert to write the TIFF');
  }
  say(out);
}

// A plain folder standing in for the Applications link Finder draws (not part of the art).
const folderSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <path d="M12 30a8 8 0 0 1 8-8h30l10 10h48a8 8 0 0 1 8 8v8H12z" fill="#5AA6E6"/>
  <rect x="12" y="40" width="104" height="70" rx="8" fill="#7CC0F2"/>
  <g fill="#4E98D6"><rect x="50" y="56" width="12" height="12" rx="3"/><rect x="66" y="56" width="12" height="12" rx="3"/>
  <rect x="50" y="72" width="12" height="12" rx="3"/><rect x="66" y="72" width="12" height="12" rx="3"/></g>
  <circle cx="22" cy="104" r="11" fill="#F2F2F2" stroke="#9A9A9A" stroke-width="1"/>
  <path d="M18 108c0-6 3-9 9-9m-4-4 4 4-4 4" fill="none" stroke="#222" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

/** One Finder window. size: label pt; ext: "Tamias.app"; selected: Finder's selection on the app. */
function windowHtml(bg, icon, { dark = false, size = 12, ext = false, selected = false } = {}) {
  const at = (p) =>
    `left:${p.x - ICON / 2}px; top:${TITLE + p.y - ICON / 2}px; width:${ICON}px; height:${ICON}px`;
  const lh = Math.round(size * 1.25);
  const label = (p, text, sel) =>
    `<div class="lb" style="left:${p.x - 70}px; top:${TITLE + p.y + 68}px; font-size:${size}px; line-height:${lh}px"><span class="${sel ? 'sel' : ''}">${text}</span></div>`;
  const bar = dark
    ? { bg: '#2E2E30', ink: '#D6D6D8', line: '#1E1E1F' }
    : { bg: '#ECECEC', ink: '#3A3A3A', line: '#D0D0D0' };
  return `<!doctype html><style>
    ${fontFace}
    html, body { margin: 0; background: transparent; }
    .win { position: relative; width: ${W}px; height: ${H}px; overflow: hidden; border-radius: 10px; font-family: -apple-system, 'Inter Variable', sans-serif; box-shadow: inset 0 0 0 0.5px rgba(0,0,0,.3); }
    .bar { position: absolute; inset: 0 0 auto 0; height: ${TITLE}px; background: ${bar.bg}; border-bottom: 1px solid ${bar.line}; box-sizing: border-box;
      display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 600; color: ${bar.ink}; z-index: 2; }
    .dots { position: absolute; left: 12px; top: 8px; display: flex; gap: 8px; } .dots i { width: 12px; height: 12px; border-radius: 50%; display: block; }
    .bg { position: absolute; left: 0; top: ${TITLE}px; width: ${W}px; height: ${H}px; }
    .ic { position: absolute; }
    .lb { position: absolute; width: 140px; text-align: center; color: ${dark ? '#FFFFFF' : '#000000'}; }
    .lb span { padding: 1px 5px; border-radius: 4px; }
    .lb span.sel { background: ${dark ? '#0059D1' : '#0063E1'}; color: #FFFFFF; }
    .ic.sel { background: rgba(0,0,0,.13); border-radius: 8px; }
  </style><div class="win">
    <img class="bg" src="${bg}">
    <div class="bar"><div class="dots"><i style="background:#FF5F57"></i><i style="background:#FEBC2E"></i><i style="background:#28C840"></i></div>${conf.productName}</div>
    <img class="ic${selected ? ' sel' : ''}" style="${at(app)}" src="${icon}">
    <div class="ic" style="${at(folder)}">${folderSvg}</div>
    ${label(app, ext ? `${conf.productName}.app` : conf.productName, selected)}
    ${label(folder, 'Applications', false)}
  </div>`;
}

async function renderPreviews(browser) {
  const bg = dataUrl(join(here, 'background@2x.png'));
  const icon = dataUrl(join(root, 'src-tauri', 'icons', '128x128@2x.png'));
  const shot = async (html, file, width = W, quiet = false) => {
    const p = await browser.newPage({ viewport: { width, height: H }, deviceScaleFactor: 2 });
    await p.setContent(html);
    await p.evaluate(() => document.fonts.ready);
    await p.locator('body > *').first().screenshot({ path: file, omitBackground: true });
    await p.close();
    if (!quiet) say(file, `${width * 2} x ${H * 2}`);
  };
  // Two windows side by side: each is shot on its own (their styles would clash), then joined.
  const pair = async (a, b, file) => {
    const tmp = mkdtempSync(join(tmpdir(), 'dmg-preview-'));
    try {
      const imgs = [];
      for (const [i, html] of [a, b].entries()) {
        const f = join(tmp, `${i}.png`);
        await shot(html, f, W, true);
        imgs.push(dataUrl(f));
      }
      const width = W * 2 + 16;
      await shot(
        `<!doctype html><style>html,body{margin:0;background:transparent}</style><div style="display:flex; gap:16px; width:${width}px">${imgs.map((u) => `<img src="${u}" style="width:${W}px; height:${H}px">`).join('')}</div>`,
        file,
        width
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  };
  await shot(windowHtml(bg, icon), join(shots, 'readme-dmg.png'));
  await shot(windowHtml(bg, icon, { dark: true }), join(shots, 'readme-dmg-dark.png'));
  // Evidence for the band: Finder's selection on the app label, and 16 pt labels with extensions shown.
  await pair(
    windowHtml(bg, icon, { selected: true }),
    windowHtml(bg, icon, { dark: true, selected: true }),
    join(shots, 'dmg-selected.png')
  );
  await pair(
    windowHtml(bg, icon, { size: 16, ext: true }),
    windowHtml(bg, icon, { dark: true, size: 16, ext: true }),
    join(shots, 'dmg-16pt-extensions.png')
  );
}

if (process.argv.includes('--tiff')) {
  buildTiff();
} else {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  try {
    if (process.argv.includes('--preview')) await renderPreviews(browser);
    else await renderArt(browser);
  } finally {
    await browser.close();
  }
  if (!process.argv.includes('--preview')) buildTiff();
}
