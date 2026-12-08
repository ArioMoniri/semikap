/**
 * Review › Segment: the one label list chooser (#94). The active list names
 * and colours new segments, and is the list Run, Export and Evaluate match
 * labels against. Lists are managed in Library › Label lists.
 *
 * Home's Annotate (`?annotate=1`, the `radiology-annotate` picker) focuses
 * the chooser, or the link to add a list when there is none.
 */
import { useEffect, useRef } from 'react';
import { useLabelSchemaStore } from '../lib/labels/store';
import { REOPEN_EVENT, takeReopen } from '../lib/ui/commands';
import { Field, Select } from './ui/Input';

const LIBRARY_LABELS = '#/library/labels';
const LINK = 'text-accent underline-offset-2 hover:underline';

/** Focus an element once it is on screen (the page can still be hidden). Gives up after about a second. */
function focusSoon(get: () => HTMLElement | null, frames = 60): void {
  const el = get();
  if (el && el.getClientRects().length > 0) {
    el.focus({ preventScroll: false });
    return;
  }
  if (frames > 0) requestAnimationFrame(() => focusSoon(get, frames - 1));
}

export function LabelListChooser() {
  const lists = useLabelSchemaStore((s) => s.lists);
  const activeId = useLabelSchemaStore((s) => s.record.activeId);
  const setActive = useLabelSchemaStore((s) => s.setActive);
  const target = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const take = () => {
      if (takeReopen(['radiology-annotate'])) focusSoon(() => target.current);
    };
    take();
    window.addEventListener(REOPEN_EVENT, take);
    return () => window.removeEventListener(REOPEN_EVENT, take);
  }, []);

  const asks = !activeId;
  return (
    <div className="space-y-1.5">
      {lists.length > 0 && (
        <div className="flex items-end gap-2">
          <Field label="Label list" className="min-w-0 flex-1">
            <Select
              ref={(el) => {
                target.current = el;
              }}
              data-reopen="radiology-annotate"
              value={activeId ?? ''}
              onChange={(e) => setActive(e.target.value || null)}
            >
              <option value="">None: segments are named as you go</option>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.schema.name}
                </option>
              ))}
            </Select>
          </Field>
          <a href={LIBRARY_LABELS} className={`${LINK} shrink-0 pb-1.5 text-body-sm`}>
            Manage in Library
          </a>
        </div>
      )}
      {asks && (
        <p className="text-body-sm text-muted">
          Choose a label list, or{' '}
          <a
            href={LIBRARY_LABELS}
            className={LINK}
            {...(lists.length === 0
              ? {
                  ref: (el: HTMLAnchorElement | null) => {
                    target.current = el;
                  },
                  'data-reopen': 'radiology-annotate',
                }
              : {})}
          >
            add an example list
          </a>
          .
        </p>
      )}
    </div>
  );
}
