/**
 * Settings, Labels: the active label schema (tamias.labelschema.v1). Import
 * and export it as JSON, start from an example, and edit names, colours,
 * synonyms and guidelines. Values are fixed once given; removing a label
 * retires it so its value is never reused. Coded concepts are shown, and
 * those marked for checking are listed; they are edited in the JSON file.
 */
import { useEffect, useState } from 'react';
import { Download, Plus, Trash2 } from 'lucide-react';
import { useLabelSchemaStore } from '../lib/labels/store';
import {
  activeLabels,
  addLabel,
  codesToCheck,
  labelSchemaToJson,
  parseLabelSchema,
  parseLabelSchemaJson,
  type CodedConcept,
  type LabelSchema,
  type SchemaLabel,
} from '../lib/labels/schema';
import { EXAMPLE_LABEL_SCHEMAS } from '../lib/labels/examples';
import { downloadText } from '../lib/ui/download';
import { Button } from './ui/Button';
import { CollapsibleSection } from './ui/Collapsible';
import { FilePicker } from './ui/FilePicker';
import { Field, Input, Select } from './ui/Input';
import { InlineMessage } from './ui/Panel';
import { Table, THead, Td, Th, Tr } from './ui/Table';
import { Tag } from './ui/Tag';

const codeText = (c: CodedConcept | undefined) => (c ? `${c.meaning} (${c.scheme} ${c.value})` : '');

function fileSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'labels';
}

/** One editable row; names and lists are committed to the draft as typed. */
function LabelRow({ label, onChange, onRetire }: { label: SchemaLabel; onChange(patch: Partial<SchemaLabel>): void; onRetire(): void }) {
  const codes = [label.category, label.type, label.typeModifier, label.anatomicRegion].filter((c): c is CodedConcept => !!c);
  return (
    <Tr>
      <Td numeric className="align-top">
        {label.value}
      </Td>
      <Td className="align-top">
        <input
          type="color"
          value={label.color}
          onChange={(e) => onChange({ color: e.target.value })}
          aria-label={`Colour of ${label.name}`}
          className="h-7 w-8 cursor-pointer rounded-sm border border-line-control bg-raised p-0.5"
        />
      </Td>
      <Td className="min-w-[10rem] space-y-1 align-top">
        <Input value={label.name} onChange={(e) => onChange({ name: e.target.value })} aria-label={`Name of label ${label.value}`} />
        <Input
          value={(label.synonyms ?? []).join(', ')}
          onChange={(e) => onChange({ synonyms: e.target.value.split(',').map((x) => x.trim()) })}
          placeholder="Synonyms, comma separated"
          aria-label={`Synonyms of ${label.name}`}
        />
      </Td>
      <Td className="min-w-[12rem] align-top">
        <textarea
          value={label.description ?? ''}
          onChange={(e) => onChange({ description: e.target.value })}
          rows={2}
          placeholder="Guideline for readers"
          aria-label={`Guideline for ${label.name}`}
          className="w-full rounded-sm border border-line-control bg-raised px-2 py-1 text-body text-fg placeholder:text-subtle"
        />
      </Td>
      <Td className="align-top text-body-sm text-muted">
        {codes.length === 0 ? (
          'None'
        ) : (
          <ul className="space-y-0.5">
            {codes.map((c, i) => (
              <li key={i} title={c.note}>
                {codeText(c)} {c.check && <Tag>Check</Tag>}
              </li>
            ))}
          </ul>
        )}
      </Td>
      <Td className="align-top">
        <Button variant="ghost" size="icon-sm" onClick={onRetire} aria-label={`Retire ${label.name}`} title="Retire: the value is never reused">
          <Trash2 />
        </Button>
      </Td>
    </Tr>
  );
}

export function LabelSchemaSection() {
  const schema = useLabelSchemaStore((s) => s.schema);
  const setSchema = useLabelSchemaStore((s) => s.setSchema);
  const [draft, setDraft] = useState<LabelSchema | null>(schema);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  useEffect(() => setDraft(schema), [schema]);

  const dirty = !!draft && !!schema && JSON.stringify(draft) !== JSON.stringify(schema);
  const toCheck = schema ? codesToCheck(schema) : [];

  function adopt(next: LabelSchema | null, message: string) {
    setSchema(next);
    setError(null);
    setNotice(message);
  }

  async function onImport(file: File | undefined) {
    if (!file) return;
    try {
      const next = parseLabelSchemaJson(await file.text());
      adopt(next, `Using "${next.name}" (${activeLabels(next).length} labels).`);
    } catch (e) {
      setError(`Could not read "${file.name}": ${(e as Error).message}`);
    }
  }

  function patchLabel(value: number, patch: Partial<SchemaLabel>) {
    setDraft((d) => (d ? { ...d, labels: d.labels.map((l) => (l.value === value ? { ...l, ...patch } : l)) } : d));
  }

  function save() {
    if (!draft) return;
    try {
      // Drop empty synonyms and guidelines before checking.
      const clean = {
        ...draft,
        labels: draft.labels.map((l) => ({ ...l, synonyms: (l.synonyms ?? []).filter(Boolean) })),
      };
      adopt(parseLabelSchema(clean), 'Changes saved.');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function add() {
    if (!schema || !newName.trim()) return;
    try {
      const palette = ['#0072b2', '#d55e00', '#009e73', '#cc79a7', '#e69f00', '#56b4e9', '#f0e442'];
      const next = addLabel(schema, { name: newName.trim(), color: palette[schema.labels.length % palette.length]! });
      adopt(next, `Added "${newName.trim()}" as value ${next.labels.at(-1)!.value}.`);
      setNewName('');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-body text-fg">
        {schema ? (
          <>
            Using <span className="font-medium">{schema.name}</span>
            {schema.version ? ` version ${schema.version}` : ''}: {activeLabels(schema).length} labels. Model outputs,
            references and DICOM-SEG exports are matched to it by name and synonym.
          </>
        ) : (
          'No label schema. Labels are used as each file names them.'
        )}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <FilePicker label="Import a schema" help="A tamias.labelschema.v1 JSON file." accept=".json,application/json" onFiles={(f) => void onImport(f[0])} />
        <Field label="Or start from an example">
          <Select
            value=""
            onChange={(e) => {
              const ex = EXAMPLE_LABEL_SCHEMAS.find((s) => s.name === e.target.value);
              if (ex) adopt(parseLabelSchema(ex), `Using the example "${ex.name}".`);
            }}
            aria-label="Example label schema"
            className="w-auto"
          >
            <option value="">Choose an example</option>
            {EXAMPLE_LABEL_SCHEMAS.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        {schema && (
          <>
            <Button size="sm" variant="ghost" onClick={() => downloadText(`${fileSlug(schema.name)}.labelschema.json`, labelSchemaToJson(schema), 'application/json')}>
              <Download /> Export JSON
            </Button>
            <Button size="sm" variant="ghost" onClick={() => adopt(null, 'Label schema removed.')}>
              Stop using
            </Button>
          </>
        )}
      </div>
      {toCheck.length > 0 && (
        <InlineMessage tone="warning" role="note">
          {`Codes to check before relying on them: ${toCheck.map((c) => `${c.label.name} (${codeText(c.code)})`).join('; ')}.`}
        </InlineMessage>
      )}
      {notice && !error && <InlineMessage tone="success" role="status">{notice}</InlineMessage>}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      {schema && draft && (
        <CollapsibleSection title="Edit labels" className="rounded-sm border border-line" trailing={dirty ? 'Unsaved changes' : undefined}>
          <div className="space-y-2">
            <Table aria-label="Labels in the schema">
              <THead>
                <tr>
                  <Th numeric>Value</Th>
                  <Th>Colour</Th>
                  <Th>Name and synonyms</Th>
                  <Th>Guideline</Th>
                  <Th>Codes</Th>
                  <Th>
                    <span className="sr-only">Retire</span>
                  </Th>
                </tr>
              </THead>
              <tbody>
                {activeLabels(draft).map((l) => (
                  <LabelRow
                    key={l.value}
                    label={l}
                    onChange={(p) => patchLabel(l.value, p)}
                    onRetire={() => patchLabel(l.value, { retired: true })}
                  />
                ))}
              </tbody>
            </Table>
            <div className="flex flex-wrap items-end gap-2">
              <Field label="New label">
                <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Name" className="w-48" />
              </Field>
              <Button size="sm" onClick={add} disabled={!newName.trim() || dirty} title={dirty ? 'Save or discard the changes first' : undefined}>
                <Plus /> Add label
              </Button>
              <span className="flex-1" />
              <Button size="sm" variant="ghost" onClick={() => setDraft(schema)} disabled={!dirty}>
                Discard
              </Button>
              <Button size="sm" variant="primary" onClick={save} disabled={!dirty}>
                Save changes
              </Button>
            </div>
            <p className="text-body-sm text-muted">
              Retired labels stay in the file so their values are never given to another label. To change codes, edit the
              exported JSON and import it again.
            </p>
          </div>
        </CollapsibleSection>
      )}
    </div>
  );
}
