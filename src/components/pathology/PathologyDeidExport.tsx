import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Button } from '../ui/Button';
import { saveBytes } from '../../lib/fs/filesystem';
import { asBytes, type PickedSlide } from '../../types';
import { canDeidentify, deidentifySlide, deidSummary } from '../../lib/pathology/deid/slide';
import { slideExportName } from '../../lib/pathology/neutral-name';
import { isBundledSlide } from '../../lib/fs/bundled-examples';

/**
 * Export a de-identified copy of the open slide (#378): the label, macro and
 * overview images and identifying metadata are taken out; the pyramid's tiles
 * are copied as they are. Named by the slide's neutral name.
 */
export function PathologyDeidExport({ slide, slideHash }: { slide: PickedSlide | null; slideHash: Promise<string> | null }) {
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const can = !!slide && canDeidentify(slide);

  async function save() {
    if (!slide) return;
    setBusy(true);
    setNote(null);
    try {
      const sha256 = slideHash ? await slideHash.catch(() => null) : null;
      const name = slideExportName(slide, sha256, { example: isBundledSlide(slide) });
      const { file, report } = deidentifySlide(slide, name.replace(/(\.ome)?\.[a-z0-9]+$/i, ''));
      const ext = file.name.slice(file.name.indexOf('.'));
      const saved = await saveBytes(asBytes(file.bytes), file.name, 'De-identified slide', ext);
      if (saved) setNote(deidSummary(report));
    } catch (e) {
      // Our own messages only: nothing from the file is in them.
      setNote(e instanceof Error && /^(A de-identified|The slide has no image|This transfer syntax|The file|This is not|Series too large)/.test(e.message) ? e.message : 'The copy could not be made.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1.5" data-testid="pathology-deid-export">
      <Button
        variant="outline"
        size="sm"
        className="h-auto min-h-7 w-full justify-start gap-2 whitespace-normal py-1 text-left [&>svg]:h-3.5 [&>svg]:w-3.5"
        disabled={!can || busy}
        onClick={() => void save()}
      >
        <ShieldCheck />
        <span className="min-w-0">{busy ? 'Making the copy…' : 'De-identified slide copy'}</span>
      </Button>
      <p className="text-caption text-muted">
        {slide && !can
          ? 'A de-identified copy can be made of TIFF-based, DICOM, PNG and JPEG slides.'
          : 'Without the label, macro and overview images, names, dates, identifiers and file names. The image tiles are kept as they are.'}
      </p>
      {note ? (
        <p role="status" className="text-caption text-muted" data-testid="pathology-deid-note">
          {note}
        </p>
      ) : null}
    </div>
  );
}
