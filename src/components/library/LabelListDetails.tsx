/**
 * Library › Label lists › Details: the selected list's labels, edited in
 * place (colour, name, guideline; saved when a field is left), reordered by
 * drag or with Move up and Move down (the handle also moves with the arrow
 * keys), and retired rather than deleted, so a value is never reused. One
 * Checks chip for coded concepts marked for checking. Actions: use the list,
 * export the JSON, rename, delete (asks first).
 */

import { useEffect, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, Download, GripVertical, Pencil, Plus, Trash2, Archive } from 'lucide-react';
import { useLabelSchemaStore } from '../../lib/labels/store';
import {
  addListLabel,
  deleteList,
  moveLabel,
  orderedLabels,
  renameList,
  retireListLabel,
  updateListLabel,
  type LabelList,
  type LabelListsRecord,
} from '../../lib/labels/lists';
import { codesToCheck, labelSchemaToJson, type CodedConcept, type SchemaLabel } from '../../lib/labels/schema';
import { downloadText } from '../../lib/ui/download';
import { count, formatDate } from '../../lib/ui/format';
import { Button } from '../ui/Button';
import { CollapsibleSection } from '../ui/Collapsible';
import { ConfirmDialog } from '../ui/Dialog';
import { Input } from '../ui/Input';
import { InlineMessage, KeyValue } from '../ui/Panel';
import { StatusDot } from '../ui/Tag';
import { toast } from '../ui/Toast';

const now = () => new Date().toISOString();
const codeText = (c: CodedConcept) => `${c.meaning} (${c.scheme} ${c.value})`;
const handleOf = (value: number) => document.querySelector<HTMLElement>(`[data-label-handle="${value}"]`);

function fileSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'labels';
}

/** One label, edited in place. Name and guideline are saved when the field is left (or on Enter for the name). */
function LabelRow({
  label,
  first,
  last,
  onPatch,
  onMove,
  onRetire,
  onDragStart,
  onDropOn,
}: {
  label: SchemaLabel;
  first: boolean;
  last: boolean;
  onPatch(patch: Partial<Pick<SchemaLabel, 'name' | 'color' | 'description'>>): boolean;
  onMove(delta: -1 | 1, fromHandle?: boolean): void;
  onRetire(): void;
  onDragStart(): void;
  onDropOn(): void;
}) {
  const [name, setName] = useState(label.name);
  const [guideline, setGuideline] = useState(label.description ?? '');
  useEffect(() => setName(label.name), [label.name]);
  useEffect(() => setGuideline(label.description ?? ''), [label.description]);

  function saveName() {
    if (name.trim() === label.name) return;
    if (!onPatch({ name: name.trim() })) setName(label.name);
  }
  function saveGuideline() {
    if (guideline.trim() === (label.description ?? '')) return;
    onPatch({ description: guideline.trim() });
  }
  function onHandleKey(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      onMove(e.key === 'ArrowUp' ? -1 : 1, true);
    }
  }

  return (
    <li
      data-testid="list-label"
      data-label-name={label.name}
      className="flex items-start gap-1.5 border-b border-line px-3 py-2"
      onDragOver={(e: DragEvent) => e.preventDefault()}
      onDrop={(e: DragEvent) => {
        e.preventDefault();
        onDropOn();
      }}
    >
      <button
        type="button"
        draggable
        data-label-handle={label.value}
        aria-label={`Reorder ${label.name}`}
        title="Drag, or use the arrow keys, to reorder"
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          onDragStart();
        }}
        onKeyDown={onHandleKey}
        className="mt-1 cursor-grab rounded-sm p-0.5 text-subtle hover:bg-hover hover:text-fg"
      >
        <GripVertical className="h-4 w-4" aria-hidden />
      </button>
      <input
        type="color"
        value={label.color}
        onChange={(e) => onPatch({ color: e.target.value })}
        aria-label={`Colour of ${label.name}`}
        className="mt-0.5 h-7 w-8 shrink-0 cursor-pointer rounded-sm border border-line-control bg-raised p-0.5"
      />
      <div className="min-w-0 flex-1 space-y-1">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={saveName}
          onKeyDown={(e) => {
            if (e.key === 'Enter') saveName();
          }}
          aria-label={`Name of label ${label.value}`}
        />
        <textarea
          value={guideline}
          onChange={(e) => setGuideline(e.target.value)}
          onBlur={saveGuideline}
          rows={2}
          placeholder="Guideline for readers"
          aria-label={`Guideline for ${label.name}`}
          className="w-full rounded-sm border border-line-control bg-raised px-2 py-1 text-body-sm text-fg placeholder:text-subtle"
        />
      </div>
      <div className="flex shrink-0 flex-col">
        <Button variant="ghost" size="icon-sm" onClick={() => onMove(-1)} disabled={first} aria-label={`Move ${label.name} up`} title="Move up">
          <ArrowUp />
        </Button>
        <Button variant="ghost" size="icon-sm" onClick={() => onMove(1)} disabled={last} aria-label={`Move ${label.name} down`} title="Move down">
          <ArrowDown />
        </Button>
        <Button variant="ghost" size="icon-sm" onClick={onRetire} aria-label={`Retire ${label.name}`} title="Retire: its value is never reused">
          <Archive />
        </Button>
      </div>
    </li>
  );
}

export function LabelListDetails({ list, active, onDeleted }: { list: LabelList; active: boolean; onDeleted(): void }) {
  const update = useLabelSchemaStore((s) => s.update);
  const setActive = useLabelSchemaStore((s) => s.setActive);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newLabel, setNewLabel] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [dragging, setDragging] = useState<number | null>(null);
  const labels = orderedLabels(list);
  const toCheck = codesToCheck(list.schema);
  const retired = list.schema.labels.length - labels.length;

  /** Apply a change; says Saved, or shows why not. */
  function apply(fn: (r: LabelListsRecord) => LabelListsRecord): boolean {
    try {
      update(fn);
      setError(null);
      setStatus('Saved.');
      return true;
    } catch (e) {
      setStatus(null);
      setError((e as Error).message);
      return false;
    }
  }

  function move(value: number, delta: -1 | 1, fromHandle = false) {
    apply((r) => moveLabel(r, list.id, value, delta, now()));
    // The handle keeps focus, so the arrow keys go on moving the same label.
    if (fromHandle) requestAnimationFrame(() => handleOf(value)?.focus());
  }

  function dropOn(target: number) {
    if (dragging === null || dragging === target) return;
    const order = labels.map((l) => l.value);
    const from = order.indexOf(dragging);
    const to = order.indexOf(target);
    const delta = to > from ? 1 : -1;
    const value = dragging;
    apply((r) => {
      let next = r;
      for (let i = from; i !== to; i += delta) next = moveLabel(next, list.id, value, delta, now());
      return next;
    });
    setDragging(null);
  }

  function addLabel() {
    if (!newLabel.trim()) return;
    if (apply((r) => addListLabel(r, list.id, newLabel, now()))) setNewLabel('');
  }

  function rename() {
    if (renaming === null) return;
    if (apply((r) => renameList(r, list.id, renaming, now()))) setRenaming(null);
  }

  return (
    <div data-testid="label-list-details">
      <div className="space-y-3 px-3 py-3">
        {renaming === null ? (
          <div>
            <h2 className="text-title font-semibold text-fg">{list.schema.name}</h2>
            <div className="text-body-sm text-muted">
              {count(labels.length, 'label')}
              {active ? ' · Used in Review and Evaluate' : ''}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <Input
              aria-label="List name"
              value={renaming}
              autoFocus
              maxLength={80}
              onChange={(e) => setRenaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') rename();
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setRenaming(null);
                }
              }}
            />
            <Button size="xs" variant="primary" onClick={rename}>
              Save
            </Button>
            <Button size="xs" onClick={() => setRenaming(null)}>
              Cancel
            </Button>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {!active && (
            <Button size="xs" variant="primary" onClick={() => setActive(list.id)}>
              Use this list
            </Button>
          )}
          <Button
            size="xs"
            onClick={() => downloadText(`${fileSlug(list.schema.name)}.labelschema.json`, labelSchemaToJson(list.schema), 'application/json')}
          >
            <Download /> Export JSON
          </Button>
          {renaming === null && (
            <Button size="xs" variant="ghost" onClick={() => setRenaming(list.schema.name)}>
              <Pencil /> Rename
            </Button>
          )}
        </div>
        <div aria-live="polite">
          {status && !error && (
            <p role="status" className="text-body-sm text-muted">
              {status}
            </p>
          )}
          {error && <InlineMessage tone="danger">{error}</InlineMessage>}
        </div>
      </div>

      <ol aria-label="Labels" className="border-t border-line">
        {labels.map((l, i) => (
          <LabelRow
            key={l.value}
            label={l}
            first={i === 0}
            last={i === labels.length - 1}
            onPatch={(p) => apply((r) => updateListLabel(r, list.id, l.value, p, now()))}
            onMove={(d, h) => move(l.value, d, h)}
            onRetire={() => apply((r) => retireListLabel(r, list.id, l.value, now()))}
            onDragStart={() => setDragging(l.value)}
            onDropOn={() => dropOn(l.value)}
          />
        ))}
      </ol>
      <div className="flex items-end gap-2 px-3 py-3">
        <Input
          value={newLabel}
          maxLength={64}
          onChange={(e) => setNewLabel(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') addLabel();
          }}
          placeholder="New label name"
          aria-label="New label name"
        />
        <Button size="sm" onClick={addLabel}>
          <Plus /> Add label
        </Button>
      </div>

      <div className="border-t border-line px-3 py-3">
        <KeyValue
          rows={[
            ['Labels', labels.length],
            ['Retired', retired === 0 ? 'None' : retired],
            ['Added', formatDate(list.addedAt)],
            ['Updated', formatDate(list.updatedAt)],
          ]}
        />
      </div>
      <CollapsibleSection
        title="Checks"
        className="border-t"
        trailing={
          <StatusDot status={toCheck.length ? 'warning' : 'success'}>
            {toCheck.length ? `${count(toCheck.length, 'code')} to check` : 'No codes to check'}
          </StatusDot>
        }
      >
        {toCheck.length ? (
          <ul className="space-y-1 text-body-sm">
            {toCheck.map((c, i) => (
              <li key={i} className="text-fg" title={c.code.note}>
                {c.label.name}: {codeText(c.code)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-body-sm text-muted">No coded concept is marked for checking.</p>
        )}
        <p className="pt-2 text-caption text-subtle">
          Codes go into DICOM-SEG exports. To change them, edit the exported file and import it as a new list.
        </p>
      </CollapsibleSection>
      <p className="px-3 py-3 text-caption text-subtle">Retired labels keep their values, so a value is never given to another label.</p>
      <div className="px-3 pb-3">
        <Button variant="danger" size="xs" onClick={() => setConfirming(true)}>
          <Trash2 /> Delete list…
        </Button>
      </div>
      {confirming && (
        <ConfirmDialog
          title={`Delete ${list.schema.name}?`}
          confirmLabel="Delete"
          onConfirm={() => {
            setConfirming(false);
            update((r) => deleteList(r, list.id));
            onDeleted();
            toast(`Deleted ${list.schema.name}.`, 'success');
          }}
          onClose={() => setConfirming(false)}
          description={active ? 'It is the list in use; Review and Evaluate then use none.' : 'It goes from this profile’s Library.'}
        >
          <p className="text-body-sm text-muted">Segments already made keep their names and colours.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
