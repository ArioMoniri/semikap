/**
 * The review queue of a locked study (#258 Q1), under its results: every miss
 * and false alarm the locked result counts, plus the fixed controls, in the
 * declared order (lib/study/review-queue.ts). One item is in hand: J and K
 * move to the next and previous item, the number keys record a category.
 *
 * Review is not evaluation. A disposition is a `review.decided` record in the
 * study's audit chain (`studyStore().recordReview`); it never changes a locked
 * version or a number above. The "after review" table counts them, labelled
 * secondary and not pre-specified.
 *
 * Blind first look (on by default): the item's kind, product and score stay
 * hidden until the reviewer records a first look, so controls and errors look
 * the same (medical review §3, pathology medical review §4.4).
 *
 * "Open in Radiology" or "Open in Pathology" opens the item in hand in the
 * viewer (#258 Q2, through `useReviewSession().requestOpen`); the viewer's
 * review bar has the same keys and a way back here.
 *
 * Every component here carries `data-result` (strict review T2).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { lockedAnalysis, type Study, type StudyContext } from '../../../lib/plan/study';
import type { LoadedRows } from '../../../lib/results/reload';
import { studyStore } from '../../../lib/state/study-store';
import { decisionItem, revealed, useReviewSession } from '../../../lib/state/review-session';
import {
  afterReview,
  buildReviewQueue,
  categoriesFor,
  dispositions,
  FIRST_LOOK,
  itemFacts,
  kindLabel,
  queueRule,
  type Disposition,
  type QueueOrder,
  type ReviewItem,
  type ReviewQueue as Queue,
} from '../../../lib/study/review-queue';
import type { EvalUnit } from '../../../lib/study/eval-unit';
import { Button } from '../../ui/Button';
import { Checkbox } from '../../ui/Input';
import { InlineMessage } from '../../ui/Panel';
import { Segmented } from '../../ui/Tabs';
import { ReferenceVersions } from './ReferenceVersions';

/** Per plan product, the key its findings are under in the units: its plan id, or the name the import gave it. */
function findingKeysOf(products: readonly { id: string; name: string }[], units: readonly EvalUnit[]): (string | null)[] {
  const has = (k: string) => units.some((u) => u.findings !== undefined && Object.prototype.hasOwnProperty.call(u.findings, k));
  return products.map((p) => (has(p.id) ? p.id : has(p.name.trim().normalize('NFC')) ? p.name.trim().normalize('NFC') : null));
}

function useQueue(study: Study, rows: LoadedRows, version: number, ctx: StudyContext, order: QueueOrder): { queue: Queue | null; error: string | null } {
  const [state, setState] = useState<{ queue: Queue | null; error: string | null }>({ queue: null, error: null });
  const lock = study.versions[version - 1]?.lockSha256;
  useEffect(() => {
    let alive = true;
    setState({ queue: null, error: null });
    void (async () => {
      const analysis = lockedAnalysis(study, { version, appVersion: ctx.appVersion, statsVersion: ctx.statsVersion });
      const q = await buildReviewQueue(analysis, rows.units, { order, ...(rows.slides ? { slides: rows.slides } : {}) });
      if (alive) setState({ queue: q, error: null });
    })().catch((e: unknown) => alive && setState({ queue: null, error: (e as Error).message }));
    return () => {
      alive = false;
    };
    // The queue depends on the lock, the rows and the order only; a new audit record does not change it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lock, rows, order]);
  return state;
}

/** The counts of the review, apart from the locked results. */
function AfterReviewTable({ queue, done }: { queue: Queue; done: ReadonlyMap<string, Disposition> }) {
  const a = afterReview(queue, done);
  return (
    <section className="space-y-1.5" data-result="after-review" data-testid="after-review" aria-labelledby="after-review-heading">
      <h4 id="after-review-heading" className="text-body-sm font-medium text-fg">
        After review (secondary, not pre-specified)
      </h4>
      <p className="text-caption text-subtle">
        Counts of what was recorded in the review. The locked results above do not change. Reviewing mostly the product’s errors and correcting the
        reference from them would make the product look better than it is (discrepant analysis), which is why controls are mixed in.
      </p>
      <table className="w-full text-body-sm" aria-label="After review">
        <thead>
          <tr className="text-left text-caption text-subtle">
            <th className="py-1 pr-3 font-normal">Items</th>
            <th className="py-1 pr-3 font-normal">Reviewed</th>
            <th className="py-1 font-normal">Categories</th>
          </tr>
        </thead>
        <tbody>
          {a.rows.map((r) => (
            <tr key={`${r.productIndex}:${r.kind}`} className="border-t border-line align-top" data-row={`${r.productIndex ?? 'control'}:${r.kind}`}>
              <td className="py-1 pr-3">
                {r.productIndex === null ? 'Controls' : `Product ${r.productIndex}, ${r.kind === 'miss' ? 'misses' : 'false alarms'}`} ({r.items})
              </td>
              <td className="py-1 pr-3 tabular-nums">{r.reviewed}</td>
              <td className="py-1">{r.byCategory.length ? r.byCategory.map((c) => `${c.label}: ${c.count}`).join('; ') : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-body-sm text-fg" data-testid="after-review-reference">
        References called wrong: {a.referenceWrong.positiveToNegative} positive to negative, {a.referenceWrong.negativeToPositive} negative to positive. The
        locked reference stays as it is. Corrections can be saved as a new reference version below.
      </p>
    </section>
  );
}

/** The item in hand: its facts, the first look in blind mode, then its categories. */
function ItemPanel({
  queue,
  item,
  index,
  d,
  shown,
  busy,
  onRecord,
  onOpen,
}: {
  queue: Queue;
  item: ReviewItem;
  index: number;
  d: Disposition | undefined;
  shown: boolean;
  busy: boolean;
  onRecord(decision: 'first-look' | 'category', category: string): void;
  onOpen(): void;
}) {
  const cats = shown ? categoriesFor(queue.domain, item) : FIRST_LOOK;
  const current = shown ? d?.category : d?.firstLook;
  return (
    <div className="space-y-2 rounded-sm border border-line p-2" data-result="review-item" data-testid="review-item" data-item={item.id} data-shown={shown}>
      <p className="text-body-sm font-medium text-fg" data-testid="review-item-heading">
        Item {index + 1} of {queue.items.length}
      </p>
      <p className="break-words text-body-sm text-fg" data-testid="review-item-facts">
        {itemFacts(queue, item, shown)}
      </p>
      <div role="group" aria-label={shown ? 'Category' : 'First look'} className="flex flex-wrap gap-1.5">
        {cats.map((c, k) => (
          <Button
            key={c.key}
            size="xs"
            variant={current === c.key ? 'primary' : 'secondary'}
            aria-pressed={current === c.key}
            disabled={busy}
            onClick={() => onRecord(shown ? 'category' : 'first-look', c.key)}
            data-category={c.key}
          >
            {k < 9 ? `${k + 1}. ` : ''}
            {c.label}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" onClick={onOpen} data-testid="review-open">
          Open in {queue.domain === 'radiology' ? 'Radiology' : 'Pathology'}
        </Button>
        <span className="text-caption text-subtle">
          {queue.domain === 'radiology'
            ? 'On the exam’s images open in Review › Radiology, at the slice of its first box.'
            : 'On the slide open in Review › Pathology, when it is this item’s slide (by its SHA-256 in the locked slide list).'}
        </span>
      </div>
      <p className="text-caption text-subtle" data-testid="review-item-status">
        {d?.category
          ? `Recorded: ${categoriesFor(queue.domain, item).find((c) => c.key === d.category)?.label ?? d.category}, by ${d.actor}.`
          : d?.firstLook
            ? `First look recorded: ${FIRST_LOOK.find((c) => c.key === d.firstLook)?.label ?? d.firstLook}. Now choose a category.`
            : shown
              ? 'Not reviewed yet.'
              : 'Blind first look: record what you see before the item’s kind and the product’s marks are shown.'}
      </p>
    </div>
  );
}

/**
 * Queue item styles. The item in hand has an accent bar on its left (3:1 or
 * more against the list in both themes), the accent wash and medium weight,
 * so it stays marked when the focus is elsewhere; a hovered item only gets
 * the hover fill.
 */
const QUEUE_ITEM =
  'relative w-full rounded-sm py-1 pl-2.5 pr-1.5 text-left text-body-sm before:absolute before:inset-y-1 before:left-0.5 before:w-[3px] before:rounded-sm';
const QUEUE_ITEM_CURRENT = 'bg-accent-soft font-medium text-fg before:bg-accent';
const QUEUE_ITEM_OTHER = 'text-muted hover:bg-hover hover:text-fg';

/** The queue under the primary version's results. */
export function ReviewQueue({
  study,
  version,
  rows,
  profileId,
  ctx,
  onStudy,
}: {
  study: Study;
  version: number;
  rows: LoadedRows;
  profileId: string;
  ctx: StudyContext;
  onStudy(s: Study): void;
}) {
  const [order, setOrder] = useState<QueueOrder>('random');
  const { queue, error } = useQueue(study, rows, version, ctx, order);
  const session = useReviewSession();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const lock = study.versions[version - 1]!.lockSha256;
  const done = useMemo(() => dispositions(study, lock), [study, lock]);
  const listRef = useRef<HTMLOListElement | null>(null);
  const studyRef = useRef(study);
  studyRef.current = study;

  const record = useCallback(
    async (itemId: string, decision: 'first-look' | 'category', category: string) => {
      setBusy(true);
      setFailed(null);
      try {
        // With the open slide's display settings (#286): the viewer's review bar records through this callback too.
        const item = decisionItem(studyRef.current, version, itemId, decision, category);
        const s = await studyStore().recordReview(profileId, studyRef.current.id, item, { actor: ctx.actor });
        // At once, not after the next render: the viewer reopens the item with its marks after a first look.
        useReviewSession.getState().setDone(dispositions(s, s.versions[version - 1]!.lockSha256));
        onStudy(s);
      } catch (e) {
        setFailed((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [profileId, version, ctx.actor, onStudy],
  );

  const units = useMemo(() => new Map<string, EvalUnit>(rows.units.map((u) => [u.unitId.normalize('NFC'), u])), [rows]);
  const locked = study.versions[version - 1]!;
  const findingKeys = useMemo(() => findingKeysOf(locked.plan.products, rows.units), [locked, rows]);
  const slides = useMemo(() => (locked.data.slides ?? []).map((x) => ({ slideKey: x.slideKey, sha256: x.sha256 })), [locked]);
  useEffect(() => {
    if (queue) useReviewSession.getState().start({ queue, units, record, findingKeys, slides, profileId, plan: locked.plan });
  }, [queue, units, record, findingKeys, slides, profileId, locked]);
  useEffect(() => useReviewSession.getState().setDone(done), [done]);
  useEffect(() => () => useReviewSession.getState().clear(), []);

  const items = queue?.items ?? [];
  const index = Math.min(session.index, Math.max(0, items.length - 1));
  const item = items[index];
  const d = item ? done.get(item.id) : undefined;
  const shown = revealed(session.blind, d);

  // Keep the item in hand in view, and focused when the list has focus.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLButtonElement>(`[data-index="${index}"]`);
    if (!el) return;
    el.scrollIntoView?.({ block: 'nearest' });
    if (listRef.current?.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, [index]);

  /** Go to the viewer of the study's domain and open the item there (Q2). */
  const openItem = (k: number) => {
    location.hash = queue?.domain === 'pathology' ? '#/review/pathology' : '#/review/radiology';
    useReviewSession.getState().requestOpen(k);
  };

  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement;
    if (t.closest('input, select, textarea, [contenteditable="true"]')) return;
    const k = e.key.toLowerCase();
    if (k === 'j' || k === 'k') {
      e.preventDefault();
      session.move(k === 'j' ? 1 : -1);
      return;
    }
    if (item && /^[1-9]$/.test(e.key) && !busy) {
      const cats = shown ? categoriesFor(queue!.domain, item) : FIRST_LOOK;
      const c = cats[Number(e.key) - 1];
      if (c) {
        e.preventDefault();
        void record(item.id, shown ? 'category' : 'first-look', c.key);
      }
    }
  };

  return (
    <section className="space-y-2" data-result="review-queue" data-testid="review-queue" aria-labelledby="review-queue-heading" onKeyDown={onKey}>
      <h3 id="review-queue-heading" className="text-body font-medium text-fg">
        Review queue
      </h3>
      <p className="text-body-sm text-muted">
        Review is separate from the locked results: what you record here goes into the study’s audit chain and changes no number above.
      </p>
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      {failed && <InlineMessage tone="danger">{failed}</InlineMessage>}
      {queue && (
        <>
          <ul className="list-disc space-y-0.5 pl-4 text-caption text-subtle" data-testid="queue-rule">
            {queueRule(queue).map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <Segmented
              label="Order"
              value={order}
              onChange={(v) => setOrder(v as QueueOrder)}
              items={[
                { id: 'random', label: 'Random' },
                { id: 'by-unit', label: `By ${queue.unit}` },
              ]}
            />
            <Checkbox label="Blind first look" checked={session.blind} onChange={(e) => session.setBlind(e.target.checked)} />
            <span className="text-caption text-subtle">J next, K previous, 1–9 a category.</span>
          </div>
          {items.length === 0 ? (
            <p className="text-body-sm text-muted">Nothing to review: no product missed or flagged anything wrongly, and there are no controls.</p>
          ) : (
            <div className="grid gap-2 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
              <ol ref={listRef} className="max-h-72 space-y-0.5 overflow-auto rounded-sm border border-line p-1" aria-label="Queue items" data-testid="queue-items">
                {items.map((it, k) => {
                  const di = done.get(it.id);
                  const open = revealed(session.blind, di);
                  return (
                    <li key={it.id}>
                      <button
                        type="button"
                        data-index={k}
                        data-item={it.id}
                        data-unit={it.unitId}
                        aria-current={k === index ? 'true' : undefined}
                        tabIndex={k === index ? 0 : -1}
                        onClick={() => session.select(k)}
                        className={`${QUEUE_ITEM} ${k === index ? QUEUE_ITEM_CURRENT : QUEUE_ITEM_OTHER}`}
                      >
                        <span className="tabular-nums">{k + 1}.</span> {open ? `${it.productIndex === null ? 'Control' : `Product ${it.productIndex}`} · ${kindLabel(it)}` : 'Not shown yet'}
                        {di?.category ? ' · reviewed' : ''}
                      </button>
                    </li>
                  );
                })}
              </ol>
              {item && <ItemPanel queue={queue} item={item} index={index} d={d} shown={shown} busy={busy} onRecord={(dec, c) => void record(item.id, dec, c)} onOpen={() => openItem(index)} />}
            </div>
          )}
          <AfterReviewTable queue={queue} done={done} />
          <ReferenceVersions study={study} version={version} queue={queue} done={done} units={rows.units} profileId={profileId} actor={ctx.actor} onStudy={onStudy} />
        </>
      )}
    </section>
  );
}
