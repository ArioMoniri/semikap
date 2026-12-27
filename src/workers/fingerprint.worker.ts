/// <reference lib="webworker" />
/**
 * Fingerprint worker: hashes a study's input files (raw bytes and canonical
 * content, `src/lib/plan/fingerprint.ts`) off the main thread, one file at a
 * time, and reports progress after each. The page cancels by terminating it.
 */
import { fingerprintFile, type FingerprintInput } from '../lib/plan/fingerprint';
import type { FingerprintMessage } from '../lib/plan/fingerprint-runner';

const post = (m: FingerprintMessage) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

self.onmessage = async (e: MessageEvent<FingerprintInput[]>) => {
  try {
    const out = [];
    for (const input of e.data) {
      out.push(await fingerprintFile(input));
      post({ type: 'progress', done: out.length, total: e.data.length });
    }
    post({ type: 'done', files: out });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
