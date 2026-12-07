import { useCallback, useEffect, useState } from 'react';
import { Brain, CheckCircle2, Trash2, Upload, XCircle } from 'lucide-react';
import { Button } from './ui/Button';
import { pickFiles } from '../lib/fs/filesystem';
import {
  OHIF_AI_MODEL_FILES,
  installOhifAiModels,
  ohifAiModelStatus,
  removeOhifAiModels,
  type OhifAiModelKey,
} from '../lib/ohif/ai-models';
import { useAppStore } from '../lib/state/store';

/**
 * Settings section for the model behind OHIF's own AI-assisted labelmap
 * tools (Marker Guided Labelmap, Labelmap Assist). Upstream OHIF downloads
 * it from huggingface.co; TAMIAS keeps the viewer offline, so the user loads
 * the two ONNX files from disk and they are kept in this browser.
 */
export function OhifAiModelSection() {
  const pushError = useAppStore((s) => s.pushError);
  const [status, setStatus] = useState<Record<OhifAiModelKey, boolean> | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await ohifAiModelStatus());
    } catch {
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const load = useCallback(async () => {
    setNote(null);
    const files = await pickFiles({ 'application/octet-stream': ['.onnx'] });
    if (!files.length) return;
    setBusy(true);
    try {
      const r = await installOhifAiModels(files.map((f) => ({ name: f.name, bytes: f.bytes })));
      if (r.skipped.length) {
        setNote(`Not used (file name does not match): ${r.skipped.join(', ')}`);
      }
      await refresh();
    } catch (e) {
      pushError(`OHIF AI model: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [pushError, refresh]);

  const remove = useCallback(async () => {
    setBusy(true);
    try {
      await removeOhifAiModels();
      await refresh();
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  return (
    <div className="space-y-1.5 rounded border border-slate-200 p-2 dark:border-slate-800">
      <div className="flex items-center gap-1.5 font-medium">
        <Brain className="h-3.5 w-3.5 text-tamias-accent" /> OHIF AI tools
      </div>
      <p className="text-[11px] leading-snug text-slate-500">
        The viewer&apos;s Marker Guided Labelmap and Labelmap Assist tools use SAM ViT-B. The viewer
        does not download it. Load these two files from disk; they are kept in this browser only.
      </p>
      <ul className="space-y-0.5 text-[11px]">
        {OHIF_AI_MODEL_FILES.map((f) => (
          <li key={f.key} className="flex items-center gap-1.5">
            {status?.[f.key] ? (
              <CheckCircle2 className="h-3 w-3 text-emerald-600" aria-label="installed" />
            ) : (
              <XCircle className="h-3 w-3 text-slate-400" aria-label="not installed" />
            )}
            <span className="font-mono">{f.file}</span>
          </li>
        ))}
      </ul>
      {note && <div className="text-[10px] text-amber-600 dark:text-amber-400">{note}</div>}
      <div className="flex gap-1.5">
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={busy} className="gap-1.5">
          <Upload className="h-3.5 w-3.5" /> Load model files
        </Button>
        {status && (status.encoder || status.decoder) && (
          <Button size="sm" variant="outline" onClick={() => void remove()} disabled={busy} className="gap-1.5">
            <Trash2 className="h-3.5 w-3.5" /> Remove
          </Button>
        )}
      </div>
    </div>
  );
}
