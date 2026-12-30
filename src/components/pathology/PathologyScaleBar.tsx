import { useEffect, useState } from 'react';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import { chooseScaleBar, presetAt, zoomPresets, zoomText } from '../../lib/pathology/scale-bar';

interface Props {
  viewer(): OsdViewer | null;
  /** The slide's µm per pixel, the smaller of x and y; null when not known. */
  slideUm: number | null;
  /** Changes when another slide opens, so the bar is read from its viewer. */
  slideToken: unknown;
}

/** Longest scale bar on screen, CSS px. */
const BAR_MAX = 120;

/**
 * The scale bar on the slide and the zoom in µm per screen pixel (#287,
 * PV4), with presets. Read off the view transform after each frame drawn,
 * so it is right while turned, mirrored, and for pixels that are not square.
 * Without a resolution it says so, and there are no presets.
 */
export function PathologyScaleBar({ viewer, slideUm, slideToken }: Props) {
  const [um, setUm] = useState<number | null>(null);
  useEffect(() => {
    const v = viewer();
    if (!v) return;
    const read = () => {
      const now = v.screenUmPerPx();
      // A new value only when it moved by more than 0.1 %: a pan draws frames too.
      setUm((prev) => (now === null || prev === null || Math.abs(now - prev) / prev > 1e-3 ? now : prev));
    };
    read();
    return v.onViewChange(read);
  }, [viewer, slideToken, slideUm]);

  if (!slideUm || um === null) {
    return (
      <div className="rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-muted" data-testid="scale-bar">
        No scale: the slide’s µm per pixel is not known.
      </div>
    );
  }
  const bar = chooseScaleBar(um, BAR_MAX)!;
  // The coarsest preset: the whole slide at about half the view.
  const presets = zoomPresets(slideUm, 16);
  const on = presetAt(um, presets);
  return (
    <div
      className="pointer-events-auto flex items-center gap-3 rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-fg"
      data-testid="scale-bar"
      data-um={bar.um}
      data-px={bar.px}
      data-um-per-px={um}
    >
      <div className="flex items-center gap-2" role="img" aria-label={`Scale bar, ${bar.label}`}>
        <span
          aria-hidden="true"
          className="block h-1 bg-fg forced-colors:bg-[CanvasText]"
          style={{ width: `${bar.px}px` }}
        />
        <span className="tabular-nums">{bar.label}</span>
      </div>
      <div className="flex items-center gap-1.5 text-muted">
        <span aria-hidden="true">Zoom</span>
        <select
          className="h-6 rounded-sm border border-line-control bg-raised px-1 text-caption text-fg"
          value={on === null ? '' : String(on)}
          aria-label="Zoom, µm per screen pixel"
          onChange={(e) => {
            const v = Number(e.target.value);
            if (v > 0) viewer()?.zoomToUmPerPx(v);
          }}
        >
          {on === null ? <option value="">{zoomText(um)}</option> : null}
          {presets.map((p) => (
            <option key={p} value={String(p)}>
              {zoomText(p)}
            </option>
          ))}
        </select>
        <span aria-hidden="true">per screen pixel</span>
      </div>
    </div>
  );
}
