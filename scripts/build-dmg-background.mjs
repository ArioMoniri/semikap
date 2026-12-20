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
//   node scripts/build-dmg-background.mjs            render PNGs and TIFF
//   node scripts/build-dmg-background.mjs --tiff     only rebuild the TIFF from the PNGs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'src-tauri', 'dmg');
const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const { width, height } = conf.bundle.macOS.dmg.windowSize;

async function renderPngs() {
  const { chromium } = await import('@playwright/test');
  const svg = readFileSync(join(dir, 'background.svg'), 'utf8');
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
  const html = `<!doctype html><style>
    @font-face { font-family: 'Inter Variable'; src: url('${font}') format('woff2'); font-weight: 100 900; }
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

if (!process.argv.includes('--tiff')) await renderPngs();
buildTiff();
