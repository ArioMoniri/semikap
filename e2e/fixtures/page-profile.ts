import type { APIRequestContext, Page } from '@playwright/test';

/**
 * A CPU profile of the page's main thread (the app and the same-origin
 * viewer frame share it), to say which functions a long task ran (#240).
 * Function positions are mapped back to the sources through the build's own
 * source maps, fetched from the test server. Test-side only: the app is not
 * changed.
 */

interface ProfileNode {
  id: number;
  parent?: number;
  children?: number[];
  callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number };
}
interface CpuProfile {
  nodes: ProfileNode[];
  startTime: number;
  endTime: number;
  samples: number[];
  timeDeltas: number[];
}

export interface PageProfile {
  /** Stop and return the profile, with the page's performance.now() at the profile's start (its time 0). */
  stop(): Promise<{ profile: CpuProfile; startNow: number }>;
}

export async function startPageProfile(page: Page, intervalUs = 1000): Promise<PageProfile> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: intervalUs });
  await cdp.send('Profiler.start');
  // The profile's clock is not the page's: a function of a known name runs
  // for a few ms at a known page time, and its samples in the profile tie
  // the two clocks together.
  const markAt = await page.evaluate(() => {
    const at = performance.now();
    (function e2eProfileClockMark() {
      while (performance.now() < at + 8) {
        /* busy, to be sampled */
      }
    })();
    return at;
  });
  return {
    async stop() {
      const { profile } = (await cdp.send('Profiler.stop')) as unknown as { profile: CpuProfile };
      await cdp.detach().catch(() => undefined);
      const mark = new Set(profile.nodes.filter((n) => n.callFrame.functionName === 'e2eProfileClockMark').map((n) => n.id));
      let t = 0;
      let first: number | null = null;
      for (let i = 0; i < profile.samples.length && first === null; i++) {
        t += profile.timeDeltas[i]!;
        if (mark.has(profile.samples[i]!)) first = t;
      }
      // Profile time 0 in page time: the mark's first sample is (about) its start.
      return { profile, startNow: first === null ? markAt : markAt - first / 1000 };
    },
  };
}

// ---- source maps (only what the lookup needs) ----

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/** Per generated line: [generated column, source, original line, original column, name?] segments. */
type Segment = [number, number, number, number, number | undefined];
interface SourceMap {
  sources: string[];
  names: string[];
  lines: Segment[][];
}

function decodeMap(raw: { sources: string[]; names: string[]; mappings: string }): SourceMap {
  const lines: Segment[][] = [];
  let src = 0;
  let oLine = 0;
  let oCol = 0;
  let name = 0;
  for (const line of raw.mappings.split(';')) {
    const segs: Segment[] = [];
    let gCol = 0;
    for (const seg of line.split(',')) {
      if (!seg) continue;
      const v: number[] = [];
      let shift = 0;
      let value = 0;
      for (const c of seg) {
        const d = B64_INDEX.get(c)!;
        value += (d & 31) << shift;
        if (d & 32) shift += 5;
        else {
          v.push(value & 1 ? -(value >>> 1) : value >>> 1);
          value = 0;
          shift = 0;
        }
      }
      gCol += v[0]!;
      if (v.length >= 4) {
        src += v[1]!;
        oLine += v[2]!;
        oCol += v[3]!;
        if (v.length >= 5) name += v[4]!;
        segs.push([gCol, src, oLine, oCol, v.length >= 5 ? name : undefined]);
      }
    }
    lines.push(segs);
  }
  return { sources: raw.sources, names: raw.names, lines };
}

function lookup(map: SourceMap, line: number, col: number): string | null {
  const segs = map.lines[line];
  if (!segs?.length) return null;
  let lo = 0;
  let hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid]![0] <= col) lo = mid;
    else hi = mid - 1;
  }
  const s = segs[lo]!;
  const source = (map.sources[s[1]] ?? '?').replace(/^(\.\.\/)+/, '').replace(/^.*node_modules\//, 'node_modules/');
  return `${source}:${s[2] + 1}`;
}

/**
 * What ran during each window (a long task), by function: the most
 * samples first. `self` counts the function at the top of the stack
 * ((garbage collector), (program) included); `app` counts, once per sample,
 * every frame of the app's own bundles (/assets/), as source file:line.
 */
export async function summariseWindows(
  request: APIRequestContext,
  baseURL: string,
  { profile, startNow }: { profile: CpuProfile; startNow: number },
  windows: { start: number; duration: number }[]
): Promise<{ start: number; duration: number; samples: number; self: [string, number][]; app: [string, number][]; viewer: [string, number][] }[]> {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map<number, number>();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const times: number[] = [];
  let t = 0;
  for (const d of profile.timeDeltas) times.push(startNow + (t += d) / 1000);

  const maps = new Map<string, Promise<SourceMap | null>>();
  const mapOf = (url: string) => {
    if (!maps.has(url)) {
      maps.set(
        url,
        request
          .get(new URL(`${new URL(url).pathname}.map`, baseURL).toString())
          .then(async (r) => (r.ok() ? decodeMap(await r.json()) : null))
          .catch(() => null)
      );
    }
    return maps.get(url)!;
  };
  const label = async (n: ProfileNode): Promise<string> => {
    const f = n.callFrame;
    const name = f.functionName || '(anonymous)';
    if (!f.url) return name;
    const m = /\/(assets|ohif)\//.test(f.url) ? await mapOf(f.url) : null;
    const at = m ? lookup(m, f.lineNumber, f.columnNumber) : null;
    return `${name} ${at ?? `${f.url.split('/').pop()}:${f.lineNumber + 1}:${f.columnNumber + 1}`}`;
  };
  const labels = new Map<number, Promise<string>>();
  const labelOf = (id: number) => {
    if (!labels.has(id)) labels.set(id, label(byId.get(id)!));
    return labels.get(id)!;
  };

  const out = [];
  for (const w of windows) {
    const self = new Map<string, number>();
    const app = new Map<string, number>();
    const viewer = new Map<string, number>();
    let samples = 0;
    for (let i = 0; i < profile.samples.length; i++) {
      const at = times[i]!;
      if (at < w.start || at > w.start + w.duration) continue;
      samples++;
      const leaf = profile.samples[i]!;
      const leafLabel = await labelOf(leaf);
      self.set(leafLabel, (self.get(leafLabel) ?? 0) + 1);
      const seenApp = new Set<string>();
      const seenViewer = new Set<string>();
      for (let id: number | undefined = leaf; id !== undefined; id = parent.get(id)) {
        const url = byId.get(id)!.callFrame.url;
        if (!/\/(assets|ohif)\//.test(url)) continue;
        const l = await labelOf(id);
        if (url.includes('/assets/')) seenApp.add(l);
        else seenViewer.add(l);
      }
      for (const l of seenApp) app.set(l, (app.get(l) ?? 0) + 1);
      for (const l of seenViewer) viewer.set(l, (viewer.get(l) ?? 0) + 1);
    }
    const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
    out.push({ start: w.start, duration: w.duration, samples, self: top(self, 12), app: top(app, 25), viewer: top(viewer, 8) });
  }
  return out;
}
