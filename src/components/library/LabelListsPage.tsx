/**
 * Library › Label lists (#94; was Settings › Labels): the profile's label
 * lists, one row each (Name · Labels · Used by · Updated), with the selected
 * one in Details; Esc closes Details. One primary action, "Add label list";
 * Import a file waits in the overflow menu. Empty, it offers the four
 * bundled example lists. The active list is chosen in Review › Segment.
 */

import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { FileJson, Plus } from 'lucide-react';
import { useLabelSchemaStore } from '../../lib/labels/store';
import { addList, newListId, uniqueListName, usedBy, type LabelList, type LabelListsRecord } from '../../lib/labels/lists';
import { activeLabels, parseLabelSchema, parseLabelSchemaJson, type LabelSchema } from '../../lib/labels/schema';
import { EXAMPLE_LABEL_SCHEMAS } from '../../lib/labels/examples';
import { cn } from '../../lib/ui/cn';
import { count, formatDate } from '../../lib/ui/format';
import { InspectorFrame } from '../shell/Inspector';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { FilePicker } from '../ui/FilePicker';
import { Field, Input } from '../ui/Input';
import { OverflowMenu } from '../ui/Menu';
import { InlineMessage, PageHeader } from '../ui/Panel';
import { Sheet } from '../ui/Sheet';
import { Table, THead, Td, Th, Tr } from '../ui/Table';
import { toast } from '../ui/Toast';
import { LabelListDetails } from './LabelListDetails';
import { NARROW_CONTENT } from '../../lib/ui/narrow';

const rowButton = (id: string) => document.querySelector<HTMLElement>(`[data-list-id="${CSS.escape(id)}"]`);
const now = () => new Date().toISOString();
const emptySchema = (name: string): LabelSchema => ({ schema: 'tamias.labelschema.v1', name, labels: [] });

/** Add a list under a free name (an example or a file whose name is taken gets "2"); returns its id. */
function addAsNew(update: (fn: (r: LabelListsRecord) => LabelListsRecord) => void, schema: LabelSchema): string {
  const id = newListId();
  update((r) => addList(r, { ...schema, name: uniqueListName(r, schema.name) }, { id, at: now() }));
  return id;
}

function ExampleButtons({ onAdd }: { onAdd(schema: LabelSchema): void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {EXAMPLE_LABEL_SCHEMAS.map((s) => (
        <Button key={s.name} size="sm" onClick={() => onAdd(parseLabelSchema(s))}>
          {s.name}
        </Button>
      ))}
    </div>
  );
}

function AddLabelListSheet({ focusImport, onClose, onAdded }: { focusImport: boolean; onClose(): void; onAdded(id: string): void }) {
  const update = useLabelSchemaStore((s) => s.update);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function onImport(file: File | undefined) {
    if (!file) return;
    try {
      const schema = parseLabelSchemaJson(await file.text());
      const id = addAsNew(update, schema);
      toast(`Added ${schema.name} (${count(activeLabels(schema).length, 'label')}).`, 'success');
      onAdded(id);
    } catch (e) {
      setError(`Could not read ${file.name}: ${(e as Error).message}`);
    }
  }

  function add(schema: LabelSchema, unique: boolean) {
    try {
      if (unique) onAdded(addAsNew(update, schema));
      else {
        const id = newListId();
        update((r) => addList(r, schema, { id, at: now() }));
        onAdded(id);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Sheet
      title="Add a label list"
      description="Start empty and add labels in Details, start from an example, or import a file."
      onClose={onClose}
      initialFocus={focusImport ? () => document.querySelector<HTMLElement>('[data-reopen="label-list-import"]') : undefined}
      keepOnOutsideClick={!!name}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => add(emptySchema(name), false)} disabled={!name.trim()}>
            Add list
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name" help="For example the study or the structures it covers.">
          <Input
            value={name}
            maxLength={80}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && name.trim()) add(emptySchema(name), false);
            }}
          />
        </Field>
        {error && <InlineMessage tone="danger">{error}</InlineMessage>}
        <div className="space-y-2">
          <h3 className="text-body font-medium text-fg">Or start from an example</h3>
          <ExampleButtons onAdd={(s) => add(s, true)} />
        </div>
        <FilePicker
          label="Or import a file"
          help="A label list (.json) exported from TAMIAS. It is added as a new list."
          accept=".json,application/json"
          testId="label-list-file"
          reopen="label-list-import"
          onFiles={(f) => void onImport(f[0])}
        />
      </div>
    </Sheet>
  );
}

export function LabelListsPage() {
  const titleId = useId();
  const lists = useLabelSchemaStore((s) => s.lists);
  const activeId = useLabelSchemaStore((s) => s.record.activeId);
  const annotationId = useLabelSchemaStore((s) => s.record.annotationId);
  const profileId = useLabelSchemaStore((s) => s.profileId);
  const update = useLabelSchemaStore((s) => s.update);
  const [selected, setSelected] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'add' | 'import' | null>(null);
  const current = lists.find((l) => l.id === selected) ?? null;
  const empty = lists.length === 0;

  // Another profile's lists: nothing stays selected.
  useEffect(() => setSelected(null), [profileId]);

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'Escape' || e.defaultPrevented || !selected) return;
    const id = selected;
    setSelected(null);
    requestAnimationFrame(() => rowButton(id)?.focus());
  }

  function addExample(schema: LabelSchema) {
    setSelected(addAsNew(update, schema));
  }

  const addButton = (
    <Button variant="primary" onClick={() => setSheet('add')}>
      <Plus /> Add label list
    </Button>
  );
  const importItem = { label: 'Import a file…', icon: <FileJson aria-hidden />, onSelect: () => setSheet('import') };

  return (
    <div className="flex min-h-0 min-w-0 flex-1" onKeyDown={onKey}>
      <div className={cn('min-h-0 min-w-0 flex-1 overflow-y-auto bg-canvas', NARROW_CONTENT)}>
        <div role="region" aria-labelledby={titleId} className="mx-auto max-w-[1200px] px-6 py-5">
          <PageHeader
            titleId={titleId}
            title="Label lists"
            description="Names, colours and guidelines for segments. Review › Segment names new segments from its chosen list."
            wrapActions
            actions={
              <>
                {!empty && addButton}
                <OverflowMenu items={[importItem]} />
              </>
            }
          />
          {empty ? (
            <div className="rounded-sm border border-line bg-panel">
              <EmptyState title="No label lists yet" actions={addButton}>
                A label list names and colours the segments you draw, with a guideline for readers. Add an example list to start:
                <div className="pt-3">
                  <ExampleButtons onAdd={addExample} />
                </div>
              </EmptyState>
            </div>
          ) : (
            <div className="space-y-3">
              <Table aria-label="Label lists">
                <THead>
                  <tr>
                    <Th>Name</Th>
                    <Th numeric>Labels</Th>
                    <Th>Used by</Th>
                    <Th>Updated</Th>
                  </tr>
                </THead>
                <tbody className="bg-panel">
                  {lists.map((l: LabelList) => {
                    const on = l.id === selected;
                    return (
                      <Tr
                        key={l.id}
                        aria-selected={on}
                        data-testid="label-list-row"
                        onClick={() => setSelected(on ? null : l.id)}
                        className={cn('cursor-pointer hover:bg-hover', on && 'bg-accent-soft')}
                      >
                        <Td className="font-medium">
                          <button
                            type="button"
                            data-list-id={l.id}
                            className="text-left hover:underline"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelected(l.id);
                            }}
                          >
                            {l.schema.name}
                          </button>
                        </Td>
                        <Td numeric>{activeLabels(l.schema).length}</Td>
                        <Td className="text-muted">{usedBy(l.id === activeId, l.id === annotationId)}</Td>
                        <Td className="whitespace-nowrap text-muted">{formatDate(l.updatedAt)}</Td>
                      </Tr>
                    );
                  })}
                </tbody>
              </Table>
              <p className="text-caption text-subtle">
                {count(lists.length, 'label list')}. Evaluate scores with the list chosen with Use this list.
              </p>
            </div>
          )}
        </div>
      </div>
      {!empty && (
        <InspectorFrame label="Details" stackWhenNarrow>
          {current ? (
            <LabelListDetails
              key={current.id}
              list={current}
              active={current.id === activeId}
              annotating={current.id === annotationId}
              onDeleted={() => setSelected(null)}
            />
          ) : (
            <p className="px-3 py-3 text-body text-muted">Select a label list to see and edit its labels.</p>
          )}
        </InspectorFrame>
      )}
      {sheet && (
        <AddLabelListSheet
          focusImport={sheet === 'import'}
          onClose={() => setSheet(null)}
          onAdded={(id) => {
            setSheet(null);
            setSelected(id);
          }}
        />
      )}
    </div>
  );
}
