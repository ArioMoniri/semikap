/**
 * Runtime by model and environment (plan §5, platform performance): every model
 * run logged on this profile, grouped by browser, operating system, execution
 * provider and GPU adapter, with the failure rate and the median time of each
 * stage. Read from the local runtime log; nothing is sent anywhere.
 */

import { useEffect, useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import {
  clearRuntimeSamples,
  listRuntimeSamples,
  RUNTIME_LOG_EVENT,
  runtimeSamplesToCsv,
  summarizeRuntime,
  type RuntimeSample,
} from '../lib/benchmark/runtime-log';
import { downloadText } from '../lib/ui/download';
import { count } from '../lib/ui/format';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { Table, THead, Td, Th, Tr } from './ui/Table';

function ms(n: number): string {
  if (!Number.isFinite(n)) return 'n/a';
  return n >= 10_000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)}`;
}

export function BenchmarkRuntimePanel({ profileId }: { profileId: string | null }) {
  const [samples, setSamples] = useState<RuntimeSample[]>([]);

  useEffect(() => {
    let live = true;
    const refresh = () => {
      if (!profileId) return setSamples([]);
      void listRuntimeSamples(profileId).then((list) => {
        if (live) setSamples(list);
      });
    };
    refresh();
    globalThis.addEventListener(RUNTIME_LOG_EVENT, refresh);
    return () => {
      live = false;
      globalThis.removeEventListener(RUNTIME_LOG_EVENT, refresh);
    };
  }, [profileId]);

  if (!profileId) return null;
  if (samples.length === 0) {
    return (
      <EmptyState compact title="No runs logged yet">
        Run a model in Radiology, or a batch under Score cases. Each run&apos;s load, inference and render time, and
        any failure, is logged here on this device.
      </EmptyState>
    );
  }

  const rows = summarizeRuntime(samples);
  const failed = samples.filter((s) => !s.ok).length;
  return (
    <section className="space-y-2 text-body">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted">
          {count(samples.length, 'run')} logged, {failed === 0 ? 'none failed' : `${failed} failed`}. Times are medians
          over successful runs, in ms.
        </p>
        <div className="flex gap-1">
          <Button
            variant="ghost"
            size="xs"
            onClick={() => downloadText('tamias-runtime-log.csv', runtimeSamplesToCsv(samples), 'text/csv')}
          >
            <Download /> CSV
          </Button>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => void clearRuntimeSamples(profileId).then(() => setSamples([]))}
          >
            <Trash2 /> Clear log
          </Button>
        </div>
      </div>
      <Table aria-label="Runtime by model and environment">
        <THead>
          <tr>
            <Th>Model</Th>
            <Th>Environment</Th>
            <Th numeric>Runs</Th>
            <Th numeric>Failed</Th>
            <Th numeric>Load</Th>
            <Th numeric>Inference</Th>
            <Th numeric>Render</Th>
            <Th numeric>Total</Th>
            <Th numeric>Total, 95th pct</Th>
            <Th numeric>Peak heap (MB)</Th>
          </tr>
        </THead>
        <tbody>
          {rows.map((r) => (
            <Tr key={`${r.model}|${r.environment}`}>
              <Td>{r.model}</Td>
              <Td title={r.errors.length ? `Errors: ${r.errors.join('; ')}` : undefined}>{r.environment}</Td>
              <Td numeric>{r.runs}</Td>
              <Td numeric>{r.failures === 0 ? '0' : `${r.failures} (${Math.round(r.failureRate * 100)}%)`}</Td>
              <Td numeric>{ms(r.median.loadMs)}</Td>
              <Td numeric>{ms(r.median.inferMs)}</Td>
              <Td numeric>{ms(r.median.renderMs)}</Td>
              <Td numeric>{ms(r.median.totalMs)}</Td>
              <Td numeric>{ms(r.p95.totalMs)}</Td>
              <Td numeric>{Number.isFinite(r.peakHeapMb) ? r.peakHeapMb.toFixed(0) : 'n/a'}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </section>
  );
}
