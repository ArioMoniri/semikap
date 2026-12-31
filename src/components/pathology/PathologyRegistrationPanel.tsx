/**
 * Review › Pathology › Run › Serial section (issue #375): register another
 * section of the same block (for example the IHC next to this H&E) onto the
 * open slide, check the fit, and carry the region on screen and the current
 * model result across.
 *
 * Registration runs in a worker on thumbnails of both slides at one µm/px
 * (rigid, then non-rigid). The preview is a checkerboard of this slide and
 * the other section after registration; the other section's own thumbnail
 * shows what was carried across. Nothing leaves the device.
 */

import { useEffect, useRef, useState } from 'react';
import * as Comlink from 'comlink';
import type { RegistrationApi, RegistrationPreview, SlideInput } from '../../workers/registration.worker';
import type { PathologyRunOutput, PickedSlide, SlideMetadata } from '../../types';
import { asBytes } from '../../types';
import type { SlideCalibration } from './PathologyShell';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import { slideFromFiles } from '../../lib/pathology/slide-files';
import { CARRIED_REGION_STROKE, CARRIED_RESULT_FILL, rectAToB, transferRun, type SlideRegistration } from '../../lib/pathology/registration/slides';
import { watchWorker } from '../../lib/diagnostics/crash-log';
import { downloadBlob } from '../../lib/ui/download';
import { Button } from '../ui/Button';
import { Checkbox, Field, Input } from '../ui/Input';
import { FilePicker } from '../ui/FilePicker';
import { InlineMessage } from '../ui/Panel';

interface Props {
  slide: PickedSlide | null;
  meta: SlideMetadata | null;
  mpp: SlideCalibration | null;
  getViewer(): OsdViewer | null;
  /** The model result on screen, if any. */
  result: { output: PathologyRunOutput; name: string } | null;
}

const QUALITY: Record<SlideRegistration['quality'], string> = {
  good: 'The sections match well.',
  check: 'The match is partial: check the preview before relying on what is carried across.',
  poor: 'The sections do not match: what is carried across is not reliable. Check that this is a section of the same block.',
};

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function input(s: PickedSlide, mpp?: { x: number; y: number } | null): SlideInput {
  return { bytes: s.bytes, name: s.name, ...(s.files ? { files: s.files } : {}), ...(mpp ? { mppOverride: mpp } : {}) };
}

export function PathologyRegistrationPanel({ slide, meta, mpp, getViewer, result }: Props) {
  const [other, setOther] = useState<PickedSlide | null>(null);
  const [otherMpp, setOtherMpp] = useState('');
  const [nonRigid, setNonRigid] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ reg: SlideRegistration; preview: RegistrationPreview; durationMs: number } | null>(null);
  const [carried, setCarried] = useState<{ polygon?: [number, number][]; run?: PathologyRunOutput } | null>(null);
  const checker = useRef<HTMLCanvasElement | null>(null);
  const target = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    setDone(null);
    setCarried(null);
  }, [slide, other]);

  // Checkerboard of A and B-in-A's-frame, 24 px squares.
  useEffect(() => {
    const c = checker.current;
    if (!c || !done) return;
    const { width: w, height: h, fixed, moving } = done.preview;
    c.width = w;
    c.height = h;
    const img = new ImageData(w, h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const src = ((x >> 4) + (y >> 4)) % 2 ? moving : fixed;
        img.data.set(src.subarray((y * w + x) * 4, (y * w + x) * 4 + 4), (y * w + x) * 4);
      }
    c.getContext('2d')!.putImageData(img, 0, 0);
  }, [done]);

  // The other section with what was carried across.
  useEffect(() => {
    const c = target.current;
    if (!c || !done) return;
    const { width: w, height: h, rgba } = done.preview.other;
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
    const k = done.reg.workMpp;
    const toPx = (x: number, y: number): [number, number] => [(x * done.reg.b.mpp.x) / k, (y * done.reg.b.mpp.y) / k];
    if (carried?.run) {
      const r = carried.run;
      ctx.fillStyle = CARRIED_RESULT_FILL;
      const cw = (r.roi.width / r.resultWidth) * (done.reg.b.mpp.x / k);
      const ch = (r.roi.height / r.resultHeight) * (done.reg.b.mpp.y / k);
      for (let j = 0; j < r.resultHeight; j++)
        for (let i = 0; i < r.resultWidth; i++) {
          const v = r.buffer[j * r.resultWidth + i]!;
          const on = r.kind === 'heatmap' ? v >= 128 : v !== (r.transparentLabel ?? 0);
          if (!on) continue;
          const [x, y] = toPx(r.roi.x + (i * r.roi.width) / r.resultWidth, r.roi.y + (j * r.roi.height) / r.resultHeight);
          ctx.fillRect(x, y, Math.max(1, cw), Math.max(1, ch));
        }
    }
    if (carried?.polygon) {
      ctx.strokeStyle = CARRIED_REGION_STROKE;
      ctx.lineWidth = 2;
      ctx.beginPath();
      carried.polygon.forEach(([x, y], i) => {
        const [u, v] = toPx(x, y);
        if (i) ctx.lineTo(u, v);
        else ctx.moveTo(u, v);
      });
      ctx.closePath();
      ctx.stroke();
    }
  }, [done, carried]);

  async function chooseOther(files: File[]) {
    setError(null);
    try {
      const picked = await Promise.all(
        files.map(async (f) => ({ name: f.name, hint: f.name, bytes: asBytes(new Uint8Array(await f.arrayBuffer())), relativePath: f.webkitRelativePath || f.name }))
      );
      setOther(slideFromFiles(picked));
    } catch (e) {
      setOther(null);
      setError((e as Error).message);
    }
  }

  async function register() {
    if (!slide || !other) return;
    setBusy(true);
    setError(null);
    const w = watchWorker(new Worker(new URL('../../workers/registration.worker.ts', import.meta.url), { type: 'module' }), 'registration');
    try {
      const api = Comlink.wrap<RegistrationApi>(w);
      const bm = Number(otherMpp);
      const r = await api.register(
        input(slide, mpp && mpp.source !== 'file' ? { x: mpp.x, y: mpp.y } : null),
        input(other, bm > 0 ? { x: bm, y: bm } : null),
        { nonRigid }
      );
      setDone(r);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      w.terminate();
      setBusy(false);
    }
  }

  function carryView() {
    const rect = getViewer()?.getVisibleRegion();
    if (done && rect) setCarried((c) => ({ ...c, polygon: rectAToB(done.reg, rect) }));
  }

  function carryResult() {
    if (!done || !result) return;
    try {
      setCarried((c) => ({ ...c, run: transferRun(done.reg, result.output) }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function save() {
    if (!done || !carried) return;
    const r = done.reg;
    const run = carried.run;
    const out = {
      schema: 'tamias.pathology.serial-section.v1',
      registration: {
        workMpp: r.workMpp,
        rotationDeg: r.rotationDeg,
        shiftUm: r.shiftUm,
        mirror: r.mirror,
        nonRigid: !!r.result.field,
        ncc: { start: r.result.nccStart, rigid: r.result.nccRigid, final: r.result.nccFinal },
        quality: r.quality,
        slideA: { width: r.a.width, height: r.a.height, mpp: r.a.mpp },
        slideB: { width: r.b.width, height: r.b.height, mpp: r.b.mpp },
      },
      ...(carried.polygon ? { regionOnB: carried.polygon.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]) } : {}),
      ...(run && result
        ? {
            resultOnB: {
              from: result.name,
              kind: run.kind,
              roi: run.roi,
              resultWidth: run.resultWidth,
              resultHeight: run.resultHeight,
              transparentLabel: run.transparentLabel,
              /** Row-major result pixels, base64. */
              buffer: base64(run.buffer),
              ...(run.patches ? { patches: run.patches } : {}),
            },
          }
        : {}),
    };
    downloadBlob('serial-section.json', new Blob([JSON.stringify(out)], { type: 'application/json' }));
  }

  if (!slide || !meta) return <div className="text-body-sm text-muted">Open a slide first.</div>;
  const r = done?.reg;
  return (
    <div className="space-y-3" data-testid="pathology-registration">
      <FilePicker label="Other section of the same block" buttonLabel="Choose its file(s)…" multiple onFiles={(f) => void chooseOther(f)} testId="registration-other" />
      {other && (
        <Field label="Its µm/px, when the file does not say" help="Leave empty to use the file's.">
          <Input type="number" min="0.05" step="0.01" value={otherMpp} onChange={(e) => setOtherMpp(e.target.value)} className="w-28" data-testid="registration-other-mpp" />
        </Field>
      )}
      <Checkbox checked={nonRigid} onChange={(e) => setNonRigid(e.target.checked)} label="Also correct local bending (non-rigid)" />
      <Button size="xs" onClick={() => void register()} disabled={!other || !mpp || busy} data-testid="registration-go">
        {busy ? 'Registering…' : 'Register the other section onto this slide'}
      </Button>
      {r && done && (
        <div className="space-y-2" data-testid="registration-result">
          <div className="text-body-sm text-fg" data-testid="registration-summary">
            Rotation {r.rotationDeg.toFixed(1)}°, shift {Math.round(r.shiftUm[0])}, {Math.round(r.shiftUm[1])} µm{r.mirror ? ', laid face down (mirrored)' : ''}
            {r.result.field ? ', with local bending corrected' : ''}. Match (NCC) {r.result.nccStart.toFixed(2)} at the start, {r.result.nccRigid.toFixed(2)} rigid,{' '}
            {r.result.nccFinal.toFixed(2)} final, at {r.workMpp.toFixed(1)} µm/px, {(done.durationMs / 1000).toFixed(1)} s.
          </div>
          <InlineMessage tone={r.quality === 'good' ? 'success' : r.quality === 'check' ? 'warning' : 'danger'} role="status">
            {QUALITY[r.quality]}
          </InlineMessage>
          <div className="text-caption text-muted">This slide and the registered other section, in alternating squares:</div>
          <canvas ref={checker} className="w-full rounded-sm border border-line" data-testid="registration-checker" />
          <div className="flex flex-wrap gap-2">
            <Button size="xs" variant="ghost" onClick={carryView} data-testid="registration-carry-view">
              Carry the region on screen across
            </Button>
            <Button size="xs" variant="ghost" onClick={carryResult} disabled={!result} data-testid="registration-carry-result">
              Carry the current result across
            </Button>
            <Button size="xs" variant="ghost" onClick={save} disabled={!carried} data-testid="registration-save">
              Save what was carried (JSON)
            </Button>
          </div>
          <div className="text-caption text-muted">The other section, with what was carried across:</div>
          <canvas ref={target} className="w-full rounded-sm border border-line" data-testid="registration-other-view" />
        </div>
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
    </div>
  );
}
