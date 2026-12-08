import { useCallback, useState } from 'react';
import { Loader2, Play } from 'lucide-react';
import { bundledPathologyExample } from '../../lib/fs/bundled-examples';
import { buildModelRecord, type PathologyModelRecord } from '../../lib/pathology/model-record';
import { detectPathologyFormat, type PickedSlide } from '../../types';
import { Button } from '../ui/Button';

interface Props {
  onSlide(slide: PickedSlide): void | Promise<void>;
  onModel(model: PathologyModelRecord): void;
  onError(message: string): void;
}

/**
 * The pathology example: a 512 × 512 synthetic H&E image (CC0, 0.5 µm/px from
 * its sidecar) and a 448-byte tissue-mask model with its manifest. Both come
 * with the app (lib/fs/bundled-examples.ts): nothing to download. Running the
 * model needs the model runtime, cached on first use (lib/offline/assets.ts).
 */
export function PathologyExamplesPanel({ onSlide, onModel, onError }: Props) {
  const [busy, setBusy] = useState(false);

  const handleApply = useCallback(async () => {
    setBusy(true);
    try {
      const { slide, model } = await bundledPathologyExample();
      await onSlide({
        name: slide.name,
        bytes: slide.bytes,
        format: detectPathologyFormat(slide.name),
        hint: 'example kit',
        ...(slide.mpp ? { mpp: slide.mpp } : {}),
      });
      onModel(await buildModelRecord(model.name, model.bytes, model.manifest));
    } catch (e) {
      onError(`Could not load the example: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [onSlide, onModel, onError]);

  return (
    <div className="space-y-2 text-body-sm">
      <p className="text-muted">
        Synthetic H&amp;E image (512 × 512 px, 0.5 µm/px, CC0) and a minimal tissue-mask model for
        checking the workflow end to end. Not real tissue; the model is not clinically meaningful.
        Both come with the app; nothing to download.
      </p>
      <Button size="sm" onClick={() => void handleApply()} disabled={busy} className="w-full gap-1.5">
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
        Load example slide and model
      </Button>
    </div>
  );
}
