import { useState } from 'react';
import { FileImage } from 'lucide-react';
import { Button } from '../ui/Button';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import { resolveLabelColors } from '../../lib/pathology/overlay';
import { useFigureShelf, viewUmPerPx, MAX_FIGURES } from '../../lib/report/figure-shelf';
import { jpegSize } from '../../lib/report/pdf';
import type { ModelResult } from './PathologyShell';

/** The overlay's key: each label colour and its name; for a heatmap, its colour and label. */
function overlayKey(result: ModelResult | null): { color: string; label: string }[] {
  if (!result) return [];
  const out = result.model.manifest.output;
  const colors = resolveLabelColors(out);
  if (out.type === 'heatmap') return colors[1] ? [{ color: colors[1], label: `${out.label} (higher score, stronger colour)` }] : [];
  return Object.entries(out.labels)
    .filter(([k]) => colors[Number(k)])
    .map(([k, name]) => ({ color: colors[Number(k)]!, label: String(name) }));
}

/**
 * Add the current view to the next PDF evaluation report (#379): the view as
 * shown, as a JPEG, with its µm per pixel for the scale bar and the overlay's
 * key. Kept in memory for this session; Evaluate's results page writes the PDF.
 */
export function PathologyReportFigure({
  viewer,
  mppX,
  result,
  caption,
  disabled,
}: {
  viewer(): OsdViewer | null;
  mppX: number | null;
  result: ModelResult | null;
  caption: string;
  disabled: boolean;
}) {
  const add = useFigureShelf((s) => s.add);
  const count = useFigureShelf((s) => s.figures.length);
  const [note, setNote] = useState<string | null>(null);

  async function addView() {
    const v = viewer();
    if (!v) return;
    const png = await v.screenshot();
    if (!png) return;
    const bitmap = await createImageBitmap(png);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // JPEG has no transparency: what the view leaves transparent is white, as on paper.
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    const jpegBlob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
    if (!jpegBlob) return;
    const jpeg = new Uint8Array(await jpegBlob.arrayBuffer());
    const size = jpegSize(jpeg) ?? { width: canvas.width, height: canvas.height };
    const cssWidth = document.querySelector<HTMLElement>('[data-testid="pathology-viewer"]')?.clientWidth ?? 0;
    const umPerPx = viewUmPerPx(mppX, v.viewTransform(), cssWidth, size.width);
    const model = result ? `${result.model.manifest.name} ${result.model.manifest.version}. ` : '';
    add({ jpeg, ...size, umPerPx, caption: `${model}${caption}`.trim(), key: overlayKey(result) });
    setNote(`Added. ${count + 1 >= MAX_FIGURES ? `The report keeps the last ${MAX_FIGURES} views.` : 'Write the report from the results page in Evaluate.'}`);
  }

  return (
    <div className="space-y-1">
      <Button
        variant="outline"
        size="sm"
        className="h-auto min-h-7 w-full justify-start gap-2 whitespace-normal py-1 text-left [&>svg]:h-3.5 [&>svg]:w-3.5"
        disabled={disabled}
        onClick={() => void addView()}
      >
        <FileImage />
        <span className="min-w-0">Add view to PDF report{count ? ` (${count} added)` : ''}</span>
      </Button>
      {note ? (
        <p role="status" className="text-caption text-muted" data-testid="report-figure-note">
          {note}
        </p>
      ) : null}
    </div>
  );
}
