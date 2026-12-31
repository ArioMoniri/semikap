/**
 * The review queue in use (#258 Q1, Q2): the queue of the study whose results
 * are open, the item in hand, blind mode, and what the reviewer recorded, so
 * the queue on the results page and the viewer it opens items in show the
 * same item. In memory only: the queue is rebuilt from the locked result, and
 * dispositions live in the study's audit chain.
 */
import { create } from 'zustand';
import type { DisplayRecord } from '../pathology/display';
import type { Study } from '../plan/study';
import type { Disposition, ReviewQueue } from '../study/review-queue';
import type { EvalUnit } from '../study/eval-unit';
import type { AnalysisPlan } from '../plan/plan';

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
  /** Per plan product, in plan order, the key of its findings in `EvalUnit.findings` (an id or a name; never shown). */
  findingKeys: readonly (string | null)[];
  /** The locked slide list: each slide's key and SHA-256, to tell whether the slide shown is the item's (pathology). */
  slides: readonly { slideKey: string; sha256: string | null }[];
  /** The profile whose salt made the study's pseudonyms. */
  profileId: string | null;
  /** The locked plan of the version under review: its match rule draws the agreement map (#287 PV7). */
  plan: AnalysisPlan | null;
  /** An item to open in the viewer: set by the queue or the viewer's review bar, taken by the workspace of the domain. */
  openRequest: { index: number; seq: number } | null;
  /** What the last open did, for the review bar. */
  opened: { seq: number; index: number; ok: boolean; text: string; ms: number } | null;
  /**
   * How the slide open in the pathology viewer is shown (#286), set by the
   * viewer; null while no slide is open. A decision records it. It belongs to
   * the viewer, so clearing the queue keeps it.
   */
  display: DisplayRecord | null;
  setDisplay(display: DisplayRecord | null): void;
  start(s: {
    queue: ReviewQueue;
    units: ReadonlyMap<string, EvalUnit>;
    record: ReviewSession['record'];
    findingKeys: readonly (string | null)[];
    slides: ReviewSession['slides'];
    profileId: string;
    plan?: AnalysisPlan | null;
  }): void;
  /** Ask the workspace of the queue's domain to open an item (default: the item in hand). */
  requestOpen(index?: number): void;
  report(r: NonNullable<ReviewSession['opened']>): void;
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
  findingKeys: [],
  slides: [],
  profileId: null,
  plan: null,
  openRequest: null,
  opened: null,
  display: null,
  setDisplay: (display) => set({ display }),
  start: ({ queue, units, record, findingKeys, slides, profileId, plan = null }) => {
    const prev = get().queue;
    // The same queue again (a re-render, the files loaded again): keep the item in hand.
    const same = prev && prev.lockSha256 === queue.lockSha256 && prev.order === queue.order && prev.items.length === queue.items.length;
    set({ queue, units, record, findingKeys, slides, profileId, plan, index: same ? Math.min(get().index, queue.items.length - 1) : 0 });
  },
  requestOpen: (index) => {
    const i = index ?? get().index;
    set({ index: i, openRequest: { index: i, seq: (get().openRequest?.seq ?? 0) + 1 } });
  },
  report: (opened) => set({ opened }),
  setDone: (done) => set({ done }),
  select: (index) => {
    const q = get().queue;
    if (!q || q.items.length === 0) return;
    set({ index: Math.max(0, Math.min(q.items.length - 1, index)) });
  },
  move: (delta) => get().select(get().index + delta),
  setBlind: (blind) => set({ blind }),
  clear: () => set({ queue: null, units: new Map(), index: 0, done: new Map(), record: null, findingKeys: [], slides: [], profileId: null, plan: null, openRequest: null, opened: null }),
}));

/** Whether the item's kind, product and marks may be shown: not in blind mode, or once its first look is recorded. */
export function revealed(blind: boolean, d: Disposition | undefined): boolean {
  return !blind || d?.firstLook != null || d?.category != null;
}

/**
 * The item of a review decision. For a pathology study it carries the display
 * settings of the open slide (#286), a copy, so a reviewer's view can be set
 * up again; null for radiology or with no slide open.
 */
export function decisionItem(
  study: Study,
  version: number,
  itemId: string,
  decision: 'first-look' | 'category',
  category: string,
): { itemId: string; version: number; decision: 'first-look' | 'category'; category: string; display: DisplayRecord | null } {
  const domain = study.versions[version - 1]?.plan.domain;
  const shown = domain === 'pathology' ? useReviewSession.getState().display : null;
  return { itemId, version, decision, category, display: shown ? { ...shown } : null };
}
