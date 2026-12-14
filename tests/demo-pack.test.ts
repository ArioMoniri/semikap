/**
 * "Save everything for a demo" (issue #142): one action that saves the
 * viewer, the model runtime and every example on this device. The plan
 * (what it saves, and its size from offline-pack.json and the examples'
 * listed sizes), the run (one item after the other, progress, a failure that
 * does not stop the rest, Cancel) and the controller both buttons share (a
 * second click while it runs starts nothing new; "Try again" on one item
 * saves only that one).
 */
import { describe, expect, it, vi } from 'vitest';
import { EXAMPLES, ExampleDownloadError, type DownloadProgress } from '../src/lib/fs/examples';
import { STORAGE_FULL, formatMegabytes, type OfflinePack, type PackPart, type PartBytes, type PackStatus } from '../src/lib/offline/assets';
import {
  DEMO_READY,
  DEMO_STOPPED,
  demoController,
  demoFraction,
  demoHelper,
  demoSummary,
  demoTotal,
  itemStatusText,
  planDemo,
  runDemo,
  settingsSizeLine,
  type DemoDeps,
  type DemoEnv,
  type DemoItem,
  type DemoSnapshot,
} from '../src/lib/offline/demo-pack';

const PACK: OfflinePack = {
  viewer: [
    { url: 'ohif/index.html', size: 1_000_000 },
    { url: 'ohif/app.js', size: 49_000_000 },
  ],
  runtime: [{ url: 'assets/ort-wasm-x.wasm', size: 26_000_000 }],
  foundation: [{ url: 'assets/transformers.web-x.js', size: 500_000 }],
};

const none = (pack: OfflinePack): Record<PackPart, PartBytes> => ({
  viewer: { kept: 0, total: pack.viewer.reduce((s, f) => s + f.size, 0) },
  runtime: { kept: 0, total: pack.runtime.reduce((s, f) => s + f.size, 0) },
  foundation: { kept: 0, total: pack.foundation.reduce((s, f) => s + f.size, 0) },
});

const nothingSaved = () => new Map<string, number | null>(EXAMPLES.flatMap((e) => e.files.map((f) => [f.name, null] as const)));

/** Bytes of every example file, each file once (two examples share the head CT angiogram). */
const exampleBytes = () => {
  const seen = new Map<string, number>();
  for (const e of EXAMPLES) for (const f of e.files) seen.set(f.name, f.bytes);
  return [...seen.values()].reduce((a, b) => a + b, 0);
};

describe('planDemo', () => {
  it('lists the viewer, the model runtime and each example, with sizes from the pack and the example list', () => {
    const plan = planDemo({ pack: PACK, parts: none(PACK), saved: nothingSaved(), desktop: false });
    expect(plan.items.map((i) => i.label)).toEqual(['Viewer', 'Model runtime', ...EXAMPLES.map((e) => e.name)]);
    expect(plan.items[0]!.total).toBe(50_000_000);
    // The foundation model runtime is part of "model runtime": "Offline use: ready" needs it too.
    expect(plan.items[1]!.total).toBe(26_500_000);
    // A file two examples share counts once.
    expect(demoTotal(plan.items)).toBe(76_500_000 + exampleBytes());
    // The example that comes with the app has nothing to save.
    const shipped = plan.items.find((i) => i.id === EXAMPLES[0]!.id)!;
    expect(shipped).toMatchObject({ total: 0, state: 'saved', included: 'Comes with the app' });
    expect(plan.items.filter((i) => i.state === 'waiting')).toHaveLength(2 + EXAMPLES.length - 1);
  });

  it('marks what is already kept as saved, and counts what is partly kept', () => {
    const parts = none(PACK);
    parts.viewer.kept = 1_000_000;
    parts.runtime.kept = 26_000_000;
    parts.foundation.kept = 500_000;
    const saved = nothingSaved();
    for (const f of EXAMPLES.find((e) => e.id === 'avm-threshold')!.files) saved.set(f.name, f.bytes);
    const plan = planDemo({ pack: PACK, parts, saved, desktop: false });
    expect(plan.items[0]).toMatchObject({ state: 'waiting', done: 1_000_000 });
    expect(plan.items[1]).toMatchObject({ state: 'saved', done: 26_500_000 });
    expect(plan.items.find((i) => i.id === 'avm-threshold')!.state).toBe('saved');
    // The second model shares the image: only its own model files are left.
    const second = plan.items.find((i) => i.id === 'avm-vessel-bandpass-model')!;
    expect(second.state).toBe('waiting');
    expect(second.total).toBe(462 + 547);
  });

  it('in the desktop app the viewer and runtime come with the app: only the examples are saved', () => {
    const plan = planDemo({ pack: null, parts: null, saved: nothingSaved(), desktop: true });
    expect(plan.items[0]).toMatchObject({ label: 'Viewer', state: 'saved', total: 0, included: 'Comes with the desktop app' });
    expect(plan.items[1]).toMatchObject({ label: 'Model runtime', state: 'saved', total: 0, included: 'Comes with the desktop app' });
    expect(demoTotal(plan.items)).toBe(exampleBytes());
    expect(demoHelper(plan)).toBe(
      `Saves all examples on this device (${formatMegabytes(exampleBytes())}). The viewer and model runtime come with the desktop app.`,
    );
  });

  it('says what is left in the helper once part of it is kept (review of #203)', () => {
    const parts = none(PACK);
    parts.viewer.kept = 50_000_000;
    parts.runtime.kept = 26_000_000;
    parts.foundation.kept = 500_000;
    const plan = planDemo({ pack: PACK, parts, saved: nothingSaved(), desktop: false });
    expect(demoHelper(plan)).toBe(
      `Saves the viewer, the model runtime and all examples on this device (${formatMegabytes(76_500_000 + exampleBytes())}, ${formatMegabytes(exampleBytes())} still to download). Then it works without a network.`,
    );
  });

  it('a little left is said in KB, never "0 MB still to download"', () => {
    const saved = new Map(nothingSaved());
    for (const k of saved.keys()) saved.set(k, 1);
    saved.set('threshold_seg.onnx', null);
    saved.set('threshold_seg.json', null);
    const parts = none(PACK);
    for (const p of ['viewer', 'runtime', 'foundation'] as const) parts[p].kept = parts[p].total;
    expect(demoHelper(planDemo({ pack: PACK, parts, saved, desktop: false }))).toContain('1 KB still to download');
  });

  it('Settings says both sizes in one short line: what each button still downloads', () => {
    expect(settingsSizeLine(76_500_000, 89_000_000)).toBe('Viewer and runtime 77 MB; with all examples 89 MB.');
    expect(settingsSizeLine(400_000, 12_900_000)).toBe('Viewer and runtime 0.4 MB; with all examples 13 MB.');
  });

  it('says the total in the helper', () => {
    const plan = planDemo({ pack: PACK, parts: none(PACK), saved: nothingSaved(), desktop: false });
    expect(demoHelper(plan)).toBe(
      `Saves the viewer, the model runtime and all examples on this device (${formatMegabytes(76_500_000 + exampleBytes())}). Then it works without a network.`,
    );
  });
});

/** Deps that save everything at once, recording what was asked for. */
function fakeDeps(o: { fail?: Record<string, unknown>; slow?: boolean } = {}) {
  const asked: string[] = [];
  /** Items saved so far: the next plan reads them as kept. */
  const kept = new Set<string>();
  const deps: DemoDeps = {
    warm: async (parts, { onProgress, signal }) => {
      const key = parts.join('+');
      asked.push(key);
      onProgress({ done: 0, total: 100 });
      if (o.slow) await new Promise<void>((r, j) => signal.addEventListener('abort', () => j(new Error('Cancelled.'))));
      if (o.fail?.[key]) throw o.fail[key];
      onProgress({ done: 100, total: 100 });
      const status: PackStatus = { viewer: false, runtime: false, foundation: false };
      for (const p of parts) status[p] = o.fail?.[`${key}:not-kept`] ? false : true;
      if (status[parts[0]!]) kept.add(parts[0] === 'viewer' ? 'viewer' : 'runtime');
      return status;
    },
    download: async (id, { onProgress }) => {
      asked.push(id);
      if (o.fail?.[id]) throw o.fail[id];
      const p: DownloadProgress = { loaded: 10, total: 10, dataMs: 0, stalled: false };
      onProgress(p);
      kept.add(id);
      return 'done';
    },
    online: () => true,
  };
  return { deps, asked, kept };
}

const freshItems = () => planDemo({ pack: PACK, parts: none(PACK), saved: nothingSaved(), desktop: false }).items;

describe('runDemo', () => {
  it('saves each item in order and ends ready', async () => {
    const { deps, asked } = fakeDeps();
    const seen: number[] = [];
    const result = await runDemo(freshItems(), deps, { signal: new AbortController().signal, onChange: (items) => seen.push(demoFraction(items)) });
    expect(result.outcome).toBe('ready');
    expect(asked).toEqual(['viewer', 'runtime+foundation', ...EXAMPLES.slice(1).map((e) => e.id)]);
    expect(result.items.every((i) => i.state === 'saved')).toBe(true);
    // Progress only goes up, and ends at 1.
    expect(seen.every((f, i) => i === 0 || f >= seen[i - 1]!)).toBe(true);
    expect(seen.at(-1)).toBe(1);
  });

  it('one item that fails does not stop the rest, and says which one and why', async () => {
    const { deps, asked } = fakeDeps({ fail: { 'avm-threshold': new ExampleDownloadError({ kind: 'server', status: 500 }) } });
    const result = await runDemo(freshItems(), deps, { signal: new AbortController().signal, onChange: () => undefined });
    expect(result.outcome).toBe('partial');
    expect(asked).toContain('liver-vessel-band-model');
    const failed = result.items.filter((i) => i.state === 'failed');
    expect(failed.map((i) => i.id)).toEqual(['avm-threshold']);
    expect(failed[0]!.failure).toBe('The download server answered 500. Try again later, or use the example that comes with the app.');
    expect(demoSummary(result.items)).toBe('Head CT angiogram could not be saved. Try it again below.');
  });

  it('a quota error says storage is full, for the viewer and for an example', async () => {
    const quota = Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
    const { deps } = fakeDeps({
      fail: { viewer: quota, 'brain-mr-mni': new ExampleDownloadError({ kind: 'storage', bytes: 4_336_029 }) },
    });
    const result = await runDemo(freshItems(), deps, { signal: new AbortController().signal, onChange: () => undefined });
    const by = (id: string) => result.items.find((i) => i.id === id)!;
    expect(by('viewer')).toMatchObject({ state: 'failed', failure: STORAGE_FULL });
    expect(by('brain-mr-mni').failure).toBe('Not enough browser storage. This example needs 4.1 MB.');
    expect(demoSummary(result.items)).toBe('2 items could not be saved. Try each one again below.');
  });

  it('a part the service worker did not keep is a storage failure', async () => {
    const { deps } = fakeDeps({ fail: { 'viewer:not-kept': true } });
    const result = await runDemo(freshItems(), deps, { signal: new AbortController().signal, onChange: () => undefined });
    expect(result.items[0]).toMatchObject({ state: 'failed', failure: STORAGE_FULL });
  });

  it('never puts a file name or address in a failure', async () => {
    const { deps } = fakeDeps({ fail: { viewer: new Error('Could not download ohif/app.js (HTTP 503).') } });
    const result = await runDemo(freshItems(), deps, { signal: new AbortController().signal, onChange: () => undefined });
    const text = result.items[0]!.failure!;
    expect(text).not.toMatch(/ohif|\.js|http/i);
    expect(text).toBe("Could not download it from this app's own site. Try again.");
  });

  it('Cancel stops at once; what was saved stays saved and the rest is not started', async () => {
    const { deps, asked } = fakeDeps({ slow: true });
    const ctl = new AbortController();
    const running = runDemo(freshItems(), deps, { signal: ctl.signal, onChange: () => undefined });
    await Promise.resolve();
    ctl.abort();
    const result = await running;
    expect(result.outcome).toBe('stopped');
    expect(asked).toEqual(['viewer']);
    expect(result.items[0]!.state).toBe('stopped');
    expect(result.items.slice(1).filter((i) => i.state !== 'saved').every((i) => i.state === 'stopped')).toBe(true);
  });

  it('the bar of a partly saved example starts where it is, never lower (review of #203)', async () => {
    const items = freshItems().map((i) => (i.id === 'avm-threshold' ? { ...i, done: 474_370 } : i));
    const { deps } = fakeDeps();
    const seen: number[] = [];
    await runDemo(items, { ...deps, download: async (id, o) => {
      o.onProgress({ loaded: 0, total: 841, dataMs: 0, stalled: false });
      o.onProgress({ loaded: 310, total: 841, dataMs: 0, stalled: false });
      return 'done';
    } }, {
      signal: new AbortController().signal,
      only: ['avm-threshold'],
      onChange: (next) => seen.push(next.find((i) => i.id === 'avm-threshold')!.done),
    });
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(474_370);
  });

  it('with `only`, saves just that item', async () => {
    const { deps, asked } = fakeDeps();
    const result = await runDemo(freshItems(), deps, { signal: new AbortController().signal, only: ['brain-mr-mni'], onChange: () => undefined });
    expect(asked).toEqual(['brain-mr-mni']);
    expect(result.items.find((i) => i.id === 'brain-mr-mni')!.state).toBe('saved');
  });
});

describe('item text', () => {
  const item = (o: Partial<DemoItem>): DemoItem => ({ id: 'x', kind: 'example', label: 'X', total: 2_000_000, done: 0, state: 'waiting', ...o });
  it('is short and plain', () => {
    expect(itemStatusText(item({ state: 'saved' }))).toBe('Saved');
    expect(itemStatusText(item({ state: 'saved', included: 'Comes with the app' }))).toBe('Comes with the app');
    expect(itemStatusText(item({ state: 'waiting' }))).toBe('Waiting, 2 MB');
    expect(itemStatusText(item({ state: 'saving', done: 1_000_000 }))).toBe('1 MB of 2 MB');
    // Small sizes in KB, never "0 MB"; nothing of its own to download: no size.
    expect(itemStatusText(item({ state: 'waiting', total: 1_009 }))).toBe('Waiting, 1 KB');
    expect(itemStatusText(item({ state: 'saving', total: 475_211, done: 0 }))).toBe('0 KB of 475 KB');
    expect(itemStatusText(item({ state: 'waiting', total: 0 }))).toBe('Waiting');
    expect(itemStatusText(item({ state: 'stopped' }))).toBe('Not saved');
    expect(itemStatusText(item({ state: 'failed', failure: 'No.' }))).toBe('No.');
    expect(DEMO_READY).toBe('Demo ready. Works without a network.');
    // One wording with "Make available offline" (review of #203).
    expect(DEMO_STOPPED).toBe('Stopped. What was downloaded is kept.');
  });
});

describe('demoController', () => {
  function env({ deps, kept }: ReturnType<typeof fakeDeps>): DemoEnv & { plans: number } {
    const e = {
      ...deps,
      plans: 0,
      plan: async () => {
        e.plans++;
        const plan = planDemo({ pack: PACK, parts: none(PACK), saved: nothingSaved(), desktop: false });
        return { ...plan, items: plan.items.map((i) => (kept.has(i.id) ? { ...i, state: 'saved' as const, done: i.total } : i)) };
      },
      freeStorage: async () => null,
    };
    return e;
  }

  it('a second click while it runs starts nothing new', async () => {
    const fake = fakeDeps();
    const { asked } = fake;
    const snaps: DemoSnapshot[] = [];
    const c = demoController(env(fake), (s) => snaps.push(s));
    const a = c.start();
    const b = c.start();
    expect(b).toBe(a);
    await Promise.all([a, b]);
    expect(asked.filter((x) => x === 'viewer')).toHaveLength(1);
    expect(snaps.at(-1)).toMatchObject({ running: false, outcome: 'ready' });
    expect(snaps.some((s) => s.running)).toBe(true);
  });

  it('"Try again" on one item saves only it and keeps the other failures', async () => {
    const fail: Record<string, unknown> = {
      'avm-threshold': new ExampleDownloadError({ kind: 'server', status: 500 }),
      'brain-mr-mni': new ExampleDownloadError({ kind: 'server', status: 500 }),
    };
    const fake = fakeDeps({ fail });
    const { asked } = fake;
    let last: DemoSnapshot | null = null;
    const c = demoController(env(fake), (s) => (last = s));
    await c.start();
    expect(last!.outcome).toBe('partial');
    delete fail['avm-threshold'];
    asked.length = 0;
    await c.start(['avm-threshold']);
    expect(asked).toEqual(['avm-threshold']);
    const items = last!.items!;
    expect(items.find((i) => i.id === 'avm-threshold')!.state).toBe('saved');
    expect(items.find((i) => i.id === 'brain-mr-mni')!.state).toBe('failed');
    expect(last!.outcome).toBe('partial');
    delete fail['brain-mr-mni'];
    await c.start(['brain-mr-mni']);
    expect(last!.outcome).toBe('ready');
  });

  it('a full run starts every row afresh: no failure of the last run shows while it runs', async () => {
    const fail: Record<string, unknown> = { 'brain-mr-mni': new ExampleDownloadError({ kind: 'server', status: 404 }) };
    const fake = fakeDeps({ fail });
    const snaps: DemoSnapshot[] = [];
    const c = demoController(env(fake), (s) => snaps.push(s));
    await c.start();
    expect(snaps.at(-1)!.outcome).toBe('partial');
    delete fail['brain-mr-mni'];
    snaps.length = 0;
    await c.start();
    const during = snaps.filter((s) => s.running && s.items);
    expect(during.length).toBeGreaterThan(0);
    for (const s of during) expect(s.items!.filter((i) => i.state === 'failed')).toEqual([]);
    expect(snaps.at(-1)!.outcome).toBe('ready');
  });

  it('a plan read later never replaces one read after it (load race)', async () => {
    const fake = fakeDeps();
    const base = env(fake);
    const resolvers: ((p: ReturnType<typeof planDemo>) => void)[] = [];
    const e = { ...base, plan: () => new Promise<ReturnType<typeof planDemo>>((r) => resolvers.push(r)) };
    let last: DemoSnapshot | null = null;
    const c = demoController(e, (s) => (last = s));
    const first = c.load();
    const second = c.load();
    const old = planDemo({ pack: PACK, parts: none(PACK), saved: nothingSaved(), desktop: false });
    const saved = new Map(nothingSaved());
    for (const k of saved.keys()) saved.set(k, 1);
    const fresh = planDemo({ pack: PACK, parts: none(PACK), saved, desktop: false });
    resolvers[1]!(fresh);
    await second;
    resolvers[0]!(old);
    await first;
    expect(last!.items!.filter((i) => i.kind === 'example').every((i) => i.state === 'saved')).toBe(true);
  });

  it('stop() cancels the run in progress', async () => {
    let last: DemoSnapshot | null = null;
    const c = demoController(env(fakeDeps({ slow: true })), (s) => (last = s));
    const run = c.start();
    await vi.waitFor(() => expect(last!.running).toBe(true));
    c.stop();
    await run;
    expect(last!).toMatchObject({ running: false, outcome: 'stopped' });
  });

  it('warns before it starts when the browser says there is too little room', async () => {
    const e = { ...env(fakeDeps()), freeStorage: async () => 10_000_000 };
    const warnings: (string | null)[] = [];
    await demoController(e, (s) => warnings.push(s.warning)).start();
    expect(warnings.find((w) => w !== null)).toMatch(/about 10 MB free for this site/);
  });
});

