/**
 * Runs of the inference worker that keep the model's session loaded for the next run (#162),
 * each tagged with a run id the worker gives back: a result is used only for the run that
 * asked for it, never for another study or model.
 *
 * Review › Run keeps one inference worker for the page (reviewInference) instead of starting
 * one per run: a repeat run then skips starting the worker, loading ONNX Runtime and loading
 * the model. The batch paths already keep one worker per batch and now keep the session too.
 * When the worker releases a kept session: src/workers/inference.worker.ts (SessionCache).
 */
import * as Comlink from 'comlink';
import type { InferenceApi, InferenceInputs } from '../../workers/inference.worker';
import { watchWorker } from '../diagnostics/crash-log';

/** The one sentence when a result does not belong to the run that waits for it. */
export const OTHER_RUN_RESULT = 'A result came back for another run, so it was not used. Run the model again.';

type Run = InferenceApi['run'];
type RunOutput = Awaited<ReturnType<Run>>;

let runs = 0;

/**
 * `inputs` asking the worker to keep the session (for up to `sessions` models: 2 when two
 * models take turns), with a new run id, and the check of the result.
 */
export function tagRun(inputs: InferenceInputs, sessions = 1): { inputs: InferenceInputs; check(res: RunOutput): RunOutput } {
  const runId = `run-${++runs}-${Date.now().toString(36)}`;
  return {
    inputs: { ...inputs, reuse: { sessions }, runId },
    check(res) {
      if (res.runId !== runId) throw new Error(OTHER_RUN_RESULT);
      return res;
    },
  };
}

/** The worker's `run`, keeping sessions and checking run ids (see {@link tagRun}). */
export function reusingRuns(api: Pick<InferenceApi, 'run'>, sessions = 1): Pick<InferenceApi, 'run'> {
  return {
    run: async (inputs, onProgress) => {
      const t = tagRun(inputs, sessions);
      return t.check(await api.run(t.inputs, onProgress));
    },
  };
}

interface ReviewWorker {
  worker: Worker;
  api: Comlink.Remote<InferenceApi>;
}

let review: ReviewWorker | null = null;

/** Review's inference worker, started on first use and kept for the next run. */
export function reviewInference(): ReviewWorker {
  if (review) return review;
  const worker = watchWorker(new Worker(new URL('../../workers/inference.worker.ts', import.meta.url), { type: 'module' }), 'inference');
  const started: ReviewWorker = { worker, api: Comlink.wrap<InferenceApi>(worker) };
  // A worker that crashed answers nothing more: the next run starts another.
  worker.addEventListener('error', () => {
    if (review === started) endReviewInference();
  });
  review = started;
  return started;
}

/**
 * End Review's worker and everything it holds: after a run that failed (it may be out of
 * memory) or was stopped. The next run starts a fresh one.
 */
export function endReviewInference(): void {
  const r = review;
  review = null;
  r?.worker.terminate();
}

/** Release the sessions Review's worker keeps (the model or the profile changed); the worker stays. */
export function releaseReviewSessions(): void {
  void review?.api.releaseSessions().catch(() => endReviewInference());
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
