import { useCallback, useEffect, useState } from 'react';
import { Trash2, FolderOpen } from 'lucide-react';
import { pickFile, readDroppedFiles } from '../lib/fs/filesystem';
import { asBytes, type Bytes } from '../types';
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
   * Drag-and-drop hover state for the visual outline. The user
   * can drop one .onnx and one .json (in either order) and we route by
   * extension; or drop just one and we hold it as "pending" the same way
   * the two-click flow does.
   */
  const [dragOver, setDragOver] = useState(false);
  const [pendingOnnx, setPendingOnnx] = useState<{ name: string; bytes: Bytes } | null>(null);
  /**
   * Free-text filter applied to the cached-models list. Matches case-
   * insensitively against name, version, and modality so users with a
   * dozen+ cached models can scan to the right one quickly.
   */
  const [search, setSearch] = useState('');

  const refreshCache = useCallback(async () => {
    try {
      setCached(await listCachedModels());
    } catch (e) {
      // OPFS unavailable; just hide the panel.
      setCached([]);
      console.warn('[TAMIAS] OPFS list failed:', e);
    }
  }, []);

  useEffect(() => {
    void refreshCache();
  }, [refreshCache]);

  // The profile's last model is offered with one click while it is still cached; it is never
  // loaded on its own (memory, GPU time, and the next result must come from a model the user chose).
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const [offer, setOffer] = useState<LastModelOffer>({ kind: 'none' });
  useEffect(() => {
    let cancelled = false;
    if (profileId) {
      void lastModelOffer(profileId, { cachedHashes: cached.map((c) => c.hash), loadedHash: current?.hash ?? null }).then(
        (o) => !cancelled && setOffer(o)
      );
    }
    return () => {
      cancelled = true;
    };
  }, [profileId, cached, current]);

  const handlePickModel = useCallback(async () => {
    setError(null);
    try {
      // v0.8.17 — anyFile so the OS dialog defaults to "All files".
      // Some research / hospital exports ship models with non-standard
      // suffixes (.bin, .data, .model) and the .onnx/.ort filter was
      // hiding them. Loader still verifies the bytes via ORT-Web's
      // session-create, so an actually-broken file fails fast.
      const onnx = await pickFile(
        { 'application/octet-stream': ['.onnx', '.ort'] },
        { anyFile: true }
      );
      if (!onnx) return;

      const manifestFile = await pickFile(
        { 'application/json': ['.json'] },
        { anyFile: true }
      );
      if (!manifestFile) {
        setError('A manifest JSON is required (one was not selected).');
        return;
      }

      let manifest: ModelManifest;
      try {
        const parsed = JSON.parse(new TextDecoder().decode(manifestFile.bytes));
        manifest = parseManifest(parsed);
      } catch (e) {
        setError(`Manifest invalid: ${(e as Error).message}`);
        return;
      }

      const hash = await sha256Hex(onnx.bytes);
      if (manifest.sha256 && manifest.sha256.toLowerCase() !== hash.toLowerCase()) {
        setError(
          `Manifest sha256 mismatch:\n  expected ${manifest.sha256}\n  actual   ${hash}`
        );
        return;
      }

      // Persist into OPFS for one-click re-load on subsequent visits.
      await cacheModel(onnx.bytes, manifest).catch((e) => {
        console.warn('[TAMIAS] Failed to cache model in OPFS:', e);
      });
      await refreshCache();

      onLoaded({ source: onnx, bytes: onnx.bytes, hash, manifest });
    } catch (e) {
      setError((e as Error).message);
    }
  }, [onLoaded, refreshCache]);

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
        onLoaded({
          source: {
            name: `${meta.name} (cached)`,
            hint: `OPFS:${meta.hash.slice(0, 12)}`,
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
    [onLoaded, refreshCache]
  );

  /**
   * Apply an ONNX + manifest pair (regardless of how we got them — drag,
   * pick, or one-side-then-the-other). Splits out the validation +
   * caching pipeline so the file-picker and DnD code paths share it.
   */
  const finishLoad = useCallback(
    async (
      onnx: { name: string; bytes: Bytes },
      manifestBytes: Bytes
    ): Promise<void> => {
      let manifest: ModelManifest;
      try {
        const parsed = JSON.parse(new TextDecoder().decode(manifestBytes));
        manifest = parseManifest(parsed);
      } catch (e) {
        setError(`Manifest invalid: ${(e as Error).message}`);
        return;
      }
      const hash = await sha256Hex(onnx.bytes);
      if (manifest.sha256 && manifest.sha256.toLowerCase() !== hash.toLowerCase()) {
        setError(
          `Manifest sha256 mismatch:\n  expected ${manifest.sha256}\n  actual   ${hash}`
        );
        return;
      }
      await cacheModel(onnx.bytes, manifest).catch((e) => {
        console.warn('[TAMIAS] Failed to cache model in OPFS:', e);
      });
      await refreshCache();
      onLoaded({
        source: { name: onnx.name, hint: onnx.name, bytes: onnx.bytes },
        bytes: onnx.bytes,
        hash,
        manifest,
      });
    },
    [onLoaded, refreshCache]
  );

  /**
   * Drag-and-drop handler. Splits the dropped files by extension:
   *   - .onnx / .ort → model bytes
   *   - .json        → manifest bytes
   * If the drop contains both we run the load pipeline immediately.
   * If it only contains one we stash it (as `pendingOnnx` or hint via
   * the existing two-click flow) so a subsequent drop or pick completes
   * the pair. Mirrors the click flow without forcing the user through
   * two file dialogs.
   */
  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      setDragOver(false);
      setError(null);
      const dropped = await readDroppedFiles(e.nativeEvent);
      if (dropped.length === 0) return;
      let onnx: { name: string; bytes: Bytes } | null = pendingOnnx;
      let manifestBytes: Bytes | null = null;
      for (const f of dropped) {
        const lower = f.name.toLowerCase();
        if (lower.endsWith('.onnx') || lower.endsWith('.ort')) {
          onnx = { name: f.name, bytes: f.bytes };
        } else if (lower.endsWith('.json')) {
          manifestBytes = f.bytes;
        }
      }
      if (onnx && manifestBytes) {
        setPendingOnnx(null);
        await finishLoad(onnx, manifestBytes);
        return;
      }
      if (onnx && !manifestBytes) {
        setPendingOnnx(onnx);
        setError('Got the .onnx — now drop or pick its manifest .json.');
        return;
      }
      if (!onnx && manifestBytes) {
        setError('Got a manifest — drop the matching .onnx (or click Pick .onnx first).');
      }
    },
    [finishLoad, pendingOnnx]
  );

  // Force the consume-bytes type to match exactly what asBytes produces; the
  // utility re-export keeps this trivial.
  void asBytes;

  const handleDeleteFromCache = useCallback(
    async (hash: string) => {
      await deleteCachedModel(hash);
      await refreshCache();
    },
    [refreshCache]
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
          <p className="text-body text-muted">Drop the .onnx file and its manifest .json here.</p>
          <Button onClick={() => void handlePickModel()}>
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
          <InlineMessage>{pendingOnnx.name} is ready. Now choose its manifest .json.</InlineMessage>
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
