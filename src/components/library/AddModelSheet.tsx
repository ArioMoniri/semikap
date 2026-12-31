/**
 * Add model (UX spec §3.5, §7.4, §12): the one place a model is added, from
 * Library, Review › Run (both viewers), Evaluate's model step, Home and the
 * palette. Takes local files (an ONNX file and its manifest, or a foundation
 * model's files or folder) or a download from the sources the app already
 * supports (the recommended foundation models on Hugging Face). The ONNX check
 * runs as soon as files are chosen and its result is shown before saving.
 *
 * Opened from Review, the model is also loaded there once added
 * (lib/state/libraryStore.ts `added`).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Square, X } from 'lucide-react';
import { useLibraryStore, type AddModelRequest } from '../../lib/state/libraryStore';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { readDroppedFiles } from '../../lib/fs/filesystem';
import { addCatalogueModel, addPathologyModel, addTaskModel } from '../../lib/registry/library-actions';
import { catalogueDownloadBytes, catalogueModel, MODEL_CATALOGUE } from '../../lib/catalogue/models';
import { downloadCatalogueModel } from '../../lib/catalogue/download';
import {
  alreadyInLibraryNote,
  checkFailed,
  checkModelFiles,
  chosenFiles,
  mergeChosen,
  type CheckLine,
  type ChosenFile,
  type ModelCheck,
} from '../../lib/registry/add-model';
import { recommendedFoundationModels } from '../../lib/registry/recommended';
import { getEntry } from '../../lib/registry/registry';
import { listPathologyRegistry } from '../../lib/registry/pathology-models';
import { licenseWarnings, type FoundationManifest, type LicenseInfo } from '../../lib/foundation/manifest';
import { downloadFromHub, foundationRuntime, loadFromCache, type Device } from '../../lib/foundation/runtime';
import { heldToken } from '../../lib/foundation/hf-token';
import { modelLabel, newModelId, useFoundationStore } from '../../lib/foundation/store';
import { downloadForProfile, storedFoundationModels } from '../../lib/foundation/profile-state';
import { cacheKey } from '../../lib/foundation/cache';
import { licenseAckLabel, licenseGate, listLicenseAcks, setLicenseAck } from '../../lib/foundation/license-ack';
import { formatBytes } from '../../lib/ui/format';
import { cn } from '../../lib/ui/cn';
import { Sheet } from '../ui/Sheet';
import { Button } from '../ui/Button';
import { FilePicker } from '../ui/FilePicker';
import { Checkbox, Field, Input, Select } from '../ui/Input';
import { Segmented } from '../ui/Tabs';
import { InlineMessage } from '../ui/Panel';
import { Progress } from '../ui/Progress';
import { StatusDot, Tag } from '../ui/Tag';
import { CollapsibleSection } from '../ui/Collapsible';
import { toast } from '../ui/Toast';

type Mode = 'files' | 'download';

const CATALOGUE_PREFIX = 'catalogue:';

const TONE = { ok: 'success', warning: 'warning', danger: 'danger' } as const;

function CheckLines({ lines }: { lines: readonly CheckLine[] }) {
  return (
    <ul className="space-y-1 text-body-sm">
      {lines.map((l) => (
        <li key={l.text}>
          <StatusDot status={TONE[l.tone]}>
            <span className={cn(l.tone === 'danger' ? 'text-danger' : 'text-fg')}>{l.text}</span>
          </StatusDot>
        </li>
      ))}
    </ul>
  );
}

/** The licence of a foundation model, with what it restricts. */
function LicenseSummary({ license }: { license: LicenseInfo }) {
  const warnings = licenseWarnings(license);
  return (
    <div className="space-y-1" data-testid="foundation-license">
      <div className="flex flex-wrap items-center gap-1">
        <Tag>{license.spdx ?? license.name}</Tag>
        {warnings.map((w) => (
          <Tag key={w.kind} className="text-warning">
            {w.kind.replace(/-/g, ' ')}
          </Tag>
        ))}
        {warnings.length === 0 && <span className="text-caption text-muted">No use restrictions declared.</span>}
      </div>
      {warnings.length > 0 && (
        <ul className="list-disc pl-4 text-caption text-warning">
          {warnings.map((w) => (
            <li key={w.kind}>{w.text}</li>
          ))}
        </ul>
      )}
      {license.notice && <div className="text-caption text-muted">{license.notice}</div>}
    </div>
  );
}

/** The non-commercial acknowledgement and the device a foundation model loads on. */
function FoundationTerms({ manifest, onAck }: { manifest: FoundationManifest; onAck(): void }) {
  const profileId = useFoundationStore((s) => s.profileId);
  const device = useFoundationStore((s) => s.settings.device);
  const setSettings = useFoundationStore((s) => s.setSettings);
  const gate = licenseGate(manifest, profileId ? listLicenseAcks(profileId) : []);
  return (
    <div className="space-y-2" data-testid="foundation-manifest-summary">
      <LicenseSummary license={manifest.license} />
      {gate.needsAck && (
        <div className="space-y-1">
          <Checkbox
            checked={gate.acknowledged}
            disabled={!profileId}
            onChange={(e) => {
              if (profileId) setLicenseAck(profileId, manifest, e.target.checked);
              onAck();
            }}
            label={licenseAckLabel(manifest.license)}
            data-testid="foundation-license-ack"
          />
          {!gate.acknowledged && (
            <div className="text-caption text-muted">Adding stays off until you confirm. Kept for this profile and model revision.</div>
          )}
        </div>
      )}
      <Field label="Runs on">
        <Select value={device} onChange={(e) => setSettings({ device: e.target.value as Device })} className="w-48">
          <option value="auto">WebGPU, else WASM</option>
          <option value="webgpu">WebGPU</option>
          <option value="wasm">WASM (CPU)</option>
        </Select>
      </Field>
    </div>
  );
}

/** A new request with other files starts the sheet afresh. */
const sheetKey = (req: AddModelRequest) => (req.files?.length ? `files:${req.files.map((f) => f.name).join('|')}` : 'sheet');

function SheetBody({ req }: { req: AddModelRequest }) {
  const closeAdd = useLibraryStore((s) => s.closeAdd);
  const notifyAdded = useLibraryStore((s) => s.notifyAdded);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const bump = useBenchmarkStore((s) => s.bump);
  const device = useFoundationStore((s) => s.settings.device);
  const recommended = useMemo(() => recommendedFoundationModels(), []);

  const [mode, setMode] = useState<Mode>('files');
  const [held, setHeld] = useState<ChosenFile[]>(() => (req.files ? chosenFiles(req.files) : []));
  const [foundation, setFoundation] = useState<FoundationManifest | null>(req.manifest ?? null);
  const [check, setCheck] = useState<ModelCheck>({ state: 'empty' });
  const [checking, setChecking] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [notes, setNotes] = useState({ sourceUrl: '', intendedUse: '', limitations: '' });
  const [recommendedId, setRecommendedId] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ text: string; fraction: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, setAckVersion] = useState(0);
  const abort = useRef<AbortController | null>(null);

  // The check runs as soon as files are chosen; a newer choice wins over a slower check.
  useEffect(() => {
    let cancelled = false;
    setError(null);
    setChecking(true);
    void checkModelFiles(held, foundation)
      .catch((e: Error): ModelCheck => ({ state: 'invalid', message: e.message }))
      .then((c) => {
        if (cancelled) return;
        setCheck(c);
        setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [held, foundation]);

  const pick = (files: File[]) => {
    if (files.length) setHeld((h) => mergeChosen(h, chosenFiles(files)));
  };

  async function onDrop(e: React.DragEvent) {
    setDragOver(false);
    const dropped = await readDroppedFiles(e.nativeEvent);
    pick(
      dropped.map((f) => {
        const file = new File([f.bytes], f.name);
        // A dropped folder keeps its paths, as a chosen folder does, so a foundation model's files are found.
        if (f.relativePath) Object.defineProperty(file, 'webkitRelativePath', { value: f.relativePath });
        return file;
      })
    );
  }

  const rec = recommended.find((r) => r.id === recommendedId) ?? null;
  // Catalogue segmentation models are listed in the same menu as `catalogue:<id>`.
  const cat = recommendedId.startsWith(CATALOGUE_PREFIX) ? (catalogueModel(recommendedId.slice(CATALOGUE_PREFIX.length)) ?? null) : null;
  const acks = profileId ? listLicenseAcks(profileId) : [];
  const shownManifest = mode === 'download' ? (rec?.manifest ?? null) : check.state === 'ready' && check.family === 'foundation' ? check.manifest : foundation;
  const gate = shownManifest ? licenseGate(shownManifest, acks, { hasToken: !!(profileId && heldToken(profileId)) }) : null;
  const stored = !!(rec && profileId && storedFoundationModels(profileId).includes(cacheKey(rec.manifest)));

  async function guarded(fn: () => Promise<void>) {
    if (!profileId) {
      setError('Open a profile first (top bar), then add the model.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setProgress(null);
      abort.current = null;
    }
  }

  /** Load a foundation model into the runtime; the registry sync adds it to Library. */
  async function loadFoundation(m: FoundationManifest, files: Record<string, Blob>) {
    const owner = useFoundationStore.getState().profileId;
    const id = newModelId(m);
    setProgress({ text: 'Starting the runtime', fraction: 0 });
    const info = await foundationRuntime().load(id, m, files, device, (p) => setProgress({ text: `Loading ${p.file}`, fraction: p.fraction }));
    if (useFoundationStore.getState().profileId !== owner) {
      await foundationRuntime().unload(id);
      throw new Error('The profile changed while the model was loading, so it was not kept.');
    }
    useFoundationStore.getState().add({ id, manifest: m, info, label: modelLabel(m) });
    finish(modelLabel(m), { family: 'foundation', key: info.sha256 });
  }

  function finish(name: string, added: Parameters<typeof notifyAdded>[0]) {
    bump();
    notifyAdded(added, req.from);
    toast(`Added ${name} to Library.`, 'success');
    closeAdd();
  }

  const add = () =>
    guarded(async () => {
      if (check.state !== 'ready' || !profileId) return;
      if (check.family === 'foundation') {
        if (!licenseGate(check.manifest, acks).allowed.files) throw new Error('Confirm non-commercial research use of this model first.');
        await loadFoundation(check.manifest, check.files);
        return;
      }
      if (check.viewer === 'pathology') {
        await addPathologyModel(profileId, check.record, check.validation);
        finish(check.name, { family: 'task', viewer: 'pathology', key: check.record.hash, model: check.record });
        return;
      }
      const clean = Object.fromEntries(Object.entries(notes).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
      const hash = await addTaskModel(profileId, {
        bytes: check.bytes as never,
        manifest: check.manifest,
        validation: check.validation,
        hash: check.hash,
        notes: clean,
      });
      const file = held.find((f) => !f.name.toLowerCase().endsWith('.json'));
      finish(check.name, {
        family: 'task',
        viewer: 'radiology',
        key: hash,
        model: {
          source: { name: file?.name ?? `${check.name}.onnx`, hint: file?.name ?? check.name, bytes: check.bytes as never },
          bytes: check.bytes as never,
          hash,
          manifest: check.manifest,
        },
      });
    });

  const download = () =>
    guarded(async () => {
      if (!rec) return;
      const m = rec.manifest;
      const controller = new AbortController();
      abort.current = controller;
      await downloadForProfile({
        activeProfile: () => useFoundationStore.getState().profileId,
        cacheKey: cacheKey(m),
        download: () =>
          downloadFromHub(m, {
            signal: controller.signal,
            token: heldToken(profileId!),
            onProgress: (p) =>
              setProgress({ text: `Downloading ${p.file} (${p.index + 1} of ${p.count})`, fraction: p.total ? p.loaded / p.total : 0 }),
          }),
        load: (files) => loadFoundation(m, files),
      });
    });

  /** Download a catalogue model, every file checked against its pin, and add it to Library. */
  const downloadCatalogue = () =>
    guarded(async () => {
      if (!cat || !profileId) return;
      const controller = new AbortController();
      abort.current = controller;
      setProgress({ text: 'Starting the download', fraction: 0 });
      const dl = await downloadCatalogueModel(cat, {
        signal: controller.signal,
        onProgress: (p) => setProgress({ text: `Downloading ${p.file} (${formatBytes(p.loaded)} of ${formatBytes(p.total)})`, fraction: p.loaded / p.total }),
      });
      setProgress({ text: 'Keeping the files in this browser', fraction: 1 });
      const hash = await addCatalogueModel(profileId, dl);
      const name = dl.manifest.name;
      finish(name, {
        family: 'task',
        viewer: 'radiology',
        key: hash,
        model: {
          source: { name: `${name} (catalogue)`, hint: `huggingface.co · ${cat.repo}`, bytes: dl.files[0]! },
          bytes: dl.files[0]!,
          hash,
          manifest: dl.manifest,
          ...(dl.manifest.ensemble ? { members: dl.files } : {}),
        },
      });
    });

  const fromStored = () =>
    guarded(async () => {
      if (!rec) return;
      const files = await loadFromCache(rec.manifest);
      if (!files) throw new Error('No complete copy of this model is stored for this profile.');
      await loadFoundation(rec.manifest, files);
    });

  const failed = checkFailed(check);
  // The same file in this profile's Library already: adding it again replaces its name and version.
  const already =
    check.state === 'ready' && check.family === 'task' && profileId
      ? alreadyInLibraryNote(
          check.viewer === 'radiology'
            ? getEntry(profileId, check.hash)
            : listPathologyRegistry(profileId).find((e) => e.hash === check.record.hash),
          check
        )
      : null;
  const isFoundation = check.state === 'ready' && check.family === 'foundation';
  const canAdd = check.state === 'ready' && !checking && !busy && (!isFoundation || !!gate?.allowed.files);

  const footer =
    mode === 'files' ? (
      <>
        <Button onClick={closeAdd}>Cancel</Button>
        <Button variant="primary" disabled={!canAdd} onClick={() => void add()} data-testid="add-model-save">
          {busy ? 'Adding…' : checking && held.length ? 'Checking…' : failed ? 'Add anyway' : 'Add to Library'}
        </Button>
      </>
    ) : (
      <>
        <Button onClick={closeAdd}>Cancel</Button>
        {stored && (
          <Button disabled={busy || !gate?.allowed.cache} onClick={() => void fromStored()} data-testid="foundation-load-cache">
            Use stored copy
          </Button>
        )}
        {cat ? (
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void downloadCatalogue()}
            data-testid="catalogue-download"
            title={`Fetch ${cat.repo} from huggingface.co, check every file and keep it in this browser`}
          >
            <Download /> Download and add
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={busy || !rec || !gate?.allowed.hub}
            onClick={() => void download()}
            data-testid="foundation-load-hub"
            title={rec?.manifest.source ? `Fetch ${rec.manifest.source.hfRepo} from huggingface.co and keep it in this browser` : undefined}
          >
            <Download /> Download and add
          </Button>
        )}
      </>
    );

  return (
    <Sheet
      title="Add a model"
      description="Checked on this device before it is added. Nothing is uploaded."
      onClose={closeAdd}
      keepOnOutsideClick={held.length > 0 || busy}
      footer={footer}
    >
      <Segmented<Mode>
        label="Where the model comes from"
        items={[
          { id: 'files', label: 'From files' },
          { id: 'download', label: 'Download' },
        ]}
        value={mode}
        onChange={(m) => {
          setMode(m);
          setError(null);
        }}
      />

      {mode === 'files' && (
        <>
          {req.note && (
            <div data-testid="model-confirm-note">
              <InlineMessage role="note">{req.note} Choose its manifest (.json) to add it with.</InlineMessage>
            </div>
          )}
          {foundation && (
            <InlineMessage role="note">
              Choose the files of {foundation.name} {foundation.version}.{' '}
              <button type="button" className="text-accent underline-offset-2 hover:underline" onClick={() => setFoundation(null)}>
                Use another manifest
              </button>
            </InlineMessage>
          )}
          <div
            data-testid="model-dropzone"
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => void onDrop(e)}
            className={cn(
              'space-y-3 rounded-sm border border-dashed px-3 py-3 transition-colors',
              dragOver ? 'border-accent bg-accent-soft' : 'border-line-strong'
            )}
          >
            <p className="text-body text-muted">
              {foundation
                ? 'Drop its model files here, or choose them or their folder.'
                : 'Drop the model file (.onnx) and its manifest (.json) here, or choose them.'}
            </p>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              <FilePicker label="Model files" hideLabel multiple testId="model-files" buttonLabel="Choose files…" chosen={null} onFiles={pick} />
              <FilePicker label="Model folder" hideLabel directory testId="model-folder" buttonLabel="Choose a folder…" chosen={null} onFiles={pick} />
            </div>
          </div>

          {!foundation && (
            <CollapsibleSection title="What models can be added" className="-mx-4 border-t" data-testid="model-kinds">
              <ul className="list-disc space-y-1 pl-4 text-body-sm text-muted">
                <li>
                  <span className="text-fg">Segmentation.</span> One label per voxel, shown as a segmentation in the viewer.
                </li>
                <li>
                  <span className="text-fg">Box detection</span> (RF-DETR, Deformable DETR, DETR). Runs on each image or slide patch and draws
                  boxes with a class and a score. The manifest says <span className="font-mono">"type": "detection"</span> and its{' '}
                  <span className="font-mono">"decoder"</span>. Boxes can be saved for Evaluate, Detection.
                </li>
                <li>
                  <span className="text-fg">Instance segmentation</span> (SOLO, Decoupled SOLO, SOLOv2). Finds each object and its outline,
                  one segment per object. The manifest says <span className="font-mono">"type": "instance-segmentation"</span>, its{' '}
                  <span className="font-mono">"decoder"</span> and which of the two ONNX layouts it has (<span className="font-mono">"export"</span>).
                </li>
                <li>
                  <span className="text-fg">Pathology patch models.</span> The manifest gives the µm per pixel the model was trained at.
                </li>
              </ul>
              <p className="mt-1 text-caption text-subtle">Models trained on everyday photos (COCO) do not find findings in scans. Use a model trained for the task.</p>
            </CollapsibleSection>
          )}

          {held.length > 0 && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-caption font-medium text-muted">Chosen</h3>
                <Button variant="ghost" size="xs" onClick={() => setHeld([])}>
                  <X /> Clear
                </Button>
              </div>
              <ul className="space-y-0.5 text-body-sm" aria-label="Chosen files">
                {held.slice(0, 8).map((f) => (
                  <li key={f.path} className="flex justify-between gap-2">
                    <span className="truncate font-mono text-caption">{f.path}</span>
                    <span className="shrink-0 tabular-nums text-subtle">{formatBytes(f.size)}</span>
                  </li>
                ))}
                {held.length > 8 && <li className="text-caption text-subtle">and {held.length - 8} more</li>}
              </ul>
            </div>
          )}

          {(held.length > 0 || check.state !== 'empty') && (
            <section aria-label="Check" aria-live="polite" className="space-y-2 border-t border-line pt-3" data-testid="model-check">
              <h3 className="text-caption font-medium text-muted">Check</h3>
              {checking ? (
                <p className="text-body-sm text-muted">Checking the files…</p>
              ) : check.state === 'incomplete' ? (
                <p className="text-body-sm text-fg">{check.message}</p>
              ) : check.state === 'invalid' ? (
                <InlineMessage tone="danger">{check.message}</InlineMessage>
              ) : check.state === 'ready' ? (
                <>
                  <div>
                    <div className="text-body font-medium text-fg">
                      {check.name} <span className="font-normal text-muted">{check.version}</span>
                    </div>
                    <div className="text-body-sm text-muted">{check.what}</div>
                  </div>
                  <CheckLines lines={check.lines} />
                  {failed && <p className="text-caption text-muted">It can still be added, but it may not run.</p>}
                  {already && (
                    <p className="text-body-sm text-fg" data-testid="model-already">
                      {already}
                    </p>
                  )}
                </>
              ) : null}
            </section>
          )}

          {check.state === 'ready' && check.family === 'foundation' && (
            <FoundationTerms manifest={check.manifest} onAck={() => setAckVersion((v) => v + 1)} />
          )}

          {check.state === 'ready' && check.family === 'task' && check.viewer === 'radiology' && (
            <CollapsibleSection title="Model card details (optional)" className="-mx-4 border-t">
              <div className="space-y-3">
                <Field label="Source URL" help="Where the model came from.">
                  <Input value={notes.sourceUrl} onChange={(e) => setNotes({ ...notes, sourceUrl: e.target.value })} placeholder="https://" />
                </Field>
                <Field label="Intended use">
                  <Input value={notes.intendedUse} onChange={(e) => setNotes({ ...notes, intendedUse: e.target.value })} />
                </Field>
                <Field label="Limitations">
                  <Input value={notes.limitations} onChange={(e) => setNotes({ ...notes, limitations: e.target.value })} />
                </Field>
              </div>
            </CollapsibleSection>
          )}
        </>
      )}

      {mode === 'download' && (
        <>
          <Field label="Model" help="Models that run in the browser, with their licence. Nothing downloads until you choose to.">
            <Select value={recommendedId} onChange={(e) => setRecommendedId(e.target.value)} data-testid="foundation-recommended">
              <option value="">Choose a model…</option>
              <optgroup label="Segmentation (catalogue)">
                {MODEL_CATALOGUE.map((m) => (
                  <option key={m.id} value={`${CATALOGUE_PREFIX}${m.id}`}>
                    {m.name} · {formatBytes(catalogueDownloadBytes(m))} · {m.license}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Foundation models">
                {recommended.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.manifest.name} · {r.task} · {r.sizeMb} MB · {r.licenseTags.join(', ')}
                  </option>
                ))}
              </optgroup>
            </Select>
          </Field>
          {cat && (
            <div className="space-y-2" data-testid="catalogue-summary">
              <p className="text-body-sm text-muted">{cat.summary}</p>
              <div className="flex flex-wrap items-center gap-1">
                <Tag>{cat.license}</Tag>
                <Tag className="text-warning">research only</Tag>
                {cat.kind === 'ensemble' && <Tag>{cat.members.length} models</Tag>}
              </div>
              <p className="text-caption text-muted">{cat.limitations}</p>
              <p className="text-caption text-muted">
                {cat.citation}.{' '}
                <a className="text-accent underline-offset-2 hover:underline" href={cat.sourceUrl} target="_blank" rel="noreferrer">
                  Original weights
                </a>
              </p>
              <p className="text-caption text-muted">
                Downloads {formatBytes(catalogueDownloadBytes(cat))} from huggingface.co once, checks every file against the size and SHA-256 the
                catalogue pins, and keeps it in this browser. Images never leave this device.
              </p>
            </div>
          )}
          {rec && (
            <>
              <p className="text-body-sm text-muted">{rec.note}</p>
              <FoundationTerms manifest={rec.manifest} onAck={() => setAckVersion((v) => v + 1)} />
              <p className="text-caption text-muted">
                {rec.manifest.license.gated
                  ? 'Gated model: accept its terms on huggingface.co, then enter your access token (Review › Pathology › Get a model), or download the files there and choose them here.'
                  : 'Downloads the files from huggingface.co once and keeps them in this browser. Images never leave this device.'}
              </p>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  setFoundation(rec.manifest);
                  setHeld([]);
                  setMode('files');
                }}
              >
                Have the files already? Choose them instead
              </Button>
            </>
          )}
        </>
      )}

      {progress && (
        <div className="space-y-1" role="status">
          <div className="flex items-center justify-between gap-2 text-caption text-muted">
            <span>{progress.text}</span>
            {abort.current && (
              <Button variant="ghost" size="xs" onClick={() => abort.current?.abort()}>
                <Square /> Stop
              </Button>
            )}
          </div>
          <Progress value={Math.round(progress.fraction * 100)} />
        </div>
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
    </Sheet>
  );
}

/** The sheet, while something asked for it; mounted once in the app shell. */
export function AddModelSheet() {
  const req = useLibraryStore((s) => s.add);
  return req ? <SheetBody key={sheetKey(req)} req={req} /> : null;
}
