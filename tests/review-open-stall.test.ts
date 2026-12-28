/**
 * A review-queue item whose open stalls never leaves the reviewer stuck
 * (#327 CI): the review bar gets a message after OPEN_TIMEOUT_MS, and the
 * next item can be opened. The viewer is replaced by one whose jump never
 * ends, as a viewer that did not start (or a part of it that did not load)
 * behaves.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  tryActiveDisplaySet: () => ({ displaySetInstanceUID: 'ds-1' }),
  sopInstanceUids: () => ['1.2.3'],
  showFindings: vi.fn(() => new Promise(() => undefined)),
}));
vi.mock('../src/lib/ohif/instance', () => ({ ohifBridge: bridge }));
vi.mock('../src/lib/workspace/profiles', () => ({ profileSalt: () => 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210' }));

import { openRadiologyItem } from '../src/components/shell/useRadiologyReview';
import { useReviewSession } from '../src/lib/state/review-session';
import { useAppStore } from '../src/lib/state/store';
import type { EvalUnit } from '../src/lib/study/eval-unit';
import { OPEN_TIMEOUT_MS, OpenTimeoutError, withinTime } from '../src/lib/study/review-open';
import type { ReviewItem, ReviewQueue } from '../src/lib/study/review-queue';

const item = (n: number): ReviewItem => ({
  id: `unit:miss:A:case-${n}`,
  kind: 'miss',
  level: 'unit',
  unitId: `case-${n}`,
  clusterId: `patient-${n}`,
  slideIds: null,
  positive: true,
  productId: 'A',
  productIndex: 1,
  score: 0.2,
  threshold: 0.5,
  noOutput: false,
  findingId: null,
});
const unit = (n: number): EvalUnit => ({ unitId: `case-${n}`, clusterId: `patient-${n}`, level: 'exam', strata: {}, reference: { positive: true }, scores: { A: 0.2 } });

// pseudonym() hashes the viewer's image ids with Web Crypto, which settles on the
// real clock, not the faked one. Wait (in real time) until the viewer has been
// asked to show the item before moving the fake clock, so the test does not race it.
const realSetTimeout = globalThis.setTimeout;
async function untilShowFindingsCalled(times: number): Promise<void> {
  for (let i = 0; i < 2000 && bridge.showFindings.mock.calls.length < times; i++) {
    await new Promise((r) => realSetTimeout(r, 1));
  }
  expect(bridge.showFindings).toHaveBeenCalledTimes(times);
}

afterEach(() => {
  vi.useRealTimers();
  useReviewSession.getState().clear();
});

describe('an open that never finishes', () => {
  it('withinTime rejects with the message after the limit, and passes a result through before it', async () => {
    vi.useFakeTimers();
    const stalled = withinTime(new Promise(() => undefined), 5000);
    const caught = stalled.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(5000);
    const e = await caught;
    expect(e).toBeInstanceOf(OpenTimeoutError);
    expect((e as Error).message).toBe('The viewer did not show this item within 5 s. Open it again, or move on with J or K.');
    await expect(withinTime(Promise.resolve(7), 5000)).resolves.toBe(7);
  });

  it('radiology: the bar is told after the limit, and J still opens the next item', async () => {
    vi.useFakeTimers();
    useAppStore.setState({ volume: { name: 'chest_ct.nii.gz' } as never });
    const queue = { schema: 'tamias.review-queue.v1', studyId: 's', version: 1, lockSha256: 'a'.repeat(64), domain: 'radiology', unit: 'exam', order: 'random', items: [item(1), item(2)], counts: { products: [], concordant: 0, controls: 0 } } as ReviewQueue;
    const s = useReviewSession.getState();
    s.start({ queue, units: new Map([[`case-1`, unit(1)], [`case-2`, unit(2)]]), record: null, findingKeys: ['A'], slides: [], profileId: 'p' });
    s.setBlind(false);
    s.requestOpen(0);
    void openRadiologyItem(useReviewSession.getState().openRequest!);
    await untilShowFindingsCalled(1);
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS - 1);
    expect(useReviewSession.getState().opened).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(useReviewSession.getState().opened).toMatchObject({ index: 0, ok: false, text: expect.stringContaining('did not show this item within 10 s') });
    // The next item opens (and is told the same, as this viewer never answers).
    useReviewSession.getState().requestOpen(1);
    expect(useReviewSession.getState().index).toBe(1);
    void openRadiologyItem(useReviewSession.getState().openRequest!);
    await untilShowFindingsCalled(2);
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS);
    expect(useReviewSession.getState().opened).toMatchObject({ index: 1, ok: false });
    expect(bridge.showFindings).toHaveBeenCalledTimes(2);
  });
});
