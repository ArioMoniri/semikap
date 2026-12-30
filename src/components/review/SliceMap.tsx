import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ohifBridge } from '../../lib/ohif/instance';
import type { VoxelAxis } from '../../lib/ohif/planes';
import type { SegmentationSummary } from '../../lib/ohif/bridge';
import { useAppStore } from '../../lib/state/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { originWord, type OriginWord } from '../../lib/export/stats';
import type { SegmentOrigin } from '../../lib/ohif/seg-provenance';
import { SliceProfileSweep } from '../../lib/review/slice-profile';
import { sliceMapRows, sliceMapSummary, sliceMapTable, sliceMapTrailing, type SliceMapLabel } from '../../lib/review/slice-map';
import { sliceMarksVersion, subscribeSliceMarks } from '../../lib/review/slice-marks';
import { sliceNumber } from '../../lib/plots/kit';
import { ChartFrame } from '../plots/ChartFrame';
import { SliceStrip } from '../plots/SliceStrip';
import { CollapsibleSection } from '../ui/Collapsible';
import { InlineMessage } from '../ui/Panel';
import { useRememberedOpen } from '../ui/useRememberedOpen';

/** Quiet time after the last change before the map is worked out again. */
const DEBOUNCE_MS = 250;
/** The longest the map works before it hands control back to the page. */
const STEP_MS = 12;
const PLANE_NAME = ['sagittal', 'coronal', 'axial'] as const;
const EMPTY_SENTENCE = 'Draw a label to see on which slices it is.';

interface SegmentationSweep {
  seg: SegmentationSummary;
  sweep: SliceProfileSweep;
}

interface MapData {
  dims: readonly [number, number, number];
  sweeps: SegmentationSweep[];
}

const nextTask = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Follow every label of a segmentation along all three axes, a slice of the
 * series at a time. Each slice is read on its own (`readSegmentationPlane`),
 * so the whole label volume is never copied in one go, and the work stops
 * every {@link STEP_MS} for the page. `steps` gets the length of each step.
 */
async function sweepOf(seg: SegmentationSummary, dims: readonly [number, number, number], live: () => boolean, steps: (ms: number) => void): Promise<SliceProfileSweep | null> {
  const sweep = new SliceProfileSweep(dims);
  let t = performance.now();
  const pause = async () => {
    const now = performance.now();
    if (now - t < STEP_MS) return;
    steps(now - t);
    await nextTask();
    t = performance.now();
  };
  try {
    for (let z = 0; z < dims[2]; z++) {
      if (!live()) return null;
      sweep.addSlice(z, ohifBridge.readSegmentationPlane({ segmentationId: seg.segmentationId, plane: { axis: 2, index: z } }));
      await pause();
    }
  } catch (e) {
    // A segmentation kept as one volume (not slice images) cannot be read by plane: read it whole once.
    if (!live()) return null;
    if (!(e instanceof Error && /read by plane/.test(e.message))) throw e;
    const read = await ohifBridge.readSegmentation(seg.segmentationId);
    steps(performance.now() - t);
    const per = dims[0] * dims[1];
    const fresh = new SliceProfileSweep(dims);
    t = performance.now();
    for (let z = 0; z < dims[2]; z++) {
      if (!live()) return null;
      fresh.addSlice(z, read.labels.subarray(z * per, (z + 1) * per));
      await pause();
    }
    steps(performance.now() - t);
    return fresh;
  }
  steps(performance.now() - t);
  return sweep;
}

/** The active viewport's slice and axis, kept up to date from `slice-changed`. */
function useViewSlice(enabled: boolean): { axis: VoxelAxis; index: number } | null {
  const [view, setView] = useState<{ axis: VoxelAxis; index: number } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let gone = false;
    const ask = () =>
      void ohifBridge
        .getSliceInfo()
        .then((s) => !gone && setView({ axis: s.axis, index: s.index }))
        .catch(() => undefined);
    ask();
    const off = ohifBridge.subscribe((e) => {
      if (e.type === 'slice-changed') setView({ axis: e.axis, index: e.index });
      else if (e.type === 'active-display-set-changed' || e.type === 'display-sets-added') ask();
    });
    return () => {
      gone = true;
      off();
    };
  }, [enabled]);
  return enabled ? view : null;
}

/**
 * Under the viewer (#129): on which slices each label of the open series is
 * drawn, where its gaps are and where the viewer is. Closed to one row until
 * opened (remembered per profile); open, a click on a cell or Enter on it
 * goes to that slice. Worked out only while open, a quiet moment after the
 * last change, a slice at a time.
 */
export function SliceMap() {
  const volume = useAppStore((s) => s.volume);
  const viewerReady = useAppStore((s) => s.viewerReady);
  const all = useAppStore((s) => s.segmentations);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const remembered = useRememberedOpen('viewer-slice-map', profileId);
  const marksVersion = useSyncExternalStore(subscribeSliceMarks, sliceMarksVersion, sliceMarksVersion);

  // The segmentations of the series on screen. A preview (scratch) is never in this list.
  const seriesUID = volume?.seriesInstanceUID ?? null;
  const segmentations = useMemo(() => {
    if (!seriesUID || !viewerReady) return [];
    const ds = ohifBridge.findDisplaySetForSeries(seriesUID)?.displaySetInstanceUID ?? null;
    return all.filter((s) => !s.scratch && (!ds || !s.displaySetInstanceUID || s.displaySetInstanceUID === ds));
  }, [all, seriesUID, viewerReady]);
  const has = segmentations.length > 0;
  const open = has && remembered.value;
  const view = useViewSlice(open);

  // Changes to the labels' voxels: a brush stroke, a bridge write, undo.
  const [edits, setEdits] = useState(0);
  useEffect(() => {
    if (!open) return;
    return ohifBridge.subscribe((e) => {
      if (e.type === 'segmentations-changed') setEdits((n) => n + 1);
    });
  }, [open]);

  const [data, setData] = useState<MapData | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [longestStep, setLongestStep] = useState(0);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const live = () => !cancelled;
    const timer = setTimeout(() => {
      void (async () => {
        let longest = 0;
        const steps = (ms: number) => (longest = Math.max(longest, ms));
        try {
          const first = segmentations[0]!;
          const g = await ohifBridge.displaySetGeometry(first.displaySetInstanceUID ?? undefined);
          const dims = [g.dims[0], g.dims[1], g.dims[2]] as const;
          const sweeps: SegmentationSweep[] = [];
          for (const seg of segmentations) {
            const sweep = await sweepOf(seg, dims, live, steps);
            if (!sweep) return;
            sweeps.push({ seg, sweep });
          }
          if (!live()) return;
          setFailed(null);
          setData({ dims, sweeps });
          setLongestStep(longest);
        } catch (e) {
          if (live()) setFailed(e instanceof Error ? e.message : String(e));
        }
      })();
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      cancelled = true;
    };
  }, [open, segmentations, edits]);

  // Who made each label, read only while the table that shows it is on screen: after a tool's write the
  // viewer bridge reads the whole label volume again to tell, in one go.
  const [tableShown, setTableShown] = useState(false);
  const [origins, setOrigins] = useState<Map<string, OriginWord>>(new Map());
  useEffect(() => {
    if (!open || !tableShown || !data) return;
    let gone = false;
    void (async () => {
      const next = new Map<string, OriginWord>();
      for (const { seg } of data.sweeps) {
        const raw = await ohifBridge.segmentOrigins(seg.segmentationId).catch(() => new Map<number, SegmentOrigin>());
        for (const s of seg.segments) next.set(`${seg.segmentationId}:${s.index}`, originWord(raw.get(s.index)));
      }
      if (!gone) setOrigins(next);
    })();
    return () => {
      gone = true;
    };
  }, [open, tableShown, data]);

  const axis: VoxelAxis = view?.axis ?? 2;
  const labels = useMemo<SliceMapLabel[]>(() => {
    if (!data) return [];
    return data.sweeps.flatMap(({ seg, sweep }) => {
      const byLabel = new Map(sweep.profile(axis).map((p) => [p.label, p]));
      return seg.segments.map((s) => ({
        segmentationId: seg.segmentationId,
        segmentationName: seg.label,
        segmentIndex: s.index,
        name: s.label,
        profile: byLabel.get(s.index) ?? null,
        origin: origins.get(`${seg.segmentationId}:${s.index}`) ?? null,
      }));
    });
  }, [data, axis, origins]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- marksVersion: the rows read the marks
  const rows = useMemo(() => sliceMapRows(labels, axis), [labels, axis, marksVersion]);

  const count = data ? data.dims[axis] : 0;
  const range = useMemo<[number, number]>(() => [0, Math.max(0, count - 1)], [count]);
  const readerNumber = useCallback(
    (index: number) => ohifBridge.readerSliceNumber({ axis, index })?.position ?? sliceNumber(index),
    [axis]
  );
  const indexLabel = useCallback((index: number) => String(readerNumber(index)), [readerNumber]);
  const table = useMemo(() => sliceMapTable(labels, readerNumber), [labels, readerNumber]);

  const [jumpError, setJumpError] = useState<string | null>(null);
  const goTo = useCallback((index: number) => {
    setJumpError(null);
    ohifBridge.goToSlice(index).catch((e: unknown) => setJumpError(e instanceof Error ? e.message : String(e)));
  }, []);

  if (!volume) return null;

  if (!has) {
    // Nothing to open: one line of text, not a control.
    return (
      <p className="dark flex h-8 shrink-0 items-center gap-1.5 border-t border-line bg-panel px-3 text-body-sm" data-testid="slice-map-empty">
        <span className="font-medium text-fg">Slice map:</span>{' '}
        <span className="truncate text-muted">{EMPTY_SENTENCE}</span>
      </p>
    );
  }

  const trailing = data ? sliceMapTrailing(labels) : `${segmentations.length} ${segmentations.length === 1 ? 'segmentation' : 'segmentations'}`;
  const hidden = labels.length - rows.length;

  return (
    <CollapsibleSection
      open={open}
      onOpenChange={remembered.set}
      title="Slice map"
      trailing={trailing}
      className="dark shrink-0 border-b-0 border-t bg-panel"
      contentClassName="max-h-[40vh] overflow-y-auto [@media(max-height:640px)]:max-h-[30vh]"
      data-testid="slice-map"
      data-longest-step-ms={open && data ? longestStep.toFixed(1) : undefined}
    >
      {failed ? (
        <InlineMessage tone="danger">The slice map could not be worked out: {failed}</InlineMessage>
      ) : !data ? (
        <p className="text-body-sm text-muted">Reading the labels…</p>
      ) : (
        <ChartFrame
          title="Where each label is drawn"
          level={4}
          caption={`${PLANE_NAME[axis][0]!.toUpperCase()}${PLANE_NAME[axis].slice(1)} slices, numbered as the viewer shows them. Click a cell, or press Enter on it, to go to that slice.`}
          table={table}
          fileName="slice-map"
          onViewChange={(v) => setTableShown(v === 'table')}
        >
          <SliceStrip
            rows={rows}
            range={range}
            current={view && view.axis === axis ? view.index : undefined}
            onSelect={goTo}
            summary={sliceMapSummary(labels, count)}
            rowTitle="Label"
            indexLabel={indexLabel}
            markTitles={{ solid: 'Drawn', outline: 'Gap', hatch: 'To check' }}
            width={1600}
            empty={EMPTY_SENTENCE}
          />
          {hidden > 0 && (
            <p className="mt-1 text-body-sm text-muted">
              Showing {rows.length} of {labels.length} labels. Show as table lists all of them.
            </p>
          )}
        </ChartFrame>
      )}
      {jumpError && <InlineMessage tone="danger">{jumpError}</InlineMessage>}
    </CollapsibleSection>
  );
}
