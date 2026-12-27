#!/usr/bin/env node
/**
 * Renders the launch video from the footage capture.mjs made, then writes
 * the three files the README uses, in docs/assets/video/:
 *
 *   tamias-launch.mp4         H.264, 1920 × 1080, 30 fps, no sound
 *   tamias-launch-preview.gif 1280 × 720 loop of the opening flows
 *   tamias-launch-poster.png  1920 × 1080, the CT with its mask and a play mark
 *
 *   cd video && npm ci && node capture.mjs && node render.mjs
 *
 * CHROME_PATH picks the Chrome Remotion renders with (for example
 * /opt/pw-browsers/chromium); without it Remotion uses its own.
 * Needs ffmpeg on the PATH for the final encode and the GIF.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(HERE, 'out');
const DOCS = join(ROOT, 'docs', 'assets', 'video');
const CHROME = process.env.CHROME_PATH;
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

mkdirSync(OUT, { recursive: true });
mkdirSync(DOCS, { recursive: true });
const browser = CHROME ? [`--browser-executable=${CHROME}`] : [];
const master = join(OUT, 'launch-master.mp4');
run('npx', ['remotion', 'render', 'src/index.ts', 'Launch', master, '--codec=h264', '--crf=10', '--concurrency=4', ...browser]);
run('npx', ['remotion', 'still', 'src/index.ts', 'Poster', join(OUT, 'poster.png'), ...browser]);

// The MP4: x264 at the lowest CRF that fits.
const mp4 = join(DOCS, 'tamias-launch.mp4');
for (let crf = 24; ; crf += 2) {
  run('ffmpeg', ['-y', '-loglevel', 'error', '-i', master, '-an', '-c:v', 'libx264', '-preset', 'veryslow', '-crf', String(crf), '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4]);
  console.log(`mp4 at CRF ${crf}: ${mb(size(mp4))}`);
  if (size(mp4) <= MP4_LIMIT || crf >= 36) break;
}

// The GIF: the opening flows at 720p, 10 fps, one palette for the clip.
const gif = join(DOCS, 'tamias-launch-preview.gif');
const GIF_FROM = Number(process.env.GIF_FROM ?? 3.2);
for (let [secs, fps] = [Number(process.env.GIF_SECONDS ?? 14), 10]; ; secs -= 2) {
  const vf = `fps=${fps},scale=1280:720:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
  run('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(GIF_FROM), '-t', String(secs), '-i', master, '-vf', vf, '-loop', '0', gif]);
  console.log(`gif ${secs} s: ${mb(size(gif))}`);
  if (size(gif) <= GIF_LIMIT || secs <= 6) break;
}

// The poster, as a PNG with fewer colours when pngquant is there.
const poster = join(DOCS, 'tamias-launch-poster.png');
copyFileSync(join(OUT, 'poster.png'), poster);
spawnSync('pngquant', ['--quality', '70-90', '--speed', '1', '--strip', '--force', '--skip-if-larger', '--ext', '.png', poster], { stdio: 'inherit' });
console.log(`poster: ${mb(size(poster))}`);
