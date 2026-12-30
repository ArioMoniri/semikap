#!/usr/bin/env node
/**
 * Records the launch video's raw footage: the real app, driven through five
 * flows on the examples that come with it. Remotion (src/) then cuts it,
 * zooms on the clicks and draws the cursor.
 *
 *   node video/capture.mjs                 # npm run build in the repo root, then record
 *   node video/capture.mjs --no-build      # use the dist/ that is there
 *   node video/capture.mjs --app <dir>     # build and serve another checkout
 *   node video/capture.mjs --only pathology
 *
 * Output: video/public/capture/<scene>.mp4 (30 fps, 2880 × 1800) and
 * video/public/capture/timeline.json (kept ranges, clicks and captions per
 * scene). Both are gitignored; run this script again to make them.
 *
 * The window is 1440 × 900 at 2× pixel density, light theme, no service
 * worker. Frames come from Chrome's screencast (CDP Page.startScreencast).
 * Every request that leaves 127.0.0.1 is refused, so nothing on screen comes
 * from the network. What is on screen is only what ships with the app:
 * the chest CT (Lung-PET-CT-Dx, CC BY 4.0), the colon slide (CPTAC-COAD,
 * CC BY 4.0), the example models, the made-up 24-case results, the made-up
 * study-import files of e2e/fixtures/study-import and the sample monitoring
 * records. No patient data.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);

const APP = resolve(value('--app', join(HERE, '..')));
const OUT = join(HERE, 'public', 'capture');
const FRAMES = join(OUT, 'frames');
const PORT = Number(value('--port', String(20000 + Math.floor(Math.random() * 20000))));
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

class Scene {
  constructor(name, page, cdp) {
    this.name = name;
    this.page = page;
    this.cdp = cdp;
    this.frames = [];
    this.clicks = [];
    this.captions = [];
    this.keep = [];
    this.keeping = null;
    this.t0 = 0;
    this.dir = join(FRAMES, name);
  }

  now() {
    return (Date.now() - this.t0) / 1000;
  }

  async start() {
    rmSync(this.dir, { recursive: true, force: true });
    mkdirSync(this.dir, { recursive: true });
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
      quality: 92,
      maxWidth: VIEWPORT.width * SCALE,
      maxHeight: VIEWPORT.height * SCALE,
      everyNthFrame: 1,
    });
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

  /** Click the middle of `locator`, logging where, so the editor can draw the cursor and zoom there. */
  async click(locator, { zoom = 1.6, pause = 450 } = {}) {
    // Scroll first and let it settle: the editor moves the cursor in the 0.65 s before the click,
    // to where the target is after the scroll.
    const before = await locator.boundingBox();
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    if (before && box && Math.abs(before.y - box.y) > 1) await sleep(500);
    pause = Math.max(pause, 700);
    if (!box) throw new Error(`${this.name}: nothing to click`);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await this.page.mouse.move(x, y, { steps: 8 });
    await sleep(pause);
    this.clicks.push({ t: this.now(), x, y, zoom });
    await this.page.mouse.click(x, y);
  }

  /** Point at `locator` without clicking (file inputs, a field typed in). */
  async point(locator, { zoom = 1.5 } = {}) {
    const box = await locator.boundingBox();
    if (!box) return;
    this.clicks.push({ t: this.now(), x: box.x + box.width / 2, y: box.y + box.height / 2, zoom, press: false });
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
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-movflags', '+faststart',
      join(OUT, `${this.name}.mp4`),
    ]);
    rmSync(this.dir, { recursive: true, force: true });
    // Times in the mp4 start at its first frame.
    const shift = (t) => Math.max(0, t - first);
    return {
      name: this.name,
      video: `capture/${this.name}.mp4`,
      duration: end - first,
      keep: this.keep.map((k) => ({ from: shift(k.from), to: shift(k.to) })).filter((k) => k.to - k.from > 0.05),
      clicks: this.clicks.map((c) => ({ ...c, t: shift(c.t) })),
      captions: this.captions.map((c) => ({ ...c, t: shift(c.t) })),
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

const STUDY_DIR = join(APP, 'e2e', 'fixtures', 'study-import');
const studyFile = (name, mimeType = 'text/csv') => ({ name, mimeType, buffer: readFileSync(join(STUDY_DIR, name)) });

const SCENES = {
  /** 1. Home → the chest CT example → the example model in Review. */
  async review(s, page) {
    await page.goto(`${BASE}/#/home`);
    const home = page.getByRole('main', { name: 'Home' });
    await expectVisible(home.getByRole('heading', { level: 1 }));
    // The viewer starts in the background while Home is read.
    await waitFor(async () => (await page.getByRole('status', { name: 'Study' }).innerText()).includes('No study open'), 90_000).catch(() => {});
    await s.start();
    s.caption('Open a CT and run a model on it');
    await sleep(1500);
    await s.click(home.getByTestId('home-example-ct'));
    const run = page.getByRole('button', { name: 'Run the example model' });
    await s.skip(async () => {
      await expectVisible(run, 60_000);
      await waitFor(async () => (await viewerInk(page)) > 2000, 60_000);
      await sleep(1500);
    });
    await sleep(1200);
    await s.click(run);
    await s.skip(async () => {
      await expectVisible(page.getByRole('tab', { name: 'Export', selected: true }), 120_000);
      await expectVisible(page.getByRole('tabpanel', { name: 'Export' }).getByRole('table').locator('tbody tr'), 60_000);
      await expectVisible(page.getByRole('table', { name: 'Label volumes' }).locator('tbody tr'), 90_000);
      await waitFor(async () => (await page.getByText(/updating/i).count()) === 0, 30_000);
      await sleep(1000);
    });
    s.caption('The mask is drawn in the viewer, with its volume');
    await sleep(3500);
  },

  /** 2. Two models on the 24-case example results, to a verdict. */
  async compare(s, page) {
    const setup = page.getByRole('region', { name: 'New comparison', exact: true });
    await page.goto(`${BASE}/#/evaluate`);
    const list = page.getByRole('button', { name: 'Compare two models' });
    await expectVisible(list);
    await s.start();
    s.caption('Compare two models on the same cases');
    await sleep(900);
    await s.click(list);
    await s.click(setup.getByRole('radio', { name: /^Segmentation/ }), { zoom: 1.4, pause: 350 });
    await s.click(setup.getByRole('button', { name: /^Next: choose the cases/ }), { zoom: 1.4, pause: 300 });
    await s.click(setup.getByRole('radio', { name: /^Import results/ }), { zoom: 1.4, pause: 350 });
    await s.click(setup.getByRole('button', { name: 'Load example' }), { zoom: 1.5 });
    await expectVisible(setup.getByRole('combobox', { name: 'Results to compare' }));
    await sleep(900);
    await s.click(setup.getByRole('button', { name: /^Next: choose the models/ }), { zoom: 1.4, pause: 300 });
    await s.click(setup.getByRole('checkbox', { name: /^nnUNet-3d/ }), { zoom: 1.4, pause: 300 });
    await s.click(setup.getByRole('checkbox', { name: /^UNet-baseline/ }), { zoom: 1.4, pause: 300 });
    await sleep(600);
    await s.click(setup.getByRole('button', { name: /^Next: review and run/ }), { zoom: 1.4, pause: 300 });
    await sleep(500);
    await s.click(setup.getByRole('button', { name: /^Run comparison/ }), { zoom: 1.4 });
    await s.skip(() => expectVisible(page.getByTestId('verdict-sentence'), 60_000), { lead: 0.2, tail: 0.6 });
    s.caption('A paired test on 24 cases, with the answer in one sentence');
    const verdict = page.getByTestId('verdict-sentence').first();
    await s.point(verdict, { zoom: 1.35 });
    await sleep(4000);
  },

  /** 3. The colon slide, the tissue model, then turn and mirror. */
  async pathology(s, page) {
    await page.goto(`${BASE}/#/review/pathology/open`);
    const viewer = page.getByRole('region', { name: 'Whole-slide viewer' });
    const open = viewer.getByRole('button', { name: 'Open the example' });
    await expectVisible(open);
    await s.start();
    s.caption('Pathology: a whole slide, on this computer');
    await sleep(900);
    await s.click(open);
    const panel = page.getByRole('complementary', { name: 'Pathology panel' });
    const row = panel.getByTestId('example-row');
    await s.skip(async () => {
      await waitFor(async () => (await page.getByRole('status', { name: 'Slide metadata' }).innerText()).includes('colon_he_cptac_coad'), 60_000);
      await sleep(2500);
    });
    await sleep(600);
    await s.click(row.getByRole('button', { name: 'Run on whole slide' }));
    await s.skip(async () => {
      await expectVisible(panel.getByRole('tab', { name: 'Export', selected: true }), 120_000);
      await sleep(1500);
    });
    s.caption('The tissue model paints the tissue green');
    await sleep(2200);
    const tools = page.getByRole('toolbar', { name: 'Slide tools' });
    const turn = tools.getByRole('button', { name: 'Turn right' });
    if ((await turn.count()) > 0) {
      s.caption('Turn and mirror the slide; the mask stays on the tissue');
      // Each turn redraws every tile, slowly in this software renderer: the redraw is cut.
      await s.click(turn, { zoom: 1.25 });
      await s.skip(() => sleep(2600), { lead: 0.5, tail: 0.3 });
      await sleep(1500);
      await s.click(tools.getByRole('button', { name: 'Mirror' }), { zoom: 1.25 });
      await s.skip(() => sleep(2600), { lead: 0.5, tail: 0.3 });
      await sleep(2200);
    } else {
      console.warn('pathology: no Turn right button in this build; the scene ends after the run.');
      await sleep(1500);
    }
  },

  /** 4. Product evaluation: import, lock the plan, open results. */
  async study(s, page) {
    await page.goto(`${BASE}/#/evaluate/study`);
    await expectVisible(page.getByRole('heading', { name: 'Product evaluation', level: 1 }));
    await s.start();
    s.caption('Evaluate a product on your own cases');
    await sleep(1000);
    const cases = page.getByTestId('study-cases');
    await s.point(cases.locator('xpath=..'));
    await sleep(500);
    await cases.setInputFiles(studyFile('cases.csv'));
    await sleep(900);
    const reference = page.getByTestId('study-reference');
    await expectVisible(reference.locator('xpath=..'));
    await s.point(reference.locator('xpath=..'));
    await sleep(500);
    await reference.setInputFiles(studyFile('reference.tsv', 'text/tab-separated-values'));
    await sleep(900);
    const outputs = page.getByLabel('Outputs of product 1');
    await s.point(outputs.locator('xpath=..'));
    await sleep(500);
    await outputs.setInputFiles(studyFile('product-a.csv'));
    await expectVisible(page.getByTestId('same-exams-report'));
    s.caption('Data checks first: no result is shown before the plan is locked');
    await sleep(2500);
    const startPlan = page.getByRole('button', { name: 'Start the analysis plan' });
    if ((await startPlan.count()) === 0) {
      console.warn('study: no analysis plan in this build; the scene ends after the import.');
      await sleep(2000);
      return;
    }
    await s.click(startPlan, { zoom: 1.4 });
    const plan = page.getByTestId('study-plan');
    await expectVisible(plan);
    await sleep(500);
    const fields = [
      ['Title', 'Head CT triage, local check'],
      ['Intended use', 'Flag head CT with suspected bleeding for priority reading.'],
      ['Population', 'Adults seen in the emergency department'],
      ['Sites', 'site-a'],
      ['Threshold for Product A', '0.5'],
    ];
    for (const [label, text] of fields) {
      const field = plan.getByLabel(label);
      await field.scrollIntoViewIfNeeded();
      await s.click(field, { zoom: 1.3, pause: 200 });
      // Typed at reading speed only where it is short; the rest is filled.
      if (text.length <= 12) await field.pressSequentially(text, { delay: 45 });
      else await field.fill(text);
      await sleep(250);
    }
    s.caption('Lock the plan, then open the results');
    const lock = page.getByRole('button', { name: 'Lock the plan' });
    await s.click(lock, { zoom: 1.4 });
    const dialog = page.getByRole('alertdialog', { name: 'Lock the analysis plan?' });
    await expectVisible(dialog);
    // The confirm button arms itself after a moment.
    await sleep(900);
    await s.click(dialog.getByRole('button', { name: 'Lock plan' }), { zoom: 1.4 });
    await expectVisible(page.getByTestId('plan-versions'));
    await sleep(1000);
    await s.click(page.getByRole('button', { name: 'Open results' }), { zoom: 1.4 });
    await expectVisible(page.getByTestId('study-results'));
    await sleep(2800);
  },

  /** 5. Monitor › Overview with the sample records. */
  async monitor(s, page) {
    await page.goto(`${BASE}/#/monitor/overview`);
    const panel = page.getByTestId('monitoring-panel');
    const sample = panel.getByRole('button', { name: 'Use the sample records' });
    await expectVisible(sample);
    await s.start();
    s.caption('Monitor a model in use, month by month');
    await sleep(900);
    await s.click(sample);
    await waitFor(async () => (await panel.innerText()).includes('200 exams'), 30_000);
    await sleep(800);
    const row = page.getByTestId('monitor-overview-row').first();
    await s.point(row.getByTestId('monitor-status'), { zoom: 1.4 });
    await sleep(4000);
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
  server.kill('SIGTERM');
}
