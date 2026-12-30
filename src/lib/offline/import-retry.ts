/**
 * A part of the app loaded on first use (a workspace's code), asked for again
 * when its load failed (#255). The browser may stop the service worker at any
 * time; every request it was answering then fails, though the file is in the
 * cache, and the worker starts again on the next request. Without this, the
 * workspace said "could not be opened" offline after one such stop. The
 * browser does not keep a failed module load: asking again fetches it again.
 *
 * Only a load that failed is asked again. A module that loaded but threw
 * while it ran fails the same way every time.
 */
import { isOutOfDateError } from '../ui/notices';

/** Delays before each new request, in ms: about 5 s in all. */
export const IMPORT_RETRY_DELAYS_MS: readonly number[] = [200, 600, 1500, 3000];

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function importWithRetry<T>(
  load: () => Promise<T>,
  o: { delays?: readonly number[]; wait?: (ms: number) => Promise<void> } = {}
): Promise<T> {
  const delays = o.delays ?? IMPORT_RETRY_DELAYS_MS;
  const pause = o.wait ?? wait;
  for (let attempt = 0; ; attempt++) {
    try {
      return await load();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (attempt >= delays.length || !isOutOfDateError(message)) throw e;
      await pause(delays[attempt]!);
    }
  }
}
