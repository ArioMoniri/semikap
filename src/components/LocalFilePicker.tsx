import { useCallback, useState } from 'react';
import { FileImage, Upload } from 'lucide-react';
import {
  isFileSystemAccessSupported,
  pickFiles,
  readDroppedFiles,
} from '../lib/fs/filesystem';
import type { PickedFile } from '../lib/fs/filesystem';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/Card';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';
import { cn } from '../lib/ui/cn';

const IMAGE_ACCEPT: Record<string, string[]> = {
  'application/dicom': ['.dcm', '.dicom'],
  // v0.8.16 — kept .nii.gz here for the <input type="file"> fallback
  // path (HTML spec accepts compound extensions). The FSA picker path
  // strips multi-segment extensions in `sanitizeFsaExtensions()` so
  // Chromium doesn't throw a TypeError on '.nii.gz'.
  'application/octet-stream': ['.nii', '.nii.gz', '.nrrd', '.gz'],
};

interface Props {
  /** One file (NIfTI, NRRD, single DICOM) or many (a DICOM series). */
  onPicked(files: PickedFile[]): void;
  /** Name of the study currently open, if any. */
  currentName: string | null;
}

export function LocalFilePicker({ onPicked, currentName }: Props) {
  const [dragOver, setDragOver] = useState(false);

  // One Browse button for single files and multi-file DICOM series. The
  // dialog opens on "All files": vendor exports with unusual suffixes are
  // recognised from their content (DICOM preamble) rather than the name.
  const handlePick = useCallback(async () => {
    const files = await pickFiles(IMAGE_ACCEPT, { anyFile: true });
    if (files.length > 0) onPicked(files);
  }, [onPicked]);

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const many = await readDroppedFiles(e.nativeEvent);
      if (many.length > 0) onPicked(many);
    },
    [onPicked]
  );
  return (
    <Card
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      className={cn(
        'border-2 border-dashed transition-colors',
        dragOver ? 'border-tamias-accent bg-blue-50' : 'border-slate-200'
      )}
    >
      <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <FileImage className="h-4 w-4 text-tamias-accent" /> Medical image
          </CardTitle>
          <CardDescription>DICOM series · NIfTI · NRRD</CardDescription>
        </div>
        <div className="flex shrink-0 flex-col gap-1">
          <Button size="sm" onClick={handlePick} className="gap-1.5">
            <Upload className="h-3.5 w-3.5" /> Browse
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {currentName ? (
          <div className="truncate text-xs text-slate-600 dark:text-slate-300" title={currentName}>
            Open: <span className="font-medium">{currentName}</span>
          </div>
        ) : (
          <div className="text-xs text-slate-500">
            Drop a file or folder, or click <span className="font-medium">Browse</span>. Pick one NIfTI or NRRD
            file, or all .dcm files of a series.
          </div>
        )}
        {!isFileSystemAccessSupported() && (
          <Badge variant="warn">FSA unavailable — using file-input fallback</Badge>
        )}
      </CardContent>
    </Card>
  );
}
