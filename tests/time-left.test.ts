import { describe, expect, it } from 'vitest';
import {
  MIN_FRACTION,
  MIN_SAMPLES,
  TimeLeftTracker,
  addSample,
  formatTimeLeft,
  timeLeft,
  type ProgressSample,
} from '../src/lib/ui/time-left';

const S = 1000;
const MIN = 60 * S;

/** A run of `total` equal steps, `stepMs` apart, with the first `done` finished (the start counts as a sample). */
function steady(total: number, done: number, stepMs: number, t0 = 5_000): ProgressSample[] {
  return Array.from({ length: done + 1 }, (_, i) => ({ t: t0 + i * stepMs, fraction: i / total }));
}

/** Samples at the given step durations (ms), each step worth 1 / total. */
function fromSteps(total: number, durations: number[], t0 = 0): ProgressSample[] {
  const out: ProgressSample[] = [{ t: t0, fraction: 0 }];
  let t = t0;
  durations.forEach((d, i) => {
    t += d;
    out.push({ t, fraction: (i + 1) / total });
  });
  return out;
}

describe('timeLeft: when there is enough to estimate from', () => {
  it('states the rule: 3 samples and 10 percent', () => {
    expect(MIN_SAMPLES).toBe(3);
    expect(MIN_FRACTION).toBe(0.1);
  });

  const cases: Array<[string, ProgressSample[], boolean]> = [
    ['no samples', [], false],
    ['one sample', steady(4, 0, 30 * S), false],
    ['two samples, even at half way', steady(2, 1, 30 * S), false],
    ['three samples but only 6 percent done', steady(33, 2, 30 * S), false],
    ['three samples just under 10 percent', steady(21, 2, 30 * S), false],
    ['three samples at 10 percent', steady(20, 2, 30 * S), true],
    ['three samples at two thirds (a run of 3 steps)', steady(3, 2, 30 * S), true],
    ['many samples under 10 percent', steady(1000, 50, S), false],
    ['many samples at 10 percent', steady(1000, 100, S), true],
  ];
  for (const [name, samples, shown] of cases) {
    it(`${name}: ${shown ? 'an estimate' : 'nothing'}`, () => {
      const left = timeLeft(samples);
      if (shown) expect(left).toBeGreaterThan(0);
      else expect(left).toBeNull();
    });
  }

  it('repeated readings of the same progress are not new samples', () => {
    const samples: ProgressSample[] = [
      { t: 0, fraction: 0 },
      { t: 10 * S, fraction: 0.5 },
      { t: 11 * S, fraction: 0.5 },
      { t: 12 * S, fraction: 0.5 },
    ];
    expect(timeLeft(samples)).toBeNull();
  });
});

describe('timeLeft: a steady run', () => {
  for (const done of [2, 5, 10, 15, 19]) {
    it(`20 steps of 30 s, ${done} done: ${(20 - done) * 30} s left`, () => {
      expect(timeLeft(steady(20, done, 30 * S))).toBeCloseTo((20 - done) * 30, 6);
    });
  }

  it('gives nothing once the run is complete', () => {
    expect(timeLeft(steady(20, 20, 30 * S))).toBeNull();
  });

  it('many quick readings are thinned, not trusted one by one', () => {
    // 400 tiles, 50 ms each: 20 s in total.
    const samples = steady(400, 200, 50);
    expect(timeLeft(samples)).toBeCloseTo(10, 1);
    // Under 2 s of history there are not 3 samples a second apart yet, although 30 percent is done.
    expect(timeLeft(steady(100, 30, 50))).toBeNull();
    expect(timeLeft(steady(100, 39, 50))).toBeNull();
    expect(timeLeft(steady(100, 41, 50))).toBeCloseTo(59 * 0.05, 1);
  });

  it('a run of 3 steps that takes under two seconds shows nothing', () => {
    expect(timeLeft(steady(3, 2, 400))).toBeNull();
  });
});

describe('timeLeft: a slowing run', () => {
  // 20 steps; the first 6 take 10 s, then each takes twice the one before.
  const durations = [10, 10, 10, 10, 10, 10, 20, 40, 80].map((x) => x * S);
  const samples = fromSteps(20, durations);
  const done = durations.length;
  const elapsed = durations.reduce((a, b) => a + b, 0) / 1000;

  it('follows the recent pace, so it says more than the whole-run average would', () => {
    const left = timeLeft(samples)!;
    const wholeRunAverage = (elapsed / done) * (20 - done);
    expect(left).toBeGreaterThan(wholeRunAverage);
    // Pace of the last 5 steps: (10 + 20 + 40 + 80 + 10) / 5 = 32 s a step.
    expect(left).toBeCloseTo(32 * (20 - done), 6);
  });

  it('grows as the steps get longer (smoothed, not the last step alone)', () => {
    const before = timeLeft(samples.slice(0, 7))!; // all 10 s steps
    const after = timeLeft(samples)!;
    expect(before).toBeCloseTo(10 * 14, 6);
    expect(after).toBeGreaterThan(before);
    // Smoothed: less than the last step's pace alone would give.
    expect(after).toBeLessThan(80 * (20 - done));
  });
});

describe('timeLeft: stalls and restarts', () => {
  const samples = steady(20, 10, 30 * S, 0); // last sample at 300 s, 300 s left
  const last = 300 * S;

  it('counts down between samples, by at most one step', () => {
    expect(timeLeft(samples, last)).toBeCloseTo(300, 6);
    expect(timeLeft(samples, last + 10 * S)).toBeCloseTo(290, 6);
    expect(timeLeft(samples, last + 30 * S)).toBeCloseTo(270, 6);
    // The step is running late: hold, do not keep counting down.
    expect(timeLeft(samples, last + 60 * S)).toBeCloseTo(270, 6);
  });

  it('shows nothing once progress has stalled for 4 steps', () => {
    expect(timeLeft(samples, last + 120 * S)).not.toBeNull();
    expect(timeLeft(samples, last + 121 * S)).toBeNull();
  });

  it('a short stall on a fast run waits 10 s before hiding', () => {
    const quick = steady(100, 50, S, 0);
    expect(timeLeft(quick, 50 * S + 9 * S)).not.toBeNull();
    expect(timeLeft(quick, 50 * S + 11 * S)).toBeNull();
  });

  it('is never negative, however late the last step is', () => {
    const nearlyDone = steady(20, 19, 30 * S, 0);
    for (const late of [0, 10, 29, 30, 60, 119]) {
      const left = timeLeft(nearlyDone, 19 * 30 * S + late * S);
      expect(left).not.toBeNull();
      expect(left!).toBeGreaterThanOrEqual(0);
    }
  });

  it('starts again when progress goes backwards', () => {
    const restarted: ProgressSample[] = [
      ...steady(20, 10, 30 * S, 0),
      { t: 310 * S, fraction: 0.05 },
      { t: 340 * S, fraction: 0.1 },
    ];
    // Two samples since the restart: not enough yet.
    expect(timeLeft(restarted)).toBeNull();
    // A third: estimated from the new run only (0.05 per 30 s, 0.85 to go).
    expect(timeLeft([...restarted, { t: 370 * S, fraction: 0.15 }])).toBeCloseTo((0.85 / 0.05) * 30, 6);
  });

  it('starts again when the clock goes backwards', () => {
    const samples2: ProgressSample[] = [...steady(20, 10, 30 * S, 1_000_000), { t: 5, fraction: 0.6 }];
    expect(timeLeft(samples2)).toBeNull();
  });

  it('ignores a `now` before the last sample', () => {
    expect(timeLeft(samples, last - 50 * S)).toBeCloseTo(300, 6);
  });
});

describe('timeLeft: values that make no sense', () => {
  const bad: Array<[string, ProgressSample[]]> = [
    ['NaN progress', [{ t: 0, fraction: 0 }, { t: S, fraction: NaN }, { t: 2 * S, fraction: 0.5 }]],
    ['unknown progress (-1)', [{ t: 0, fraction: 0.2 }, { t: 30 * S, fraction: 0.4 }, { t: 60 * S, fraction: -1 }]],
    ['NaN time', [{ t: NaN, fraction: 0 }, { t: NaN, fraction: 0.3 }, { t: NaN, fraction: 0.6 }]],
    ['infinite time', [{ t: 0, fraction: 0 }, { t: Infinity, fraction: 0.3 }, { t: Infinity, fraction: 0.6 }]],
    ['no time passed', [{ t: 7, fraction: 0 }, { t: 7, fraction: 0.3 }, { t: 7, fraction: 0.6 }]],
  ];
  for (const [name, samples] of bad) {
    it(`${name}: nothing, and no throw`, () => {
      expect(timeLeft(samples)).toBeNull();
    });
  }

  it('progress above 1 counts as complete', () => {
    expect(timeLeft([{ t: 0, fraction: 0 }, { t: 30 * S, fraction: 0.5 }, { t: 60 * S, fraction: 1.4 }])).toBeNull();
  });

  it('hides an absurd estimate (more than two days)', () => {
    // 1 percent an hour: about 90 hours to go.
    const crawl = steady(100, 10, 60 * MIN, 0);
    expect(timeLeft(crawl)).toBeNull();
    // 1 percent every 10 minutes: 15 hours, long but possible.
    expect(timeLeft(steady(100, 10, 10 * MIN, 0))).toBeCloseTo(15 * 3600, 3);
  });
});

describe('addSample', () => {
  it('keeps only the recent window', () => {
    let samples: ProgressSample[] = [];
    for (const s of steady(100, 60, 30 * S)) samples = addSample(samples, s);
    expect(samples.length).toBeLessThanOrEqual(6);
    expect(samples.at(-1)!.fraction).toBeCloseTo(0.6, 9);
  });

  it('does not change its input', () => {
    const before = steady(10, 3, 30 * S);
    const copy = structuredClone(before);
    addSample(before, { t: 1e9, fraction: 0.9 });
    expect(before).toEqual(copy);
  });
});

describe('formatTimeLeft: rounded, never falsely precise', () => {
  const cases: Array<[number | null, string | null]> = [
    [null, null],
    [NaN, null],
    [Infinity, null],
    [-1, null],
    [-600, null],
    [0, 'under a minute left'],
    [1, 'under a minute left'],
    [59, 'under a minute left'],
    [60, 'about 1 min left'],
    [89, 'about 1 min left'],
    [90, 'about 2 min left'],
    [4 * 60 + 12, 'about 4 min left'],
    [9 * 60 + 20, 'about 9 min left'],
    [9 * 60 + 40, 'about 10 min left'],
    [12 * 60, 'about 10 min left'],
    [13 * 60, 'about 15 min left'],
    [44 * 60, 'about 45 min left'],
    [57 * 60, 'about 55 min left'],
    [58 * 60, 'about 1 h left'],
    [70 * 60, 'about 1 h left'],
    [80 * 60, 'about 1 h 30 min left'],
    [2 * 3600 + 50 * 60, 'about 3 h left'],
    [5 * 3600 + 20 * 60, 'about 5 h left'],
    [12 * 3600, 'about 12 h left'],
    [13 * 3600, 'more than 12 h left'],
    [47 * 3600, 'more than 12 h left'],
    [49 * 3600, null],
    [1e12, null],
  ];
  for (const [seconds, text] of cases) {
    it(`${seconds} s: ${text ?? 'nothing'}`, () => {
      expect(formatTimeLeft(seconds)).toBe(text);
    });
  }

  it('never prints seconds, decimals or a minus sign', () => {
    for (let s = -100; s < 50 * 3600; s += 37) {
      const text = formatTimeLeft(s);
      if (text === null) continue;
      expect(text).toMatch(/^(under a minute|about \d+ min|about \d+ h( 30 min)?|more than 12 h) left$/);
    }
  });
});

describe('TimeLeftTracker: what the status bar shows', () => {
  const run = (stage: string, fraction: number) => ({ active: true, stage, fraction });

  it('a run of 3 steps: nothing, nothing, then "about N min left"', () => {
    const tracker = new TimeLeftTracker();
    const seen: Array<string | null> = [];
    [0, 1, 2].forEach((step) => {
      const now = step * 2 * MIN;
      tracker.update(run('inference', step / 3), now);
      seen.push(tracker.text(now));
    });
    expect(seen).toEqual([null, null, 'about 2 min left']);
    // Complete, then idle: nothing.
    tracker.update(run('inference', 1), 6 * MIN);
    expect(tracker.text(6 * MIN)).toBeNull();
    tracker.update({ active: false, stage: 'done', fraction: 1 }, 6 * MIN);
    expect(tracker.text(6 * MIN)).toBeNull();
  });

  it('a new stage starts a new estimate', () => {
    const tracker = new TimeLeftTracker();
    [0, 0.25, 0.5].forEach((f, i) => tracker.update(run('inference', f), i * MIN));
    expect(tracker.text(2 * MIN)).toBe('about 2 min left');
    tracker.update(run('postprocessing', 0.5), 2 * MIN + S);
    expect(tracker.text(2 * MIN + S)).toBeNull();
  });

  it('a stage with unknown progress shows nothing', () => {
    const tracker = new TimeLeftTracker();
    [0, 1, 2, 3].forEach((i) => tracker.update(run('reading image', -1), i * MIN));
    expect(tracker.text(3 * MIN)).toBeNull();
  });

  it('a run that ends shows nothing, and the next run starts clean', () => {
    const tracker = new TimeLeftTracker();
    [0, 0.25, 0.5].forEach((f, i) => tracker.update(run('inference', f), i * MIN));
    tracker.update({ active: false, stage: 'error', fraction: 0 }, 3 * MIN);
    expect(tracker.text(3 * MIN)).toBeNull();
    tracker.update(run('inference', 0.6), 4 * MIN);
    expect(tracker.text(4 * MIN)).toBeNull();
  });

  it('hides a stalled estimate and brings it back when progress resumes', () => {
    const tracker = new TimeLeftTracker();
    [0, 0.25, 0.5].forEach((f, i) => tracker.update(run('inference', f), i * MIN));
    expect(tracker.text(2 * MIN)).toBe('about 2 min left');
    expect(tracker.text(8 * MIN)).toBeNull();
    tracker.update(run('inference', 0.75), 9 * MIN);
    expect(tracker.text(9 * MIN)).not.toBeNull();
  });

  it('never shows a negative or absurd value over a long, uneven run', () => {
    const tracker = new TimeLeftTracker();
    let now = 0;
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    let shown = 0;
    for (let step = 0; step <= 200; step++) {
      // Steps from 1 ms to 3 hours; sometimes progress jumps back.
      now += Math.floor(10 ** (random() * 7));
      const fraction = random() < 0.03 ? random() * 0.2 : step / 200;
      tracker.update(run('inference', fraction), now);
      for (const later of [0, 500, 20_000, 400_000]) {
        const text = tracker.text(now + later);
        if (text === null) continue;
        shown++;
        expect(text).toMatch(/^(under a minute|about \d+ min|about \d+ h( 30 min)?|more than 12 h) left$/);
      }
    }
    expect(shown).toBeGreaterThan(0);
  });
});

/** Minutes in a shown text ("about 4 min left" is 4, "under a minute left" is 0.5), or null. */
function minutesOf(text: string | null): number | null {
  if (text === null) return null;
  if (text === 'under a minute left') return 0.5;
  const m = /about (?:(\d+) h)?(?: ?(\d+) min)? left/.exec(text);
  return m ? Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0) : null;
}

/** Feed a tracker a run and read the status bar every second, as the shell does. */
function watch(readings: ReadonlyArray<{ t: number; fraction: number }>, end: number): Array<{ t: number; text: string | null }> {
  const tracker = new TimeLeftTracker();
  const shown: Array<{ t: number; text: string | null }> = [];
  let next = 0;
  for (let t = 0; t <= end; t += S) {
    while (next < readings.length && readings[next]!.t <= t) {
      tracker.update({ active: true, stage: 'inference', fraction: readings[next]!.fraction }, readings[next]!.t);
      next++;
    }
    shown.push({ t, text: tracker.text(t) });
  }
  return shown;
}

describe('TimeLeftTracker: steady text (review of #144)', () => {
  it('after a stall, a 1 min run never jumps to minutes when it resumes', () => {
    // 1 s a step, 60 steps; a 40 s stall at 30 percent, then the same pace again.
    const readings: Array<{ t: number; fraction: number }> = [];
    for (let i = 0; i <= 18; i++) readings.push({ t: i * S, fraction: i / 60 });
    for (let i = 19; i <= 60; i++) readings.push({ t: (i + 40) * S, fraction: i / 60 });
    const shown = watch(readings, 100 * S);
    const during = shown.filter((s) => s.t > 18 * S + 11 * S && s.t < 58 * S);
    // Hidden while stalled.
    expect(during.every((s) => s.text === null), JSON.stringify(during)).toBe(true);
    const after = shown.filter((s) => s.t >= 59 * S).map((s) => s.text);
    // Never more than what is really left (under a minute, at most "about 1 min").
    for (const text of after) expect(minutesOf(text) ?? 0, `${text}`).toBeLessThanOrEqual(1);
    // And it does come back.
    expect(after.some((t) => t !== null)).toBe(true);
  });

  it('progress in 10 percent bursts counts down without flipping back up', () => {
    // A 10 min run whose progress arrives in bursts: every 60 s, 10 one-percent readings within 200 ms.
    const readings: Array<{ t: number; fraction: number }> = [];
    for (let b = 0; b < 10; b++) for (let j = 1; j <= 10; j++) readings.push({ t: b * 60 * S + j * 20, fraction: (b * 10 + j) / 100 });
    const shown = watch(readings, 600 * S).map((s) => minutesOf(s.text)).filter((m): m is number => m !== null);
    expect(shown.length).toBeGreaterThan(100);
    // Once a smaller number is shown, a larger one never comes back.
    const ups = shown.flatMap((m, i) => (i > 0 && m > shown[i - 1]! ? [`${shown[i - 1]} -> ${m}`] : []));
    expect(ups).toEqual([]);
  });

  it('a pace that really changes still moves the estimate', () => {
    // 10 s a step for 20 steps of 100, then 1 s a step: the estimate must come down well before the end.
    const readings: Array<{ t: number; fraction: number }> = [];
    let t = 0;
    for (let i = 0; i <= 100; i++) {
      readings.push({ t, fraction: i / 100 });
      t += i < 20 ? 10 * S : S;
    }
    const shown = watch(readings, t);
    const at = (sec: number) => minutesOf(shown.find((s) => s.t >= sec * S && s.text !== null)?.text ?? null);
    expect(at(195)).toBeGreaterThanOrEqual(10);
    // 20 steps into the fast part: about 60 s left.
    expect(at(220)!).toBeLessThanOrEqual(2);
  });
});
