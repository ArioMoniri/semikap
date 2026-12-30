import { markWorkSaved } from '../../lib/state/unsaved-work';
import { useEffect, useId, useState } from 'react';
import { Copy, Download } from 'lucide-react';
import { ohifBridge } from '../../lib/ohif/instance';
import { useAppStore } from '../../lib/state/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import {
  measurementPlace,
  missingValue,
  measurementsTitle,
  measurementsTsv,
  saveMeasurementsCsv,
  saveMeasurementsJson,
  toEntries,
  toolName,
  type MeasurementEntry,
} from '../../lib/review/measurements';
import { Button } from '../ui/Button';
import { CollapsibleSection } from '../ui/Collapsible';
import { EmptyState } from '../ui/EmptyState';
import { OverflowMenu } from '../ui/Menu';
import { InlineMessage } from '../ui/Panel';
import { THead, Td, Th, Tr } from '../ui/Table';
import { useRememberedOpen } from '../ui/useRememberedOpen';

function same(a: readonly MeasurementEntry[], b: readonly MeasurementEntry[]): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i]!;
      return (
        x.key === y.key &&
        x.tool === y.tool &&
        x.label === y.label &&
        x.value === y.value &&
        x.plane === y.plane &&
        x.slice === y.slice &&
        x.sliceCount === y.sliceCount &&
        JSON.stringify(x.values) === JSON.stringify(y.values)
      );
    })
  );
}

/** The viewer's measurements, re-read whenever the viewer says they changed. */
function useMeasurements(): MeasurementEntry[] {
  const viewerReady = useAppStore((s) => s.viewerReady);
  const [entries, setEntries] = useState<MeasurementEntry[]>([]);
  useEffect(() => {
    if (!viewerReady) return;
    const read = () => {
      const next = toEntries(ohifBridge.listMeasurements());
      setEntries((prev) => (same(prev, next) ? prev : next));
    };
    read();
    // Any viewer event: a new study or a reloaded viewer also changes the list.
    return ohifBridge.subscribe(read);
  }, [viewerReady]);
  // A viewer that is reloading has no measurements.
  return viewerReady ? entries : NONE;
}
const NONE: MeasurementEntry[] = [];

/**
 * Review › Radiology › Details: "Measurements: 4", closed until opened
 * (remembered per profile) and always closed again when there are none.
 * Open, it lists tool, label, slice and value, with Download (JSON), Copy and,
 * under More, a spreadsheet file. Nothing here leaves the device.
 */
export function MeasurementsList() {
  const entries = useMeasurements();
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const remembered = useRememberedOpen('review-measurements', profileId);
  // With no measurements the row starts closed, whatever was remembered.
  const [emptyOpen, setEmptyOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const count = entries.length;
  const open = count > 0 ? remembered.value : emptyOpen;

  const [seenCount, setSeenCount] = useState(count);
  if (seenCount !== count) {
    setSeenCount(count);
    setCopied(false);
    if (count === 0) setEmptyOpen(false);
  }

  // "Not read" rows (a value the viewer has yet to work out) point at the note that explains them.
  const unread = entries.some((e) => e.value === null && missingValue(e.tool) === 'Not read');
  const noteId = useId();

  function copy() {
    void navigator.clipboard
      ?.writeText(measurementsTsv(entries))
      .then(() => setCopied(true))
      .catch(() => undefined);
  }

  return (
    <CollapsibleSection
      title={measurementsTitle(count)}
      open={open}
      onOpenChange={(o) => {
        remembered.set(o);
        if (count === 0) setEmptyOpen(o);
      }}
      data-testid="measurements"
    >
      {count === 0 ? (
        <EmptyState compact title="No measurements yet">
          Use the length, ellipse or rectangle tools in the viewer.
        </EmptyState>
      ) : (
        <div className="space-y-2">
          <div className="max-h-72 overflow-auto rounded-sm border border-line">
            <table className="w-full border-collapse text-left text-body-sm tabular-nums" aria-label="Measurements">
              <THead>
                <tr>
                  <Th className="w-8" numeric>
                    #
                  </Th>
                  <Th>Tool</Th>
                  <Th>Label</Th>
                  <Th>Slice</Th>
                  <Th numeric>Value</Th>
                </tr>
              </THead>
              <tbody>
                {entries.map((e, i) => (
                  <Tr key={e.key}>
                    <Td numeric className="text-muted">
                      {i + 1}
                    </Td>
                    <Td className="whitespace-nowrap">{toolName(e.tool)}</Td>
                    <Td className="max-w-24 truncate" title={e.label || undefined}>
                      {e.label || <span className="text-subtle">None</span>}
                    </Td>
                    <Td
                      className="whitespace-nowrap"
                      title={e.slice !== null && e.sliceCount !== null ? `${measurementPlace(e)} of ${e.sliceCount}` : undefined}
                    >
                      {measurementPlace(e)}
                    </Td>
                    <Td
                      numeric
                      className="whitespace-normal"
                      title={e.value ?? undefined}
                      aria-describedby={e.value === null && missingValue(e.tool) === 'Not read' ? noteId : undefined}
                    >
                      {e.value ?? <span className="text-subtle">{missingValue(e.tool)}</span>}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </table>
          </div>
          {unread && (
            <div id={noteId}>
              <InlineMessage role="note">“Not read”: the viewer has not worked out the value of that mark yet.</InlineMessage>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Button onClick={() => {
                saveMeasurementsJson(entries, __APP_VERSION__);
                markWorkSaved('measurements');
              }}>
              <Download aria-hidden /> Download (JSON)
            </Button>
            <Button onClick={copy}>
              <Copy aria-hidden /> {copied ? 'Copied' : 'Copy'}
            </Button>
            <OverflowMenu
              label="More measurement actions"
              items={[
                {
                  label: 'Download for spreadsheets (CSV)',
                  onSelect: () => {
                    saveMeasurementsCsv(entries, __APP_VERSION__);
                    markWorkSaved('measurements');
                  },
                },
              ]}
            />
          </div>
        </div>
      )}
    </CollapsibleSection>
  );
}
