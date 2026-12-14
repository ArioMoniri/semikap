/**
 * Mask comparison grid (#192, S9; ported from v0.16.2's MaskCompareGrid):
 * for one case of a catalogue run, its key slice (the axial slice with the
 * most reference) in radiological view, once with the reference alone and
 * once per model, the reference drawn as outlines (orange liver, yellow
 * tumour) and the prediction filled in blue. Under each tile, the Dice of the
 * whole liver on the case (all slices) and on that slice.
 *
 * Masks made elsewhere can be added: a file named `<model>__<case>.nii.gz`
 * (case as the run names it, e.g. `hcc-tace-seg-001`) on the case's grid is
 * read on this device, scored against the kept reference (whole-liver and
 * tumour Dice, volumetric) and shown as one more tile. Files are read one at
 * a time with a pause between them, so the page keeps responding; the tiles
 * are small (lib/catalogue/mask-grid.ts) and their outlines come from a fast
 * erosion.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { referenceOnImageGrid } from '../../lib/benchmark/batch-pair';
import type { CatalogueCaseResult } from '../../lib/catalogue/batch';
import { REFERENCE_LABELS } from '../../lib/catalogue/datasets';
import { composeTile, decodeRle, importedMaskScores, parseMaskFileName, predictionTile } from '../../lib/catalogue/mask-grid';
import { count } from '../../lib/ui/format';
import { FilePicker } from '../ui/FilePicker';
import { Field, Select } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';

/** A mask added from a file, scored on its case. */
export interface ImportedMask {
  caseId: string;
  model: string;
  liver: number;
  tumour?: number;
  sliceDice: number;
  mask: Uint8Array;
}

const fmt = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? '-' : v.toFixed(3));

const OFF_GRID = 'is not on the case’s grid (another size, spacing or position), so it was not scored.';

function Tile({
  label,
  ct,
  reference,
  mask,
  width,
  height,
  lines,
}: {
  label: string;
  ct: Uint8Array;
  reference: Uint8Array;
  mask: Uint8Array | null;
  width: number;
  height: number;
  lines: string[];
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    ctx.putImageData(new ImageData(composeTile(ct, reference, mask, width, height), width, height), 0, 0);
  }, [ct, reference, mask, width, height]);
  return (
    <figure className="space-y-1" data-testid="mask-tile">
      <canvas ref={ref} width={width} height={height} role="img" aria-label={`${label}, key slice`} className="h-auto w-full max-w-[256px] rounded-sm border border-line bg-canvas [image-rendering:pixelated]" />
      <figcaption className="text-caption">
        <div className="truncate font-medium text-fg" title={label}>
          {label}
        </div>
        {lines.map((l) => (
          <div key={l} className="tabular-nums text-muted">
            {l}
          </div>
        ))}
      </figcaption>
    </figure>
  );
}

export function MaskCompareGrid({
  results,
  modelLabels,
}: {
  results: readonly CatalogueCaseResult[];
  /** Label names of the run's models by `name version` and by name, for masks added from files. */
  modelLabels: ReadonlyMap<string, Record<number, string>>;
}) {
  const [caseId, setCaseId] = useState<string | null>(results[0]?.caseId ?? null);
  const [imported, setImported] = useState<ImportedMask[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const current = results.find((r) => r.caseId === caseId) ?? results[0] ?? null;

  useEffect(() => {
    if (!caseId && results[0]) setCaseId(results[0].caseId);
  }, [caseId, results]);

  const caseDice = useMemo(() => {
    const out = new Map<string, number | undefined>();
    for (const r of current?.records ?? []) out.set(`${r.model.name}@${r.model.version}`, r.segmentation?.find((m) => m.label === 1)?.dice);
    return out;
  }, [current]);

  async function importMasks(files: File[]) {
    const found: ImportedMask[] = [];
    const bad: string[] = [];
    for (const [i, f] of files.entries()) {
      setStatus(`Reading masks: ${i + 1} of ${files.length}`);
      // A pause between files keeps the page responding.
      await new Promise((r) => setTimeout(r, 0));
      const parsed = parseMaskFileName(f.name);
      if (!parsed) {
        bad.push(`File ${i + 1} is not named <model>__<case>.nii.gz; it was skipped.`);
        continue;
      }
      const target = results.find((r) => r.caseId === parsed.caseId);
      if (!target) {
        bad.push(`File ${i + 1} names a case this run does not have; it was skipped.`);
        continue;
      }
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const mask = await referenceOnImageGrid(f.name, bytes, target.grid, `File ${i + 1} ${OFF_GRID}`);
        const labels = modelLabels.get(parsed.model) ?? REFERENCE_LABELS;
        const s = importedMaskScores(target.reference, target.grid, mask, { ...labels });
        const tile = predictionTile(target.slices, target.grid, mask, s.liverLabels, decodeRle(target.reference, mask.length));
        found.push({ caseId: target.caseId, model: parsed.model, liver: s.liver, ...(s.tumour !== undefined ? { tumour: s.tumour } : {}), sliceDice: tile.sliceDice, mask: tile.mask });
      } catch (e) {
        const msg = (e as Error).message;
        bad.push(msg.startsWith(`File ${i + 1}`) ? msg : `File ${i + 1} could not be read: ${msg}`);
      }
    }
    setImported((prev) => [...prev.filter((p) => !found.some((n) => n.caseId === p.caseId && n.model === p.model)), ...found]);
    setProblems(bad);
    setStatus(found.length ? `${count(found.length, 'mask')} added.` : null);
  }

  if (!current) return null;
  const s = current.slices;
  const mine = imported.filter((m) => m.caseId === current.caseId);

  return (
    <section aria-label="Mask comparison" className="space-y-3" data-testid="mask-grid">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Case" className="w-56">
          <Select value={current.caseId} onChange={(e) => setCaseId(e.target.value)} data-testid="mask-grid-case">
            {results.map((r) => (
              <option key={r.caseId} value={r.caseId}>
                Case {r.index} ({r.caseId})
              </option>
            ))}
          </Select>
        </Field>
        <FilePicker
          label="Add masks made elsewhere"
          hideLabel
          accept=".nii,.nii.gz,.gz"
          multiple
          buttonLabel="Add masks…"
          testId="mask-grid-import"
          chosen={null}
          onFiles={(f) => void importMasks(f)}
        />
      </div>
      <p className="text-caption text-subtle">
        Key slice {s.z + 1} (most reference), radiological view. Orange: reference liver; yellow: reference tumour; blue: the
        model’s whole liver. Masks added from files are named &lt;model&gt;__&lt;case&gt;.nii.gz and must be on the case’s grid.
      </p>
      {status && <InlineMessage role="status">{status}</InlineMessage>}
      {problems.map((p) => (
        <InlineMessage key={p} tone="warning">
          {p}
        </InlineMessage>
      ))}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Tile label="Reference" ct={s.ct} reference={s.reference} mask={null} width={s.width} height={s.height} lines={[]} />
        {current.tiles.map((t) => (
          <Tile
            key={`${t.model.name}@${t.model.version}`}
            label={`${t.model.name} ${t.model.version}`}
            ct={s.ct}
            reference={s.reference}
            mask={t.tile.mask}
            width={s.width}
            height={s.height}
            lines={[`Dice ${fmt(caseDice.get(`${t.model.name}@${t.model.version}`))} (case)`, `Dice ${fmt(t.tile.sliceDice)} (this slice)`]}
          />
        ))}
        {mine.map((m) => (
          <Tile
            key={`file-${m.model}`}
            label={`${m.model} (file)`}
            ct={s.ct}
            reference={s.reference}
            mask={m.mask}
            width={s.width}
            height={s.height}
            lines={[`Dice ${fmt(m.liver)} (case)`, ...(m.tumour !== undefined ? [`Tumour Dice ${fmt(m.tumour)}`] : []), `Dice ${fmt(m.sliceDice)} (this slice)`]}
          />
        ))}
      </div>
    </section>
  );
}
