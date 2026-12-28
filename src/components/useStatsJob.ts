/**
 * Run a stats job (lib/stats/stats-runner.ts) for an input and keep its
 * result with the input it was computed from, so the page never shows the
 * numbers of an older input: while the job for the current input runs, the
 * state is 'working', whatever an earlier job left (issue #161).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { runStats, StatsCancelled } from '../lib/stats/stats-runner';
import type { StatsJob, StatsResult } from '../lib/stats/stats-job';

export type StatsJobState<T> =
  | { status: 'working'; progress: number; cancel(): void }
  | { status: 'done'; result: T }
  | { status: 'cancelled'; retry(): void }
  | { status: 'error'; message: string; retry(): void };

export interface Held<T> {
  input: unknown;
  run: number;
  status: 'working' | 'done' | 'cancelled' | 'error';
  progress: number;
  result?: T;
  message?: string;
}

/**
 * The job for `input`, started when `input` changes (compared by identity) and
 * stopped when it changes again or the page goes away. `job` builds the job
 * from the input; it is read when the job starts.
 */
export function useStatsJob<I, J extends StatsJob>(input: I, job: (input: I) => J): StatsJobState<StatsResult<J>> {
  const [run, setRun] = useState(0);
  const [held, setHeld] = useState<Held<StatsResult<J>> | null>(null);
  // The job running now, with the input and run it is for.
  const running = useRef<{ input: unknown; run: number; cancel(): void } | null>(null);
  // A Cancel pressed for an input and run whose job has not started yet: the page
  // already shows the new input, but its effect has not run (#295 follow-up).
  const cancelled = useRef<{ input: unknown; run: number } | null>(null);

  useEffect(() => {
    const asked = cancelled.current;
    if (asked && asked.input === input && asked.run === run) {
      setHeld({ input, run, status: 'cancelled', progress: 0 });
      return;
    }
    cancelled.current = null;
    let live = true;
    const started = runStats(job(input), {
      onProgress: (progress) => live && setHeld((h) => (h && h.input === input && h.run === run && h.status === 'working' ? { ...h, progress } : h)),
    });
    const mine = { input, run, cancel: started.cancel };
    running.current = mine;
    setHeld({ input, run, status: 'working', progress: 0 });
    started.result.then(
      (result) => live && setHeld({ input, run, status: 'done', progress: 1, result }),
      (e: unknown) =>
        live &&
        setHeld(
          e instanceof StatsCancelled
            ? { input, run, status: 'cancelled', progress: 0 }
            : { input, run, status: 'error', progress: 0, message: e instanceof Error ? e.message : String(e) }
        )
    );
    return () => {
      live = false;
      if (running.current === mine) running.current = null;
      started.cancel();
    };
    // `job` is read when the job starts; a new input or a retry starts another.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, run]);

  const retry = useCallback(() => setRun((n) => n + 1), []);
  // Cancel stops the job for the input and run on the page: the running one if it
  // is that job, else the one about to start, which then does not start.
  const cancel = useCallback(() => {
    const now = running.current;
    if (now && now.input === input && now.run === run) return now.cancel();
    cancelled.current = { input, run };
  }, [input, run]);

  return jobView(held, input, run, { cancel, retry });
}

/**
 * What the page shows for `input`: only a result held for this very input and
 * run; anything else (an earlier input, a run before a retry, a job still
 * going) reads as working. Pure.
 */
export function jobView<T>(held: Held<T> | null, input: unknown, run: number, actions: { cancel(): void; retry(): void }): StatsJobState<T> {
  const mine = !!held && held.input === input && held.run === run;
  if (!mine || held.status === 'working') return { status: 'working', progress: mine ? held.progress : 0, cancel: actions.cancel };
  if (held.status === 'done') return { status: 'done', result: held.result as T };
  if (held.status === 'cancelled') return { status: 'cancelled', retry: actions.retry };
  return { status: 'error', message: held.message ?? 'The calculation failed.', retry: actions.retry };
}
