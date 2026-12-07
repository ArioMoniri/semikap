import { useCallback, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { pickFile, readDroppedFile, type PickedFile } from '../../lib/fs/filesystem';
import { detectPathologyFormat } from '../../types';
import type { PickedSlide } from '../../types';
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { cn } from '../../lib/ui/cn';

const SLIDE_ACCEPT: Record<string, string[]> = {
  'image/tiff': ['.tif', '.tiff'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/jp2': ['.jp2', '.j2k'],
  'application/octet-stream': ['.svs', '.ndpi', '.scn'],
};

interface Props {
  onPicked(slide: PickedSlide): void;
  current: PickedSlide | null;
}

function toSlide(file: PickedFile): PickedSlide {
  return {
    name: file.name,
    bytes: file.bytes,
    hint: file.hint,
    format: detectPathologyFormat(file.name),
  };
}

export function PathologySlidePicker({ onPicked, current }: Props) {
  const [dragOver, setDragOver] = useState(false);

  const handlePick = useCallback(async () => {
    // Any file: the loader detects the format from the file header.
    const file = await pickFile(SLIDE_ACCEPT, { anyFile: true });
    if (file) onPicked(toSlide(file));
  }, [onPicked]);

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const file = await readDroppedFile(e.nativeEvent);
      if (file) onPicked(toSlide(file));
    },
    [onPicked]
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
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted">
          OME-TIFF, TIFF, SVS, NDPI, SCN, JPEG 2000, PNG, JPEG
        </span>
        <Button size="sm" variant="outline" onClick={handlePick} className="shrink-0 gap-1.5">
          <FolderOpen className="h-3.5 w-3.5" /> Open slide
        </Button>
      </div>
      {current ? (
        <div
          className="space-y-0.5 text-fg"
          data-testid="pathology-slide-current"
        >
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="">
              {current.format === 'unknown' ? 'file' : current.format}
            </Badge>
            <span className="truncate font-medium" title={current.hint}>
              {current.name}
            </span>
          </div>
          <div className="text-muted">
            {(current.bytes.length / (1024 * 1024)).toFixed(1)} MB, held in browser memory
          </div>
        </div>
      ) : (
        <div className="text-muted">
          Pick or drop a slide. It is read in the browser and never uploaded.
        </div>
      )}
    </div>
  );
}
