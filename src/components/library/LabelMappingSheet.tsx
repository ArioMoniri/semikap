/**
 * "Match labels": before a model with several output labels runs under the
 * active label list, the reader sees which model labels fill which of their
 * labels, fixes a wrong match, merges several into one, or leaves a label
 * empty (lib/labels/mapping.ts). One screen: a row per label of the list,
 * rows that need a look first, and the model labels nobody uses folded below.
 *
 * Opened by Review › Run (InferencePanel): on Run when nothing is saved for
 * this model and list or the saved mapping is out of date, and from "Change"
 * in the Run options. The primary button is "Run" or "Save" accordingly.
 *
 * Arrow keys on a closed select change its value at every press, so a model
 * label another row uses is only held while the reader is on it (the select
 * shows it, with a line saying where it is now); it moves when the choice is
 * made, with Enter or on leaving the select. The status line then says what
 * moved and the row it left is marked. Browsing never changes another row.
 */
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Play, Plus, TriangleAlert, X } from 'lucide-react';
import type { LabelList } from '../../lib/labels/lists';
import {
  browseChoice,
  commitChoice,
  describeRows,
  matchCaption,
  matchedText,
  modelLabelName,
  modelLabelsOf,
  movedText,
  namedRows,
  setRowLabels,
  unusedModelLabels,
  type DraftRow,
  type HeldChoice,
  type MappingDraft,
  type MappingRow,
} from '../../lib/labels/mapping';
import { Button } from '../ui/Button';
import { CollapsibleSection } from '../ui/Collapsible';
import { Select } from '../ui/Input';
import { Sheet } from '../ui/Sheet';
import { Tag } from '../ui/Tag';

const MARK_TEXT = {
  new: 'New in the list',
  changed: 'Changed in the model',
  renamed: 'Changed in the list',
} as const;

/** "arteries is no longer in the model", "arteries and veins are …". */
function lostText(names: readonly string[]): string {
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  return `${list} ${names.length > 1 ? 'are' : 'is'} no longer in the model`;
}

export function LabelMappingSheet({
  modelName,
  modelLabels,
  list,
  draft,
  action,
  onConfirm,
  onClose,
}: {
  modelName: string;
  /** The model's output labels, value → name. */
  modelLabels: Readonly<Record<number, string>>;
  list: LabelList;
  draft: MappingDraft;
  /** "run": confirm and run the model. "save": confirm only (opened from Change). */
  action: 'run' | 'save';
  onConfirm(rows: MappingRow[]): void;
  onClose(): void;
}) {
  const [rows, setRows] = useState<DraftRow[]>(draft.rows);
  /** Rows with one more, still empty, chooser (after "Add another"). */
  const [adding, setAdding] = useState<ReadonlySet<number>>(new Set());
  const [dirty, setDirty] = useState(false);
  /** A choice that would take a model label from another row, while the reader is still on its select. */
  const [held, setHeld] = useState<HeldChoice | null>(null);
  /** Rows a made choice took a model label from: what went where. */
  const [movedOut, setMovedOut] = useState<ReadonlyMap<number, string>>(new Map());
  /** The status line's news: the last move. */
  const [news, setNews] = useState('');
  const primary = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  /** Where focus goes after the next render (a chooser that was replaced). */
  const focusNext = useRef<{ to: number; index: number; onlyIfLost: boolean } | null>(null);
  /** A pointer is down on Run or Save, and whether the blur that press caused moved a label. */
  const pressing = useRef(false);
  const movedOnPress = useRef(false);

  const model = useMemo(() => modelLabelsOf(modelLabels), [modelLabels]);
  const listLabels = useMemo(() => new Map(list.schema.labels.map((l) => [l.value, l])), [list]);
  const modelName_ = (v: number) => modelLabelName(modelLabels, v);
  const listName = (to: number) => listLabels.get(to)?.name ?? 'another label';

  // Focus lands on the chooser that now holds the label, never outside the sheet.
  useLayoutEffect(() => {
    const want = focusNext.current;
    if (!want) return;
    focusNext.current = null;
    const target = () => {
      const row = body.current?.querySelector<HTMLElement>(`[data-row="${want.to}"]`);
      return row?.querySelector<HTMLElement>(`select[data-index="${want.index}"]`) ?? row?.querySelector<HTMLElement>('select');
    };
    if (!want.onlyIfLost) return void target()?.focus();
    // Made on leaving the select: once focus has moved, follow only if it was lost with the chooser that went.
    requestAnimationFrame(() => {
      const active = document.activeElement;
      const dialog = body.current?.closest('[role="dialog"]');
      if (dialog && (!active || active === document.body || !dialog.contains(active))) target()?.focus();
    });
  });
  const usedBy = new Map(rows.flatMap((r) => r.from.map((v) => [v, r.to] as const)));
  const orphanOf = new Map(draft.orphans.map((o) => [o.value, o.was]));
  // What changed since the mapping was saved comes first, as in the rows above.
  const marked = (value: number) => orphanOf.has(value) || draft.newModelLabels.includes(value);
  const notUsed = unusedModelLabels(modelLabels, rows);
  const unused = [...notUsed.filter((m) => marked(m.value)), ...notUsed.filter((m) => !marked(m.value))];

  /** The reader chose for this row, so it no longer says how it was matched, nor that a label left it. */
  const chosen = (cur: DraftRow[], to: number) => cur.map((r) => (r.to === to ? { ...r, how: null, sides: undefined } : r));
  const dropMovedOut = (to: number) =>
    setMovedOut((cur) => {
      if (!cur.has(to)) return cur;
      const next = new Map(cur);
      next.delete(to);
      return next;
    });

  /** Set one row's model labels (the remove and cancel buttons). */
  function change(to: number, from: number[]) {
    setRows((cur) => chosen(setRowLabels(cur, to, from), to));
    setAdding((cur) => new Set([...cur].filter((v) => v !== to)));
    setHeld(null);
    dropMovedOut(to);
    setDirty(true);
  }

  /** A chooser's value changed (a click, or an arrow key on the closed select). */
  function pick(row: DraftRow, index: number, value: string) {
    const r = browseChoice(rows, { to: row.to, index, value: value === '' ? null : Number(value) });
    setHeld(r.held);
    if (r.held) return;
    if (value === '' && index >= row.from.length) return; // "Choose a model label" on the next chooser: nothing yet.
    setRows(chosen(r.rows, row.to));
    dropMovedOut(row.to);
    setDirty(true);
    if (index >= row.from.length) {
      // The next chooser became one of the row's: focus follows it.
      setAdding((cur) => new Set([...cur].filter((v) => v !== row.to)));
      focusNext.current = { to: row.to, index, onlyIfLost: false };
    }
  }

  /** Make the held choice (Enter, or leaving the select): the model label moves, and the sheet says so. */
  function commit(onlyIfLost: boolean) {
    if (!held) return;
    const r = commitChoice(rows, held);
    setHeld(null);
    // The row the label left no longer says how it was matched either.
    setRows(chosen(r.moved ? chosen(r.rows, r.moved.from) : r.rows, held.to));
    dropMovedOut(held.to);
    setDirty(true);
    if (r.moved) {
      if (pressing.current) movedOnPress.current = true;
      const name = modelName_(r.moved.value);
      setMovedOut((cur) => new Map(cur).set(r.moved!.from, `${name} moved to ${listName(r.moved!.to)}`));
      setNews(movedText(name, listName(r.moved.from), listName(r.moved.to)));
    }
    const pendingRow = rows.find((x) => x.to === held.to);
    if (pendingRow && held.index >= pendingRow.from.length) {
      setAdding((cur) => new Set([...cur].filter((v) => v !== held.to)));
      focusNext.current = { to: held.to, index: held.index, onlyIfLost };
    }
  }

  /** Focus a control of this row after the next render. */
  function focusIn(to: number, index: number) {
    focusNext.current = { to, index, onlyIfLost: false };
  }

  const intro = draft.resuggested
    ? `The saved mapping is out of date, so the labels are matched again by name: ${matchedText(draft)}.`
    : draft.stale
      ? 'The saved mapping is out of date. Check the rows that are marked.'
      : draft.saved
        ? `Saved for this model and list: ${describeRows(draft.rows)}.`
        : `${matchedText(draft)}. ${draft.matched === draft.total ? 'Check the matches, then run.' : 'Choose what fills each of your labels.'}`;
  /**
   * Run or Save. A press that finds a choice held, or whose own blur just made
   * one, only makes the move and shows it (status line, marked row), with
   * focus on the button: nothing runs or is saved until the next press, so a
   * stray arrow key is never applied unseen.
   */
  function confirm() {
    pressing.current = false;
    if (held || movedOnPress.current) {
      movedOnPress.current = false;
      if (held) commit(true);
      primary.current?.focus();
      return;
    }
    onConfirm(namedRows(rows, modelLabels, list));
  }
  const pressHandlers = {
    onPointerDown: () => {
      pressing.current = true;
      movedOnPress.current = false;
    },
    onPointerUp: () => void (pressing.current = false),
    onPointerCancel: () => void (pressing.current = false),
  };

  return (
    <Sheet
      title="Match labels"
      description={intro}
      onClose={onClose}
      keepOnOutsideClick={dirty}
      initialFocus={() => body.current?.querySelector<HTMLElement>('[data-attention] select') ?? primary.current}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button ref={primary} variant="primary" onClick={confirm} {...pressHandlers}>
            {action === 'run' ? (
              <>
                <Play /> Run
              </>
            ) : (
              'Save'
            )}
          </Button>
        </>
      }
    >
      <div ref={body} className="space-y-3" data-testid="label-mapping">
        <table className="w-full border-collapse text-left text-body" aria-label="Label mapping">
          <thead>
            <tr className="border-b border-line-strong align-bottom text-body-sm text-muted">
              <th scope="col" className="w-[46%] pb-1.5 pr-3 font-medium">
                Your label
                <span className="block truncate text-caption font-normal text-subtle" title={list.schema.name}>
                  {list.schema.name}
                </span>
              </th>
              <th scope="col" className="max-w-0 pb-1.5 font-medium">
                Model label
                <span className="block truncate text-caption font-normal text-subtle" title={modelName}>
                  {modelName}
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const label = listLabels.get(row.to);
              if (!label) return null;
              const noMatch = row.noMatch && row.from.length === 0;
              const pending = adding.has(row.to);
              const how = matchCaption(row);
              const movedAway = movedOut.get(row.to);
              const heldHere = (i: number) => (held && held.to === row.to && held.index === i ? held : null);
              // Every model label is offered; one that fills another label says where.
              const options = (own: number | null, others: readonly number[]) =>
                model
                  .filter((m) => m.value === own || !others.includes(m.value))
                  .map((m) => {
                    const at = usedBy.get(m.value);
                    const elsewhere = at !== undefined && at !== row.to ? ` (in ${listName(at)})` : '';
                    return (
                      <option key={m.value} value={m.value}>
                        {modelName_(m.value)}
                        {elsewhere}
                      </option>
                    );
                  });
              /** Said under a chooser that holds a label another row has. */
              const heldLine = (i: number) => {
                const h = heldHere(i);
                return h ? (
                  <p className="text-caption text-muted" data-testid="held-note">
                    In {listName(h.from)} now. Press Enter or leave this field to move it here.
                  </p>
                ) : null;
              };
              const chooser = {
                onBlur: () => commit(true),
                onKeyDown: (e: KeyboardEvent) => {
                  if (e.key !== 'Enter' || !held) return;
                  e.preventDefault();
                  commit(false);
                },
              };
              const canAdd = row.from.length > 0 && !pending && row.from.length < model.length;
              return (
                <tr
                  key={row.to}
                  data-testid="mapping-row"
                  data-row={row.to}
                  data-label-name={label.name}
                  data-state={noMatch ? 'no-match' : row.from.length ? 'filled' : 'empty'}
                  {...(noMatch || row.mark ? { 'data-attention': '' } : {})}
                  {...(movedAway ? { 'data-moved': '' } : {})}
                  className="border-b border-line align-top last:border-b-0"
                >
                  <th scope="row" className="py-2 pr-3 font-normal">
                    <div className="flex min-h-7 items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="h-3 w-3 shrink-0 rounded-sm border border-line-control forced-color-adjust-none"
                        style={{ backgroundColor: label.color }}
                      />
                      <span className="min-w-0 break-words text-fg">{label.name}</span>
                    </div>
                    {(noMatch || row.mark || how || movedAway || row.lost) && (
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 pl-5">
                        {noMatch && (
                          <span className="inline-flex items-center gap-1 text-body-sm text-fg">
                            <TriangleAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0 stroke-[1.5] text-warning" />
                            No match
                          </span>
                        )}
                        {row.mark && <Tag>{MARK_TEXT[row.mark]}</Tag>}
                        {movedAway && <Tag>{movedAway}</Tag>}
                        {row.was && <span className="text-caption text-subtle">Was {row.was}</span>}
                        {row.lost && <span className="text-caption text-subtle">{lostText(row.lost)}</span>}
                        {how && !noMatch && <span className="text-caption text-subtle">{how}</span>}
                      </div>
                    )}
                  </th>
                  <td className="space-y-1.5 py-2">
                    {(row.from.length ? row.from : [null]).map((value, i) => (
                      <div key={i} className="space-y-1">
                        <div className="flex items-center gap-1">
                          <Select
                            data-index={i}
                            aria-label={i === 0 ? `Model label for ${label.name}` : `Model label ${i + 1} for ${label.name}`}
                            value={heldHere(i)?.value ?? value ?? ''}
                            onChange={(e) => pick(row, i, e.target.value)}
                            {...chooser}
                          >
                            {i === 0 && <option value="">Leave empty</option>}
                            {options(value, row.from)}
                          </Select>
                          {i === 0 && !canAdd ? (
                            <span className="w-7 shrink-0" />
                          ) : i === 0 ? (
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Add another model label to ${label.name}`}
                              title="Merge another model label into this label"
                              onClick={() => {
                                setAdding((cur) => new Set(cur).add(row.to));
                                focusIn(row.to, row.from.length);
                              }}
                            >
                              <Plus />
                            </Button>
                          ) : (
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Remove ${modelName_(value!)} from ${label.name}`}
                              title="Remove"
                              onClick={() => {
                                change(
                                  row.to,
                                  row.from.filter((_, k) => k !== i)
                                );
                                focusIn(row.to, 0);
                              }}
                            >
                              <X />
                            </Button>
                          )}
                        </div>
                        {heldLine(i)}
                      </div>
                    ))}
                    {pending && (
                      <div className="space-y-1">
                        <div className="flex items-center gap-1">
                          <Select
                            data-pending=""
                            data-index={row.from.length}
                            aria-label={`Model label ${row.from.length + 1} for ${label.name}`}
                            value={heldHere(row.from.length)?.value ?? ''}
                            onChange={(e) => pick(row, row.from.length, e.target.value)}
                            {...chooser}
                          >
                            <option value="">Choose a model label</option>
                            {options(null, row.from)}
                          </Select>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Cancel adding a model label to ${label.name}`}
                            title="Remove"
                            onClick={() => {
                              setAdding((cur) => new Set([...cur].filter((v) => v !== row.to)));
                              setHeld(null);
                              focusIn(row.to, 0);
                            }}
                          >
                            <X />
                          </Button>
                        </div>
                        {heldLine(row.from.length)}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <p role="status" className="text-body-sm text-muted" data-testid="mapping-summary">
          {news ? `${news} ` : ''}
          {describeRows(rows)}.{unused.length > 0 ? ` ${unused.length} of the model's labels ${unused.length === 1 ? 'is' : 'are'} not used.` : ''}
        </p>

        {unused.length > 0 && (
          <CollapsibleSection
            title={`Model labels not used (${unused.length})`}
            defaultOpen={draft.orphans.length > 0 || draft.newModelLabels.length > 0}
            className="border-t"
            contentClassName="space-y-1.5"
          >
            <p className="text-body-sm text-muted">These are left out of the result. Choose one above to use it.</p>
            <ul className="space-y-1" aria-label="Model labels not used">
              {unused.map((m) => (
                <li key={m.value} className="flex flex-wrap items-center gap-1.5 text-body text-fg">
                  {modelName_(m.value)}
                  {orphanOf.has(m.value) && (
                    <span className="inline-flex items-center gap-1 text-body-sm text-fg">
                      <TriangleAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0 stroke-[1.5] text-warning" />
                      {orphanOf.get(m.value) ? `Filled ${orphanOf.get(m.value)}, which is no longer in the list` : 'Filled a label that is no longer in the list'}
                    </span>
                  )}
                  {draft.newModelLabels.includes(m.value) && <Tag>New in the model</Tag>}
                </li>
              ))}
            </ul>
          </CollapsibleSection>
        )}
      </div>
    </Sheet>
  );
}
