/**
 * Turns capture/timeline.json (kept ranges, clicks and captions per scene,
 * in seconds of each raw recording) into the edit: clips on the output
 * timeline, the camera's zoom keyframes and the cursor's path.
 */
import raw from '../public/capture/timeline.json';

export const FPS = 30;
/** The app's window in CSS pixels, as recorded (at 2× density). */
export const APP = { width: 1440, height: 900 };

export interface Click {
  t: number;
  x: number;
  y: number;
  zoom: number;
  /** false for a point without a click (a file chosen, a value read). */
  press?: boolean;
}

interface RawScene {
  name: string;
  video: string;
  duration: number;
  keep: { from: number; to: number }[];
  clicks: Click[];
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
  video: string;
  clips: Clip[];
  frames: number;
  /** In output seconds from the scene's start. */
  clicks: Click[];
  captions: { t: number; text: string }[];
}

/** Playback rate per scene: waits are already cut; long forms play a little faster. */
const RATE: Record<string, number> = { review: 1, compare: 1.2, pathology: 1.2, study: 1.35, monitor: 1 };
/** The order of the video. */
const ORDER = ['review', 'compare', 'pathology', 'study', 'monitor'];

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
  const map = (t: number): number | null => {
    for (const c of clips) {
      if (t < c.from) return c.start / FPS;
      if (t <= c.to + 0.02) return c.start / FPS + (t - c.from) / c.rate;
    }
    return null;
  };
  const clicks = s.clicks.flatMap((c) => {
    const inside = clips.some((k) => c.t >= k.from && c.t <= k.to + 0.02);
    const t = map(c.t);
    return inside && t !== null ? [{ ...c, t }] : [];
  });
  const captions = s.captions.flatMap((c) => {
    const t = map(c.t);
    return t === null ? [] : [{ ...c, t }];
  });
  return { name: s.name, video: s.video, clips, frames: start, clicks, captions };
}

const data = raw as unknown as Record<string, RawScene>;
export const SCENES: Scene[] = ORDER.filter((n) => data[n]).map((n) => build(data[n]!));

// ---------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------

export interface Key {
  t: number;
  s: number;
  x: number;
  y: number;
}

const HOME = { s: 1, x: APP.width / 2, y: APP.height / 2 };

/** Keep the zoomed view inside the window. */
function clamp(k: Key): Key {
  const hw = APP.width / (2 * k.s);
  const hh = APP.height / (2 * k.s);
  return { ...k, x: Math.min(APP.width - hw, Math.max(hw, k.x)), y: Math.min(APP.height - hh, Math.max(hh, k.y)) };
}

/**
 * Zoom keyframes: in before a click, on to the next click if it comes soon,
 * out after the last one. Clicks less than GAP s apart share one zoom.
 */
export function cameraKeys(clicks: Click[], sceneSeconds: number): Key[] {
  const GAP = 2.4;
  const keys: Key[] = [{ t: 0, ...HOME }];
  const push = (k: Key) => {
    const last = keys[keys.length - 1]!;
    keys.push(clamp({ ...k, t: Math.max(k.t, last.t + 0.05) }));
  };
  let i = 0;
  while (i < clicks.length) {
    let j = i;
    while (j + 1 < clicks.length && clicks[j + 1]!.t - clicks[j]!.t < GAP) j++;
    const first = clicks[i]!;
    push({ t: first.t - 0.75, ...HOME });
    push({ t: first.t - 0.1, s: first.zoom, x: first.x, y: first.y });
    for (let n = i + 1; n <= j; n++) {
      const prev = clicks[n - 1]!;
      const c = clicks[n]!;
      push({ t: Math.max(prev.t + 0.15, c.t - 0.55), s: prev.zoom, x: prev.x, y: prev.y });
      push({ t: c.t - 0.05, s: c.zoom, x: c.x, y: c.y });
    }
    const last = clicks[j]!;
    const hold = last.press === false ? 2.4 : 1.3;
    const out = Math.min(last.t + hold, sceneSeconds - 0.8);
    push({ t: out, s: last.zoom, x: last.x, y: last.y });
    push({ t: out + 0.7, ...HOME });
    i = j + 1;
  }
  return keys;
}

const ease = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);

export function cameraAt(keys: Key[], t: number): Key {
  if (t <= keys[0]!.t) return keys[0]!;
  for (let n = 1; n < keys.length; n++) {
    const a = keys[n - 1]!;
    const b = keys[n]!;
    if (t <= b.t) {
      const u = ease((t - a.t) / (b.t - a.t));
      return { t, s: a.s + (b.s - a.s) * u, x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
    }
  }
  return keys[keys.length - 1]!;
}

// ---------------------------------------------------------------------------
// Cursor
// ---------------------------------------------------------------------------

/** Where the cursor is (app CSS pixels) and how far it is pressed (0 to 1). */
export function cursorAt(clicks: Click[], t: number): { x: number; y: number; press: number } {
  const MOVE = 0.6;
  let pos = { x: APP.width * 0.62, y: APP.height * 0.78 };
  let press = 0;
  for (const c of clicks) {
    const startMove = c.t - MOVE - 0.05;
    if (t < startMove) break;
    const u = Math.min(1, (t - startMove) / MOVE);
    const e = ease(u);
    pos = { x: pos.x + (c.x - pos.x) * e, y: pos.y + (c.y - pos.y) * e };
    if (c.press !== false) {
      const d = t - c.t;
      if (d >= 0 && d < 0.22) press = Math.sin((d / 0.22) * Math.PI);
    }
  }
  return { ...pos, press };
}
