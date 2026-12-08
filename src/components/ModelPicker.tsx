import { useCallback, useEffect, useState } from 'react';
import { Trash2, FolderOpen } from 'lucide-react';
import { pickFiles, readDroppedFiles } from '../lib/fs/filesystem';
import type { Bytes } from '../types';
import { parseManifest } from '../lib/inference/manifest';
import { cn } from '../lib/ui/cn';
import {
  cacheModel,
  deleteCachedModel,
  listCachedModels,
  loadCachedModel,
  sha256Hex,
  type CachedModelMeta,
} from '../lib/fs/opfs';
import type { ModelManifest } from '../types';
import type { ModelRecord } from '../lib/state/store';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { lastModelOffer, type LastModelOffer } from '../lib/state/profile-data';
import { addProfileModel, removeProfileModel, visibleCachedModels } from '../lib/state/model-cache-index';
import { MODEL_FILE_ACCEPT, splitModelFiles } from '../lib/inference/model-files';
import { Button } from './ui/Button';
import { SearchInput } from './ui/Input';
import { InlineMessage, KeyValue, Section } from './ui/Panel';

interface Props {
  onLoaded(model: ModelRecord): void;
  current: ModelRecord | null;
}

export function ModelPicker({ onLoaded, current }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [cached, setCached] = useState<CachedModelMeta[]>([]);
  /**
   * Drag-and-drop hover state for the visual outline. The model and its
   * manifest are dropped (or chosen) together; when only the model comes,
   * it is held as "pending" until its manifest follows.
   */
  const [dragOver, setDragOver] = useState(false);
  const [pendingOnnx, setPendingOnnx] = useState<{ name: string; bytes: Bytes } | null>(null);
  /**
   * Free-text filter applied to the cached-models list. Matches case-
   * insensitively against name, version, and modality so users with a
   * dozen+ cached models can scan to the right one quickly.
   */
  const [search, setSearch] = useState('');

  // The model bytes are shared by hash across profiles; the list is not: a
  // profile sees only the models it loaded (lib/state/model-cache-index.ts).
  const profileId = useBenchmarkStore((s) => s.currentProfileId);

  const refreshCache = useCallback(async () => {
    try {
      const all = await listCachedModels();
      setCached(profileId ? visibleCachedModels(all, profileId) : []);
    } catch (e) {
      // OPFS unavailable; just hide the panel.
      setCached([]);
      console.warn('[TAMIAS] OPFS list failed:', e);
    }
  }, [profileId]);

  useEffect(() => {
    setPendingOnnx(null);
    setError(null);
    void refreshCache();
  }, [refreshCache]);

  // The profile's last model is offered with one click while it is still cached; it is never
  // loaded on its own (memory, GPU time, and the next result must come from a model the user chose).
  const [offer, setOffer] = useState<LastModelOffer>({ kind: 'none' });
  useEffect(() => {
    let cancelled = false;
    if (profileId) {
      void lastModelOffer(profileId, { cachedHashes: cached.map((c) => c.hash), loadedHash: current?.hash ?? null }).then(
        (o) => !cancelled && setOffer(o)
      );
    } else {
      setOffer({ kind: 'none' });
    }
    return () => {
      cancelled = true;
    };
  }, [profileId, cached, current]);

  const handleLoadFromCache = useCallback(
    async (meta: CachedModelMeta) => {
      setError(null);
      try {
        const cachedRec = await loadCachedModel(meta.hash);
        if (!cachedRec) {
          setError(`Cached model ${meta.hash.slice(0, 12)}… could not be loaded.`);
          await refreshCache();
          return;
        }
        if (profileId) addProfileModel(profileId, meta.hash);
        onLoaded({
          source: {
            name: `${meta.name} (cached)`,
            hint: `Browser storage · ${meta.hash.slice(0, 12)}`,
            bytes: cachedRec.bytes,
          },
          bytes: cachedRec.bytes,
          hash: meta.hash,
          manifest: cachedRec.meta.manifest,
        });
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [onLoaded, refreshCache, profileId]
  );

  /**
   * Apply an ONNX + manifest pair (chosen or dropped together, or one after
   * the other). Validates the manifest and its checksum, caches the model
   * for this profile and hands it to the viewer.
   */
  const finishLoad = useCallback(
    async (
      onnx: { name: string; bytes: Bytes },
      manifestFile: { name: string; bytes: Bytes }
    ): Promise<void> => {
      let manifest: ModelManifest;
      try {
        const parsed = JSON.parse(new TextDecoder().decode(manifestFile.bytes));
        manifest = parseManifest(parsed);
      } catch (e) {
        setError(`${manifestFile.name} is not a valid model manifest: ${(e as Error).message}`);
        return;
      }
      const hash = await sha256Hex(onnx.bytes);
      if (manifest.sha256 && manifest.sha256.toLowerCase() !== hash.toLowerCase()) {
        setError(
          `${manifestFile.name} does not belong to ${onnx.name} (SHA-256 mismatch):\n  expected ${manifest.sha256}\n  actual   ${hash}`
        );
        return;
      }
      await cacheModel(onnx.bytes, manifest).catch((e) => {
        console.warn('[TAMIAS] Failed to cache model in OPFS:', e);
      });
      if (profileId) addProfileModel(profileId, hash);
      await refreshCache();
      onLoaded({
        source: { name: onnx.name, hint: onnx.name, bytes: onnx.bytes },
        bytes: onnx.bytes,
        hash,
        manifest,
      });
    },
    [onLoaded, refreshCache, profileId]
  );

  /**
   * Files chosen in the dialog or dropped: a .json is the manifest, anything
   * else the model. Both at once load the model; the model alone waits for
   * its manifest.
   */
  const handleFiles = useCallback(
    async (files: { name: string; bytes: Bytes }[]) => {
      setError(null);
      if (files.length === 0) return;
      const sel = splitModelFiles(files);
      if (sel.error) {
        setError(sel.error);
        return;
      }
      const model = sel.model ?? pendingOnnx;
      try {
        if (model && sel.manifest) {
          setPendingOnnx(null);
          await finishLoad(model, sel.manifest);
        } else if (sel.model) {
          setPendingOnnx(sel.model);
        } else if (sel.manifest) {
          setError(`${sel.manifest.name} is a manifest. Choose it together with its model file (.onnx or .ort).`);
        }
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [finishLoad, pendingOnnx]
  );

  // One dialog for both files: a second dialog that opens without a click of
  // its own is blocked by Safari and Firefox.
  const handlePickModel = useCallback(async () => {
    setError(null);
    try {
      await handleFiles(await pickFiles(MODEL_FILE_ACCEPT));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [handleFiles]);

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      setDragOver(false);
      setError(null);
      await handleFiles(await readDroppedFiles(e.nativeEvent));
    },
    [handleFiles]
  );

  const handleDeleteFromCache = useCallback(
    async (hash: string) => {
      // The bytes go only when no other profile still lists the model.
      const usedElsewhere = profileId ? removeProfileModel(profileId, hash).usedElsewhere : false;
      if (!usedElsewhere) await deleteCachedModel(hash);
      await refreshCache();
    },
    [refreshCache, profileId]
  );

  const shown = cached.filter((m) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      m.name.toLowerCase().includes(q) ||
      m.manifest.version.toLowerCase().includes(q) ||
      m.manifest.modality.toLowerCase().includes(q)
    );
  });

  return (
    <>
      <Section title="Load a model">
        <div
          data-testid="model-dropzone"
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => void handleDrop(e)}
          className={cn(
            'space-y-3 rounded-sm border border-dashed px-3 py-3 text-center transition-colors',
            dragOver ? 'border-accent bg-accent-soft' : 'border-line-strong'
          )}
        >
          <p className="text-body text-muted">Drop the .onnx file and its manifest .json here, or choose both at once.</p>
          <Button onClick={() => void handlePickModel()} data-reopen="radiology-model">
            <FolderOpen /> Choose model files
          </Button>
        </div>
        {offer.kind === 'cached' && !current && (
          <Button
            variant="secondary"
            data-testid="load-last-model"
            onClick={() => {
              const m = cached.find((c) => c.hash === offer.ref.hash);
              if (m) void handleLoadFromCache(m);
            }}
          >
            {offer.label}
          </Button>
        )}
        {pendingOnnx && !error && (
          <InlineMessage>{pendingOnnx.name} is ready. Now choose or drop its manifest .json.</InlineMessage>
        )}
        {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      </Section>
      {current && (
        <Section title="Loaded model">
          <KeyValue
            rows={[
              ['Name', <span title={current.manifest.name}>{current.manifest.name}</span>],
              ['Version', current.manifest.version],
              ['Modality', current.manifest.modality],
              ['Spacing', `${current.manifest.spacing.join(' × ')} mm`],
              ['Inference', current.manifest.inference.type.replace('_', ' ')],
              ['SHA-256', <span className="font-mono" title={current.hash}>{current.hash.slice(0, 12)}</span>],
            ]}
          />
        </Section>
      )}
      <Section
        title="Cached models"
        actions={cached.length > 0 ? <span className="text-caption text-subtle tabular-nums">{cached.length}</span> : undefined}
      >
        {cached.length === 0 ? (
          <p className="text-body-sm text-muted">Models you load are kept in this browser and listed here.</p>
        ) : (
          <>
            {cached.length > 4 && (
              <SearchInput
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search cached models"
                aria-label="Search cached models"
              />
            )}
            <ul className="-mx-1 space-y-px">
              {shown.map((m) => {
                const isCurrent = current?.hash === m.hash;
                return (
                  <li
                    key={m.hash}
                    className={cn(
                      'group flex items-center gap-2 rounded-sm px-1 py-1',
                      isCurrent ? 'bg-accent-soft' : 'hover:bg-hover'
                    )}
                  >
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left disabled:cursor-default"
                      onClick={() => void handleLoadFromCache(m)}
                      disabled={isCurrent}
                      title={`SHA-256 ${m.hash}`}
                    >
                      <div className="truncate text-body text-fg">
                        {m.name} <span className="text-muted">{m.manifest.version}</span>
                      </div>
                      <div className="truncate text-caption text-subtle tabular-nums">
                        {m.manifest.modality} · {(m.bytes / (1024 * 1024)).toFixed(1)} MB ·{' '}
                        <span className="font-mono">{m.hash.slice(0, 8)}</span>
                        {isCurrent ? ' · Loaded' : ''}
                      </div>
                    </button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Delete cached model ${m.name}`}
                      onClick={() => void handleDeleteFromCache(m.hash)}
                    >
                      <Trash2 />
                    </Button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Section>
    </>
  );
}
