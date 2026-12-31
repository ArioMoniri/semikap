import { useCallback, useMemo, useState } from 'react';
import { Camera, FileJson, Image as ImageIcon, Layers, PenTool, Shapes } from 'lucide-react';
import { Button } from '../ui/Button';
import { saveBytes } from '../../lib/pathology/deid/save';
import { PathologyDeidExport } from './PathologyDeidExport';
import { markWorkSaved, PATHOLOGY_WORK } from '../../lib/state/unsaved-work';
import { asBytes } from '../../types';
import type { PathologyManifest, PickedSlide, SlideMetadata } from '../../types';
import { slideBoxRecords } from '../../lib/boxes/coords';
import type { SamPrompt } from '../../lib/sam/types';
import type { FigureKey } from '../../lib/pathology/figure';
import { BRUSH_PALETTE, brushValueNames } from '../../lib/pathology/layers';
import type { DistanceMeasurement, OsdViewer } from '../../lib/pathology/osd-viewer';
import { labelBufferToRgba, resolveLabelColors } from '../../lib/pathology/overlay';
import { heatmapToRgba } from '../../lib/pathology/heatmap';
import {
  RUO_STATEMENT,
  buildMaskSidecar,
  buildResultSidecar,
  encodeGrayPng,
  exportStem,
  type SidecarInputs,
} from '../../lib/pathology/export';
import type { Roi } from '../../lib/pathology/sam-roi';
import { slideExportName } from '../../lib/pathology/neutral-name';
import { SlideDicomExports } from './SlideDicomExports';
import { PathologyReportFigure } from './PathologyReportFigure';
import { BUNDLED_SLIDE_CREDIT, isBundledSlide } from '../../lib/fs/bundled-examples';
import type { ModelResult, SlideCalibration } from './PathologyShell';

/** A committed SAM mask: one byte per pixel (non-zero = object) covering
 *  `roi` on the slide. */
export interface SamMaskRecord {
  mask: Uint8Array;
  width: number;
  height: number;
  roi: Roi;
  modelName: string;
  prompts: SamPrompt[];
}

interface Props {
  result: ModelResult | null;
  slide: PickedSlide | null;
  meta: SlideMetadata | null;
  mpp: SlideCalibration | null;
  measurement: DistanceMeasurement | null;
  samMask: SamMaskRecord | null;
  /** SHA-256 of the slide file, computed in the background on open. */
  slideHash: Promise<string> | null;
  viewer(): OsdViewer | null;
  /** The display settings in words, for the caption of the view figure (#286). */
  figureCaption: string;
  /** The shown layers by name, for the figure's key (#287 PV4). */
  figureKeys?: readonly FigureKey[];
  /** The brush labels' names, label 1 first (#287 PV2). */
  brushNames?: readonly string[];
}

/** The manifest's name for a class index. */
function labelName(output: PathologyManifest['output'], label: number): string {
  return output.type === 'heatmap' ? output.label : (output.labels[label] ?? String(label));
}

const jsonBytes = (v: unknown) => asBytes(new TextEncoder().encode(JSON.stringify(v, null, 2)));

export function PathologyExportPanel({
  result,
  slide,
  meta,
  mpp,
  measurement,
  samMask,
  slideHash,
  viewer,
  figureCaption,
  figureKeys = [],
  brushNames = [],
}: Props) {
  const [note, setNote] = useState<string | null>(null);

  // One timestamp per result so the PNGs and the JSON share a stem.
  const resultTime = useMemo(() => (result ? new Date() : null), [result]);

  /** The slide's name in exports: neutral (`slide-<sha>`), never its file name (#262). */
  const slideName = useCallback(async (): Promise<string | null> => {
    if (!slide) return null;
    const sha256 = slideHash ? await slideHash.catch(() => null) : null;
    return slideExportName(slide, sha256, { example: isBundledSlide(slide) });
  }, [slide, slideHash]);

  const stemOf = useCallback(
    async (what: string, date?: Date): Promise<string | null> => {
      const name = await slideName();
      return name === null ? null : exportStem([name, what], date);
    },
    [slideName]
  );

  const resultStemOf = useCallback(
    () => (result && resultTime ? stemOf(result.model.manifest.name, resultTime) : Promise.resolve(null)),
    [result, resultTime, stemOf]
  );

  const slideInfo = useCallback(async (): Promise<SidecarInputs['slide'] | null> => {
    if (!slide || !meta) return null;
    const sha256 = slideHash ? await slideHash.catch(() => null) : null;
    return {
      name: slideExportName(slide, sha256, { example: isBundledSlide(slide) }),
      bytes: slide.bytes.byteLength,
      sha256,
      width: meta.width,
      height: meta.height,
      mppX: mpp?.x ?? null,
      mppY: mpp?.y ?? null,
      mppSource: mpp?.source ?? null,
    };
  }, [slide, meta, mpp, slideHash]);

  const resultFiles = useCallback(async () => {
    const resultStem = await resultStemOf();
    if (!resultStem || !result) return null;
    return {
      overlay: `${resultStem}__overlay.png`,
      [result.output.kind === 'heatmap' ? 'scoreMap' : 'labelMask']:
        `${resultStem}__${result.output.kind === 'heatmap' ? 'scores' : 'labels'}.png`,
    };
  }, [resultStemOf, result]);

  const saveOverlay = useCallback(async () => {
    const files = await resultFiles();
    if (!result || !files) return;
    const { output, model } = result;
    // A heatmap in the colour map shown (#287 PV5), every score: the display threshold is not applied.
    const rgba =
      output.kind === 'heatmap'
        ? heatmapToRgba(output.buffer)
        : labelBufferToRgba(output.buffer, resolveLabelColors(model.manifest.output), 'labels', 200, output.transparentLabel);
    const png = await rgbaToPng(rgba, output.resultWidth, output.resultHeight);
    if (png) await saveBytes(png, files.overlay, 'PNG image', '.png');
  }, [result, resultFiles]);

  const saveLabelMask = useCallback(async () => {
    const files = await resultFiles();
    if (!result || !files) return;
    const { output } = result;
    const png = await encodeGrayPng(output.buffer, output.resultWidth, output.resultHeight);
    const name = (files.labelMask ?? files.scoreMap) as string;
    if (await saveBytes(asBytes(png), name, 'PNG image', '.png')) markWorkSaved(PATHOLOGY_WORK.result);
  }, [result, resultFiles]);

  const saveResultJson = useCallback(async () => {
    const files = await resultFiles();
    const s = await slideInfo();
    const resultStem = await resultStemOf();
    if (!result || !files || !s || !resultStem) return;
    const sidecar = buildResultSidecar({
      appVersion: __APP_VERSION__,
      slide: s,
      model: {
        manifest: result.model.manifest,
        sha256: result.model.hash,
        fileName: result.model.fileName,
      },
      result: result.output,
      files,
      measurement,
      ...(isBundledSlide(slide) ? { slideSource: BUNDLED_SLIDE_CREDIT } : {}),
    });
    if (await saveBytes(jsonBytes(sidecar), `${resultStem}.json`, 'JSON sidecar', '.json')) {
      markWorkSaved(PATHOLOGY_WORK.result);
    }
  }, [result, resultFiles, slideInfo, resultStemOf, measurement, slide]);

  const saveAnnotations = useCallback(async () => {
    const v = viewer();
    const s = await slideInfo();
    if (!v || !s || !slide) return;
    const brush = v.getBrushBuffer();
    const painted = brush.buffer.some((x) => x > 0);
    if (!painted && !measurement) {
      setNote('Nothing to export yet. Paint with the brush or draw a measurement first.');
      return;
    }
    setNote(null);
    const stem = await stemOf('annotations');
    if (!stem) return;
    const files: Record<string, string> = {};
    let maskSaved = !painted;
    if (painted) {
      files.mask = `${stem}.png`;
      const png = await encodeGrayPng(brush.buffer, brush.width, brush.height);
      maskSaved = await saveBytes(asBytes(png), files.mask, 'PNG image', '.png');
    }
    const values = brushValueNames(BRUSH_PALETTE, brushNames);
    const sidecar = buildMaskSidecar({
      appVersion: __APP_VERSION__,
      kind: 'annotation',
      slide: s,
      level0: brush.level0,
      width: brush.width,
      height: brush.height,
      values,
      files,
      measurement,
    });
    const jsonSaved = await saveBytes(jsonBytes(sidecar), `${stem}.json`, 'JSON sidecar', '.json');
    // The strokes are in the mask file, the measurement in the JSON file.
    if (maskSaved && jsonSaved) markWorkSaved(PATHOLOGY_WORK.brush, PATHOLOGY_WORK.measurement);
    else if (jsonSaved) markWorkSaved(PATHOLOGY_WORK.measurement);
  }, [viewer, slideInfo, slide, measurement, stemOf, brushNames]);

  const saveSam = useCallback(async () => {
    const s = await slideInfo();
    if (!samMask || !s || !slide) return;
    const stem = await stemOf('sam');
    if (!stem) return;
    const binary = new Uint8Array(samMask.mask.length);
    for (let i = 0; i < binary.length; i++) binary[i] = samMask.mask[i] ? 255 : 0;
    const png = await encodeGrayPng(binary, samMask.width, samMask.height);
    const pngSaved = await saveBytes(asBytes(png), `${stem}.png`, 'PNG image', '.png');
    const sidecar = buildMaskSidecar({
      appVersion: __APP_VERSION__,
      kind: 'sam',
      slide: s,
      level0: samMask.roi,
      width: samMask.width,
      height: samMask.height,
      values: { 0: 'background', 255: 'object' },
      files: { mask: `${stem}.png` },
      extra: {
        sam: { model: samMask.modelName, prompts: samMask.prompts, promptFrame: 'level-0 pixels' },
      },
    });
    const jsonSaved = await saveBytes(jsonBytes(sidecar), `${stem}.json`, 'JSON sidecar', '.json');
    if (pngSaved && jsonSaved) markWorkSaved(PATHOLOGY_WORK.sam);
  }, [samMask, slideInfo, slide, stemOf]);

  const saveView = useCallback(async () => {
    const v = viewer();
    if (!v || !slide) return;
    const blob = await v.screenshot(figureCaption, figureKeys);
    const stem = await stemOf('view');
    if (!blob || !stem) return;
    await saveBytes(
      asBytes(new Uint8Array(await blob.arrayBuffer())),
      `${stem}.png`,
      'PNG image',
      '.png'
    );
  }, [viewer, slide, stemOf, figureCaption, figureKeys]);

  const isHeatmap = result?.output.kind === 'heatmap';
  const boxModel =
    !!result &&
    ((result.model.manifest.output.type === 'detection' && 'decoder' in result.model.manifest.output) ||
      result.model.manifest.output.type === 'instance-segmentation');

  /** A box detector's boxes as the JSON the box import reads: level-0 pixels, the slide's µm/px, a case key from the slide's SHA-256. */
  const saveBoxes = useCallback(async () => {
    if (!result || !boxModel) return;
    const level0Mpp = result.output.calibration?.x ?? mpp?.x;
    if (!level0Mpp) return;
    const hash = slideHash ? await slideHash : '';
    const caseId = hash ? `slide-${hash.slice(0, 12)}` : 'slide-1';
    const rows = slideBoxRecords(
      caseId,
      (result.output.patches ?? []).map((p) => ({
        shape: { kind: 'box2d' as const, x0: p.x, y0: p.y, x1: p.x + p.width, y1: p.y + p.height },
        label: labelName(result.model.manifest.output, p.label),
        score: p.score,
      })),
      level0Mpp
    );
    const name = `${result.model.manifest.name.replace(/[^A-Za-z0-9._-]+/g, '-')}-boxes.json`;
    await saveBytes(jsonBytes(rows), name, 'Boxes JSON', '.json');
  }, [result, boxModel, mpp, slideHash]);

  return (
    <div className="space-y-2.5 text-body-sm">
      <Group title="Model result">
        {!result ? <Hint>Run a model to export its result.</Hint> : null}
        <ExportButton icon={<ImageIcon />} disabled={!result} onClick={saveOverlay}>
          Overlay PNG (colours as shown)
        </ExportButton>
        <ExportButton icon={<Layers />} disabled={!result} onClick={saveLabelMask}>
          {isHeatmap ? 'Score map PNG (0 to 255)' : 'Label mask PNG (class index per pixel)'}
        </ExportButton>
        <ExportButton icon={<FileJson />} disabled={!result} onClick={saveResultJson}>
          Result JSON (provenance and settings)
        </ExportButton>
        {boxModel ? (
          <ExportButton icon={<FileJson />} disabled={!result.output.patches?.length} onClick={saveBoxes}>
            Boxes JSON (for Evaluate, Detection)
          </ExportButton>
        ) : null}
      </Group>

      <Group title="Annotations">
        <ExportButton icon={<PenTool />} disabled={!slide} onClick={saveAnnotations}>
          Brush mask and measurement
        </ExportButton>
        <ExportButton icon={<Shapes />} disabled={!samMask} onClick={saveSam}>
          SAM mask PNG and JSON
        </ExportButton>
        <ExportButton icon={<Camera />} disabled={!slide} onClick={saveView}>
          Current view PNG
        </ExportButton>
        <PathologyReportFigure viewer={viewer} mppX={mpp?.x ?? null} result={result} caption={figureCaption} disabled={!slide} />
        {note ? <Hint>{note}</Hint> : null}
      </Group>

      <Group title="DICOM">
        <SlideDicomExports
          result={result}
          meta={meta}
          mpp={mpp}
          measurement={measurement}
          samMask={samMask}
          slideHash={slideHash}
          viewer={viewer}
          brushNames={brushNames}
          stemOf={(what) => stemOf(what)}
        />
      </Group>

      <Group title="Slide">
        <PathologyDeidExport slide={slide} slideHash={slideHash} />
      </Group>

      <p className="text-caption text-muted">{RUO_STATEMENT}</p>
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-caption font-medium text-muted">{title}</div>
      {children}
    </div>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return <p className="text-caption text-muted">{children}</p>;
}

function ExportButton({
  icon,
  disabled,
  onClick,
  children,
}: {
  icon: React.ReactElement<{ className?: string }>;
  disabled: boolean;
  onClick: () => void | Promise<void>;
  children: React.ReactNode;
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      // Long labels wrap inside the button instead of running out of it.
      className="h-auto min-h-7 w-full justify-start gap-2 whitespace-normal py-1 text-left [&>svg]:h-3.5 [&>svg]:w-3.5"
      disabled={disabled}
      onClick={() => void onClick()}
    >
      {icon}
      <span className="min-w-0">{children}</span>
    </Button>
  );
}

async function rgbaToPng(rgba: Uint8ClampedArray, width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
  return blob ? asBytes(new Uint8Array(await blob.arrayBuffer())) : null;
}
