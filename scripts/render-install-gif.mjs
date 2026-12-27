// Renders the install guide (site/anim/install-mac.json, made by
// scripts/make-install-animation.py) to a looping GIF for the README's macOS line:
// docs/assets/screenshots/readme-install.gif, in the same window frame as the
// DMG preview (scripts/build-dmg-background.mjs --preview). The README shows the
// still preview instead when less motion is asked for.
//
// Plays the animation with lottie-web's light build in the Playwright Chromium the
// e2e tests use, one screenshot per frame, then ffmpeg makes the GIF (one palette).
//
//   node scripts/render-install-gif.mjs [--lottie path/to/lottie_light.min.js]
//
// The lottie build defaults to site/vendor/lottie_light.min.js (the Pages site's copy).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = process.argv.indexOf('--lottie');
const lottiePath =
  arg > 0 ? process.argv[arg + 1] : join(root, 'site', 'vendor', 'lottie_light.min.js');
const anim = JSON.parse(readFileSync(join(root, 'site', 'anim', 'install-mac.json'), 'utf8'));
const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const TITLE_BAR = 32;
/** Every other frame: 15 fps keeps the GIF small and the drag smooth enough. */
const STEP = 2;
/** The GIF's width; the README shows it at 440. */
const OUT_WIDTH = 560;
/** ffmpeg, from PATH unless FFMPEG names another. */
const FFMPEG = process.env.FFMPEG || 'ffmpeg';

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
  html, body { margin: 0; padding: 0; background: #FFFFFF; }
  .win { position: relative; width: ${anim.w}px; height: ${anim.h + TITLE_BAR}px; overflow: hidden;
    font-family: 'Inter Variable', sans-serif; background: #F5F6F8; }
  .bar { height: ${TITLE_BAR}px; background: #FFFFFF; border-bottom: 1px solid #D8D8D8; box-sizing: border-box;
    display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 600; color: #3A3A3A; position: relative; }
  .dots { position: absolute; left: 12px; top: 10px; display: flex; gap: 8px; }
  .dots i { width: 12px; height: 12px; border-radius: 50%; display: block; }
  #anim { width: ${anim.w}px; height: ${anim.h}px; }
</style>
<div class="win">
  <div class="bar"><div class="dots"><i style="background:#FF5F57"></i><i style="background:#FEBC2E"></i><i style="background:#28C840"></i></div>${conf.productName}</div>
  <div id="anim"></div>
</div>`;

const { chromium } = await import('@playwright/test');
const tmp = mkdtempSync(join(tmpdir(), 'install-gif-'));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: anim.w, height: anim.h + TITLE_BAR },
    deviceScaleFactor: 1,
  });
  await page.setContent(html, { waitUntil: 'load' });
  await page.addScriptTag({ content: readFileSync(lottiePath, 'utf8') });
  await page.evaluate((data) => {
    const w = /** @type {any} */ (window);
    w.anim = w.lottie.loadAnimation({
      container: document.getElementById('anim'),
      renderer: 'svg',
      loop: false,
      autoplay: false,
      animationData: data,
    });
  }, anim);
  await page.evaluate(() => document.fonts.ready);
  let n = 0;
  for (let f = anim.ip; f < anim.op; f += STEP) {
    await page.evaluate((frame) => /** @type {any} */ (window).anim.goToAndStop(frame, true), f);
    await page
      .locator('.win')
      .screenshot({ path: join(tmp, `f${String(n++).padStart(4, '0')}.png`) });
  }
  const out = join(root, 'docs', 'assets', 'screenshots', 'readme-install.gif');
  const fps = anim.fr / STEP;
  execFileSync(FFMPEG, [
    '-y',
    '-loglevel',
    'error',
    '-framerate',
    String(fps),
    '-i',
    join(tmp, 'f%04d.png'),
    '-vf',
    `scale=${OUT_WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64:stats_mode=full[p];[b][p]paletteuse=dither=none`,
    '-loop',
    '0',
    out,
  ]);
  console.log(
    `wrote docs/assets/screenshots/readme-install.gif (${n} frames, ${Math.round(statSync(out).size / 1024)} KB)`
  );
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
