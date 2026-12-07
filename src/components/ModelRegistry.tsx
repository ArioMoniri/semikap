import { useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { registerModel, removeModel, type RegistryEntry } from '../lib/registry/registry';
import { validateOnnx } from '../lib/registry/onnx-validate';
import { parseManifest } from '../lib/inference/manifest';
import { cacheModel, sha256Hex } from '../lib/fs/opfs';
import { asBytes } from '../types';
import { Button } from './ui/Button';
import { Field, Input } from './ui/Input';
import { InlineMessage, KeyValue, Section } from './ui/Panel';
import { StatusDot, Tag } from './ui/Tag';
import { Table, THead, Td, Th, Tr } from './ui/Table';
import { EmptyState } from './ui/EmptyState';
import { cn } from '../lib/ui/cn';

function validity(e: RegistryEntry) {
  if (!e.validation.ok) return <StatusDot status="danger">Invalid ONNX</StatusDot>;
  if (e.validation.warningCount > 0) return <StatusDot status="warning">Valid with warnings</StatusDot>;
  return <StatusDot status="success">Valid</StatusDot>;
}

/** Form to add a task model (ONNX + manifest) to the active profile. */
export function AddModelForm({ onDone }: { onDone?(): void }) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const bump = useBenchmarkStore((s) => s.bump);
  const model = useAppStore((s) => s.model);
  const onnxRef = useRef<HTMLInputElement>(null);
  const manifestRef = useRef<HTMLInputElement>(null);
  const [sourceUrl, setSourceUrl] = useState('');
  const [intendedUse, setIntendedUse] = useState('');
  const [limitations, setLimitations] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const meta = () => ({
    ...(sourceUrl.trim() ? { sourceUrl: sourceUrl.trim() } : {}),
    ...(intendedUse.trim() ? { intendedUse: intendedUse.trim() } : {}),
    ...(limitations.trim() ? { limitations: limitations.trim() } : {}),
  });

  async function onAdd() {
    setError(null);
    setNotice(null);
    if (!profileId) return setError('Choose a profile first (top bar).');
    const onnxFile = onnxRef.current?.files?.[0];
    const manifestFile = manifestRef.current?.files?.[0];
    if (!onnxFile || !manifestFile) return setError('Choose both the .onnx file and its manifest .json.');
    setBusy(true);
    try {
      const manifest = parseManifest(JSON.parse(await manifestFile.text()));
      const bytes = asBytes(new Uint8Array(await onnxFile.arrayBuffer()));
      const validation = validateOnnx(bytes);
      const hash = await sha256Hex(bytes);
      await cacheModel(bytes, manifest);
      registerModel(profileId, { hash, manifest, validation, ...meta() });
      bump();
      if (onnxRef.current) onnxRef.current.value = '';
      if (manifestRef.current) manifestRef.current.value = '';
      setNotice(
        validation.ok
          ? `Added ${manifest.name} (opset ${validation.opsets[0]?.version ?? 'unknown'}).`
          : `Added ${manifest.name}. The ONNX check found problems; see the status column.`
      );
      onDone?.();
    } catch (e) {
      setError(`Could not add the model: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  function onAddLoaded() {
    setError(null);
    setNotice(null);
    if (!profileId || !model) return;
    const validation = validateOnnx(model.bytes);
    registerModel(profileId, { hash: model.hash, manifest: model.manifest, validation, ...meta() });
    bump();
    setNotice(`Added ${model.manifest.name}, the model loaded in Radiology.`);
    onDone?.();
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="ONNX file">
          <input ref={onnxRef} type="file" accept=".onnx" aria-label="ONNX file" />
        </Field>
        <Field label="Manifest (.json)">
          <input ref={manifestRef} type="file" accept=".json,application/json" aria-label="Manifest JSON" />
        </Field>
        <Field label="Source URL" help="Optional. Where the model came from.">
          <Input value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://" />
        </Field>
        <Field label="Intended use" help="Optional. Feeds the model card.">
          <Input value={intendedUse} onChange={(e) => setIntendedUse(e.target.value)} />
        </Field>
        <Field label="Limitations" help="Optional. Feeds the model card." className="sm:col-span-2">
          <Input value={limitations} onChange={(e) => setLimitations(e.target.value)} />
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => void onAdd()} disabled={busy}>
          <Plus /> {busy ? 'Checking the model…' : 'Add model'}
        </Button>
        <Button variant="secondary" onClick={onAddLoaded} disabled={!model || !profileId}>
          Add the model loaded in Radiology
        </Button>
      </div>
      {notice && <InlineMessage tone="success" role="status">{notice}</InlineMessage>}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
    </div>
  );
}

/**
 * Task-model registry: one row per ONNX model added to the active profile,
 * with the structural check result. Selecting a row shows its card.
 */
export function ModelRegistry({
  entries,
  selected,
  onSelect,
}: {
  entries: RegistryEntry[];
  selected: string | null;
  onSelect(hash: string | null): void;
}) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const bump = useBenchmarkStore((s) => s.bump);
  const [adding, setAdding] = useState(false);

  return (
    <div className="space-y-4">
      {(entries.length > 0 || adding) && (
        <div className="flex items-center justify-between gap-2">
          <div className="text-body text-muted">
            {entries.length} {entries.length === 1 ? 'model' : 'models'} in profile
          </div>
          <Button variant={adding ? 'secondary' : 'primary'} onClick={() => setAdding((a) => !a)} aria-expanded={adding}>
            {adding ? 'Close' : <><Plus /> Add model</>}
          </Button>
        </div>
      )}
      {adding && (
        <Section className="rounded-sm border border-line bg-panel" title="Add a model">
          <AddModelForm onDone={() => setAdding(false)} />
        </Section>
      )}
      {entries.length === 0 ? (
        !adding && (
          <div className="rounded-sm border border-line bg-panel">
            <EmptyState
              title="No models yet"
              actions={
                <Button variant="primary" onClick={() => setAdding(true)}>
                  <Plus /> Add model
                </Button>
              }
            >
              Add an ONNX file and its manifest to run it on a series and compare it with other models.
            </EmptyState>
          </div>
        )
      ) : (
        <Table aria-label="Task models">
          <THead>
            <tr>
              <Th>Name</Th>
              <Th>Version</Th>
              <Th>Modality</Th>
              <Th>Input</Th>
              <Th numeric>Opset</Th>
              <Th>Check</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </THead>
          <tbody className="bg-panel">
            {entries.map((e) => (
              <Tr
                key={e.hash}
                aria-selected={selected === e.hash}
                onClick={() => onSelect(selected === e.hash ? null : e.hash)}
                className={cn('cursor-pointer hover:bg-hover', selected === e.hash && 'bg-accent-soft')}
              >
                <Td className="font-medium">
                  <button
                    type="button"
                    className="text-left hover:underline"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onSelect(e.hash);
                    }}
                  >
                    {e.name}
                  </button>
                </Td>
                <Td className="text-muted">{e.version}</Td>
                <Td>
                  <Tag>{e.modality}</Tag>
                </Td>
                <Td className="font-mono text-caption text-muted">
                  {e.validation.inputShape ? `[${e.validation.inputShape.join('×')}]` : 'Not declared'}
                  {e.validation.precision ? ` ${e.validation.precision}` : ''}
                </Td>
                <Td numeric>{e.validation.opsets[0]?.version ?? 'n/a'}</Td>
                <Td>{validity(e)}</Td>
                <Td className="w-8 text-right">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${e.name} from the registry`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      if (profileId) removeModel(profileId, e.hash);
                      if (selected === e.hash) onSelect(null);
                      bump();
                    }}
                  >
                    <Trash2 />
                  </Button>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

/** Inspector body for a registry entry. */
export function ModelCardDetails({ entry }: { entry: RegistryEntry }) {
  const v = entry.validation;
  return (
    <div className="space-y-3 px-3 py-3">
      <div>
        <div className="text-title font-semibold text-fg">{entry.name}</div>
        <div className="text-body-sm text-muted">Version {entry.version}</div>
      </div>
      <KeyValue
        rows={[
          ['Modality', entry.modality],
          ['Licence', entry.license || 'Not stated'],
          ['Added', new Date(entry.addedAt).toLocaleDateString()],
          ['Check', validity(entry)],
          ['IR version', v.irVersion ?? 'n/a'],
          ['Opsets', v.opsets.map((o) => `${o.domain || 'ai.onnx'} ${o.version}`).join(', ') || 'n/a'],
          ['Inputs', v.inputs.join(', ') || 'n/a'],
          ['Outputs', v.outputs.join(', ') || 'n/a'],
          ['Operators', v.opTypes?.length ?? 'n/a'],
          ['Nodes', v.nodeCount ?? 'n/a'],
          ['SHA-256', <span className="font-mono" title={entry.hash}>{entry.hash.slice(0, 16)}</span>],
        ]}
      />
      {(entry.intendedUse || entry.limitations || entry.sourceUrl) && (
        <div className="space-y-2 border-t border-line pt-3 text-body-sm">
          {entry.intendedUse && (
            <div>
              <div className="text-muted">Intended use</div>
              <div className="text-fg">{entry.intendedUse}</div>
            </div>
          )}
          {entry.limitations && (
            <div>
              <div className="text-muted">Limitations</div>
              <div className="text-fg">{entry.limitations}</div>
            </div>
          )}
          {entry.sourceUrl && (
            <div>
              <div className="text-muted">Source</div>
              <div className="break-all font-mono text-caption">{entry.sourceUrl}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
