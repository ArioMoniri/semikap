import { useCallback, useMemo, useState } from 'react';
import { Brain, FileJson, FolderOpen } from 'lucide-react';
import { pickFile, readDroppedFiles, type PickedFile } from '../../lib/fs/filesystem';
import { buildModelRecord, type PathologyModelRecord } from '../../lib/pathology/model-record';
import { ActionButton, Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { cn } from '../../lib/ui/cn';

const MODEL_ACCEPT: Record<string, string[]> = {
  'application/octet-stream': ['.onnx', '.ort'],
};
const JSON_ACCEPT: Record<string, string[]> = {
  'application/json': ['.json'],
};

/** The model bytes a manifest is read against. */
type ModelFile = Pick<PickedFile, 'name'> & { bytes: Uint8Array };

interface Props {
  onLoaded(model: PathologyModelRecord): void;
  current: PathologyModelRecord | null;
}

export function PathologyModelPicker({ onLoaded, current }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [pendingModel, setPendingModel] = useState<PickedFile | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const finishLoad = useCallback(
    async (model: ModelFile, manifestBytes: Uint8Array) => {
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

  // The manifest goes with the model just picked or, with none pending, with
  // the loaded model (to read a corrected manifest without picking it again).
  const manifestModel: ModelFile | null = useMemo(
    () => pendingModel ?? (current ? { name: current.fileName, bytes: current.bytes } : null),
    [pendingModel, current]
  );

  const handlePickManifest = useCallback(async () => {
    if (!manifestModel) return;
    const file = await pickFile(JSON_ACCEPT, { anyFile: true });
    if (file) await finishLoad(manifestModel, file.bytes);
  }, [manifestModel, finishLoad]);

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
        'space-y-2 rounded-sm border border-dashed p-2 text-body-sm transition-colors',
        dragOver
          ? 'border-accent '
          : 'border-line'
      )}
    >
      <p className="text-muted">
        An ONNX patch model and its JSON manifest (resolution, patch size, output labels). Drop both
        here or pick them in turn.
      </p>
      <div className="grid grid-cols-2 items-start gap-1.5">
        <Button size="sm" variant="outline" onClick={handlePickModel} className="gap-1.5" data-reopen="pathology-model">
          <FolderOpen className="h-3.5 w-3.5" /> Model .onnx
        </Button>
        <ActionButton
          size="sm"
          variant="outline"
          onClick={handlePickManifest}
          disabled={!manifestModel}
          reason="Pick the .onnx model first."
          title={!pendingModel && current ? `Replace the manifest of ${current.fileName}` : undefined}
          className="gap-1.5"
        >
          <FileJson className="h-3.5 w-3.5" /> Manifest .json
        </ActionButton>
      </div>
      {pendingModel ? (
        <div className="rounded border border-line p-2 text-warning">
          <span className="font-medium">{pendingModel.name}</span> selected. Now pick its manifest.
        </div>
      ) : null}
      {current ? (
        <div
          className="space-y-1 text-fg"
          data-testid="pathology-model-current"
        >
          <div className="flex items-center gap-2">
            <Brain className="h-3.5 w-3.5 text-muted" />
            <span className="font-medium">{current.manifest.name}</span>
            <Badge variant="outline">v{current.manifest.version}</Badge>
          </div>
          <div className="text-muted">
            {current.manifest.mpp} µm/px · patch {current.manifest.patch.join(' × ')} · stride{' '}
            {current.manifest.stride.join(' × ')} · {current.manifest.output.type}
          </div>
          <div className="font-mono text-caption text-subtle" title={current.hash}>
            SHA-256 {current.hash.slice(0, 16)}…
          </div>
        </div>
      ) : null}
      {error ? (
        <div
          role="alert"
          data-testid="pathology-model-error"
          className="rounded border border-line p-2 text-danger"
        >
          {error}
        </div>
      ) : null}
    </div>
  );
}
