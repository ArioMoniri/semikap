import { useCallback, useEffect, useState } from 'react';
import { Download, Trash2, Loader2, Play } from 'lucide-react';
import {
  PATHOLOGY_EXAMPLE_KIT,
  deleteAllPathologyExamples,
  downloadPathologyExampleKit,
  listPathologyExamples,
  readPathologyExample,
  type PathologyExampleFile,
} from '../../lib/fs/pathology-examples';
import { buildModelRecord, type PathologyModelRecord } from '../../lib/pathology/model-record';
import { detectPathologyFormat, type PickedSlide } from '../../types';
import { Button } from '../ui/Button';

interface Props {
  onSlide(slide: PickedSlide): void | Promise<void>;
  onModel(model: PathologyModelRecord): void;
  onError(message: string): void;
}

const SLIDE = 'synthetic_he_512.png';
const SLIDE_SIDECAR = 'synthetic_he_512.json';
const MODEL = 'tissue_mask.onnx';
const MANIFEST = 'tissue_mask.json';

/**
 * Example kit: a 512 × 512 synthetic H&E image (CC0, 0.5 µm/px via its
 * sidecar) and a 448-byte tissue-mask ONNX model with its manifest. Files
 * are fetched once from the repository into browser storage (OPFS).
 */
export function PathologyExamplesPanel({ onSlide, onModel, onError }: Props) {
  const [files, setFiles] = useState<PathologyExampleFile[]>([]);
  const [busy, setBusy] = useState<'download' | 'apply' | 'clear' | null>(null);

  const refresh = useCallback(async () => {
    setFiles(await listPathologyExamples());
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const allCached = files.length > 0 && files.every((f) => f.bytes !== null);
  const totalKb = files.reduce((n, f) => n + (f.bytes ?? 0), 0) / 1024;

  const handleDownload = useCallback(async () => {
    setBusy('download');
    const result = await downloadPathologyExampleKit();
    await refresh();
    if (result.errors.length) onError(`Example download failed: ${result.errors.join('; ')}`);
    setBusy(null);
  }, [refresh, onError]);

  const handleApply = useCallback(async () => {
    setBusy('apply');
    try {
      const [slideBytes, sidecarBytes, onnxBytes, manifestBytes] = await Promise.all(
        [SLIDE, SLIDE_SIDECAR, MODEL, MANIFEST].map((n) => readPathologyExample(n))
      );
      if (!slideBytes || !sidecarBytes || !onnxBytes || !manifestBytes) {
        throw new Error('Example files are missing from browser storage. Download them again.');
      }
      const sidecar = JSON.parse(new TextDecoder().decode(sidecarBytes)) as { mpp?: unknown };
      await onSlide({
        name: SLIDE,
        bytes: slideBytes,
        format: detectPathologyFormat(SLIDE),
        hint: 'example kit',
        ...(typeof sidecar.mpp === 'number' && sidecar.mpp > 0 ? { mpp: sidecar.mpp } : {}),
      });
      onModel(await buildModelRecord(MODEL, onnxBytes, manifestBytes));
    } catch (e) {
      onError(`Could not load the example: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }, [onSlide, onModel, onError]);

  const handleClearAll = useCallback(async () => {
    setBusy('clear');
    await deleteAllPathologyExamples();
    await refresh();
    setBusy(null);
  }, [refresh]);

  return (
    <div className="space-y-2 text-xs">
      <p className="text-slate-500 dark:text-slate-400">
        Synthetic H&amp;E image (512 × 512 px, 0.5 µm/px, CC0) and a minimal tissue-mask model for
        checking the workflow end to end. Not real tissue; the model is not clinically meaningful.
      </p>
      <ul className="space-y-1">
        {(files.length ? files : PATHOLOGY_EXAMPLE_KIT.map((e) => ({ ...e, bytes: null }))).map(
          (f) => (
            <li
              key={f.name}
              className="flex items-center justify-between gap-2 text-slate-600 dark:text-slate-300"
            >
              <span className="min-w-0 truncate font-mono text-[11px]" title={f.description}>
                {f.name}
              </span>
              <span className="shrink-0 text-[10px] text-slate-400">
                {f.bytes === null
                  ? 'not downloaded'
                  : f.bytes < 1024
                    ? `${f.bytes} B`
                    : `${(f.bytes / 1024).toFixed(0)} KB`}
              </span>
            </li>
          )
        )}
      </ul>
      <div className="flex gap-1.5">
        {allCached ? (
          <>
            <Button
              size="sm"
              onClick={handleApply}
              disabled={busy !== null}
              className="flex-1 gap-1.5"
            >
              {busy === 'apply' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              Load example slide and model
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={handleClearAll}
              disabled={busy !== null}
              aria-label="Remove downloaded examples"
              title={`Remove downloaded examples (${totalKb.toFixed(0)} KB)`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="outline"
            onClick={handleDownload}
            disabled={busy !== null}
            className="flex-1 gap-1.5"
          >
            {busy === 'download' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Download examples (about 220 KB)
          </Button>
        )}
      </div>
    </div>
  );
}
