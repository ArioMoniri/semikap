// Renders the macOS installer (DMG) window background from src-tauri/dmg/background.svg:
//   background.png     660 x 400   (1x)
//   background@2x.png  1320 x 800  (retina)
//   background.tiff    both of the above as one image, which Finder uses to pick the
//                      sharp version on a retina screen (tauri.conf.json points here).
// Text is set in Inter from node_modules, so the output does not depend on system fonts.
// Uses the Playwright Chromium already installed for the e2e tests. The TIFF is made with
// macOS `tiffutil -cathidpicheck` when available (CI does this before bundling), otherwise
// with ImageMagick (72 and 144 dpi pages, the same layout tiffutil writes).
//
// --preview draws the whole window as Finder shows it (title bar, the background, the app icon
// and the Applications folder at the positions in tauri.conf.json, their labels) for the README,
// docs/assets/screenshots/readme-dmg.png. A DMG cannot be built off macOS; the desktop build
// check uploads a real Finder capture of the window (dmg-window-screenshot) to compare with.
// The folder is a plain stand-in drawn here, not Apple's icon.
//
//   node scripts/build-dmg-background.mjs            render PNGs and TIFF
//   node scripts/build-dmg-background.mjs --tiff     only rebuild the TIFF from the PNGs
//   node scripts/build-dmg-background.mjs --preview  only render the README preview
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'src-tauri', 'dmg');
const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const { width, height } = conf.bundle.macOS.dmg.windowSize;

const font = pathToFileURL(
  join(
    root,
    'node_modules',
    '@fontsource-variable',
    'inter',
    'files',
    'inter-latin-wght-normal.woff2'
  )
).href;
const fontFace = `@font-face { font-family: 'Inter Variable'; src: url('${font}') format('woff2'); font-weight: 100 900; }`;

async function renderPngs() {
  const { chromium } = await import('@playwright/test');
  const svg = readFileSync(join(dir, 'background.svg'), 'utf8');
  const html = `<!doctype html><style>
    ${fontFace}
    html, body { margin: 0; padding: 0; background: transparent; }
    svg { display: block; }
  </style>${svg}`;
  const browser = await chromium.launch();
  try {
    for (const [scale, name] of [
      [1, 'background.png'],
      [2, 'background@2x.png'],
    ]) {
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      await page.locator('svg').screenshot({ path: join(dir, name), omitBackground: false });
      await page.close();
      console.log(`wrote src-tauri/dmg/${name} (${width * scale} x ${height * scale})`);
    }
  } finally {
    await browser.close();
  }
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
  const one = join(dir, 'background.png');
  const two = join(dir, 'background@2x.png');
  const out = join(dir, 'background.tiff');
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
  console.log('wrote src-tauri/dmg/background.tiff');
}

/** Finder's title bar, which it counts in the window size (see tests/dmg-background.test.ts). */
const TITLE_BAR = 32;
/** Finder's icon size in this window (bundle_dmg.sh default). */
const ICON = 128;

async function renderPreview() {
  const { chromium } = await import('@playwright/test');
  const { appPosition: app, applicationFolderPosition: folder } = conf.bundle.macOS.dmg;
  const png = (file) => `data:image/png;base64,${readFileSync(file).toString('base64')}`;
  const bg = png(join(dir, 'background@2x.png'));
  const icon = png(join(root, 'src-tauri', 'icons', '128x128@2x.png'));
  // A plain folder with a grid of four tiles: stands in for the Applications folder.
  const folderSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
    <path d="M12 30a8 8 0 0 1 8-8h30l10 10h48a8 8 0 0 1 8 8v8H12z" fill="#5AA6E6"/>
    <rect x="12" y="40" width="104" height="70" rx="8" fill="#7CC0F2"/>
    <g fill="#4E98D6"><rect x="50" y="56" width="12" height="12" rx="3"/><rect x="66" y="56" width="12" height="12" rx="3"/>
    <rect x="50" y="72" width="12" height="12" rx="3"/><rect x="66" y="72" width="12" height="12" rx="3"/></g>
    <circle cx="22" cy="104" r="11" fill="#F2F2F2" stroke="#9A9A9A" stroke-width="1"/>
    <path d="M18 108c0-6 3-9 9-9m-4-4 4 4-4 4" fill="none" stroke="#222" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
  const at = (p) => `left:${p.x - ICON / 2}px; top:${TITLE_BAR + p.y - ICON / 2}px`;
  const label = (p) => `left:${p.x - 70}px; top:${TITLE_BAR + p.y + ICON / 2 + 6}px`;
  const html = `<!doctype html><style>
    ${fontFace}
    html, body { margin: 0; padding: 0; background: transparent; }
    .win { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; border-radius: 10px;
      font-family: 'Inter Variable', sans-serif; background: #F5F6F8; box-shadow: inset 0 0 0 0.5px rgba(0,0,0,.25); }
    .bar { position: absolute; inset: 0 0 auto 0; height: ${TITLE_BAR}px; background: #FFFFFF; border-bottom: 1px solid #D8D8D8;
      display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 600; color: #3A3A3A; }
    .dots { position: absolute; left: 12px; top: 10px; display: flex; gap: 8px; }
    .dots i { width: 12px; height: 12px; border-radius: 50%; display: block; }
    .bg { position: absolute; left: 0; top: ${TITLE_BAR}px; width: ${width}px; height: ${height}px; }
    .ic { position: absolute; width: ${ICON}px; height: ${ICON}px; }
    .lb { position: absolute; width: 140px; text-align: center; font-size: 13px; color: #000; }
  </style>
  <div class="win">
    <img class="bg" src="${bg}">
    <div class="bar"><div class="dots"><i style="background:#FF5F57"></i><i style="background:#FEBC2E"></i><i style="background:#28C840"></i></div>${conf.productName}</div>
    <img class="ic" style="${at(app)}" src="${icon}">
    <div class="ic" style="${at(folder)}">${folderSvg}</div>
    <div class="lb" style="${label(app)}">${conf.productName}</div>
    <div class="lb" style="${label(folder)}">Applications</div>
  </div>`;
  const out = join(root, 'docs', 'assets', 'screenshots', 'readme-dmg.png');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.locator('.win').screenshot({ path: out, omitBackground: true });
    console.log(`wrote docs/assets/screenshots/readme-dmg.png (${width * 2} x ${height * 2})`);
  } finally {
    await browser.close();
  }
}

if (process.argv.includes('--preview')) {
  await renderPreview();
} else {
  if (!process.argv.includes('--tiff')) await renderPngs();
  buildTiff();
}
