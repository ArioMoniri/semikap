/**
 * Runs of the inference worker that keep the model's session loaded for the next run (#162),
 * each tagged with a run id the worker gives back: a result is used only for the run that
 * asked for it, never for another study or model.
 *
 * Review › Run keeps one inference worker (reviewRun) instead of starting one per run: a
 * repeat run then skips starting the worker, loading ONNX Runtime and loading the model. The
 * worker is ended after {@link REVIEW_IDLE_MS} without a run and when Review is left, so the
 * WebAssembly memory of a run (which never shrinks while the worker lives) is given back. The
 * batch paths already keep one worker per batch and now keep the session too. When the worker
 * releases a kept session: src/workers/inference.worker.ts (SessionCache).
 */
import * as Comlink from 'comlink';
import type { BoxRunInputs, BoxRunOutput, InferenceApi, InferenceInputs, InferenceProgressEvent } from '../../workers/inference.worker';
import { watchWorker } from '../diagnostics/crash-log';

/** The one sentence when a result does not belong to the run that waits for it. */
export const OTHER_RUN_RESULT = 'A result came back for another run, so it was not used. Run the model again.';

/** Review's worker is ended after this long without a run. */
export const REVIEW_IDLE_MS = 2 * 60 * 1000;

type Run = InferenceApi['run'];
type RunOutput = Awaited<ReturnType<Run>>;
/** The worker as the runs here use it; `hasSession` and `runKept` let a run skip copying the model again. */
export type RunApi = Pick<InferenceApi, 'run'> & Partial<Pick<InferenceApi, 'hasSession' | 'runKept'>>;

let runs = 0;

/**
 * The worker's `run`, keeping sessions for up to `sessions` models (2 when two models take
 * turns; 0 keeps none) and checking run ids. With `inputs.modelKey` and a session the worker
 * still keeps for it, the model bytes are not sent again; if that session is gone by the time
 * the run arrives, the worker hands the voxels back and the run is sent once more with the
 * bytes. `transferVoxels`: hand the voxel buffer to the worker instead of copying it (the
 * caller no longer needs it), on both sends.
 */
export function reusingRuns(api: RunApi, sessions = 1, opts: { transferVoxels?: boolean } = {}): Pick<InferenceApi, 'run'> {
  return {
    run: async (inputs, onProgress) => {
      const runId = `run-${++runs}-${Date.now().toString(36)}`;
      const tagged: InferenceInputs = { ...inputs, runId, ...(sessions > 0 ? { reuse: { sessions } } : {}) };
      const send = (i: InferenceInputs, transfer: boolean) =>
        api.run(transfer ? Comlink.transfer(i, [i.voxels.buffer as ArrayBuffer]) : i, onProgress);
      const key = inputs.modelKey;
      const transfer = !!opts.transferVoxels;
      const runKept = api.runKept;
      const skipBytes =
        sessions > 0 &&
        !!key &&
        !inputs.manifest.ensemble &&
        !!runKept &&
        !!api.hasSession &&
        (await api.hasSession(key, inputs.manifest.preferredEP ?? 'auto'));
      let res: RunOutput;
      if (skipBytes) {
        const lean: InferenceInputs = { ...tagged, modelBytes: new Uint8Array(0) };
        const kept = await runKept(transfer ? Comlink.transfer(lean, [lean.voxels.buffer as ArrayBuffer]) : lean, onProgress);
        // The session went before the run arrived: the worker gave the voxels back unread.
        if ('sessionGone' in kept) res = await send({ ...tagged, voxels: transfer ? kept.voxels : inputs.voxels }, transfer);
        else res = kept;
      } else res = await send(tagged, transfer);
      if (res.runId !== runId) throw new Error(OTHER_RUN_RESULT);
      return res;
    },
  };
}

/** The worker ended while a run was under way on it (it crashed, or Review let it go). */
export const REVIEW_WORKER_ENDED = 'The model stopped before the run finished. Run the model again.';

/**
 * Review's worker, and its runs: the run count, the idle timer and a leave asked for during
 * a run belong to this worker, so a worker that ends (crashed, idle, left) takes them with it
 * and the next one starts clean.
 */
interface ReviewWorker {
  worker: Worker;
  api: Comlink.Remote<InferenceApi>;
  runs: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  /** Review was left during a run: the worker ends when the run does. */
  endWhenIdle: boolean;
  /** Rejects every run under way when the worker ends (a run on an ended worker never answers). */
  ended: Promise<never>;
  end: () => void;
}

let review: ReviewWorker | null = null;

function stopIdleTimer(r: ReviewWorker): void {
  if (r.idleTimer) clearTimeout(r.idleTimer);
  r.idleTimer = null;
}

/** Review's inference worker, started on first use and kept for the next run. */
function reviewInference(): ReviewWorker {
  if (review) return review;
  const worker = watchWorker(new Worker(new URL('../../workers/inference.worker.ts', import.meta.url), { type: 'module' }), 'inference');
  let end = () => {};
  const ended = new Promise<never>((_, reject) => (end = () => reject(new Error(REVIEW_WORKER_ENDED))));
  ended.catch(() => undefined);
  const started: ReviewWorker = { worker, api: Comlink.wrap<InferenceApi>(worker), runs: 0, idleTimer: null, endWhenIdle: false, ended, end };
  // A worker that crashed answers nothing more: the run under way fails, the next run starts another.
  worker.addEventListener('error', () => endWorker(started));
  review = started;
  return started;
}

/** End this worker and what it holds; runs still waiting on it fail. */
function endWorker(r: ReviewWorker): void {
  stopIdleTimer(r);
  r.endWhenIdle = false;
  if (review === r) review = null;
  r.worker.terminate();
  r.end();
}

/**
 * One run in Review, on Review's worker (see the file comment). The idle period stops while
 * it runs and starts again when it ends. If the worker ends during the run, the run fails
 * with {@link REVIEW_WORKER_ENDED}.
 */
export async function reviewRun(inputs: InferenceInputs, onProgress: (e: InferenceProgressEvent) => void): Promise<RunOutput> {
  const r = reviewInference();
  stopIdleTimer(r);
  r.endWhenIdle = false;
  r.runs++;
  try {
    return await Promise.race([reusingRuns(r.api).run(inputs, onProgress), r.ended]);
  } finally {
    r.runs--;
    // Only the worker this run used, and only while it is still Review's.
    if (r.runs === 0 && review === r) {
      if (r.endWhenIdle) endWorker(r);
      else r.idleTimer = setTimeout(() => endWorker(r), REVIEW_IDLE_MS);
    }
  }
}

/**
 * A box detector's run in Review, on Review's worker: the same worker, idle
 * period and end-of-worker failure as {@link reviewRun}. The voxels are handed
 * to the worker (the caller read them for this run only).
 */
export async function reviewBoxRun(inputs: BoxRunInputs, onProgress: (e: InferenceProgressEvent) => void): Promise<BoxRunOutput> {
  const r = reviewInference();
  stopIdleTimer(r);
  r.endWhenIdle = false;
  r.runs++;
  try {
    return await Promise.race([r.api.runBoxes(Comlink.transfer(inputs, [inputs.voxels.buffer as ArrayBuffer]), Comlink.proxy(onProgress)), r.ended]);
  } finally {
    r.runs--;
    if (r.runs === 0 && review === r) {
      if (r.endWhenIdle) endWorker(r);
      else r.idleTimer = setTimeout(() => endWorker(r), REVIEW_IDLE_MS);
    }
  }
}

/**
 * End Review's worker and everything it holds: after a run that failed (it may be out of
 * memory), after the idle period, and when Review is left. A run under way on it fails. The
 * next run starts a fresh one.
 */
export function endReviewInference(): void {
  if (review) endWorker(review);
}

/** Review is no longer shown: its worker ends now, or when the run under way ends. */
export function leaveReview(): void {
  if (!review) return;
  if (review.runs > 0) review.endWhenIdle = true;
  else endWorker(review);
}

/** Release the sessions Review's worker keeps; the worker stays. */
function releaseReviewSessions(): void {
  const r = review;
  void r?.api.releaseSessions().catch(() => endWorker(r));
}

let reviewModel: string | null = null;

/**
 * The model and profile Review shows now (`null`: none). When they change, the sessions kept
 * for the earlier ones are released at once, not after the idle period.
 */
export function noteReviewModel(key: string | null): void {
  if (key === reviewModel) return;
  reviewModel = key;
  releaseReviewSessions();
}
