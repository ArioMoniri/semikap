/**
 * Turns capture/timeline.json (per scene, in seconds of its raw recording:
 * the kept ranges, the pointer's path, the clicks, the zoom targets and the
 * captions) into the edit: clips on the output timeline, the camera's
 * keyframes, the cursor and the click ripples.
 */
import raw from '../public/capture/timeline.json';
import edit from './edit.json';

export const FPS = 30;
/** The app's window in CSS pixels, as recorded (at 2× density). */
export const APP = { width: 1440, height: 900 };
/** The canvas, and the app's window on it: 1440 × 900 shown at 1408 × 880, under a 34 px title bar. */
export const W = 1920;
export const H = 1080;
export const BAR = 34;
export const WIN = { x: 256, y: 30, width: 1408, height: 880 };
export const K = WIN.width / APP.width;
/** Where a point of the app is on the canvas. */
export const onCanvas = (x: number, y: number) => ({ x: WIN.x + x * K, y: WIN.y + BAR + y * K });

interface Point {
  t: number;
  x: number;
  y: number;
}

interface Zoom {
  t: number;
  until: number;
  x: number;
  y: number;
  s: number;
}

interface RawScene {
  name: string;
  video: string;
  duration: number;
  keep: { from: number; to: number }[];
  pointer: Point[];
  clicks: Point[];
  zooms: Zoom[];
  captions: { t: number; text: string }[];
}

export interface Clip {
  /** Source seconds. */
  from: number;
  to: number;
  rate: number;
  /** Output frames, from the scene's start. */
  start: number;
  frames: number;
}

export interface Scene {
  name: string;
  clips: Clip[];
  frames: number;
  /** Output seconds from the scene's start, from here on. */
  clicks: Point[];
  zooms: Zoom[];
  captions: { t: number; text: string }[];
  /** Source seconds at output second `t`. */
  source(t: number): number;
  pointer: Point[];
}

/** Playback rate per scene (edit.json): waits are already cut; long reads play a little faster. */
const RATE: Record<string, number> = edit.rate;
const ORDER: string[] = edit.order;

function build(s: RawScene): Scene {
  const rate = RATE[s.name] ?? 1;
  let start = 0;
  const clips: Clip[] = s.keep.map((k) => {
    const frames = Math.max(1, Math.round(((k.to - k.from) / rate) * FPS));
    const c = { from: k.from, to: k.to, rate, start, frames };
    start += frames;
    return c;
  });
  /** Output seconds of source time `t`; a time in a cut goes to the next clip's start. */
  const map = (t: number): number => {
    for (const c of clips) {
      if (t < c.from) return c.start / FPS;
      if (t <= c.to + 0.02) return c.start / FPS + (t - c.from) / c.rate;
    }
    return start / FPS;
  };
  const source = (t: number): number => {
    const f = t * FPS;
    for (const c of clips) if (f < c.start + c.frames) return c.from + (Math.max(0, f - c.start) / FPS) * c.rate;
    const last = clips[clips.length - 1]!;
    return last.to;
  };
  return {
    name: s.name,
    clips,
    frames: start,
    clicks: s.clicks.map((c) => ({ ...c, t: map(c.t) })),
    // A zoom ends where its clip ends: after a cut the screen is another one.
    zooms: s.zooms.map((z) => {
      const t = map(z.t);
      const clip = clips.find((c) => t * FPS < c.start + c.frames);
      const clipEnd = clip ? (clip.start + clip.frames) / FPS : start / FPS;
      return { ...z, t, until: Math.min(map(z.until), clipEnd - 0.1) };
    }).filter((z) => z.until > z.t),
    captions: s.captions.map((c) => ({ ...c, t: map(c.t) })),
    source,
    pointer: s.pointer,
  };
}

const data = raw as unknown as Record<string, RawScene>;
export const SCENES: Scene[] = ORDER.filter((n) => data[n]).map((n) => build(data[n]!));

// ---------------------------------------------------------------------------
// Easing
// ---------------------------------------------------------------------------

/** Ease in and out (quintic smootherstep): no jolt at either end. */
export const ease = (u: number) => {
  const v = Math.min(1, Math.max(0, u));
  return v * v * v * (v * (v * 6 - 15) + 10);
};

// ---------------------------------------------------------------------------
// Camera: zoom targets → keyframes
// ---------------------------------------------------------------------------

export interface Cam {
  s: number;
  /** The point of the canvas at the middle of the view. */
  x: number;
  y: number;
}

interface Key extends Cam {
  t: number;
}

export const HOME: Cam = { s: 1, x: W / 2, y: H / 2 };

/** The view at zoom `s` centred on app point (x, y), kept inside the canvas. */
function target(s: number, x: number, y: number): Cam {
  const p = onCanvas(x, y);
  const hw = W / (2 * s);
  const hh = H / (2 * s);
  return { s, x: Math.min(W - hw, Math.max(hw, p.x)), y: Math.min(H - hh, Math.max(hh, p.y)) };
}
const IN = 0.75;
const OUT = 0.8;
/** Zooms closer than this pan from one to the next instead of going out between. */
const CHAIN = 1.1;

export function cameraKeys(scene: Scene): Key[] {
  const end = scene.frames / FPS;
  const zooms = scene.zooms.filter((z) => z.s > 1.01).sort((a, b) => a.t - b.t);
  const keys: Key[] = [{ t: 0, ...HOME }];
  const push = (k: Key) => {
    const last = keys[keys.length - 1]!;
    keys.push({ ...k, t: Math.max(k.t, last.t + 0.05) });
  };
  for (let i = 0; i < zooms.length; i++) {
    const z = zooms[i]!;
    const prev = zooms[i - 1];
    const chained = prev && z.t - prev.until < CHAIN;
    if (!chained) push({ t: z.t - IN, ...HOME });
    else push({ t: Math.max(prev.until, z.t - IN), ...target(prev.s, prev.x, prev.y) });
    push({ t: z.t, ...target(z.s, z.x, z.y) });
    const next = zooms[i + 1];
    const until = Math.min(z.until, end - OUT - 0.1);
    if (!next || next.t - z.until >= CHAIN) {
      push({ t: until, ...target(z.s, z.x, z.y) });
      push({ t: until + OUT, ...HOME });
    }
  }
  return keys;
}

export function cameraAt(keys: Key[], t: number): Cam {
  if (t <= keys[0]!.t) return keys[0]!;
  for (let n = 1; n < keys.length; n++) {
    const a = keys[n - 1]!;
    const b = keys[n]!;
    if (t <= b.t) {
      const u = ease((t - a.t) / (b.t - a.t));
      // Zoom in log space, so the scale changes at an even rate.
      const s = Math.exp(Math.log(a.s) + (Math.log(b.s) - Math.log(a.s)) * u);
      return { s, x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
    }
  }
  return keys[keys.length - 1]!;
}

// ---------------------------------------------------------------------------
// Cursor
// ---------------------------------------------------------------------------

function pointerAtSource(p: Point[], t: number): { x: number; y: number } {
  if (p.length === 0) return { x: APP.width * 0.62, y: APP.height * 0.72 };
  if (t <= p[0]!.t) return p[0]!;
  let lo = 0;
  let hi = p.length - 1;
  if (t >= p[hi]!.t) return p[hi]!;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (p[mid]!.t <= t) lo = mid;
    else hi = mid;
  }
  const a = p[lo]!;
  const b = p[hi]!;
  const u = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1;
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
}

/**
 * The pointer as recorded, at output second `t`, smoothed: the mean of the
 * recorded path over ±60 ms of output time, which takes the steps out.
 */
export function cursorAt(scene: Scene, t: number): { x: number; y: number; press: number } {
  const N = 5;
  let x = 0;
  let y = 0;
  for (let i = -N; i <= N; i++) {
    const p = pointerAtSource(scene.pointer, scene.source(Math.max(0, t + (i * 0.06) / N)));
    x += p.x;
    y += p.y;
  }
  let press = 0;
  for (const c of scene.clicks) {
    const d = t - c.t;
    if (d >= -0.04 && d < 0.2) press = Math.sin(((d + 0.04) / 0.24) * Math.PI);
  }
  return { x: x / (2 * N + 1), y: y / (2 * N + 1), press };
}
