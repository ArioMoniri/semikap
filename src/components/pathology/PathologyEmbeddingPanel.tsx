/**
 * Review › Pathology › Run › Similar regions and probe (issue #373).
 *
 *  1. Choose a patch encoder: a stored one from Library, or its manifest and
 *     ONNX file (scripts/export_pathology_onnx.py writes both).
 *  2. Embed the region on screen, or the whole slide: patches at the
 *     encoder's µm/px, in a worker (pathology-embed.worker.ts).
 *  3. Find regions like the one on screen: a similarity map and a jump list.
 *  4. Label regions on screen by class and train a linear probe: a patch
 *     classification of the embedded region.
 *
 * Results go to the viewer like any model's (overlay, legend, Export). The
 * encoder, the embeddings and the labels stay on this device.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Comlink from 'comlink';
import type { EmbedApi, EmbedProgress, EmbedSummary } from '../../workers/pathology-embed.worker';
import type { PathologyROI, PathologyRunOutput, PickedSlide, SlideMetadata } from '../../types';
import { asBytes } from '../../types';
import type { SlideCalibration } from './PathologyShell';
import type { PathologyModelRecord } from '../../lib/pathology/model-record';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import { parseFoundationManifest, type FoundationManifest, type OrtEmbeddingManifest } from '../../lib/foundation/manifest';
import { collectLocalFiles, loadFromCache } from '../../lib/foundation/runtime';
import { licenseAckLabel, licenseGate, listLicenseAcks, setLicenseAck } from '../../lib/foundation/license-ack';
import { storedFoundationModels } from '../../lib/foundation/profile-state';
import { cacheKey } from '../../lib/foundation/cache';
import { listFoundationRegistry } from '../../lib/registry/catalog';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { watchWorker } from '../../lib/diagnostics/crash-log';
import { sha256Hex } from '../../lib/fs/opfs';
import { probeBytes, probeManifest, probeOutput, similarityManifest, similarityOutput, type EncoderInfo } from '../../lib/pathology/embeddings/results';
import { Button } from '../ui/Button';
import { Checkbox, Field, Input, Select } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { Progress } from '../ui/Progress';

interface Props {
  slide: PickedSlide | null;
  meta: SlideMetadata | null;
  mpp: SlideCalibration | null;
  getViewer(): OsdViewer | null;
  /** Shown like a model's result; `stay` keeps the Run step open. */
  onResult(out: PathologyRunOutput, model: PathologyModelRecord, opts?: { stay?: boolean }): void;
}

type Encoder = { manifest: OrtEmbeddingManifest; files: Record<string, Blob> };

function isOrtEncoder(m: FoundationManifest): m is OrtEmbeddingManifest {
  return m.task === 'embedding' && m.runtime === 'ort' && m.input.kind === 'image';
}

const STAGE: Record<EmbedProgress['stage'], string> = {
  'opening-slide': 'Opening slide',
  'loading-encoder': 'Loading encoder',
  embedding: 'Embedding patches',
  done: 'Done',
};

export function PathologyEmbeddingPanel({ slide, meta, mpp, getViewer, onResult }: Props) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const [encoder, setEncoder] = useState<Encoder | null>(null);
  const [encoderMpp, setEncoderMpp] = useState('0.5');
  const [ackVersion, setAckVersion] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<EmbedProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<EmbedSummary | null>(null);
  const [matches, setMatches] = useState<{ cell: number; score: number }[]>([]);
  const [classes, setClasses] = useState<string[]>(['Class 1', 'Class 2']);
  const [examples, setExamples] = useState<{ rect: PathologyROI; label: number }[]>([]);
  const [probeNote, setProbeNote] = useState<string | null>(null);
  const worker = useRef<{ w: Worker; api: Comlink.Remote<EmbedApi> } | null>(null);

  // A new slide or encoder starts over: the index is of one slide and one encoder.
  useEffect(() => {
    setSummary(null);
    setMatches([]);
    setExamples([]);
    setProbeNote(null);
  }, [slide, encoder]);
  useEffect(
    () => () => {
      worker.current?.w.terminate();
      worker.current = null;
    },
    []
  );

  const stored = useMemo(() => {
    if (!profileId) return [];
    const keys = new Set(storedFoundationModels(profileId));
    return listFoundationRegistry(profileId).filter((e) => e.manifest && isOrtEncoder(e.manifest) && keys.has(cacheKey(e.manifest)));
  }, [profileId]);

  const gate = encoder && profileId ? licenseGate(encoder.manifest, listLicenseAcks(profileId)) : null;
  void ackVersion;
  const effMpp = encoder?.manifest.mpp ?? Number(encoderMpp);
  const canEmbed = !!slide && !!meta && !!mpp && !!encoder && !!gate?.allowed.files && effMpp > 0 && !busy;

  const api = () => {
    if (!worker.current) {
      const w = watchWorker(new Worker(new URL('../../workers/pathology-embed.worker.ts', import.meta.url), { type: 'module' }), 'pathology-embed');
      worker.current = { w, api: Comlink.wrap<EmbedApi>(w) };
    }
    return worker.current.api;
  };

  const info = useCallback(async (): Promise<EncoderInfo> => {
    const m = encoder!.manifest;
    const main = m.files.find((f) => f.role === 'encoder')!;
    return {
      name: m.name,
      version: m.version,
      sha256: summary?.hashes[main.path] ?? main.sha256 ?? '',
      licence: m.license.spdx ?? m.license.name,
      mpp: effMpp,
      size: (m.input as { size: [number, number] }).size[1],
    };
  }, [encoder, effMpp, summary]);

  async function chooseStored(hash: string) {
    setError(null);
    const e = stored.find((x) => x.hash === hash);
    if (!e?.manifest || !isOrtEncoder(e.manifest)) return setEncoder(null);
    const files = await loadFromCache(e.manifest);
    if (!files) return setError(`The files of ${e.name} are not in this browser any more. Choose them again.`);
    setEncoder({ manifest: e.manifest, files });
  }

  async function chooseFiles(picked: File[]) {
    setError(null);
    try {
      const json = picked.find((f) => f.name.endsWith('.json'));
      if (!json) throw new Error('Choose the encoder manifest (.json) with its ONNX file.');
      const m = parseFoundationManifest(JSON.parse(await json.text()));
      if (!isOrtEncoder(m)) throw new Error('That manifest is not an image encoder that runs with ONNX Runtime ("task": "embedding", "runtime": "ort").');
      const { files, missing } = collectLocalFiles(m, picked);
      if (missing.length) throw new Error(`Missing: ${missing.join(', ')}.`);
      setEncoder({ manifest: m, files });
    } catch (e) {
      setEncoder(null);
      setError((e as Error).message);
    }
  }

  async function embed(whole: boolean) {
    if (!slide || !meta || !mpp || !encoder) return;
    const roi = whole ? { x: 0, y: 0, width: meta.width, height: meta.height } : getViewer()?.getVisibleRegion();
    if (!roi) return;
    setBusy('embed');
    setError(null);
    setProgress(null);
    setMatches([]);
    const port = new MessageChannel();
    port.port1.onmessage = (e: MessageEvent<EmbedProgress>) => setProgress(e.data);
    try {
      const s = await api().embed(
        {
          slideBytes: slide.bytes,
          slideName: slide.name,
          ...(slide.files ? { slideFiles: slide.files } : {}),
          ...(mpp.source !== 'file' ? { mppOverride: { x: mpp.x, y: mpp.y } } : {}),
          roi: { x: Math.max(0, roi.x), y: Math.max(0, roi.y), width: Math.min(roi.width, meta.width), height: Math.min(roi.height, meta.height) },
          manifest: encoder.manifest,
          files: encoder.files,
          encoderMpp: effMpp,
        },
        Comlink.transfer(port.port2, [port.port2])
      );
      setSummary(s);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
      setProgress(null);
    }
  }

  async function record(manifest: PathologyModelRecord['manifest'], bytes: Uint8Array): Promise<PathologyModelRecord> {
    return { fileName: `${manifest.name}.json`, bytes, hash: await sha256Hex(asBytes(bytes)), manifest };
  }

  async function similar() {
    const rect = getViewer()?.getVisibleRegion();
    if (!summary || !rect) return;
    setBusy('similar');
    setError(null);
    try {
      const t0 = performance.now();
      const r = await api().similar(rect, 10);
      const enc = await info();
      const out = similarityOutput(summary.grid, summary.embedded, r.scores, enc, summary.slideMpp);
      const m = similarityManifest(enc);
      onResult({ ...out, provider: summary.provider as PathologyRunOutput['provider'], attempted: [summary.provider], durationMs: performance.now() - t0 }, await record(m, new TextEncoder().encode(`${enc.sha256}\nsimilar\n${JSON.stringify(rect)}`)), { stay: true });
      setMatches(r.top);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  function addExample(label: number) {
    const rect = getViewer()?.getVisibleRegion();
    if (rect) setExamples((xs) => [...xs, { rect, label }]);
  }

  async function train() {
    if (!summary) return;
    setBusy('train');
    setError(null);
    try {
      const t0 = performance.now();
      const r = await api().train(examples, classes);
      const enc = await info();
      const out = probeOutput(summary.grid, summary.embedded, r.probs, classes.length, enc, summary.slideMpp);
      onResult(
        { ...out, provider: summary.provider as PathologyRunOutput['provider'], attempted: [summary.provider], durationMs: performance.now() - t0 },
        await record(probeManifest(enc, r.probe), probeBytes(enc, r.probe)),
        { stay: true }
      );
      setProbeNote(`Trained on ${r.probe.counts.map((n, i) => `${n} ${classes[i]}`).join(', ')} patches (${r.probe.iterations} steps); every embedded patch classified.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const goTo = (cell: number) => {
    const c = summary?.grid.cells[cell];
    if (c) getViewer()?.goToRegion({ x: c.x, y: c.y, width: c.width, height: c.height }, 1);
  };

  return (
    <div className="space-y-3" data-testid="pathology-embedding">
      <Field label="Patch encoder">
        <Select value="" onChange={(e) => void chooseStored(e.target.value)} data-testid="embedding-encoder-stored">
          <option value="">{stored.length ? 'An encoder kept in Library…' : 'No encoder kept in Library'}</option>
          {stored.map((e) => (
            <option key={e.hash} value={e.hash}>
              {e.name} {e.version}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Or its manifest (.json) and ONNX file">
        <input
          type="file"
          multiple
          accept=".json,.onnx,.onnx_data"
          className="text-body-sm"
          onChange={(e) => void chooseFiles([...(e.target.files ?? [])])}
          data-testid="embedding-encoder-files"
        />
      </Field>
      {encoder && (
        <div className="text-body-sm text-muted" data-testid="embedding-encoder">
          <span className="font-medium text-fg">{encoder.manifest.name}</span> {encoder.manifest.version} · {encoder.manifest.output.dim}-d ·{' '}
          {encoder.manifest.input.kind === 'image' ? `${encoder.manifest.input.size[1]} px` : ''} ·{' '}
          {encoder.manifest.mpp !== undefined ? `${encoder.manifest.mpp} µm/px` : 'µm/px not in its manifest'} · {encoder.manifest.license.spdx ?? encoder.manifest.license.name}
        </div>
      )}
      {encoder && encoder.manifest.mpp === undefined && (
        <Field label="Encoder µm/px" help="The resolution it was trained at; most pathology encoders use 0.5.">
          <Input type="number" min="0.05" step="0.05" value={encoderMpp} onChange={(e) => setEncoderMpp(e.target.value)} className="w-28" />
        </Field>
      )}
      {encoder && gate?.needsAck && profileId && (
        <Checkbox
          checked={gate.acknowledged}
          onChange={(e) => {
            setLicenseAck(profileId, encoder.manifest, e.target.checked);
            setAckVersion((v) => v + 1);
          }}
          label={licenseAckLabel(encoder.manifest.license)}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="xs" onClick={() => void embed(false)} disabled={!canEmbed} data-testid="embedding-embed-view">
          Embed the region on screen
        </Button>
        <Button size="xs" variant="ghost" onClick={() => void embed(true)} disabled={!canEmbed} data-testid="embedding-embed-slide">
          Embed the whole slide
        </Button>
      </div>
      {progress && (
        <div className="space-y-1">
          <div className="text-caption text-muted">
            {STAGE[progress.stage]} {progress.stage === 'embedding' ? `${progress.done} of ${progress.total}` : ''}
          </div>
          <Progress value={(progress.done / Math.max(1, progress.total)) * 100} aria-label="Embedding progress" />
        </div>
      )}
      {summary && (
        <div className="text-body-sm text-muted" data-testid="embedding-summary">
          {summary.embedded.length} of {summary.grid.cells.length} patches embedded ({summary.grid.cells.length - summary.embedded.length} bare glass skipped),{' '}
          {summary.dim}-d, on {summary.provider}, {(summary.durationMs / 1000).toFixed(1)} s.
        </div>
      )}
      {summary && (
        <div className="space-y-2">
          <Button size="xs" onClick={() => void similar()} disabled={!!busy} data-testid="embedding-similar">
            Find regions like the one on screen
          </Button>
          {matches.length > 0 && (
            <ol className="space-y-0.5 text-body-sm" data-testid="embedding-matches">
              {matches.map((m, i) => (
                <li key={m.cell}>
                  <button type="button" className="text-accent underline" onClick={() => goTo(m.cell)}>
                    Match {i + 1}
                  </button>{' '}
                  <span className="text-muted">similarity {m.score.toFixed(3)}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
      {summary && (
        <div className="space-y-2" data-testid="embedding-probe">
          <div className="text-body-sm font-medium text-fg">Linear probe</div>
          {classes.map((c, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input
                value={c}
                aria-label={`Class ${i + 1} name`}
                onChange={(e) => setClasses((cs) => cs.map((x, j) => (j === i ? e.target.value : x)))}
                className="w-32"
              />
              <Button size="xs" variant="ghost" onClick={() => addExample(i)} data-testid={`embedding-label-${i}`}>
                Add the region on screen
              </Button>
              <span className="text-caption text-muted">{examples.filter((x) => x.label === i).length} regions</span>
            </div>
          ))}
          <div className="flex gap-2">
            {classes.length < 8 && (
              <Button size="xs" variant="ghost" onClick={() => setClasses((cs) => [...cs, `Class ${cs.length + 1}`])}>
                Add a class
              </Button>
            )}
            <Button
              size="xs"
              onClick={() => void train()}
              disabled={!!busy || classes.some((_, i) => !examples.some((x) => x.label === i))}
              data-testid="embedding-train"
            >
              Train and show
            </Button>
          </div>
          {probeNote && <div className="text-caption text-muted" data-testid="embedding-probe-note">{probeNote}</div>}
        </div>
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
    </div>
  );
}
