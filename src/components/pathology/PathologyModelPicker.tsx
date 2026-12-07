import { useCallback, useState } from 'react';
import { Brain, FileJson, FolderOpen } from 'lucide-react';
import { pickFile, readDroppedFiles, type PickedFile } from '../../lib/fs/filesystem';
import { buildModelRecord, type PathologyModelRecord } from '../../lib/pathology/model-record';
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { cn } from '../../lib/ui/cn';

const MODEL_ACCEPT: Record<string, string[]> = {
  'application/octet-stream': ['.onnx', '.ort'],
};
const JSON_ACCEPT: Record<string, string[]> = {
  'application/json': ['.json'],
};

interface Props {
  onLoaded(model: PathologyModelRecord): void;
  current: PathologyModelRecord | null;
}

export function PathologyModelPicker({ onLoaded, current }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [pendingModel, setPendingModel] = useState<PickedFile | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const finishLoad = useCallback(
    async (model: PickedFile, manifestBytes: Uint8Array) => {
      try {
        onLoaded(await buildModelRecord(model.name, model.bytes, manifestBytes));
        setPendingModel(null);
        setError(null);
      } catch (e) {
        setError(`Manifest rejected: ${(e as Error).message}`);
      }
    },
    [onLoaded]
  );

  const handlePickModel = useCallback(async () => {
    setError(null);
    const file = await pickFile(MODEL_ACCEPT, { anyFile: true });
    if (file) setPendingModel(file);
  }, []);

  const handlePickManifest = useCallback(async () => {
    if (!pendingModel) return;
    const file = await pickFile(JSON_ACCEPT, { anyFile: true });
    if (file) await finishLoad(pendingModel, file.bytes);
  }, [pendingModel, finishLoad]);

  // Drop the .onnx and .json together, or one after the other.
  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      setDragOver(false);
      setError(null);
      const dropped = await readDroppedFiles(e.nativeEvent);
      let model: PickedFile | null = pendingModel;
      let manifestBytes: Uint8Array | null = null;
      for (const f of dropped) {
        const lower = f.name.toLowerCase();
        if (lower.endsWith('.onnx') || lower.endsWith('.ort')) model = f;
        else if (lower.endsWith('.json')) manifestBytes = f.bytes;
      }
      if (model && manifestBytes) await finishLoad(model, manifestBytes);
      else if (model) setPendingModel(model);
      else if (manifestBytes) setError('Add the .onnx model first, then its manifest.');
    },
    [pendingModel, finishLoad]
  );

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => void handleDrop(e)}
      className={cn(
        'space-y-2 rounded-md border border-dashed p-2 text-xs transition-colors',
        dragOver
          ? 'border-tamias-accent bg-blue-50 dark:bg-blue-950/30'
          : 'border-slate-300 dark:border-slate-700'
      )}
    >
      <p className="text-slate-500 dark:text-slate-400">
        An ONNX patch model and its JSON manifest (resolution, patch size, output labels). Drop both
        here or pick them in turn.
      </p>
      <div className="grid grid-cols-2 gap-1.5">
        <Button size="sm" variant="outline" onClick={handlePickModel} className="gap-1.5">
          <FolderOpen className="h-3.5 w-3.5" /> Model .onnx
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={handlePickManifest}
          disabled={!pendingModel}
          className="gap-1.5"
        >
          <FileJson className="h-3.5 w-3.5" /> Manifest .json
        </Button>
      </div>
      {pendingModel ? (
        <div className="rounded border border-amber-200 bg-amber-50 p-2 text-amber-900 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-200">
          <span className="font-medium">{pendingModel.name}</span> selected. Now pick its manifest.
        </div>
      ) : null}
      {current ? (
        <div
          className="space-y-1 text-slate-700 dark:text-slate-300"
          data-testid="pathology-model-current"
        >
          <div className="flex items-center gap-2">
            <Brain className="h-3.5 w-3.5 text-slate-500" />
            <span className="font-medium">{current.manifest.name}</span>
            <Badge variant="outline">v{current.manifest.version}</Badge>
          </div>
          <div className="text-slate-500 dark:text-slate-400">
            {current.manifest.mpp} µm/px · patch {current.manifest.patch.join(' × ')} · stride{' '}
            {current.manifest.stride.join(' × ')} · {current.manifest.output.type}
          </div>
          <div className="font-mono text-[10px] text-slate-400" title={current.hash}>
            SHA-256 {current.hash.slice(0, 16)}…
          </div>
        </div>
      ) : null}
      {error ? (
        <div
          role="alert"
          data-testid="pathology-model-error"
          className="rounded border border-red-200 bg-red-50 p-2 text-red-700"
        >
          {error}
        </div>
      ) : null}
    </div>
  );
}
