import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Trash2, Loader2, Play, FolderOpen } from 'lucide-react';
import {
  EXAMPLE_BUNDLES,
  deleteAllExamples,
  deleteExample,
  downloadExampleKit,
  listBundleFiles,
  readExample,
  type ExampleFile,
} from '../lib/fs/examples';
import {
  BUNDLED_STUDY_SUMMARY,
  ensureBundledModel,
  bundledStudy,
  isBundledStudy,
  OFFLINE_AFTER_FIRST_LOAD,
} from '../lib/fs/bundled-examples';
import { parseManifest } from '../lib/inference/manifest';
import { sha256Hex } from '../lib/fs/opfs';
import { useAppStore } from '../lib/state/store';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import type { ModelManifest } from '../types';
import { openLocalFiles } from '../lib/ohif/session';
import { RUN_MODEL_EVENT } from '../lib/ui/commands';
import { failureMessage } from '../lib/ui/templates';
import { holdFocus } from '../lib/ui/focus';
import { isTauri } from '../lib/desktop/updater';
import { CONNECT_ONCE } from '../lib/offline/assets';
import { Button } from './ui/Button';
import { CollapsibleSection } from './ui/Collapsible';
import { Field, Select } from './ui/Input';
import { InlineMessage, Section } from './ui/Panel';
import { useRememberedOpen } from './ui/useRememberedOpen';

/**
 * Review › Radiology › Open › Examples. First the example that comes with the app (a
 * synthetic CT phantom and a threshold demo model, both bundled, so they work
 * offline), then the larger real examples, downloaded once into browser
 * storage.
 */
export function ExamplesPanel({ onOpenModel }: { onOpenModel?(): void } = {}) {
  return (
    <>
      <BundledExample onOpenModel={onOpenModel} />
      <DownloadableExamples />
    </>
  );
}

/**
 * The bundled phantom: "Open the example", then "Run the example model" as
 * the next step once it is open (UX spec §8.2).
 */
function BundledExample({ onOpenModel }: { onOpenModel?(): void }) {
  const volume = useAppStore((s) => s.volume);
  const setModel = useAppStore((s) => s.setModel);
  const pushError = useAppStore((s) => s.pushError);
  const [busy, setBusy] = useState<'open' | 'run' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = isBundledStudy(volume);
  const nextStep = useRef<HTMLButtonElement>(null);

  const openStudy = useCallback(async () => {
    setBusy('open');
    setError(null);
    try {
      const warnings = await openLocalFiles([await bundledStudy()]);
      for (const w of warnings) pushError(w, { kind: 'study' });
      // Opening a study puts focus in the viewer; the next step is right here.
      holdFocus(() => nextStep.current);
    } catch (e) {
      setError(failureMessage('open the example', e));
    } finally {
      setBusy(null);
    }
  }, [pushError]);

  // "Connect once…" no longer applies once the connection is back: the viewer reloads itself.
  useEffect(() => {
    if (!error?.endsWith(CONNECT_ONCE)) return;
    const clear = () => setError(null);
    window.addEventListener('online', clear);
    return () => window.removeEventListener('online', clear);
  }, [error]);

  const runModel = useCallback(async () => {
    setBusy('run');
    setError(null);
    try {
      await ensureBundledModel(() => useAppStore.getState().model, setModel);
      onOpenModel?.();
      // The Run panel starts as soon as it has re-rendered with the model.
      window.dispatchEvent(new Event(RUN_MODEL_EVENT));
    } catch (e) {
      setError(failureMessage('load the example model', e));
    } finally {
      setBusy(null);
    }
  }, [setModel, onOpenModel]);

  return (
    <Section title="Comes with the app" aria-label="Example that comes with the app">
      <div className="space-y-0.5">
        <div className="text-body font-medium text-fg">Synthetic CT phantom</div>
        <p className="text-body-sm text-muted">{BUNDLED_STUDY_SUMMARY}</p>
        {!isTauri() && <p className="text-body-sm text-muted">{OFFLINE_AFTER_FIRST_LOAD}</p>}
      </div>
      {!open ? (
        <Button
          variant="primary"
          onClick={() => void openStudy()}
          disabled={busy !== null}
          aria-busy={busy === 'open' || undefined}
          data-reopen="radiology-examples"
        >
          {busy === 'open' ? <Loader2 className="animate-spin" /> : <FolderOpen />}
          Open the example
        </Button>
      ) : (
        <div className="space-y-1" role="group" aria-labelledby="bundled-next-step">
          <div id="bundled-next-step" className="text-caption font-medium text-muted">
            Next step
          </div>
          <Button
            ref={nextStep}
            variant="primary"
            onClick={() => void runModel()}
            disabled={busy !== null}
            aria-busy={busy === 'run' || undefined}
            data-reopen="radiology-examples"
          >
            {busy === 'run' ? <Loader2 className="animate-spin" /> : <Play />}
            Run the example model
          </Button>
          <p className="text-caption text-subtle">
            Example model: threshold demo. It marks voxels over 150 HU and is not a clinical model.
          </p>
        </div>
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
    </Section>
  );
}

/**
 * The downloadable examples: the user picks a bundle, downloads its files
 * once into browser storage (OPFS), then opens it.
 *
 * Files cached in OPFS are SHARED across bundles by filename, so two
 * bundles that include the same image won't re-download it. The
 * cache-status check is per-bundle though, so the "Cached / Download"
 * indicator reflects the active bundle's completeness.
 */
function DownloadableExamples() {
  const [bundleId, setBundleId] = useState<string>(EXAMPLE_BUNDLES[0]!.id);
  const [files, setFiles] = useState<ExampleFile[]>([]);
  const [busy, setBusy] = useState<'download' | 'apply' | 'clear' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const setModel = useAppStore((s) => s.setModel);
  const pushError = useAppStore((s) => s.pushError);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const expanded = useRememberedOpen('radiology-examples-downloads', profileId);

  const bundle = useMemo(
    () => EXAMPLE_BUNDLES.find((b) => b.id === bundleId) ?? EXAMPLE_BUNDLES[0]!,
    [bundleId]
  );

  const refresh = useCallback(async () => {
    setFiles(await listBundleFiles(bundle.id));
  }, [bundle.id]);

  useEffect(() => {
    setError(null);
    void refresh();
  }, [refresh]);

  const allCached = files.length > 0 && files.every((f) => f.bytes !== null);

  const handleDownload = useCallback(async () => {
    setBusy('download');
    setError(null);
    try {
      const result = await downloadExampleKit(undefined, bundle.id);
      await refresh();
      if (result.errors.length) setError(result.errors.join('; '));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }, [bundle.id, refresh]);

  const handleApply = useCallback(async () => {
    setBusy('apply');
    setError(null);
    try {
      // 1) Load the image, IF this bundle ships one. Bundles
      //    with `imageName === null` are model-only kits (the new
      //    `liver-vessel-band-model` bundle) that the user wants to
      //    apply to whatever volume is already loaded. Skip the image
      //    step and let setModel below run against the existing volume.
      if (bundle.imageName) {
        const imgBytes = await readExample(bundle.imageName);
        if (!imgBytes) {
          throw new Error('Cached example files missing — choose Download first.');
        }
        await openLocalFiles([{ name: bundle.imageName, hint: `example:${bundle.id}`, bytes: imgBytes }]);
      }
      // 2) Load the model, if this bundle ships one. Image-only bundles
      //    (e.g. brain-mr-mni) skip this step — the user pairs them with
      //    a separately-loaded model (e.g. SAM).
      if (bundle.modelName && bundle.manifestName) {
        const onnxBytes = await readExample(bundle.modelName);
        const manifestBytes = await readExample(bundle.manifestName);
        if (!onnxBytes || !manifestBytes) {
          throw new Error('Cached model files missing — choose Download first.');
        }
        const manifest: ModelManifest = parseManifest(JSON.parse(new TextDecoder().decode(manifestBytes)));
        const hash = await sha256Hex(onnxBytes);
        if (manifest.sha256 && manifest.sha256.toLowerCase() !== hash.toLowerCase()) {
          throw new Error(`Manifest sha256 mismatch:\n  expected ${manifest.sha256}\n  actual   ${hash}`);
        }
        setModel({
          source: { name: bundle.modelName, hint: `example:${bundle.id}`, bytes: onnxBytes },
          bytes: onnxBytes,
          hash,
          manifest,
        });
      }
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg);
      pushError(msg);
    } finally {
      setBusy(null);
    }
  }, [bundle, setModel, pushError]);

  const handleDeleteOne = useCallback(
    async (name: string) => {
      await deleteExample(name);
      await refresh();
    },
    [refresh]
  );

  const handleClearAll = useCallback(async () => {
    setBusy('clear');
    await deleteAllExamples();
    await refresh();
    setBusy(null);
  }, [refresh]);

  return (
    <CollapsibleSection
      title="Larger real examples"
      trailing="Download once"
      open={expanded.value}
      onOpenChange={expanded.set}
      className="border-t"
      contentClassName="space-y-3"
    >
      <div className="space-y-2">
        <Field label="Bundle">
          <Select value={bundleId} onChange={(e) => setBundleId(e.currentTarget.value)}>
            {EXAMPLE_BUNDLES.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </Field>
        {bundle.longDescription && <p className="text-body-sm text-muted">{bundle.longDescription}</p>}
        <div className="flex gap-2">
          {allCached ? (
            <Button onClick={() => void handleApply()} disabled={busy !== null}>
              {busy === 'apply' ? <Loader2 className="animate-spin" /> : <Play />}
              Open example
            </Button>
          ) : (
            <Button onClick={() => void handleDownload()} disabled={busy !== null}>
              {busy === 'download' ? <Loader2 className="animate-spin" /> : <Download />}
              {busy === 'download' ? 'Downloading' : 'Download'}
            </Button>
          )}
        </div>
        {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      </div>
      <div className="space-y-2">
        <h4 className="text-caption font-medium tracking-[0.02em] text-muted">Files</h4>
        <ul className="space-y-px">
          {files.map((f) => (
            <li key={f.name} className="flex items-center gap-2 py-0.5 text-body-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-fg" title={f.name}>
                  {f.name}
                </span>
                {f.description && <span className="block truncate text-caption text-subtle">{f.description}</span>}
              </span>
              {f.bytes !== null ? (
                <>
                  <span className="shrink-0 text-caption text-muted tabular-nums">{formatBytes(f.bytes)}</span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Delete ${f.name}`}
                    onClick={() => void handleDeleteOne(f.name)}
                  >
                    <Trash2 />
                  </Button>
                </>
              ) : (
                <span className="shrink-0 text-caption text-subtle">Not downloaded</span>
              )}
            </li>
          ))}
        </ul>
        {files.some((f) => f.bytes !== null) && (
          <Button size="sm" variant="ghost" onClick={() => void handleClearAll()} disabled={busy !== null}>
            Remove all downloaded examples
          </Button>
        )}
        <p className="text-caption text-subtle">
          Sources: github.com/ArioMoniri/semikap/examples and github.com/niivue/niivue-demo-images
        </p>
      </div>
    </CollapsibleSection>
  );
}

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}
