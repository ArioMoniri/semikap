import { useCallback, useEffect, useState } from 'react';
import * as Comlink from 'comlink';
import {
  Check,
  Crop,
  Download,
  FolderOpen,
  Hand,
  Link as LinkIcon,
  MousePointerClick,
  Sparkles,
  Square,
  Trash2,
  Type as TypeIcon,
  Wand2,
  X as XIcon,
} from 'lucide-react';
import { useAppStore } from '../../lib/state/store';
import { Button } from '../ui/Button';
import { Progress } from '../ui/Progress';
import type { SamManifest, SamMaskResult, SamPrompt, SamSliceEmbedding } from '../../lib/sam/types';
import type { SamApi } from '../../workers/sam.worker';
import { ExternalLink } from '../ExternalLink';
import {
  PRESET_SAM_MODELS,
  buildCustomSamManifest,
  loadSamModel,
  type SamLoadProgress,
  type SamModelBytes,
} from '../../lib/sam/loader';
import { pickFile } from '../../lib/fs/filesystem';
import { appendAudit } from '../../lib/fs/audit';
import { labelBufferToRgba } from '../../lib/pathology/overlay';
import { promptsToEncodedFrame } from '../../lib/pathology/sam-roi';
import type { PathologyViewerHandle } from './PathologyViewer';
import type { SamMaskRecord } from './PathologyExportPanel';

const SAM_DOC_URL = 'https://github.com/ArioMoniri/semikap/blob/main/docs/SAM.md';
const PREVIEW_COLOR = '#38bdf8';
const COMMITTED_COLOR = '#22c55e';

const progressLabel = (p: SamLoadProgress) =>
  (
    ({
      encoder: 'Downloading encoder',
      'encoder-data': 'Downloading encoder weights',
      decoder: 'Downloading decoder',
      'decoder-data': 'Downloading decoder weights',
      verify: 'Verifying checksums',
      cache: 'Saving to browser storage',
    }) as Record<string, string>
  )[p.stage] ?? 'Finishing';

export type SamMode = 'roi' | 'point' | 'box' | 'text' | 'off';

interface Props {
  viewerRef: React.MutableRefObject<PathologyViewerHandle | null>;
  hasSlide: boolean;
  mode: SamMode;
  onModeChange(mode: SamMode): void;
  /** ROI side length in level-0 pixels. */
  roiSize: number;
  onRoiSizeChange(size: number): void;
  committed: SamMaskRecord | null;
  onCommit(mask: SamMaskRecord | null): void;
}

type Family = SamManifest['family'];

/**
 * SAM on a slide. The encoder sees one square region of interest (ROI),
 * resampled to its input size (1024 px for SAM 1/2). Prompts are placed on
 * the slide in level-0 pixels and mapped into that frame before decoding.
 */
export function PathologySamPanel({
  viewerRef,
  hasSlide,
  mode,
  onModeChange,
  roiSize,
  onRoiSizeChange,
  committed,
  onCommit,
}: Props) {
  const sam = useAppStore((s) => s.samPathology);
  const setSam = useAppStore((s) => s.setSamPathology);
  const removePrompt = useAppStore((s) => s.removeSamPathologyPrompt);
  const clearPrompts = useAppStore((s) => s.clearSamPathologyPrompts);
  const pushError = useAppStore((s) => s.pushError);

  const [textValue, setTextValue] = useState('');
  const [customForm, setCustomForm] = useState<{
    family?: Family;
    name: string;
    encoderUrl: string;
    decoderUrl: string;
  } | null>(null);

  const viewer = useCallback(() => viewerRef.current?.viewer() ?? null, [viewerRef]);

  // Draw the decoder preview, or fall back to the committed mask.
  useEffect(() => {
    const v = viewer();
    if (!v) return;
    if (sam.preview && sam.roi) {
      v.setOverlay(
        'sam',
        toOverlay(sam.preview.mask, sam.preview.width, sam.preview.height, sam.roi, PREVIEW_COLOR)
      );
    } else if (committed) {
      v.setOverlay(
        'sam',
        toOverlay(committed.mask, committed.width, committed.height, committed.roi, COMMITTED_COLOR)
      );
    } else {
      v.setOverlay('sam', null);
    }
  }, [sam.preview, sam.roi, committed, viewer]);

  const loadManifest = useCallback(
    async (manifest: SamManifest, displayName: string) => {
      try {
        setSam({ busy: { stage: 'fetching', label: 'Downloading encoder', bytesLoaded: 0 } });
        const bytes: SamModelBytes = await loadSamModel(manifest, (p) =>
          setSam({
            busy: {
              stage: 'fetching',
              label: progressLabel(p),
              bytesLoaded: p.bytesLoaded,
              ...(p.bytesTotal !== undefined ? { bytesTotal: p.bytesTotal } : {}),
            },
          })
        );
        setSam({
          modelLoaded: true,
          modelName: displayName,
          manifest,
          encoderBytes: bytes.encoderBytes,
          decoderBytes: bytes.decoderBytes,
          encoderExternalData: bytes.encoderExternalData ?? null,
          decoderExternalData: bytes.decoderExternalData ?? null,
          embedding: null,
          preview: null,
          prompts: [],
          roi: null,
          busy: null,
        });
        void appendAudit({
          kind: 'model-cache',
          message: `SAM model loaded (pathology): ${displayName}`,
          details: { family: manifest.family, license: manifest.license },
        });
      } catch (e) {
        const err = e as Error;
        pushError(
          `SAM download failed: ${err.message}`,
          err.stack ? { stack: err.stack } : undefined
        );
        setSam({ busy: null });
      }
    },
    [setSam, pushError]
  );

  const handlePreset = useCallback(
    (presetId: string) => {
      const preset = PRESET_SAM_MODELS.find((p) => p.id === presetId);
      if (!preset) return;
      if (preset.manifest.encoder.url === null) {
        setCustomForm({
          family: preset.manifest.family,
          name: preset.manifest.name,
          encoderUrl: '',
          decoderUrl: '',
        });
        return;
      }
      void loadManifest(preset.manifest, preset.manifest.name);
    },
    [loadManifest]
  );

  const handleCustomSubmit = useCallback(() => {
    if (!customForm) return;
    const { name, encoderUrl, decoderUrl, family } = customForm;
    const manifest = buildCustomSamManifest({
      name: name.trim(),
      encoderUrl: encoderUrl.trim(),
      decoderUrl: decoderUrl.trim(),
      ...(family ? { family } : {}),
      expectsText: family === 'sam3',
    });
    setCustomForm(null);
    void loadManifest(manifest, name.trim());
  }, [customForm, loadManifest]);

  const handlePickLocal = useCallback(async () => {
    try {
      const manifestFile = await pickFile({ 'application/json': ['.json'] });
      if (!manifestFile) return;
      const parsed = JSON.parse(
        new TextDecoder().decode(manifestFile.bytes)
      ) as Partial<SamManifest>;
      if (parsed.kind !== 'sam')
        throw new Error('This is not a SAM manifest (expected "kind": "sam").');
      const manifest = parsed as SamManifest;
      const enc = await pickFile({ 'application/octet-stream': ['.onnx'] });
      if (!enc) return;
      const dec = await pickFile({ 'application/octet-stream': ['.onnx'] });
      if (!dec) return;
      setSam({
        modelLoaded: true,
        modelName: manifest.name ?? 'SAM (local)',
        manifest,
        encoderBytes: enc.bytes,
        decoderBytes: dec.bytes,
        encoderExternalData: null,
        decoderExternalData: null,
        embedding: null,
        preview: null,
        prompts: [],
        roi: null,
        busy: null,
      });
    } catch (e) {
      pushError(`SAM load failed: ${(e as Error).message}`);
    }
  }, [setSam, pushError]);

  const handleEncode = useCallback(async () => {
    const v = viewer();
    if (!v || !sam.manifest || !sam.encoderBytes || !sam.roi) return;
    const [inH, inW] = sam.manifest.size.input;
    setSam({
      busy: {
        stage: 'encoding',
        label: `Encoding region (${sam.roi.width} × ${sam.roi.height} px)`,
      },
    });
    const worker = new Worker(new URL('../../workers/sam.worker.ts', import.meta.url), {
      type: 'module',
    });
    try {
      const tile = await v.readLevel0Region(
        sam.roi.x,
        sam.roi.y,
        sam.roi.width,
        sam.roi.height,
        inW,
        inH
      );
      const api = Comlink.wrap<SamApi>(worker);
      const res = (await api.encode({
        kind: 'encode',
        manifest: sam.manifest,
        encoderBytes: sam.encoderBytes,
        ...(sam.encoderExternalData ? { encoderExternalData: sam.encoderExternalData } : {}),
        pixels: new Uint8Array(tile.rgba.buffer, tile.rgba.byteOffset, tile.rgba.byteLength),
        inputMode: 'rgb',
        width: tile.width,
        height: tile.height,
      })) as SamSliceEmbedding;
      setSam({ embedding: { axis: 'axial', index: 0, bytes: res.embedding }, busy: null });
      if (mode === 'off' || mode === 'roi') {
        onModeChange(sam.manifest.prompts.supports.includes('point') ? 'point' : 'box');
      }
      void appendAudit({
        kind: 'inference',
        message: `SAM encode (pathology): ${sam.roi.width} × ${sam.roi.height} px region in ${res.encodeMs.toFixed(0)} ms`,
      });
    } catch (e) {
      const err = e as Error;
      pushError(`SAM encode failed: ${err.message}`, err.stack ? { stack: err.stack } : undefined);
      setSam({ busy: null });
    } finally {
      worker.terminate();
    }
  }, [sam, viewer, setSam, pushError, mode, onModeChange]);

  const handleGenerate = useCallback(async () => {
    if (!sam.manifest || !sam.decoderBytes || !sam.embedding || !sam.roi) return;
    const [inH, inW] = sam.manifest.size.input;
    const framed = promptsToEncodedFrame(sam.prompts, sam.roi, inW);
    if (!framed.some((p) => p.kind !== 'text')) {
      pushError(
        'All prompts are outside the encoded region. Place them inside the dashed rectangle.'
      );
      return;
    }
    setSam({ busy: { stage: 'decoding', label: 'Generating mask' } });
    const worker = new Worker(new URL('../../workers/sam.worker.ts', import.meta.url), {
      type: 'module',
    });
    try {
      const api = Comlink.wrap<SamApi>(worker);
      const res = (await api.decode({
        kind: 'decode',
        manifest: sam.manifest,
        decoderBytes: sam.decoderBytes,
        ...(sam.decoderExternalData ? { decoderExternalData: sam.decoderExternalData } : {}),
        embedding: sam.embedding.bytes,
        prompts: framed,
        width: inW,
        height: inH,
      })) as SamMaskResult;
      setSam({
        preview: {
          mask: res.mask,
          width: res.width,
          height: res.height,
          score: res.score,
          sliceIndex: 0,
        },
        busy: null,
      });
      void appendAudit({
        kind: 'inference',
        message: `SAM decode (pathology): predicted IoU ${(res.score * 100).toFixed(0)}% in ${res.decodeMs.toFixed(0)} ms`,
      });
    } catch (e) {
      const err = e as Error;
      pushError(`SAM decode failed: ${err.message}`, err.stack ? { stack: err.stack } : undefined);
      setSam({ busy: null });
    } finally {
      worker.terminate();
    }
  }, [sam, setSam, pushError]);

  const handleCommit = useCallback(() => {
    if (!sam.preview || !sam.roi) return;
    onCommit({
      mask: sam.preview.mask,
      width: sam.preview.width,
      height: sam.preview.height,
      roi: { ...sam.roi },
      modelName: sam.modelName ?? 'SAM',
      prompts: sam.prompts,
    });
    setSam({ preview: null, prompts: [] });
  }, [sam, onCommit, setSam]);

  const handleUnload = useCallback(() => {
    setSam({
      modelLoaded: false,
      modelName: null,
      manifest: null,
      encoderBytes: null,
      decoderBytes: null,
      encoderExternalData: null,
      decoderExternalData: null,
      embedding: null,
      preview: null,
      prompts: [],
      roi: null,
      busy: null,
    });
    onModeChange('off');
  }, [setSam, onModeChange]);

  const handleAddText = useCallback(() => {
    if (!textValue.trim()) return;
    useAppStore.getState().addSamPathologyPrompt({ kind: 'text', value: textValue.trim() });
    setTextValue('');
  }, [textValue]);

  const supports = sam.manifest?.prompts.supports ?? [];

  return (
    <div className="space-y-2.5 text-xs">
      {sam.busy ? <BusyView busy={sam.busy} /> : null}

      {!sam.modelLoaded && !sam.busy && !customForm ? (
        <div className="space-y-2">
          <p className="text-slate-600 dark:text-slate-300">
            Segment Anything for interactive outlining. Download a checkpoint once; it is cached in
            the browser and runs on this device.
          </p>
          <div className="grid grid-cols-1 gap-1.5">
            {PRESET_SAM_MODELS.map((preset) => {
              const mb = (preset.approxBytesEncoder + preset.approxBytesDecoder) / (1024 * 1024);
              const byo = preset.manifest.encoder.url === null;
              return (
                <Button
                  key={preset.id}
                  variant="outline"
                  size="sm"
                  className="justify-between gap-1.5"
                  onClick={() => handlePreset(preset.id)}
                  title={
                    byo
                      ? 'Enter the encoder and decoder URLs'
                      : `Download about ${mb.toFixed(0)} MB`
                  }
                >
                  <span className="flex items-center gap-1.5">
                    {byo ? (
                      <LinkIcon className="h-3.5 w-3.5" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    {preset.manifest.name}
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {byo ? 'your URL' : `${mb.toFixed(0)} MB`} · {preset.manifest.license}
                  </span>
                </Button>
              );
            })}
            <Button
              variant="outline"
              size="sm"
              className="justify-start gap-1.5"
              onClick={() => setCustomForm({ name: 'My SAM', encoderUrl: '', decoderUrl: '' })}
            >
              <LinkIcon className="h-3.5 w-3.5" /> Custom URL
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="justify-start gap-1.5"
              onClick={handlePickLocal}
            >
              <FolderOpen className="h-3.5 w-3.5" /> Local manifest and ONNX files
            </Button>
          </div>
          <p className="text-[10px] text-slate-500 dark:text-slate-400">
            Compatible exports and the manifest format:{' '}
            <ExternalLink href={SAM_DOC_URL} className="underline">
              docs/SAM.md
            </ExternalLink>
          </p>
        </div>
      ) : null}

      {customForm && !sam.busy ? (
        <CustomUrlForm
          value={customForm}
          onChange={(patch) => setCustomForm((prev) => (prev ? { ...prev, ...patch } : prev))}
          onSubmit={handleCustomSubmit}
          onCancel={() => setCustomForm(null)}
        />
      ) : null}

      {sam.modelLoaded && !sam.busy ? (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2 py-1 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex min-w-0 items-center gap-1.5" data-testid="pathology-sam-model">
              <Sparkles className="h-3 w-3 shrink-0 text-tamias-accent" />
              <span className="truncate text-[11px]">{sam.modelName ?? 'SAM'}</span>
              {sam.embedding ? (
                <span className="text-[10px] text-emerald-700 dark:text-emerald-400">
                  region encoded
                </span>
              ) : null}
            </div>
            <button
              type="button"
              onClick={handleUnload}
              aria-label="Unload SAM model"
              title="Unload SAM model"
              className="rounded p-1 text-slate-400 hover:bg-red-100 hover:text-red-600"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>

          {!hasSlide ? (
            <p className="text-slate-500">Load a slide to use SAM.</p>
          ) : (
            <>
              <Step n={1} title="Region">
                <div className="flex items-center gap-1.5">
                  <select
                    value={roiSize}
                    onChange={(e) => onRoiSizeChange(Number(e.target.value))}
                    aria-label="Region size"
                    className="rounded border border-slate-300 bg-white px-1.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                  >
                    {[512, 1024, 2048, 4096, 8192].map((s) => (
                      <option key={s} value={s}>
                        {s} px
                      </option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    variant={mode === 'roi' ? 'ink' : 'outline'}
                    onClick={() => onModeChange(mode === 'roi' ? 'off' : 'roi')}
                    className="flex-1 gap-1.5"
                    aria-pressed={mode === 'roi'}
                  >
                    <Crop className="h-3.5 w-3.5" />
                    {mode === 'roi' ? 'Click the slide' : 'Place region'}
                  </Button>
                </div>
                <p className="text-[10px] text-slate-500">
                  {sam.roi
                    ? `Region at (${sam.roi.x}, ${sam.roi.y}), ${sam.roi.width} × ${sam.roi.height} px, encoded at ${sam.manifest?.size.input[1] ?? 1024} px.`
                    : 'Larger regions cover more tissue at lower detail.'}
                </p>
                {sam.roi && !sam.embedding ? (
                  <Button size="sm" variant="ink" onClick={handleEncode} className="w-full gap-1.5">
                    <Wand2 className="h-3.5 w-3.5" /> Encode region
                  </Button>
                ) : null}
              </Step>

              {sam.embedding ? (
                <Step n={2} title="Prompts">
                  <div className="grid grid-cols-4 gap-1">
                    <ModeButton
                      label="Pan"
                      icon={<Hand />}
                      active={mode === 'off'}
                      onClick={() => onModeChange('off')}
                    />
                    {supports.includes('point') ? (
                      <ModeButton
                        label="Point"
                        icon={<MousePointerClick />}
                        active={mode === 'point'}
                        onClick={() => onModeChange('point')}
                      />
                    ) : null}
                    {supports.includes('box') ? (
                      <ModeButton
                        label="Box"
                        icon={<Square />}
                        active={mode === 'box'}
                        onClick={() => onModeChange('box')}
                      />
                    ) : null}
                    {supports.includes('text') ? (
                      <ModeButton
                        label="Text"
                        icon={<TypeIcon />}
                        active={mode === 'text'}
                        onClick={() => onModeChange('text')}
                      />
                    ) : null}
                  </div>
                  {mode === 'point' ? (
                    <p className="text-[10px] text-slate-500">
                      Click to include.
                      {sam.manifest?.prompts.expectsNegativePoints
                        ? ' Shift-click to exclude.'
                        : ''}
                    </p>
                  ) : null}
                  {mode === 'box' ? (
                    <p className="text-[10px] text-slate-500">Drag a box around the structure.</p>
                  ) : null}
                  {mode === 'text' ? (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={textValue}
                        onChange={(e) => setTextValue(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && handleAddText()}
                        placeholder="e.g. gland"
                        aria-label="Text prompt"
                        className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                      />
                      <Button size="sm" variant="outline" onClick={handleAddText}>
                        Add
                      </Button>
                    </div>
                  ) : null}
                  {sam.prompts.length > 0 ? (
                    <ul className="space-y-1" aria-label="SAM prompts">
                      {sam.prompts.map((p, i) => (
                        <li
                          key={i}
                          className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] dark:border-slate-800 dark:bg-slate-900"
                        >
                          <span className="min-w-0 truncate font-mono text-slate-600 dark:text-slate-300">
                            {describePrompt(p)}
                          </span>
                          <button
                            type="button"
                            onClick={() => removePrompt(i)}
                            aria-label={`Remove prompt ${i + 1}`}
                            className="rounded p-0.5 text-slate-400 hover:bg-red-100 hover:text-red-600"
                          >
                            <XIcon className="h-3 w-3" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <div className="flex gap-1.5">
                    <Button
                      size="sm"
                      variant="ink"
                      onClick={handleGenerate}
                      disabled={sam.prompts.length === 0}
                      className="flex-1 gap-1.5"
                    >
                      <Sparkles className="h-3.5 w-3.5" /> Generate mask
                    </Button>
                    {sam.prompts.length > 0 ? (
                      <Button size="sm" variant="outline" onClick={clearPrompts}>
                        Clear
                      </Button>
                    ) : null}
                  </div>
                </Step>
              ) : null}

              {sam.preview ? (
                <div className="space-y-1.5 rounded border border-sky-300 bg-sky-50 p-2 dark:border-sky-800 dark:bg-sky-950">
                  <div
                    className="text-[11px] text-sky-900 dark:text-sky-200"
                    data-testid="pathology-sam-preview"
                  >
                    Preview shown in blue. Predicted IoU {(sam.preview.score * 100).toFixed(0)}%.
                  </div>
                  <div className="flex gap-1.5">
                    <Button
                      size="sm"
                      variant="ink"
                      onClick={handleCommit}
                      className="flex-1 gap-1.5"
                    >
                      <Check className="h-3.5 w-3.5" /> Keep mask
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setSam({ preview: null })}
                      className="flex-1 gap-1.5"
                    >
                      <XIcon className="h-3.5 w-3.5" /> Discard
                    </Button>
                  </div>
                </div>
              ) : null}

              {committed ? (
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                  <span>Kept mask shown in green. Export it from the Export panel.</span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onCommit(null)}
                    className="h-6 shrink-0 text-[11px]"
                  >
                    Remove
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function toOverlay(
  mask: Uint8Array,
  width: number,
  height: number,
  roi: { x: number; y: number; width: number; height: number },
  color: string
) {
  const labels = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) labels[i] = mask[i] ? 1 : 0;
  return {
    rgba: labelBufferToRgba(labels, { 1: color }, 'labels', 150),
    width,
    height,
    level0: { ...roi },
    opacity: 1,
  };
}

function describePrompt(p: SamPrompt): string {
  if (p.kind === 'point') {
    return `${p.label === 1 ? 'include' : 'exclude'} (${Math.round(p.xy[0])}, ${Math.round(p.xy[1])})`;
  }
  if (p.kind === 'box') return `box (${p.xyxy.map((n) => Math.round(n)).join(', ')})`;
  return `text "${p.value}"`;
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500">
        {n}. {title}
      </div>
      {children}
    </div>
  );
}

function ModeButton({
  label,
  icon,
  active,
  onClick,
}: {
  label: string;
  icon: React.ReactElement;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      size="sm"
      variant={active ? 'ink' : 'outline'}
      onClick={onClick}
      aria-pressed={active}
      className="h-auto justify-center gap-1 px-1 py-1.5 text-[11px] [&>svg]:h-3.5 [&>svg]:w-3.5"
    >
      {icon}
      <span className="truncate">{label}</span>
    </Button>
  );
}

function BusyView({
  busy,
}: {
  busy: NonNullable<ReturnType<typeof useAppStore.getState>['samPathology']['busy']>;
}) {
  const pct =
    busy.stage === 'fetching' && busy.bytesTotal
      ? Math.round((busy.bytesLoaded / busy.bytesTotal) * 100)
      : -1;
  return (
    <div
      className="space-y-1.5 rounded border border-blue-200 bg-blue-50 p-2 dark:border-blue-900 dark:bg-blue-950"
      role="status"
    >
      <div className="text-[11px] font-medium text-blue-900 dark:text-blue-200">{busy.label}</div>
      {pct >= 0 ? (
        <Progress value={pct} />
      ) : (
        <div className="h-2 w-full animate-pulse rounded-full bg-blue-200" />
      )}
      {busy.stage === 'fetching' ? (
        <div className="text-[10px] tabular-nums text-blue-800/70 dark:text-blue-200/60">
          {(busy.bytesLoaded / (1024 * 1024)).toFixed(1)} MB
          {busy.bytesTotal ? ` of ${(busy.bytesTotal / (1024 * 1024)).toFixed(1)} MB` : ''}
        </div>
      ) : null}
    </div>
  );
}

function CustomUrlForm({
  value,
  onChange,
  onSubmit,
  onCancel,
}: {
  value: { family?: Family; name: string; encoderUrl: string; decoderUrl: string };
  onChange(patch: { name?: string; encoderUrl?: string; decoderUrl?: string }): void;
  onSubmit(): void;
  onCancel(): void;
}) {
  const ok = value.name.trim() && value.encoderUrl.trim() && value.decoderUrl.trim();
  const input =
    'w-full rounded border border-slate-300 bg-white px-2 py-1 text-[11px] focus:border-tamias-accent focus:outline-none dark:border-slate-700 dark:bg-slate-950';
  return (
    <div className="space-y-2 rounded border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-slate-900">
      <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500">
        {value.family === 'sam3' ? 'SAM 3 from your URLs' : 'Custom SAM URLs'}
      </div>
      <label className="block space-y-0.5">
        <span className="text-[11px] text-slate-600 dark:text-slate-300">Name</span>
        <input
          type="text"
          value={value.name}
          onChange={(e) => onChange({ name: e.target.value })}
          className={input}
        />
      </label>
      <label className="block space-y-0.5">
        <span className="text-[11px] text-slate-600 dark:text-slate-300">Encoder ONNX URL</span>
        <input
          type="url"
          value={value.encoderUrl}
          onChange={(e) => onChange({ encoderUrl: e.target.value })}
          placeholder="https://huggingface.co/.../vision_encoder.onnx"
          spellCheck={false}
          className={`${input} font-mono`}
        />
      </label>
      <label className="block space-y-0.5">
        <span className="text-[11px] text-slate-600 dark:text-slate-300">Decoder ONNX URL</span>
        <input
          type="url"
          value={value.decoderUrl}
          onChange={(e) => onChange({ decoderUrl: e.target.value })}
          placeholder="https://huggingface.co/.../prompt_encoder_mask_decoder.onnx"
          spellCheck={false}
          className={`${input} font-mono`}
        />
      </label>
      <div className="flex gap-1.5">
        <Button
          size="sm"
          variant="ink"
          onClick={onSubmit}
          disabled={!ok}
          className="flex-1 gap-1.5"
        >
          <Download className="h-3.5 w-3.5" /> Download and load
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel} className="flex-1">
          Cancel
        </Button>
      </div>
    </div>
  );
}
