import {
  Hand,
  Ruler,
  Maximize2,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Scan,
  Brush,
  Eraser,
  Undo2,
  Trash2,
} from 'lucide-react';
import { Button } from '../ui/Button';
import { BRUSH_PALETTE, type DragMode, type OsdViewer } from '../../lib/pathology/osd-viewer';

interface Props {
  viewer(): OsdViewer | null;
  enabled: boolean;
  dragMode: DragMode;
  onDragMode(mode: DragMode): void;
  brushLabel: number;
  onBrushLabel(label: number): void;
  brushRadius: number;
  onBrushRadius(r: number): void;
}

/** Navigation, ruler and annotation brush. RGB slides have no
 *  window/level; slides with more than 8 bits per sample get a display
 *  window in the Slide section. */
export function PathologyTools({
  viewer,
  enabled,
  dragMode,
  onDragMode,
  brushLabel,
  onBrushLabel,
  brushRadius,
  onBrushRadius,
}: Props) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-1.5">
        <ToolButton
          icon={<Hand className="h-3.5 w-3.5" />}
          label="Pan"
          active={dragMode === 'pan'}
          disabled={!enabled}
          onClick={() => onDragMode('pan')}
        />
        <ToolButton
          icon={<Ruler className="h-3.5 w-3.5" />}
          label="Measure"
          active={dragMode === 'distance'}
          disabled={!enabled}
          onClick={() => onDragMode('distance')}
        />
        <ToolButton
          icon={<Brush className="h-3.5 w-3.5" />}
          label="Brush"
          active={dragMode === 'brush'}
          disabled={!enabled}
          onClick={() => onDragMode('brush')}
        />
        <ToolButton
          icon={<Eraser className="h-3.5 w-3.5" />}
          label="Eraser"
          active={dragMode === 'eraser'}
          disabled={!enabled}
          onClick={() => onDragMode('eraser')}
        />
      </div>
      {dragMode === 'distance' ? (
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Drag across the slide to measure. The line stays until the next measurement or Reset.
        </p>
      ) : null}
      {dragMode === 'brush' || dragMode === 'eraser' ? (
        <div className="space-y-2 rounded-md border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-slate-900">
          <div>
            <div className="mb-1 text-[10px] uppercase tracking-wide text-slate-500">Label</div>
            <div className="flex flex-wrap gap-1.5">
              {BRUSH_PALETTE.map((c) => (
                <button
                  key={c.label}
                  type="button"
                  onClick={() => onBrushLabel(c.label)}
                  aria-label={`Brush label ${c.label} (${c.name})`}
                  aria-pressed={brushLabel === c.label}
                  title={`Label ${c.label} (${c.name})`}
                  className={`h-6 w-6 rounded-md border-2 transition ${
                    brushLabel === c.label
                      ? 'border-slate-900 ring-2 ring-tamias-accent dark:border-white'
                      : 'border-transparent hover:border-slate-300'
                  }`}
                  style={{ backgroundColor: c.hex }}
                />
              ))}
            </div>
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-wide text-slate-500">
              <span>Radius</span>
              <span className="tabular-nums text-slate-700 dark:text-slate-300">
                {brushRadius} px
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={256}
              value={brushRadius}
              onChange={(e) => onBrushRadius(Number(e.target.value))}
              className="w-full"
              aria-label="Brush radius"
            />
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <ToolButton
              icon={<Undo2 className="h-3.5 w-3.5" />}
              label="Undo stroke"
              onClick={() => viewer()?.undoBrush()}
            />
            <ToolButton
              icon={<Trash2 className="h-3.5 w-3.5" />}
              label="Clear all"
              onClick={() => viewer()?.clearBrush()}
            />
          </div>
        </div>
      ) : null}
      <div className="grid grid-cols-3 gap-1.5">
        <ToolButton
          icon={<ZoomIn className="h-3.5 w-3.5" />}
          label="Zoom in"
          disabled={!enabled}
          onClick={() => viewer()?.zoomBy(1.25)}
        />
        <ToolButton
          icon={<ZoomOut className="h-3.5 w-3.5" />}
          label="Zoom out"
          disabled={!enabled}
          onClick={() => viewer()?.zoomBy(0.8)}
        />
        <ToolButton
          icon={<Maximize2 className="h-3.5 w-3.5" />}
          label="Fit"
          disabled={!enabled}
          onClick={() => viewer()?.fit()}
        />
        <ToolButton
          icon={<Scan className="h-3.5 w-3.5" />}
          label="1:1"
          title="One slide pixel per screen pixel"
          disabled={!enabled}
          onClick={() => viewer()?.oneToOne()}
        />
        <ToolButton
          icon={<RotateCcw className="h-3.5 w-3.5" />}
          label="Reset"
          title="Fit the slide and clear the measurement. Overlays stay."
          disabled={!enabled}
          onClick={() => viewer()?.reset()}
        />
      </div>
    </div>
  );
}

function ToolButton({
  icon,
  label,
  title,
  active,
  disabled,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  title?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      variant={active ? 'ink' : 'outline'}
      size="sm"
      className="h-8 justify-start gap-1.5 px-2 text-[11px]"
      onClick={onClick}
      disabled={disabled}
      title={title}
      {...(active !== undefined ? { 'aria-pressed': active } : {})}
    >
      {icon}
      {label}
    </Button>
  );
}
