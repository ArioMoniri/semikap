import { useCallback, useState } from 'react';
import { FileUp, FolderOpen } from 'lucide-react';
import { pickDirectoryFiles, pickFiles, readDroppedFiles } from '../lib/fs/filesystem';
import type { PickedFile } from '../lib/fs/filesystem';
import type { VolumeRecord } from '../lib/state/store';
import { Button } from './ui/Button';
import { InlineMessage, KeyValue, Section } from './ui/Panel';
import { cn } from '../lib/ui/cn';


const IMAGE_ACCEPT: Record<string, string[]> = {
  'application/dicom': ['.dcm', '.dicom'],
  // .nii.gz stays for the <input type="file"> fallback; the File System
  // Access path strips compound extensions (see sanitizeFsaExtensions).
  'application/octet-stream': ['.nii', '.nii.gz', '.nrrd', '.gz'],
};

interface Props {
  /** One file (NIfTI, NRRD, single DICOM) or many (a DICOM series). */
  onPicked(files: PickedFile[]): void;
  /** The study currently open, if any. */
  current: VolumeRecord | null;
}

/** Data → Local: a drop zone, Choose files / Choose folder, and the open series. */
export function LocalFilePicker({ onPicked, current }: Props) {
  const [dragOver, setDragOver] = useState(false);

  // The dialog opens on "All files": vendor exports with unusual suffixes
  // are recognised from their content (DICOM preamble), not the name.
  const handlePick = useCallback(async () => {
    const files = await pickFiles(IMAGE_ACCEPT, { anyFile: true });
    if (files.length > 0) onPicked(files);
  }, [onPicked]);

  const handlePickFolder = useCallback(async () => {
    const files = await pickDirectoryFiles();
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
    <>
      <Section title="Open files">
        <div
          data-testid="image-dropzone"
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          className={cn(
            'space-y-3 rounded-sm border border-dashed px-3 py-4 text-center transition-colors',
            dragOver ? 'border-accent bg-accent-soft' : 'border-line-strong'
          )}
        >
          <p className="text-body text-muted">
            Drop a DICOM series, a NIfTI or an NRRD file here.
          </p>
          <div className="flex justify-center gap-2">
            <Button variant="primary" onClick={() => void handlePick()} data-reopen="radiology-data">
              <FileUp /> Choose files
            </Button>
            <Button onClick={() => void handlePickFolder()}>
              <FolderOpen /> Choose folder
            </Button>
          </div>
        </div>
        <p className="text-caption text-subtle">For a DICOM series, choose its folder or all of its files.</p>
      </Section>
      <Section title="Open series">
        {current?.orientationWarning && (
          <InlineMessage tone="warning" role="note">
            {current.orientationWarning}
          </InlineMessage>
        )}
        {current ? (
          <KeyValue
            rows={[
              ['Name', <span title={current.name}>{current.name}</span>],
              ['Modality', current.meta.modality ?? 'Unknown'],
              ['Dimensions', current.meta.dims.join(' × ')],
              ['Voxel size', `${current.meta.spacing.map((s) => s.toFixed(2)).join(' × ')} mm`],
            ]}
          />
        ) : (
          <p className="text-body-sm text-muted">Nothing open yet.</p>
        )}
      </Section>
    </>
  );
}
