/**
 * The inference worker's answer to a run that sent no model bytes for a session it no longer
 * keeps (#162): the caller sends the run again with the bytes. Shared by the worker and its
 * callers (src/lib/inference/worker-runs.ts) without loading the worker's code.
 */
export const SESSION_GONE = 'The kept model session is gone; send the model again.';
