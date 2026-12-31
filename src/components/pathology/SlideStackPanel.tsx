import { useEffect, useState } from 'react';
import { Layers, RotateCcw } from 'lucide-react';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Input';
import { stackLegend, withChannelVisible } from '../../lib/pathology/stack-view';
import type { ChannelView, DisplayRange, SlideMetadata, SlideStackControl, StackView } from '../../types';

interface Props {
  stack: SlideStackControl;
  meta: SlideMetadata;
  /** Shows the view; rejects when a channel or plane cannot be read. */
  onApply(view: StackView): Promise<void>;
}

const hex = (c: readonly number[]) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const fromHex = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];

const field =
  'w-20 rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-caption tabular-nums focus:border-line-strong';

/** Channels and focal planes of a slide that holds several (A1): which
 *  channels are on, each one's colour, window and name, and the focal plane
 *  or the extended focus of every plane. */
export function SlideStackPanel({ stack, meta, onApply }: Props) {
  const [view, setView] = useState<StackView>(() => stack.current());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setView(stack.current());
    setProblem(null);
  }, [stack]);

  const apply = async (next: StackView) => {
    setBusy(true);
    setProblem(null);
    try {
      await onApply(next);
      setView(stack.current());
    } catch (e) {
      setProblem((e as Error).message);
      setView(stack.current());
    } finally {
      setBusy(false);
    }
  };
  const channel = (i: number, change: Partial<ChannelView>) =>
    apply({ ...view, channels: view.channels.map((c, k) => (k === i ? { ...c, ...change } : c)) });
  const plane = view.plane === 'extended-focus' ? -1 : view.plane;
  const planeCount = meta.focalPlanes?.count ?? 1;
  const onCount = view.channels.filter((c) => c.visible).length;

  return (
    <fieldset className="mt-2 space-y-2 rounded-sm border border-line p-2 text-body-sm" aria-label="Channels and focal planes" aria-busy={busy}>
      <legend className="flex items-center gap-1 px-1 text-caption font-medium text-muted">
        <Layers className="h-3 w-3" />
        Channels and focal planes
      </legend>
      {view.channels.length > 0 ? (
        <ul className="space-y-2" aria-label="Channels">
          {view.channels.map((c, i) => (
            <ChannelRow
              key={i}
              index={i}
              view={c}
              fileName={meta.channels!.names[i]!}
              readable={stack.readable(i, Math.max(0, plane))}
              lastOn={c.visible && onCount === 1}
              busy={busy}
              stack={stack}
              onVisible={(on) => apply(withChannelVisible(view, meta, i, on))}
              onChange={(change) => channel(i, change)}
              onRename={(name) => setView((v) => ({ ...v, channels: v.channels.map((ch, k) => (k === i ? { ...ch, name } : ch)) }))}
            />
          ))}
        </ul>
      ) : null}
      {meta.focalPlanes ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <label htmlFor="pathology-focal-plane" className="text-caption">
            Focal plane
          </label>
          <select
            id="pathology-focal-plane"
            className="rounded border border-line bg-raised px-1.5 py-0.5 text-caption"
            value={plane < 0 ? 'extended-focus' : String(plane)}
            disabled={busy}
            onChange={(e) => apply({ ...view, plane: e.target.value === 'extended-focus' ? 'extended-focus' : Number(e.target.value) })}
          >
            {Array.from({ length: planeCount }, (_, z) => (
              <option key={z} value={z} disabled={!stack.readable(0, z) && view.channels.length === 0}>
                Plane {z + 1} of {planeCount}
              </option>
            ))}
            <option value="extended-focus">Extended focus (sharpest plane at each point)</option>
          </select>
        </div>
      ) : null}
      <p className="text-caption text-muted" data-testid="stack-legend">
        {stackLegend(view, meta)}
      </p>
      <p className="text-caption text-muted">
        Inference, SAM and exports read the channels and plane shown. A channel shown alone is given to a model as its
        intensities, in any colour.
      </p>
      {busy ? (
        <p role="status" className="text-caption text-muted">
          Reading the channels and planes…
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="text-caption text-danger">
          {problem}
        </p>
      ) : null}
    </fieldset>
  );
}

function ChannelRow(props: {
  index: number;
  view: ChannelView;
  fileName: string;
  readable: boolean;
  lastOn: boolean;
  busy: boolean;
  stack: SlideStackControl;
  onVisible(on: boolean): void;
  onChange(change: Partial<ChannelView>): void;
  onRename(name: string): void;
}) {
  const { index, view, fileName, readable, lastOn, busy, stack } = props;
  const [range, setRange] = useState<{ auto: DisplayRange; max: number } | null>(null);
  const [low, setLow] = useState('');
  const [high, setHigh] = useState('');
  useEffect(() => {
    let live = true;
    if (readable) void stack.channelRange(index).then((r) => live && setRange(r), () => undefined);
    return () => {
      live = false;
    };
  }, [stack, index, readable]);
  const shown = view.range ?? range?.auto ?? null;
  useEffect(() => {
    setLow(shown ? String(shown.low) : '');
    setHigh(shown ? String(shown.high) : '');
  }, [shown?.low, shown?.high]); // eslint-disable-line react-hooks/exhaustive-deps
  const lo = Number(low);
  const hi = Number(high);
  const valid = low !== '' && high !== '' && Number.isFinite(lo) && Number.isFinite(hi) && hi > lo;
  const id = `pathology-channel-${index}`;
  return (
    <li className="space-y-1 rounded-sm border border-line p-1.5" data-testid={`channel-${index}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Checkbox
          className="min-h-6 text-body-sm"
          label={view.name}
          checked={view.visible}
          disabled={busy || !readable || lastOn}
          title={lastOn ? 'At least one channel stays on.' : undefined}
          onChange={(e) => props.onVisible(e.target.checked)}
        />
        <input
          type="color"
          aria-label={`Colour of ${view.name}`}
          value={hex(view.colour)}
          disabled={busy || !readable}
          onChange={(e) => props.onChange({ colour: fromHex(e.target.value) })}
          className="h-5 w-7 cursor-pointer rounded border border-line bg-raised"
        />
      </div>
      {!readable ? <p className="text-caption text-muted">This channel is stored in a part of the file TAMIAS does not read yet.</p> : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <label htmlFor={`${id}-name`} className="text-caption">
          Name
        </label>
        <input
          id={`${id}-name`}
          value={view.name}
          maxLength={60}
          onChange={(e) => props.onRename(e.target.value)}
          onBlur={() => props.onChange({ name: view.name.trim() || fileName })}
          className="w-32 rounded border border-line bg-raised px-1.5 py-0.5 text-caption focus:border-line-strong"
        />
        {view.name !== fileName ? <span className="text-caption text-subtle">In the file: {fileName}</span> : null}
      </div>
      {readable ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <label htmlFor={`${id}-low`} className="text-caption">
            Minimum
          </label>
          <input id={`${id}-low`} type="number" value={low} onChange={(e) => setLow(e.target.value)} className={field} />
          <label htmlFor={`${id}-high`} className="text-caption">
            Maximum
          </label>
          <input id={`${id}-high`} type="number" value={high} onChange={(e) => setHigh(e.target.value)} className={field} />
          <Button size="sm" variant="outline" disabled={!valid || busy} onClick={() => props.onChange({ range: { low: lo, high: hi } })}>
            Apply
          </Button>
          <Button size="sm" variant="ghost" disabled={busy || view.range === null} onClick={() => props.onChange({ range: null })} title="Window from the channel's own values">
            <RotateCcw className="mr-1 h-3 w-3" />
            Automatic
          </Button>
        </div>
      ) : null}
      {readable && !valid ? <p className="text-caption text-danger">Enter numbers with the minimum below the maximum.</p> : null}
    </li>
  );
}
