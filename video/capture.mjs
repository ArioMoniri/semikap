#!/usr/bin/env node
/**
 * Records the launch video's raw footage: the real, built app, driven through
 * five flows on the examples that come with it. Remotion (src/) then cuts it,
 * frames it, zooms where the work is and draws the cursor.
 *
 *   node video/capture.mjs                 # npm run build in the repo root, then record
 *   node video/capture.mjs --no-build      # use the dist/ that is there
 *   node video/capture.mjs --app <dir>     # build and serve another checkout
 *   node video/capture.mjs --only pathology
 *
 * Output (gitignored; run this script again to make it):
 *   video/public/capture/<scene>.mp4   30 fps, 2880 × 1800
 *   video/public/capture/timeline.json per scene: the kept ranges, the
 *     pointer's path as it was moved, the clicks, the zoom targets and the
 *     captions, in seconds of that scene's recording.
 *
 * The window is 1440 × 900 at 2× pixel density, light theme, no service
 * worker. Frames come from Chrome's screencast (CDP Page.startScreencast).
 * The pointer is moved for real (Playwright's mouse, in small eased steps)
 * and each step is logged, so the cursor drawn in the video is where the
 * app's pointer was. Every request that leaves 127.0.0.1 is refused, so
 * nothing on screen comes from the network. What is on screen is only what
 * ships with the app or its tests: the chest CT (Lung-PET-CT-Dx, CC BY 4.0),
 * the colon slide (CPTAC-COAD, CC BY 4.0; for the overlays it is tiled as an
 * SVS with the test colour profile of e2e/fixtures/icc.ts, as the README
 * screenshot is), the example models, the made-up 24-case results, the
 * made-up GeoJSON overlays and Ki-67 tables of tests/fixtures, and the sample
 * monitoring records. No patient data.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);

const APP = resolve(value('--app', join(HERE, '..')));
const OUT = join(HERE, 'public', 'capture');
const FRAMES = join(OUT, 'frames');
const PORT = Number(value('--port', '4925'));
const ONLY = value('--only', null);
const VIEWPORT = { width: 1440, height: 900 };
const SCALE = 2;
const FPS = 30;
/** Chrome to record with; Playwright's own when not given. */
const CHROME = process.env.CHROME_PATH || undefined;

function run(cmd, argv, cwd) {
  const r = spawnSync(cmd, argv, { cwd, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(' ')} exited with ${r.status}`);
}

if (!flag('--no-build')) run('npm', ['run', 'build'], APP);

// ---------------------------------------------------------------------------
// The server (stopped by its PID at the end)
// ---------------------------------------------------------------------------

const server = spawn('node', ['scripts/serve.mjs'], { cwd: APP, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'inherit'] });
const BASE = await new Promise((ok, fail) => {
  let text = '';
  server.stdout.on('data', (b) => {
    text += b;
    const m = /TAMIAS_PORT=(\d+)/.exec(text);
    if (m) ok(`http://127.0.0.1:${m[1]}`);
  });
  server.on('exit', (code) => fail(new Error(`serve.mjs exited with ${code}`)));
});

// ---------------------------------------------------------------------------
// A recorded scene
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const easeInOut = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);

class Scene {
  constructor(name, page, cdp) {
    this.name = name;
    this.page = page;
    this.cdp = cdp;
    this.frames = [];
    /** The pointer's path: every step it was moved, { t, x, y }. */
    this.pointer = [];
    this.clicks = [];
    /** Where the camera goes: { t, until, x, y, s } (centre in app CSS px). */
    this.zooms = [];
    this.captions = [];
    this.keep = [];
    this.keeping = null;
    this.t0 = 0;
    this.mouse = { x: VIEWPORT.width * 0.62, y: VIEWPORT.height * 0.72 };
    this.dir = join(FRAMES, name);
  }

  now() {
    return (Date.now() - this.t0) / 1000;
  }

  async start() {
    rmSync(this.dir, { recursive: true, force: true });
    mkdirSync(this.dir, { recursive: true });
    await this.page.mouse.move(this.mouse.x, this.mouse.y);
    this.cdp.on('Page.screencastFrame', (f) => {
      const t = this.now();
      const file = join(this.dir, `${String(this.frames.length).padStart(6, '0')}.jpg`);
      writeFileSync(file, Buffer.from(f.data, 'base64'));
      this.frames.push({ t, file });
      void this.cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
    });
    this.t0 = Date.now();
    await this.cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 94,
      maxWidth: VIEWPORT.width * SCALE,
      maxHeight: VIEWPORT.height * SCALE,
      everyNthFrame: 1,
    });
    this.pointer.push({ t: this.now(), ...this.mouse });
    this.on();
  }

  /** Kept from here (the editor shows it). */
  on() {
    if (this.keeping === null) this.keeping = this.now();
  }

  /** Not kept from here: a wait the video skips. */
  off() {
    if (this.keeping !== null) this.keep.push({ from: this.keeping, to: this.now() });
    this.keeping = null;
  }

  /** Skip what `wait` waits for, keeping `lead` s before and `tail` s after. */
  async skip(wait, { lead = 0.3, tail = 0.4 } = {}) {
    await sleep(lead * 1000);
    this.off();
    await wait();
    await sleep(Math.max(0, tail * 1000 - 200));
    // The frame of the new state must be in the kept range.
    this.on();
    await sleep(200);
  }

  caption(text) {
    this.captions.push({ t: this.now(), text });
  }

  /** Move the real pointer to (x, y) in small eased steps, logging each. */
  async moveTo(x, y) {
    const from = { ...this.mouse };
    const dist = Math.hypot(x - from.x, y - from.y);
    if (dist < 1) return;
    const ms = Math.min(950, 380 + dist * 0.55);
    const steps = Math.max(8, Math.round(ms / 16));
    const t0 = Date.now();
    for (let i = 1; i <= steps; i++) {
      const u = easeInOut(Math.min(1, (Date.now() - t0) / ms));
      const p = { x: from.x + (x - from.x) * u, y: from.y + (y - from.y) * u };
      await this.page.mouse.move(p.x, p.y);
      this.pointer.push({ t: this.now(), ...p });
      const wait = t0 + (ms * i) / steps - Date.now();
      if (wait > 0) await sleep(wait);
    }
    await this.page.mouse.move(x, y);
    this.pointer.push({ t: this.now(), x, y });
    this.mouse = { x, y };
  }

  async box(locator) {
    await locator.scrollIntoViewIfNeeded();
    await sleep(120);
    const box = await locator.boundingBox();
    if (!box) throw new Error(`${this.name}: nothing there`);
    return box;
  }

  /** Point the camera at a region of the app for `hold` s, at zoom `s` (or one that fits the region). */
  focus(box, { s, hold = 2.5, lead = 0.6 } = {}) {
    const fit = Math.min(VIEWPORT.width / (box.width * 1.25), VIEWPORT.height / (box.height * 1.35));
    const zoom = Math.max(1, Math.min(1.8, s ?? fit));
    const t = this.now();
    this.zooms.push({ t: t + lead, until: t + lead + hold, x: box.x + box.width / 2, y: box.y + box.height / 2, s: zoom });
  }

  /** Move to the middle of `locator` and click it; the camera eases in on it. */
  async click(locator, { zoom = 1.5, hold = 1.2, pause = 260, region = null } = {}) {
    const box = await this.box(locator);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    if (zoom > 1) {
      const r = region ?? { x: x - 260, y: y - 160, width: 520, height: 320 };
      const t = this.now();
      this.zooms.push({ t: t + 0.35, until: t + 1.4 + hold, x: r.x + r.width / 2, y: r.y + r.height / 2, s: zoom });
    }
    await this.moveTo(x, y);
    await sleep(pause);
    this.clicks.push({ t: this.now(), x, y });
    await this.page.mouse.down();
    await sleep(70);
    await this.page.mouse.up();
  }

  /** Move to `locator` without clicking (a file chosen, a value read). */
  async point(locator, opts = {}) {
    const box = await this.box(locator);
    // Rest just under the region, so the pointer covers none of what is read.
    const under = box.y + box.height + 16;
    await this.moveTo(box.x + Math.min(box.width * 0.35, 180), under < VIEWPORT.height - 40 ? under : box.y + box.height * 0.85);
    if (opts.zoom !== false) this.focus(box, { lead: 0, ...opts });
    return box;
  }

  async stop() {
    this.off();
    await this.cdp.send('Page.stopScreencast');
    const end = this.now();
    // Frames come when the screen changes: hold each until the next.
    const list = this.frames.map((f, i) => {
      const next = i + 1 < this.frames.length ? this.frames[i + 1].t : end;
      return `file '${f.file}'\nduration ${Math.max(1 / FPS, next - f.t).toFixed(4)}`;
    });
    // The concat demuxer drops the last duration unless the last file is listed again.
    list.push(`file '${this.frames.at(-1).file}'`);
    const listFile = join(this.dir, 'list.txt');
    writeFileSync(listFile, list.join('\n') + '\n');
    const first = this.frames[0].t;
    run('ffmpeg', [
      '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
      '-vf', `fps=${FPS},scale=${VIEWPORT.width * SCALE}:${VIEWPORT.height * SCALE}:flags=lanczos,format=yuv420p`,
      // A keyframe every second keeps Remotion's frame extraction fast.
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '15', '-g', '30', '-movflags', '+faststart',
      join(OUT, `${this.name}.mp4`),
    ]);
    rmSync(this.dir, { recursive: true, force: true });
    // Times in the mp4 start at its first frame.
    const shift = (t) => Math.max(0, t - first);
    const r3 = (n) => Math.round(n * 1000) / 1000;
    return {
      name: this.name,
      video: `capture/${this.name}.mp4`,
      duration: r3(end - first),
      keep: this.keep.map((k) => ({ from: r3(shift(k.from)), to: r3(shift(k.to)) })).filter((k) => k.to - k.from > 0.05),
      pointer: this.pointer.map((p) => ({ t: r3(shift(p.t)), x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 })),
      clicks: this.clicks.map((c) => ({ t: r3(shift(c.t)), x: c.x, y: c.y })),
      zooms: this.zooms.map((z) => ({ ...z, t: r3(shift(z.t)), until: r3(shift(z.until)) })),
      captions: this.captions.map((c) => ({ ...c, t: r3(shift(c.t)) })),
    };
  }
}

// ---------------------------------------------------------------------------
// The flows
// ---------------------------------------------------------------------------

const expectVisible = (locator, timeout = 60_000) => locator.first().waitFor({ state: 'visible', timeout });

async function waitFor(fn, timeout = 120_000) {
  const until = Date.now() + timeout;
  for (;;) {
    if (await fn().catch(() => false)) return;
    if (Date.now() > until) throw new Error('timed out');
    await sleep(250);
  }
}

/** Notices ("Added … to Library.") are dismissed before a scene is shown. */
async function dismissNotices(page) {
  const dismiss = page.getByRole('status').getByRole('button', { name: 'Dismiss', exact: true });
  for (let i = 0; i < 10 && (await dismiss.count()) > 0; i++) await dismiss.first().click().catch(() => {});
}

/** The OHIF viewer has drawn something on a canvas. */
async function viewerInk(page) {
  const frame = page.frame({ url: /\/ohif\// });
  if (!frame) return 0;
  return frame
    .evaluate(() => {
      let best = 0;
      for (const c of Array.from(document.querySelectorAll('canvas'))) {
        if (c.width < 64 || c.height < 64) continue;
        const ctx = c.getContext('2d');
        if (!ctx) continue;
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 30) n++;
        best = Math.max(best, n);
      }
      return best;
    })
    .catch(() => 0);
}

/** The pathology viewer has read its tiles and stopped moving. */
async function slideSettled(page) {
  const viewer = page.getByTestId('pathology-viewer');
  await waitFor(async () => `${await viewer.getAttribute('data-tiles-reading')} ${await viewer.getAttribute('data-view-loaded')}` === '0 true', 60_000);
  await waitFor(async () => (await viewer.getAttribute('data-view')) === 'settled', 30_000).catch(() => {});
}

const csv = (path, name = path.split('/').at(-1), mimeType = 'text/csv') => ({ name, mimeType, buffer: readFileSync(join(APP, path)) });

/**
 * The colon slide as a JPEG-tiled SVS with the test colour profile embedded,
 * built by the e2e fixtures (TypeScript, bundled here with esbuild).
 */
async function colonSvs() {
  const dir = join(OUT, 'build');
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, 'svs-entry.ts');
  writeFileSync(
    entry,
    `import { realJpegTiledSlide } from ${JSON.stringify(join(APP, 'e2e/fixtures/real-jpeg-slide.ts'))};\n` +
      `import { wideGamutTestProfile } from ${JSON.stringify(join(APP, 'e2e/fixtures/icc.ts'))};\n` +
      `export const svs = () => realJpegTiledSlide({ iccProfile: wideGamutTestProfile() });\n`
  );
  const bundle = join(dir, 'svs.mjs');
  run(join(APP, 'node_modules', '.bin', 'esbuild'), [entry, '--bundle', '--platform=node', '--format=esm', `--outfile=${bundle}`, '--log-level=warning'], APP);
  const cwd = process.cwd();
  process.chdir(APP);
  try {
    const { svs } = await import(pathToFileURL(bundle).href);
    return Buffer.from(await svs());
  } finally {
    process.chdir(cwd);
  }
}

/** Seed the profile with a study (and its salt), as the e2e tests do, then reload. */
async function seedStudy(page, fixture, which) {
  await page.goto(`${BASE}/#/evaluate/study`);
  await expectVisible(page.getByRole('heading', { name: 'Product evaluation', level: 1 }));
  const profile = await page.evaluate(() => localStorage.getItem('tamias.activeProfile.v1'));
  await page.evaluate(([id, salt]) => localStorage.setItem(`tamias.monitor.salt.v1__u_${id}`, salt), [profile, fixture.salt]);
  await page.evaluate(
    ([id, value]) =>
      new Promise((ok, fail) => {
        const open = indexedDB.open('tamias-profile-data', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('kv');
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(value, `tamias.data.studies.v1__u_${id}`);
          tx.oncomplete = () => ok();
          tx.onerror = () => fail(tx.error);
        };
      }),
    [profile, { schema: 'tamias.studies.v1', audit: 'tamias.audit.v1', studies: [fixture[which]], index: [] }]
  );
  await page.reload();
}

/** Scroll the page's own scroller so `target` starts `gap` px below the top bar. */
async function scrollTo(page, target, gap = 64) {
  await target.evaluate((el, g) => {
    let p = el.parentElement;
    while (p && !(p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement;
    if (!p) return;
    const top = el.getBoundingClientRect().top - p.getBoundingClientRect().top + p.scrollTop - g;
    p.scrollTo({ top, behavior: 'smooth' });
  }, gap);
  await sleep(900);
}

const SCENES = {
  /** 1. Home → the chest CT example → the example model → mask and volume. */
  async review(s, page) {
    await page.goto(`${BASE}/#/home`);
    const home = page.getByRole('main', { name: 'Home' });
    await expectVisible(home.getByRole('heading', { level: 1 }));
    // The viewer starts in the background while Home is read.
    await waitFor(async () => (await page.getByRole('status', { name: 'Study' }).innerText()).includes('No study open'), 90_000).catch(() => {});
    await s.start();
    s.caption('Open a CT scan');
    await sleep(900);
    await s.click(home.getByTestId('home-example-ct'), { zoom: 1.45 });
    const run = page.getByRole('button', { name: 'Run the example model' });
    await s.skip(async () => {
      await expectVisible(run, 60_000);
      await waitFor(async () => (await viewerInk(page)) > 2000, 60_000);
      // The series is drawn, not the viewer's empty state.
      await waitFor(async () => (await page.frame({ url: /\/ohif\// })?.getByText('No series open').count()) === 0, 60_000);
      await sleep(1500);
    });
    await sleep(700);
    s.caption('Run a model on it');
    await s.click(run, { zoom: 1.6 });
    await s.skip(async () => {
      await expectVisible(page.getByRole('tab', { name: 'Export', selected: true }), 120_000);
      await expectVisible(page.getByRole('table', { name: 'Label volumes' }).locator('tbody tr'), 90_000);
      await waitFor(async () => (await page.getByText(/updating/i).count()) === 0, 30_000);
      await dismissNotices(page);
      await sleep(1000);
      // The volumes are read from the viewer once more after the run: wait until they are on screen to stay.
      await waitFor(async () => (await page.getByText('Reading the labels from the viewer').count()) === 0 && (await page.getByRole('table', { name: 'Label volumes' }).locator('tbody tr').count()) > 0, 60_000);
      await sleep(1200);
      await waitFor(async () => (await page.getByText('Reading the labels from the viewer').count()) === 0, 30_000);
    });
    s.caption('The mask, and its volume in mL');
    await sleep(1300);
    const volumes = page.getByRole('table', { name: 'Label volumes' });
    await s.point(volumes, { s: 1.6, hold: 2.2 });
    await sleep(2500);
  },

  /** 2. Two models on the 24-case example results, to a verdict. */
  async compare(s, page) {
    const setup = page.getByRole('region', { name: 'New comparison', exact: true });
    await page.goto(`${BASE}/#/evaluate`);
    const list = page.getByRole('button', { name: 'Compare two models' });
    await expectVisible(list);
    await s.start();
    s.caption('Compare two models on 24 cases');
    await sleep(600);
    await s.click(list, { zoom: 1 });
    await s.click(setup.getByRole('radio', { name: /^Segmentation/ }), { zoom: 1, pause: 150 });
    await s.click(setup.getByRole('button', { name: /^Next: choose the cases/ }), { zoom: 1, pause: 120 });
    await s.click(setup.getByRole('radio', { name: /^Import results/ }), { zoom: 1, pause: 150 });
    await s.click(setup.getByRole('button', { name: 'Load example' }), { zoom: 1.4 });
    await expectVisible(setup.getByRole('combobox', { name: 'Results to compare' }));
    await sleep(500);
    await s.click(setup.getByRole('button', { name: /^Next: choose the models/ }), { zoom: 1, pause: 120 });
    await s.click(setup.getByRole('checkbox', { name: /^nnUNet-3d/ }), { zoom: 1.4, pause: 150 });
    await s.click(setup.getByRole('checkbox', { name: /^UNet-baseline/ }), { zoom: 1.4, pause: 150 });
    await sleep(300);
    await s.click(setup.getByRole('button', { name: /^Next: review and run/ }), { zoom: 1, pause: 120 });
    await sleep(300);
    await s.click(setup.getByRole('button', { name: /^Run comparison/ }), { zoom: 1 });
    await s.skip(() => expectVisible(page.getByTestId('verdict-sentence'), 60_000), { lead: 0.2, tail: 0.5 });
    s.caption('A paired test, and the answer in one sentence');
    const verdict = page.getByTestId('verdict-sentence').first();
    await s.point(verdict, { s: 1.6, hold: 3.6 });
    await sleep(4000);
  },

  /** 3. The colon slide: overlays, the colour profile switch, turn and mirror. */
  async pathology(s, page) {
    const svs = await colonSvs();
    await page.addInitScript(() => {
      // The plain file input, not the File System Access picker.
      delete window.showOpenFilePicker;
      delete window.showSaveFilePicker;
    });
    await page.goto(`${BASE}/#/review/pathology/open`);
    const viewer = page.getByTestId('pathology-viewer');
    await expectVisible(viewer);
    const panel = page.getByRole('complementary', { name: 'Pathology panel' });
    // The slide is opened before the recording: a file chooser is not worth watching.
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Open slide' }).first().click();
    await (await chooser).setFiles({ name: 'colon-example.svs', mimeType: 'application/octet-stream', buffer: svs });
    await waitFor(async () => (await page.getByRole('status', { name: 'Slide metadata' }).innerText()).includes('µm/px'), 60_000);
    await slideSettled(page);
    await dismissNotices(page);
    await sleep(800);
    await s.start();
    await sleep(500);
    const overlay = async (button, path, name, units) => {
      const radio = panel.getByRole('radiogroup', { name: 'Coordinates in the file' }).getByRole('radio', { name: units });
      if (!(await radio.isChecked())) await s.click(radio, { zoom: 1, pause: 120 });
      const files = page.waitForEvent('filechooser');
      await s.click(panel.getByRole('button', { name: button }), { zoom: 1, pause: 120 });
      await (await files).setFiles({ name, mimeType: 'application/geo+json', buffer: readFileSync(join(APP, path)) });
    };
    s.caption('Reference and product outlines on top');
    await overlay('Open reference', 'tests/fixtures/geometry/geojson-colon.geojson', 'reference.geojson', 'Pixels');
    await sleep(450);
    await overlay('Add product', 'tests/fixtures/pathology/overlay-points-px.geojson', 'product-1.geojson', 'Pixels');
    await sleep(350);
    await overlay('Add product', 'tests/fixtures/pathology/overlay-points-um.geojson', 'product-2.geojson', 'µm');
    await s.skip(async () => {
      await expectVisible(page.getByTestId('pathology-overlay-legend').getByRole('listitem').nth(2));
      await slideSettled(page);
    }, { lead: 0.2, tail: 0.3 });
    await s.point(viewer, { s: 1.35, hold: 1.8 });
    await sleep(2000);
    const display = page.getByRole('group', { name: 'Slide display' });
    const toggle = display.getByRole('switch', { name: /Apply the slide's colour profile/ });
    s.caption("Show the slide through its colour profile");
    await s.click(toggle, { zoom: 1.6, hold: 1.0 });
    await s.skip(() => slideSettled(page), { lead: 0.4, tail: 0.3 });
    await sleep(1000);
    const tools = page.getByRole('toolbar', { name: 'Slide tools' });
    s.caption('Turn and mirror; the outlines stay put');
    // Each turn redraws every tile, slowly in this software renderer: the redraw is cut.
    await s.click(tools.getByRole('button', { name: 'Turn right' }), { zoom: 1.5, hold: 0.6 });
    await s.skip(() => slideSettled(page), { lead: 0.35, tail: 0.3 });
    await s.moveTo(s.mouse.x + 10, s.mouse.y + 70);
    await sleep(800);
    await s.click(tools.getByRole('button', { name: 'Mirror' }), { zoom: 1.5, hold: 0.6 });
    await s.skip(() => slideSettled(page), { lead: 0.35, tail: 0.3 });
    await s.moveTo(s.mouse.x - 40, s.mouse.y + 260);
    await sleep(1300);
  },

  /** 4. A plan written before any result, then locked (the made-up study-import files). */
  async lock(s, page) {
    const D1 = 'e2e/fixtures/study-import';
    await page.goto(`${BASE}/#/evaluate/study`);
    await expectVisible(page.getByRole('heading', { name: 'Product evaluation', level: 1 }));
    // Loading the files and typing the plan happen before the recording.
    await page.getByTestId('study-cases').setInputFiles(csv(`${D1}/cases.csv`));
    await page.getByTestId('study-reference').setInputFiles(csv(`${D1}/reference.tsv`, 'reference.tsv', 'text/tab-separated-values'));
    await page.getByLabel('Outputs of product 1').setInputFiles(csv(`${D1}/product-a.csv`));
    await expectVisible(page.getByTestId('same-exams-report'));
    await page.getByRole('button', { name: 'Start the analysis plan' }).click();
    const plan = page.getByTestId('study-plan');
    await expectVisible(plan);
    await plan.getByLabel('Title').fill('Head CT triage, local check');
    await plan.getByLabel('Intended use').fill('Flag head CT with suspected bleeding for priority reading.');
    await plan.getByLabel('Population').fill('Adults seen in the emergency department');
    await plan.getByLabel('Sites').fill('site-a');
    for (const t of await plan.getByLabel(/^Threshold for /).all()) await t.fill('0.5');
    for (const v of await plan.getByLabel(/^Version of /).all()) if ((await v.inputValue()) === '') await v.fill('1.0');
    const lock = page.getByRole('button', { name: 'Lock the plan' });
    await expectVisible(lock);
    await page.evaluate(() => (document.activeElement)?.blur());
    await scrollTo(page, plan, 70);
    await dismissNotices(page);
    await s.start();
    s.caption('Write the plan before any result');
    await sleep(600);
    await s.point(plan.getByLabel('Intended use'), { s: 1.35, hold: 1.3 });
    await sleep(1400);
    await lock.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    await sleep(700);
    s.caption('Then lock it');
    await s.click(lock, { zoom: 1.5, hold: 0.8 });
    const dialog = page.getByRole('alertdialog', { name: 'Lock the analysis plan?' });
    await expectVisible(dialog);
    // The confirm button arms itself after a moment.
    await sleep(900);
    await s.click(dialog.getByRole('button', { name: 'Lock plan' }), { zoom: 1.5, hold: 0.6 });
    await expectVisible(page.getByTestId('plan-versions'));
    await sleep(600);
    await s.point(page.getByTestId('plan-versions'), { s: 1.5, hold: 1.6 });
    await sleep(1900);
  },

  /** 5. A locked Ki-67 study (e2e/fixtures/pathology-ki67-study.json): its scored results and the review queue. */
  async results(s, page) {
    const KI67 = JSON.parse(readFileSync(join(APP, 'e2e/fixtures/pathology-ki67-study.json'), 'utf8'));
    await seedStudy(page, KI67, 'locked');
    await expectVisible(page.getByTestId('plan-versions'));
    const open = page.getByRole('button', { name: 'Open results' });
    await expectVisible(open);
    await open.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await dismissNotices(page);
    await s.start();
    s.caption('A locked Ki-67 study');
    await sleep(700);
    await s.click(open, { zoom: 1.4, hold: 0.6 });
    await expectVisible(page.getByTestId('results-reload'));
    const ki67 = (name) => csv(`tests/fixtures/pathology-ki67/${name}`);
    await s.skip(async () => {
      await page.getByLabel('Load again: Slide list').setInputFiles(ki67('slides.csv'));
      await page.getByLabel('Load again: Reference').setInputFiles(ki67('reference.csv'));
      await page.getByLabel('Load again: Scores of Product A').setInputFiles(ki67('product-a.csv'));
      await waitFor(async () => (await page.getByTestId('results-reload').count()) === 0, 30_000);
      await expectVisible(page.locator('[data-result="version"][data-version="1"] [data-result="scored"]'), 30_000);
      await expectVisible(page.getByTestId('review-queue'));
      await scrollTo(page, page.locator('[data-result="version"][data-version="1"] [data-result="verdict"]'), 56);
      await dismissNotices(page);
    }, { lead: 0.3, tail: 0.3 });
    s.caption('Scored against the reference, cut-off first');
    const version = page.locator('[data-result="version"][data-version="1"]');
    await s.point(version.locator('[data-result="verdict"]'), { s: 1.35, hold: 2.2 });
    await sleep(2500);
    const queue = page.getByTestId('review-queue');
    s.caption('Every miss goes to a review queue');
    await scrollTo(page, queue, 56);
    await sleep(300);
    await s.click(queue.getByTestId('queue-items').locator('button[data-item]').first(), { zoom: 1.35, hold: 1.6 });
    await sleep(2100);
  },

  /** 6. Monitor › Overview with the sample records. */
  async monitor(s, page) {
    await page.goto(`${BASE}/#/monitor/overview`);
    const panel = page.getByTestId('monitoring-panel');
    const sample = panel.getByRole('button', { name: 'Use the sample records' });
    await expectVisible(sample);
    await s.start();
    s.caption('Keep watching it, month by month');
    await sleep(600);
    await s.click(sample, { zoom: 1.4, hold: 0.6 });
    await waitFor(async () => (await panel.innerText()).includes('200 exams'), 30_000);
    await sleep(700);
    const row = page.getByTestId('monitor-overview-row').first();
    await s.point(row, { s: 1.45, hold: 3 });
    await sleep(3600);
  },
};

// ---------------------------------------------------------------------------

mkdirSync(OUT, { recursive: true });
const timelineFile = join(OUT, 'timeline.json');
let timeline = {};
try {
  timeline = JSON.parse(readFileSync(timelineFile, 'utf8'));
} catch {
  timeline = {};
}

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--hide-scrollbars'],
});
try {
  for (const [name, flow] of Object.entries(SCENES)) {
    if (ONLY && ONLY !== name) continue;
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: SCALE, colorScheme: 'light', serviceWorkers: 'block' });
    await context.addInitScript(() => localStorage.setItem('tamias-theme', 'light'));
    await context.route(/^(https?|wss?):/, (route) => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort('internetdisconnected')));
    const page = await context.newPage();
    page.on('dialog', (d) => void d.accept());
    const cdp = await context.newCDPSession(page);
    const scene = new Scene(name, page, cdp);
    console.log(`recording ${name}`);
    await flow(scene, page);
    timeline[name] = await scene.stop();
    const kept = timeline[name].keep.reduce((n, k) => n + k.to - k.from, 0);
    console.log(`  ${name}: ${timeline[name].duration.toFixed(1)} s recorded, ${kept.toFixed(1)} s kept, ${timeline[name].clicks.length} clicks`);
    await context.close();
    writeFileSync(timelineFile, JSON.stringify({ viewport: VIEWPORT, scale: SCALE, fps: FPS, ...timeline }, null, 2) + '\n');
  }
} finally {
  await browser.close();
  rmSync(join(OUT, 'build'), { recursive: true, force: true });
  server.kill('SIGTERM');
}
