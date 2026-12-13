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
 */
import { useMemo, useRef, useState } from 'react';
import { Play, Plus, TriangleAlert, X } from 'lucide-react';
import type { LabelList } from '../../lib/labels/lists';
import {
  describeRows,
  matchedText,
  modelLabelsOf,
  setRowLabels,
  unusedModelLabels,
  type DraftRow,
  type MappingDraft,
  type MappingRow,
  type MatchRule,
} from '../../lib/labels/mapping';
import { Button } from '../ui/Button';
import { CollapsibleSection } from '../ui/Collapsible';
import { Select } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { Sheet } from '../ui/Sheet';
import { Tag } from '../ui/Tag';

/** Said under a label matched by anything but its own name. */
const HOW_TEXT: Record<MatchRule, string> = {
  name: '',
  synonym: 'Matched by another name',
  side: 'Matched by side (left or right)',
  plural: 'Matched as singular or plural',
};

const MARK_TEXT = { new: 'New in the list', changed: 'Changed in the model' } as const;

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
  const primary = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);

  const model = useMemo(() => modelLabelsOf(modelLabels), [modelLabels]);
  const listLabels = useMemo(() => new Map(list.schema.labels.map((l) => [l.value, l])), [list]);
  const modelName_ = (v: number) => modelLabels[v] ?? `Label ${v}`;
  const usedBy = new Map(rows.flatMap((r) => r.from.map((v) => [v, r.to] as const)));
  const orphanOf = new Map(draft.orphans.map((o) => [o.value, o.was]));
  // What changed since the mapping was saved comes first, as in the rows above.
  const marked = (value: number) => orphanOf.has(value) || draft.newModelLabels.includes(value);
  const notUsed = unusedModelLabels(modelLabels, rows);
  const unused = [...notUsed.filter((m) => marked(m.value)), ...notUsed.filter((m) => !marked(m.value))];

  /** Set one row's model labels; the reader chose them, so the row no longer says how it was matched. */
  function change(to: number, from: number[]) {
    setRows((cur) => setRowLabels(cur, to, from).map((r) => (r.to === to ? { ...r, how: null } : r)));
    setAdding((cur) => new Set([...cur].filter((v) => v !== to)));
    setDirty(true);
  }

  function pick(row: DraftRow, index: number, value: string) {
    if (value === '') {
      // "Leave empty" on the first chooser empties the row.
      change(row.to, index === 0 ? [] : row.from.filter((_, i) => i !== index));
      return;
    }
    const next = [...row.from];
    next[index] = Number(value);
    change(row.to, next);
  }

  /** Focus a control of this row once it has rendered. */
  function focusIn(to: number, selector: string) {
    requestAnimationFrame(() => body.current?.querySelector<HTMLElement>(`[data-row="${to}"] ${selector}`)?.focus());
  }

  const intro = draft.saved
    ? `Saved for this model and list: ${describeRows(draft.rows)}.`
    : `${matchedText(draft)}. ${draft.matched === draft.total ? 'Check the matches, then run.' : 'Choose what fills each of your labels.'}`;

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
          <Button ref={primary} variant="primary" onClick={() => onConfirm(rows.map(({ to, from }) => ({ to, from: [...from] })))}>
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
        {draft.stale && (
          <InlineMessage tone="warning" role="status">
            The label list or the model changed since this was saved. Check what is marked.
          </InlineMessage>
        )}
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
              const how = row.how ? HOW_TEXT[row.how] : '';
              // Every model label is offered; one that fills another label says so.
              const options = (own: number | null, others: readonly number[]) =>
                model
                  .filter((m) => m.value === own || !others.includes(m.value))
                  .map((m) => {
                    const at = usedBy.get(m.value);
                    const elsewhere = at !== undefined && at !== row.to ? ` (fills ${listLabels.get(at)?.name ?? 'another label'} now)` : '';
                    return (
                      <option key={m.value} value={m.value}>
                        {m.name}
                        {elsewhere}
                      </option>
                    );
                  });
              const canAdd = row.from.length > 0 && !pending && row.from.length < model.length;
              return (
                <tr
                  key={row.to}
                  data-testid="mapping-row"
                  data-row={row.to}
                  data-label-name={label.name}
                  data-state={noMatch ? 'no-match' : row.from.length ? 'filled' : 'empty'}
                  {...(noMatch || row.mark ? { 'data-attention': '' } : {})}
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
                    {(noMatch || row.mark || how) && (
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 pl-5">
                        {noMatch && (
                          <span className="inline-flex items-center gap-1 text-body-sm text-fg">
                            <TriangleAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0 stroke-[1.5] text-warning" />
                            No match
                          </span>
                        )}
                        {row.mark && <Tag>{MARK_TEXT[row.mark]}</Tag>}
                        {how && !noMatch && <span className="text-caption text-subtle">{how}</span>}
                      </div>
                    )}
                  </th>
                  <td className="space-y-1.5 py-2">
                    {(row.from.length ? row.from : [null]).map((value, i) => (
                      <div key={i} className="flex items-center gap-1">
                        <Select
                          aria-label={i === 0 ? `Model label for ${label.name}` : `Model label ${i + 1} for ${label.name}`}
                          value={value ?? ''}
                          onChange={(e) => pick(row, i, e.target.value)}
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
                              focusIn(row.to, '[data-pending]');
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
                              change(row.to, row.from.filter((_, k) => k !== i));
                              focusIn(row.to, 'select');
                            }}
                          >
                            <X />
                          </Button>
                        )}
                      </div>
                    ))}
                    {pending && (
                      <div className="flex items-center gap-1">
                        <Select
                          data-pending=""
                          aria-label={`Model label ${row.from.length + 1} for ${label.name}`}
                          value=""
                          onChange={(e) => e.target.value && change(row.to, [...row.from, Number(e.target.value)])}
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
                            focusIn(row.to, 'select');
                          }}
                        >
                          <X />
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <p role="status" className="text-body-sm text-muted" data-testid="mapping-summary">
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
                  {m.name}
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
