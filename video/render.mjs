#!/usr/bin/env node
/**
 * Renders the launch video from the footage capture.mjs made, then writes
 * the three files the README uses, in docs/assets/video/:
 *
 *   tamias-launch.mp4         H.264, 1920 × 1080, 30 fps, no sound
 *   tamias-launch-preview.gif 1280 × 720 loop of three flows, without the zoom
 *   tamias-launch-poster.png  1920 × 1080, the CT with its mask and a play mark
 *
 *   cd video && npm ci && node capture.mjs && node render.mjs
 *
 * `node render.mjs --reuse` keeps the renders already in out/.
 * CHROME_PATH picks the Chrome Remotion renders with (for example
 * /opt/pw-browsers/chromium); without it Remotion uses its own.
 * Needs ffmpeg on the PATH for the final encode and the GIF.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(HERE, 'out');
const DOCS = join(ROOT, 'docs', 'assets', 'video');
const CHROME = process.env.CHROME_PATH;
/** --reuse: keep renders already in out/ (after a change to the encode steps only). */
const REUSE = process.argv.includes('--reuse');
/** The README file must stay under 10 MB: the encode steps up the CRF until it fits. */
const MP4_LIMIT = 9.5 * 1024 * 1024;
const GIF_LIMIT = 3.9 * 1024 * 1024;

function run(cmd, args, cwd = HERE) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited with ${r.status}`);
}
const size = (f) => statSync(f).size;
const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;

// Assets Remotion serves from public/: the app's font and logo, copied, not duplicated in git.
mkdirSync(join(HERE, 'public', 'fonts'), { recursive: true });
mkdirSync(join(HERE, 'public', 'logo'), { recursive: true });
copyFileSync(
  join(ROOT, 'node_modules', '@fontsource-variable', 'inter', 'files', 'inter-latin-wght-normal.woff2'),
  join(HERE, 'public', 'fonts', 'inter-latin-wght-normal.woff2')
);
copyFileSync(join(ROOT, 'docs', 'design', 'logo', 'kit', 'tamias-lockup-horizontal.svg'), join(HERE, 'public', 'logo', 'tamias-lockup-horizontal.svg'));

// Editing copies of the footage: 2304 × 1440 (enough for the 1.6× zoom at 1536 px wide),
// a keyframe every second, so Remotion's frame extraction stays fast.
const timeline = JSON.parse(readFileSync(join(HERE, 'public', 'capture', 'timeline.json'), 'utf8'));
mkdirSync(join(HERE, 'public', 'capture', 'edit'), { recursive: true });
for (const s of Object.values(timeline)) {
  if (!s || typeof s !== 'object' || !('video' in s)) continue;
  const to = join(HERE, 'public', 'capture', 'edit', `${s.name}.mp4`);
  if (REUSE && existsSync(to)) continue;
  run('ffmpeg', ['-y', '-loglevel', 'error', '-i', join(HERE, 'public', s.video), '-vf', 'scale=2304:1440:flags=lanczos', '-c:v', 'libx264', '-preset', 'fast', '-crf', '15', '-g', '30', '-pix_fmt', 'yuv420p', to]);
}

mkdirSync(OUT, { recursive: true });
mkdirSync(DOCS, { recursive: true });
const browser = CHROME ? [`--browser-executable=${CHROME}`] : [];
const master = join(OUT, 'launch-master.mp4');
if (!(REUSE && existsSync(master))) run('npx', ['remotion', 'render', 'src/index.ts', 'Launch', master, '--codec=h264', '--crf=10', '--concurrency=2', '--timeout=120000', '--offthreadvideo-cache-size-in-bytes=1500000000', ...browser]);
run('npx', ['remotion', 'still', 'src/index.ts', 'Poster', join(OUT, 'poster.png'), ...browser]);

// The MP4: x264 at the lowest CRF that fits.
const mp4 = join(DOCS, 'tamias-launch.mp4');
// CRF 23 was the lowest that fitted for the first cut (8.5 MB); a re-render starts there.
for (let crf = Number(process.env.MP4_CRF ?? 23); ; crf += 1) {
  if (REUSE && existsSync(mp4) && size(mp4) <= MP4_LIMIT && statSync(mp4).mtimeMs > statSync(master).mtimeMs) break;
  run('ffmpeg', ['-y', '-loglevel', 'error', '-i', master, '-an', '-c:v', 'libx264', '-preset', 'veryslow', '-crf', String(crf), '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4]);
  console.log(`mp4 at CRF ${crf}: ${mb(size(mp4))}`);
  if (size(mp4) <= MP4_LIMIT || crf >= 36) break;
}

// The GIF: the video without the zoom (a still camera keeps GIF frames small), 1280 × 720.
const previewMaster = join(OUT, 'preview-master.mp4');
if (!(REUSE && existsSync(previewMaster))) run('npx', ['remotion', 'render', 'src/index.ts', 'Preview', previewMaster, '--codec=h264', '--crf=12', '--concurrency=2', '--timeout=120000', '--offthreadvideo-cache-size-in-bytes=1500000000', ...browser]);
const gif = join(DOCS, 'tamias-launch-preview.gif');
// Where each flow is in the video (the same sums as src/timeline.ts).
const edit = JSON.parse(readFileSync(join(HERE, 'src', 'edit.json'), 'utf8'));
const at = {};
let t = Math.round(edit.introSeconds * 30);
for (const name of edit.order) {
  const frames = timeline[name].keep.reduce((n, k) => n + Math.max(1, Math.round(((k.to - k.from) / edit.rate[name]) * 30)), 0);
  at[name] = [t / 30, (t + frames) / 30];
  t += frames;
}
// A whole-video GIF is far over 4 MB at 720p: the preview loops the CT, the verdict and the slide.
const parts = [at.review, [at.compare[1] - 4.5, at.compare[1]], at.pathology];
const trims = parts.map(([a, b], i) => `[0]trim=${a.toFixed(3)}:${b.toFixed(3)},setpts=PTS-STARTPTS[s${i}]`).join(';');
const joined = parts.map((_, i) => `[s${i}]`).join('');
for (const [fps, colors] of [[8, 64], [6, 64], [6, 48]]) {
  const graph = `${trims};${joined}concat=n=${parts.length}:v=1,fps=${fps},split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`;
  run('ffmpeg', ['-y', '-loglevel', 'error', '-i', previewMaster, '-filter_complex', graph, '-loop', '0', gif]);
  console.log(`gif at ${fps} fps, ${colors} colours: ${mb(size(gif))}`);
  if (size(gif) <= GIF_LIMIT) break;
}

// The poster, as a PNG with fewer colours when pngquant is there.
const poster = join(DOCS, 'tamias-launch-poster.png');
copyFileSync(join(OUT, 'poster.png'), poster);
spawnSync('pngquant', ['--quality', '70-90', '--speed', '1', '--strip', '--force', '--skip-if-larger', '--ext', '.png', poster], { stdio: 'inherit' });
console.log(`poster: ${mb(size(poster))}`);
