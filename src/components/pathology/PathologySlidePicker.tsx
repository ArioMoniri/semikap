import { useCallback, useState } from 'react';
import { FileImage, FolderOpen } from 'lucide-react';
import { readDroppedFiles } from '../../lib/fs/filesystem';
import { useSlideChooser, type SlideChoice } from './useSlideChooser';
import type { PickedSlide } from '../../types';
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { cn } from '../../lib/ui/cn';

interface Props extends SlideChoice {
  current: PickedSlide | null;
}

export function PathologySlidePicker({ onPicked, onError, current }: Props) {
  const [dragOver, setDragOver] = useState(false);
  const { choose, pick: handlePick, pickFolder: handlePickFolder } = useSlideChooser({ onPicked, onError });

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      choose(await readDroppedFiles(e.nativeEvent));
    },
    [choose]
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
        dragOver ? 'border-accent' : 'border-line'
      )}
    >
      {/* Buttons first and free to wrap, so they stay inside the box at any panel width. */}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={handlePick} className="gap-1.5" data-reopen="pathology-slide">
          <FileImage className="h-3.5 w-3.5" /> Open slide
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void handlePickFolder()}
          className="gap-1.5"
          title="For MRXS: choose the folder that holds the .mrxs file and its data folder"
        >
          <FolderOpen className="h-3.5 w-3.5" /> Open folder
        </Button>
      </div>
      <p className="text-caption text-subtle" data-testid="pathology-slide-formats">
        OME-TIFF, TIFF, SVS, NDPI, SCN, BIF, MRXS, CZI, DICOM, OME-Zarr (folder), JPEG 2000, PNG, JPEG
      </p>
      {current ? (
        <div
          className="space-y-0.5 text-fg"
          data-testid="pathology-slide-current"
        >
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="">
              {current.format === 'unknown' ? 'file' : current.format}
            </Badge>
            <span
              className="truncate font-medium"
              title={current.hint.startsWith('example:') ? 'Example that comes with the app' : current.hint}
            >
              {current.name}
            </span>
          </div>
          <div className="text-muted">
            {(
              (current.bytes.length +
                (current.files ?? []).reduce((n, f) => n + f.bytes.length, 0)) /
              (1024 * 1024)
            ).toFixed(1)}{' '}
            MB{current.files?.length ? ` in ${current.files.length + 1} files` : ''}, held in
            browser memory
          </div>
        </div>
      ) : (
        <div className="text-muted">
          Pick or drop a slide. For MRXS, drop the .mrxs file with its folder; for DICOM, every
          file of the series, or its folder. Slides are read in the browser and never uploaded.
        </div>
      )}
    </div>
  );
}
