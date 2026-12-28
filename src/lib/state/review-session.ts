/**
 * The review queue in use (#258 Q1, Q2): the queue of the study whose results
 * are open, the item in hand, blind mode, and what the reviewer recorded, so
 * the queue on the results page and the viewer it opens items in show the
 * same item. In memory only: the queue is rebuilt from the locked result, and
 * dispositions live in the study's audit chain.
 */
import { create } from 'zustand';
import type { Disposition, ReviewQueue } from '../study/review-queue';
import type { EvalUnit } from '../study/eval-unit';

export interface ReviewSession {
  queue: ReviewQueue | null;
  /** The study's units by id, for the item's findings (only while its files are loaded). */
  units: ReadonlyMap<string, EvalUnit>;
  /** Index of the item in hand. */
  index: number;
  /** Blind first look: the item's kind, product and marks stay hidden until a first look is recorded. */
  blind: boolean;
  /** Dispositions by item id, from the study's audit chain. */
  done: ReadonlyMap<string, Disposition>;
  /** Record a decision on the item in hand; set by the queue on the results page. */
  record: ((itemId: string, decision: 'first-look' | 'category', category: string) => Promise<void>) | null;
  start(s: { queue: ReviewQueue; units: ReadonlyMap<string, EvalUnit>; record: ReviewSession['record'] }): void;
  setDone(done: ReadonlyMap<string, Disposition>): void;
  select(index: number): void;
  /** Next (+1) or previous (−1) item, stopping at the ends. */
  move(delta: 1 | -1): void;
  setBlind(on: boolean): void;
  clear(): void;
}

export const useReviewSession = create<ReviewSession>()((set, get) => ({
  queue: null,
  units: new Map(),
  index: 0,
  blind: true,
  done: new Map(),
  record: null,
  start: ({ queue, units, record }) => {
    const prev = get().queue;
    // The same queue again (a re-render, the files loaded again): keep the item in hand.
    const same = prev && prev.lockSha256 === queue.lockSha256 && prev.order === queue.order && prev.items.length === queue.items.length;
    set({ queue, units, record, index: same ? Math.min(get().index, queue.items.length - 1) : 0 });
  },
  setDone: (done) => set({ done }),
  select: (index) => {
    const q = get().queue;
    if (!q || q.items.length === 0) return;
    set({ index: Math.max(0, Math.min(q.items.length - 1, index)) });
  },
  move: (delta) => get().select(get().index + delta),
  setBlind: (blind) => set({ blind }),
  clear: () => set({ queue: null, units: new Map(), index: 0, done: new Map(), record: null }),
}));

/** Whether the item's kind, product and marks may be shown: not in blind mode, or once its first look is recorded. */
export function revealed(blind: boolean, d: Disposition | undefined): boolean {
  return !blind || d?.firstLook != null || d?.category != null;
}
