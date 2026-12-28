/**
 * The review queue over the viewer (#258 Q2): the item in hand, what opening
 * it did, its first look or categories, Previous and Next, and the way back
 * to the queue. Shown in Review › Radiology or Review › Pathology while a
 * queue of that domain is open on the results page.
 *
 * Keys: J the next item, K the previous one, each opened at once; 1–9 a
 * category (or the first look) while the bar has focus. Keys typed into the
 * viewer's own frame stay with the viewer.
 */
import { useEffect, useRef } from 'react';
import { revealed, useReviewSession } from '../../lib/state/review-session';
import { categoriesFor, FIRST_LOOK, itemFacts } from '../../lib/study/review-queue';
import { Button } from '../ui/Button';

const editable = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest('input, select, textarea, [contenteditable="true"]');

export function ReviewBar({ domain, className = 'bottom-2 left-2' }: { domain: 'radiology' | 'pathology'; /** Where it sits over the viewer. */ className?: string }) {
  const s = useReviewSession();
  const bar = useRef<HTMLDivElement | null>(null);
  const on = !!s.queue && s.queue.domain === domain && s.queue.items.length > 0;

  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || editable(e.target)) return;
      // Only while this domain's workspace is on screen.
      if (!bar.current || bar.current.closest('[hidden], [aria-hidden="true"]')) return;
      const k = e.key.toLowerCase();
      if (k !== 'j' && k !== 'k') return;
      e.preventDefault();
      const st = useReviewSession.getState();
      const next = Math.max(0, Math.min(st.queue!.items.length - 1, st.index + (k === 'j' ? 1 : -1)));
      if (next !== st.index) st.requestOpen(next);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [on]);

  if (!on) return null;
  const q = s.queue!;
  const item = q.items[s.index]!;
  const d = s.done.get(item.id);
  const shown = revealed(s.blind, d);
  const cats = shown ? categoriesFor(q.domain, item) : FIRST_LOOK;
  const current = shown ? d?.category : d?.firstLook;
  const opened = s.opened && s.opened.index === s.index ? s.opened : null;

  const choose = (key: string) => {
    if (!s.record) return;
    const first = !shown;
    // The buttons change after a first look: keep the focus in the bar, so its number keys go on working.
    bar.current?.focus({ preventScroll: true });
    void s.record(item.id, first ? 'first-look' : 'category', key).then(() => {
      // After the first look the item opens again, now with its marks.
      if (first) useReviewSession.getState().requestOpen(useReviewSession.getState().index);
    });
  };

  return (
    <div
      ref={bar}
      role="region"
      aria-label="Review queue"
      tabIndex={-1}
      data-testid="review-bar"
      data-item={item.id}
      data-index={s.index}
      className={`pointer-events-auto absolute ${className} z-30 max-w-[min(46rem,calc(100%-1rem))] space-y-1.5 rounded-sm border border-line bg-panel p-2 text-body-sm text-fg shadow-overlay outline-none`}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || !/^[1-9]$/.test(e.key)) return;
        const c = cats[Number(e.key) - 1];
        if (c) {
          e.preventDefault();
          choose(c.key);
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium" data-testid="review-bar-heading">
          Review queue: item {s.index + 1} of {q.items.length}
        </span>
        <span className="break-words text-muted" data-testid="review-bar-facts">
          {itemFacts(q, item, shown)}
        </span>
      </div>
      <p
        className={`text-caption ${opened && !opened.ok ? 'text-danger' : 'text-subtle'}`}
        role="status"
        data-testid="review-bar-status"
        data-ok={opened ? String(opened.ok) : undefined}
        data-ms={opened ? String(Math.round(opened.ms)) : undefined}
      >
        {opened ? opened.text : 'Opening…'}
      </p>
      <div role="group" aria-label={shown ? 'Category' : 'First look'} className="flex flex-wrap gap-1">
        {cats.map((c, k) => (
          <Button key={c.key} size="xs" variant={current === c.key ? 'primary' : 'secondary'} aria-pressed={current === c.key} onClick={() => choose(c.key)} data-category={c.key}>
            {k < 9 ? `${k + 1}. ` : ''}
            {c.label}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" variant="secondary" disabled={s.index === 0} onClick={() => s.requestOpen(s.index - 1)}>
          Previous (K)
        </Button>
        <Button size="xs" variant="secondary" disabled={s.index === q.items.length - 1} onClick={() => s.requestOpen(s.index + 1)}>
          Next (J)
        </Button>
        <a href="#/evaluate/study" className="inline-flex min-h-6 items-center rounded-sm text-body-sm text-accent underline-offset-2 hover:underline" data-testid="review-back">
          Back to the review queue
        </a>
      </div>
    </div>
  );
}
