import { useCallback, useEffect, useState } from 'react';
import { Trash2, Upload } from 'lucide-react';
import { Button } from './ui/Button';
import { InlineMessage } from './ui/Panel';
import { StatusDot } from './ui/Tag';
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
    } catch (e) {
      pushError(`OHIF AI model: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [pushError, refresh]);

  return (
    <div className="space-y-2">
      <p className="text-body-sm text-muted">
        The viewer&apos;s Marker Guided Labelmap and Labelmap Assist tools use SAM ViT-B. The viewer does not
        download it: load the two files from disk. They are kept in this browser only.
      </p>
      <ul className="space-y-1 text-body-sm">
        {OHIF_AI_MODEL_FILES.map((f) => (
          <li key={f.key} className="flex items-center gap-2">
            <StatusDot status={status?.[f.key] ? 'success' : 'neutral'} />
            <span className="font-mono text-caption text-fg">{f.file}</span>
            <span className="text-caption text-muted">{status?.[f.key] ? 'Installed' : 'Not installed'}</span>
          </li>
        ))}
      </ul>
      {note && <InlineMessage tone="warning">{note}</InlineMessage>}
      <div className="flex gap-2">
        <Button onClick={() => void load()} disabled={busy}>
          <Upload /> Load model files
        </Button>
        {status && (status.encoder || status.decoder) && (
          <Button variant="ghost" onClick={() => void remove()} disabled={busy}>
            <Trash2 /> Remove
          </Button>
        )}
      </div>
    </div>
  );
}
