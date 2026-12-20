import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Comlink from 'comlink';
import { Sparkles, Download, Trash2, X as XIcon, Wand2, Check, Undo2, Redo2 } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import { useHfTokenStore } from '../lib/state/hf-token';
import { useSmoothedProgress, useThrottledBusy } from '../lib/ui/useThrottledBusy';
import { Section } from './ui/Panel';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';
import { Progress } from './ui/Progress';
import type { SamPrompt, SamMaskResult, SamSliceEmbedding, SamManifest } from '../lib/sam/types';
import type { SamBusy } from '../lib/state/store';
import type { SamApi } from '../workers/sam.worker';
import { ExternalLink } from './ExternalLink';
import { SamModelChooser } from './SamModelChooser';
import {
  PRESET_SAM_MODELS,
  loadSamModel,
  buildCustomSamManifest,
  type SamLoadProgress,
} from '../lib/sam/loader';
import { pickFile } from '../lib/fs/filesystem';
import { appendAudit } from '../lib/fs/audit';
import { ohifBridge } from '../lib/ohif/instance';
import { ensureStudyDisplayed } from '../lib/ohif/session';
import type { OhifVolume, SegmentSpec } from '../lib/ohif/bridge-core';
import {
  extractPlane,
  insertPlane,
  neighbourPlanes,
  planeSize,
  promptsOnPlane,
  type PlanePrompt,
  type ViewPlane,
} from '../lib/ohif/planes';
import { watchWorker } from '../lib/diagnostics/crash-log';
import { useLabelSchemaStore } from '../lib/labels/store';
import { annotationList, chosenLabelValue, orderedLabels, segmentLabel } from '../lib/labels/lists';
import type { SchemaLabel } from '../lib/labels/schema';
import { LabelListChooser } from './LabelListChooser';
import {
  formatMegabytes,
  labelIndexForKey,
  nextStructureValue,
  previewColor,
  propagationText,
  structureColor,
  structureName,
} from '../lib/sam/annotate';
import { KEEP_MODE, keptMask } from '../lib/sam/overwrite';
import { TimeLeftTracker } from '../lib/ui/time-left';

const SAM_DOC_URL = 'https://github.com/ArioMoniri/semikap/blob/main/docs/SAM.md';

/** The name of the one segmentation SAM annotate keeps its structures in, per series. */
const WORKING_NAME = 'SAM annotation';

/** Wait after the last change of a prompt in the viewer before the preview is worked out again. */
const PREVIEW_DEBOUNCE_MS = 250;

/** One plane of a volume (voxel order), or null when it is outside the volume. */
function planeSlice(vol: OhifVolume, plane: ViewPlane) {
  if (plane.index < 0 || plane.index >= vol.dims[plane.axis]) return null;
  return { ...extractPlane(vol, plane), index: plane.index };
}

/** The plane an embedding / preview was computed on. */
function planeOf(p: { axis: ViewPlane['orientation']; voxelAxis?: ViewPlane['axis'] }, index: number): ViewPlane {
  return { axis: p.voxelAxis ?? 2, index, orientation: p.axis };
}

const PLANE_NAME: Record<ViewPlane['orientation'], string> = { axial: 'Axial', coronal: 'Coronal', sagittal: 'Sagittal' };

/**
 * SAM (Segment Anything) panel.
 *
 * Three states (driven by `sam.modelLoaded` + `sam.busy`):
 *   1. No model loaded → onboarding (preset HuggingFace download + local
 *      file picker).
 *   2. Busy → what is happening, how far it is, and Cancel where it can stop.
 *   3. Ready → "Start on this slice" encodes the slice the viewer shows; from
 *      then on every prompt placed, moved or removed in the viewer updates a
 *      live preview on the image (a working layer, never exported), and Keep
 *      writes it into the chosen label of one segmentation per series.
 *
 * Works on the plane shown in OHIF's active viewport: axial, coronal or
 * sagittal (oblique views are refused). Prompts are OHIF annotations on that
 * plane, drawn with the Measurement tools in OHIF's segmentation mode: Probe
 * or Arrow (point), Rectangle / Ellipse ROI (box). Keep goes on the viewer's
 * undo history like a brush stroke: Ctrl+Z (or Undo here) takes it back.
 */
export function SamPanel() {
  const sam = useAppStore((s) => s.sam);
  /** v0.8.11 — reactively read whether a primary volume is loaded.
   *  Used to disable the SAM "Encode current slice" button when
   *  there's nothing to encode (and to show an inline hint). */
  const volumeLoaded = useAppStore((s) => !!s.volume);
  const setSam = useAppStore((s) => s.setSam);
  const pushError = useAppStore((s) => s.pushError);
  /**
   * The active profile's Hugging Face token from Settings. Empty
   * string = none; loader skips the Authorization header. Required
   * only for gated repos (Meta SAM 3 mirrors, research-licensed
   * checkpoints).
   */
  const huggingfaceToken = useHfTokenStore((s) => s.token);
  /**
   * v0.8.2 — user-chosen download folder. When set, model downloads
   * go to `<folder>/sam-cache/` instead of the invisible OPFS cache.
   * The loader returns `writePaths` we surface in the model-loaded
   * chip so the user sees exactly where the files landed.
   */
  const modelDownloadDir = useAppStore((s) => s.prefs.modelDownloadDirHandle);

  /**
   * The annotation list (chosen here, #94) names and colours new segments;
   * without one, "SAM mask" in the chosen colour. Scoring is not affected.
   */
  const labelList = useLabelSchemaStore((s) => annotationList(s.record));
  const [chosen, setChosen] = useState<{ listId: string; value: number } | null>(null);
  const labelValue = chosenLabelValue(labelList, chosen);
  const setLabelValue = useCallback(
    (value: number | null) => setChosen(labelList && value !== null ? { listId: labelList.id, value } : null),
    [labelList]
  );
  /** Pixel data of the displayed series, read once per series. */
  const volRef = useRef<OhifVolume | null>(null);
  const loadVolume = useCallback(async (): Promise<OhifVolume> => {
    // Re-resolves the series if OHIF reloaded, or reopens the study.
    const v = await ensureStudyDisplayed();
    if (volRef.current?.displaySetInstanceUID !== v.displaySetInstanceUID) {
      volRef.current = await ohifBridge.getVolume(v.displaySetInstanceUID);
    }
    return volRef.current;
  }, []);
  /**
   * v0.7.9 — capture the last download attempt so we can surface a
   * one-tap "Retry" button when the fetch fails. The user reported
   * `cas-bridge.xethub.hf.co` CSP blocks (now patched separately in
   * the meta CSP + tauri.conf.json) and asked for "a retry button or
   * better handling" for download failures. Setting this on every
   * preset/custom-URL invocation lets the OnboardingView render a
   * highlighted retry button when it's non-null.
   */
  const [lastDownload, setLastDownload] = useState<
    | { kind: 'preset'; presetId: string }
    | { kind: 'custom'; family?: 'sam' | 'sam2' | 'sam3' | 'medsam' }
    | null
  >(null);
  /**
   * Inline BYO/Custom URL panel state. The previous v0.7.1 flow used three
   * synchronous `window.prompt()` calls — Tauri WKWebView (macOS) silently
   * blocks `prompt()` so the dialog never appeared and the buttons looked
   * dead. Replaced with an in-component slide-down form that lives inside
   * the SAM card. `customUrlForm.family` carries SAM 3's text-prompt flag
   * so the resulting manifest gets `expectsText: true`.
   */
  const [customUrlForm, setCustomUrlForm] = useState<{
    open: boolean;
    family?: 'sam' | 'sam2' | 'sam3' | 'medsam';
    name: string;
    encoderUrl: string;
    decoderUrl: string;
  }>({ open: false, name: '', encoderUrl: '', decoderUrl: '' });

  const handleDownloadPreset = useCallback(
    async (presetId: string) => {
      const preset = PRESET_SAM_MODELS.find((p) => p.id === presetId);
      if (!preset) return;
      // v0.7.9 — remember the attempt so the Retry button can replay
      // it on failure.
      setLastDownload({ kind: 'preset', presetId });
      // The "SAM 3 (bring-your-own URL)" preset has null URLs by design;
      // route it to the Custom URL onboarding flow so the user pastes their
      // own HuggingFace links. The BYO entry stays as a permanent escape
      // hatch even after community SAM 3 mirrors land — it lets users
      // point Tamias at any compatible ONNX export without an app rebuild.
      if (preset.manifest.encoder.url === null) {
        await runCustomUrlFlow(preset.manifest.family);
        return;
      }
      // The Download button label already shows the size + license, and
      // each download writes to OPFS so the user can re-use it offline.
      // Removed the synchronous window.confirm() dialog — Tauri WebViews
      // (macOS WKWebView in particular) block synchronous confirm() so
      // the dialog never appeared and the button looked broken. Trusting
      // the explicit click; cancel via the Cancel button on the busy banner.
      try {
        setSam({
          busy: { stage: 'fetching', label: 'Downloading encoder…', bytesLoaded: 0 },
        });
        const bytes = await loadSamModel(
          preset.manifest,
          (p: SamLoadProgress) => {
            setSam({
              busy: {
                stage: 'fetching',
                label:
                  p.stage === 'encoder'
                    ? 'Downloading encoder…'
                    : p.stage === 'encoder-data'
                    ? 'Downloading encoder weights (sidecar)…'
                    : p.stage === 'decoder'
                    ? 'Downloading decoder…'
                    : p.stage === 'decoder-data'
                    ? 'Downloading decoder weights (sidecar)…'
                    : p.stage === 'verify'
                    ? 'Verifying…'
                    : p.stage === 'cache'
                    ? // v0.8.2 — accurate label depending on whether
                      // the user picked a download folder.
                      modelDownloadDir
                      ? `Saving to ${modelDownloadDir.name}/sam-cache…`
                      : 'Saving to browser storage…'
                    : 'Done',
                bytesLoaded: p.bytesLoaded,
                ...(p.bytesTotal !== undefined ? { bytesTotal: p.bytesTotal } : {}),
              },
            });
          },
          // v0.8.0 — HF token + v0.8.2 — user-chosen download dir.
          { huggingfaceToken, downloadDir: modelDownloadDir }
        );
        setSam({
          modelLoaded: true,
          modelName: preset.manifest.name,
          manifest: preset.manifest,
          encoderBytes: bytes.encoderBytes,
          decoderBytes: bytes.decoderBytes,
          // v0.8.0 — store external-data sidecars so the worker can pass
          // them to ORT-Web on every encode / decode call.
          encoderExternalData: bytes.encoderExternalData ?? null,
          decoderExternalData: bytes.decoderExternalData ?? null,
          embedding: null,
          preview: null,
          prompts: [],
          busy: null,
        });
        // v0.7.9 — clear the retry chip on success.
        setLastDownload(null);
        void appendAudit({
          kind: 'export',
          message: `SAM model loaded: ${preset.manifest.name}`,
          details: { family: preset.manifest.family, license: preset.manifest.license },
        });
      } catch (e) {
        const err = e as Error;
        pushError(`SAM download failed: ${err.message}`, err.stack ? { stack: err.stack } : undefined);
        setSam({ busy: null });
      }
    },
    // `runCustomUrlFlow` is intentionally omitted: it's declared below and
    // also memoised on `[setSam, pushError]`, so adding it would create a
    // declaration-order forward-reference without any behavioural change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setSam, pushError, huggingfaceToken, modelDownloadDir]
  );

  /**
   * Phase F — Custom URL onboarding. v0.7.2: replaced the three-step
   * `window.prompt()` flow with an in-component form (`customUrlForm`)
   * because Tauri WKWebView blocks synchronous `prompt()` and the
   * BYO/Custom URL buttons looked dead. `runCustomUrlFlow` now just
   * toggles the form open; `submitCustomUrlForm` runs the actual load
   * pipeline once the user clicks Submit.
   */
  const runCustomUrlFlow = useCallback(
    (family?: 'sam' | 'sam2' | 'sam3' | 'medsam') => {
      setCustomUrlForm({
        open: true,
        ...(family ? { family } : {}),
        name: family === 'sam3' ? 'SAM 3' : 'My SAM',
        encoderUrl: '',
        decoderUrl: '',
      });
    },
    []
  );

  const closeCustomUrlForm = useCallback(() => {
    setCustomUrlForm({ open: false, name: '', encoderUrl: '', decoderUrl: '' });
  }, []);

  const submitCustomUrlForm = useCallback(
    async () => {
      const { name, encoderUrl, decoderUrl, family } = customUrlForm;
      if (!name.trim() || !encoderUrl.trim() || !decoderUrl.trim()) {
        pushError('Custom SAM URL: name, encoder URL and decoder URL are all required.');
        return;
      }
      const manifest = buildCustomSamManifest({
        name: name.trim(),
        encoderUrl: encoderUrl.trim(),
        decoderUrl: decoderUrl.trim(),
        ...(family ? { family } : {}),
        expectsText: family === 'sam3',
      });
      // v0.7.9 — track for Retry. The Custom-URL flow can't be replayed
      // verbatim (the form state is gone after closeCustomUrlForm), so
      // Retry just reopens the form pre-filled with the same family
      // hint; the user re-confirms the URLs.
      setLastDownload({ kind: 'custom', ...(family ? { family } : {}) });
      closeCustomUrlForm();
      try {
        setSam({
          busy: { stage: 'fetching', label: 'Downloading encoder…', bytesLoaded: 0 },
        });
        const bytes = await loadSamModel(
          manifest,
          (p: SamLoadProgress) => {
            setSam({
              busy: {
                stage: 'fetching',
                label:
                  p.stage === 'encoder'
                    ? 'Downloading encoder…'
                    : p.stage === 'encoder-data'
                    ? 'Downloading encoder weights (sidecar)…'
                    : p.stage === 'decoder'
                    ? 'Downloading decoder…'
                    : p.stage === 'decoder-data'
                    ? 'Downloading decoder weights (sidecar)…'
                    : p.stage === 'verify'
                    ? 'Verifying…'
                    : p.stage === 'cache'
                    ? modelDownloadDir
                      ? `Saving to ${modelDownloadDir.name}/sam-cache…`
                      : 'Saving to browser storage…'
                    : 'Done',
                bytesLoaded: p.bytesLoaded,
                ...(p.bytesTotal !== undefined ? { bytesTotal: p.bytesTotal } : {}),
              },
            });
          },
          // v0.8.0 — HF token + v0.8.2 — user-chosen download dir.
          { huggingfaceToken, downloadDir: modelDownloadDir }
        );
        setSam({
          modelLoaded: true,
          modelName: name.trim(),
          manifest,
          encoderBytes: bytes.encoderBytes,
          decoderBytes: bytes.decoderBytes,
          encoderExternalData: bytes.encoderExternalData ?? null,
          decoderExternalData: bytes.decoderExternalData ?? null,
          embedding: null,
          preview: null,
          prompts: [],
          busy: null,
        });
        setLastDownload(null);
        void appendAudit({
          kind: 'export',
          message: `SAM model loaded (custom URL): ${name.trim()}`,
          details: { family: manifest.family },
        });
      } catch (e) {
        const err = e as Error;
        pushError(
          `SAM custom-URL load failed: ${err.message}`,
          err.stack ? { stack: err.stack } : undefined
        );
        setSam({ busy: null });
      }
    },
    [customUrlForm, closeCustomUrlForm, setSam, pushError, huggingfaceToken, modelDownloadDir]
  );

  const handlePickLocal = useCallback(async () => {
    try {
      // 1) manifest.json
      const manifestFile = await pickFile({ 'application/json': ['.json'] });
      if (!manifestFile) return;
      const text = new TextDecoder().decode(manifestFile.bytes);
      const parsed = JSON.parse(text);
      if (parsed.kind !== 'sam') {
        throw new Error('Manifest is not a SAM manifest (missing `kind: "sam"`).');
      }
      // Lightweight cast — SAM manifest schema is documented in
      // src/lib/sam/types.ts and docs/SAM.md. Full schema-validation
      // lands alongside the existing parseManifest() in a follow-up.
      const manifest = parsed as SamManifest;

      // 2) encoder.onnx
      const enc = await pickFile({ 'application/octet-stream': ['.onnx'] });
      if (!enc) return;
      // 3) decoder.onnx
      const dec = await pickFile({ 'application/octet-stream': ['.onnx'] });
      if (!dec) return;

      setSam({
        modelLoaded: true,
        modelName: manifest.name ?? 'SAM (local)',
        manifest,
        encoderBytes: enc.bytes,
        decoderBytes: dec.bytes,
        // v0.8.0 — local picks don't carry external-data sidecars (the
        // user would need to pick three files instead of two; deferred
        // until SAM 3 BYO-from-disk is asked for explicitly).
        encoderExternalData: null,
        decoderExternalData: null,
        embedding: null,
        preview: null,
        prompts: [],
        busy: null,
      });
      void appendAudit({
        kind: 'export',
        message: `SAM model loaded from disk: ${manifest.name ?? 'unnamed'}`,
      });
    } catch (e) {
      pushError(`SAM load failed: ${(e as Error).message}`);
    }
  }, [setSam, pushError]);

  /* ------------------------------------------------------------------
   * The SAM worker: one for the loaded model, kept between encode and
   * decode calls (its sessions are cached inside it), stopped on Cancel of
   * an encode, on unload and when the panel goes away.
   * ------------------------------------------------------------------ */
  const workerRef = useRef<{ worker: Worker; api: Comlink.Remote<SamApi> } | null>(null);
  const samApi = useCallback(() => {
    if (!workerRef.current) {
      const worker = watchWorker(new Worker(new URL('../workers/sam.worker.ts', import.meta.url), { type: 'module' }), 'sam');
      workerRef.current = { worker, api: Comlink.wrap<SamApi>(worker) };
    }
    return workerRef.current.api;
  }, []);
  const stopWorker = useCallback(() => {
    workerRef.current?.worker.terminate();
    workerRef.current = null;
  }, []);

  /** The encode or propagation running now, so Cancel can stop it. */
  const runRef = useRef<Run | null>(null);
  const [note, setNote] = useState<string | null>(null);

  /* ------------------------- Live preview (#127) ------------------------- */
  /** The prompts on the started plane, with the ids of their marks in the viewer. */
  const [planePrompts, setPlanePrompts] = useState<PlanePrompt[]>([]);
  /** The preview layer in the viewer (a scratch segmentation) and the plane it shows. */
  const previewRef = useRef<{ id: string; axis: number; index: number } | null>(null);
  /** Prompts the preview on show was made from, so an unchanged set is not decoded again. */
  const decodedKey = useRef<string | null>(null);
  const decoding = useRef(false);
  const decodeAgain = useRef(false);
  const [updating, setUpdating] = useState(false);

  /* -------------------- The working segmentation (#153) ------------------- */
  const workingRef = useRef<{ id: string; displaySetInstanceUID: string; listId: string | null } | null>(null);
  /** Segments of the working segmentation, as the viewer lists them now. */
  const [structures, setStructures] = useState<{ index: number; label: string }[]>([]);
  /** Without a label list: the structure Keep writes into, or 'new' for the next one. */
  const [chosenStructure, setChosenStructure] = useState<number | 'new'>('new');
  /** Without a label list: the name the next new structure takes. */
  const [newName, setNewName] = useState('');
  /** The last mask kept, so Propagate can start from it after Keep. */
  const [lastKept, setLastKept] = useState<KeptMask | null>(null);
  const [kept, setKept] = useState(false);
  /** Read aloud when the label changes (keys 1 to 9). */
  const [announcement, setAnnouncement] = useState('');

  const readStructures = useCallback(() => {
    const w = workingRef.current;
    const seg = w ? ohifBridge.listSegmentations().find((s) => s.segmentationId === w.id) : undefined;
    if (w && !seg) workingRef.current = null;
    setStructures(seg ? seg.segments : []);
  }, []);
  useEffect(() => {
    readStructures();
    if (!sam.modelLoaded) return;
    return ohifBridge.subscribe((e) => {
      if (e.type === 'segmentations-changed') readStructures();
    });
  }, [sam.modelLoaded, readStructures]);
  // Another label list chosen in Segment: its values mean other labels, so a new working segmentation.
  useEffect(() => {
    if (workingRef.current && workingRef.current.listId !== (labelList?.id ?? null)) {
      workingRef.current = null;
      setStructures([]);
      setLastKept(null);
      setKept(false);
    }
  }, [labelList?.id]);

  const nextValue = nextStructureValue(structures);
  /** The segment Keep writes into: the chosen label of the list, or the chosen (or next) structure. */
  const target: SegmentSpec = useMemo(() => {
    const fromList = labelList ? segmentLabel(labelList, labelValue) : null;
    if (labelList && fromList) {
      return { index: fromList.value, label: fromList.label, color: fromList.color, labelListId: labelList.id, labelValue: fromList.value };
    }
    const existing = chosenStructure === 'new' ? undefined : structures.find((s) => s.index === chosenStructure);
    if (existing) return { index: existing.index, label: existing.label, color: structureColor(existing.index) };
    return { index: nextValue, label: newName.trim() || structureName(nextValue), color: structureColor(nextValue) };
  }, [labelList, labelValue, chosenStructure, structures, nextValue, newName]);

  /** Colours on show or about to be: the preview takes another one (F-05). */
  const usedColors = useMemo(() => {
    const list = labelList ? orderedLabels(labelList).map((l) => l.color) : structures.map((s) => structureColor(s.index));
    return [target.color ?? '', ...list];
  }, [labelList, structures, target.color]);
  const usedColorsRef = useRef(usedColors);
  usedColorsRef.current = usedColors;

  const dropPreview = useCallback(() => {
    const cur = previewRef.current;
    previewRef.current = null;
    decodedKey.current = null;
    if (!cur) return;
    try {
      ohifBridge.removeSegmentation(cur.id);
    } catch {
      /* the viewer restarted: the layer went with it */
    }
  }, []);

  /** Draw `mask` on `plane` as the preview layer: the same layer while the plane is the same. */
  const showPreview = useCallback(async (vol: OhifVolume, plane: ViewPlane, mask: Uint8Array) => {
    const cur = previewRef.current;
    if (cur && cur.axis === plane.axis && cur.index === plane.index) {
      try {
        await ohifBridge.writePlaneIntoSegmentation({ segmentationId: cur.id, segmentValue: 1, plane, mask, mode: 'replace' });
        return;
      } catch {
        /* removed in the viewer: drawn again below */
      }
    }
    dropPreview();
    const full = new Uint8Array(vol.dims[0] * vol.dims[1] * vol.dims[2]);
    insertPlane(full, vol.dims, plane, mask);
    const id = await ohifBridge.writeLabelmap({
      labels: full,
      dims: vol.dims,
      name: 'Preview',
      segments: [{ index: 1, label: 'Preview', color: previewColor(usedColorsRef.current) }],
      scratch: true,
      displaySetInstanceUID: vol.displaySetInstanceUID,
    });
    previewRef.current = { id, axis: plane.axis, index: plane.index };
  }, [dropPreview]);

  const updatePreview = useCallback(async () => {
    const s = useAppStore.getState().sam;
    const emb = s.embedding;
    if (!emb || !s.manifest || !s.decoderBytes) return;
    const plane = planeOf(emb, emb.index);
    let vol: OhifVolume;
    let on: PlanePrompt[];
    try {
      vol = await loadVolume();
      on = promptsOnPlane(await ohifBridge.listPrompts(vol.displaySetInstanceUID), plane);
    } catch {
      return; // the viewer is restarting; the next change reads again
    }
    if (useAppStore.getState().sam.embedding !== emb) return;
    setPlanePrompts(on);
    setSam({ prompts: on.map((p) => p.prompt) });
    // A box prompt is a prompt, not a measurement: no statistics over the image (F-36).
    const boxes = on.filter((p) => p.kind === 'box').map((p) => p.uid);
    if (boxes.length) ohifBridge.hideAnnotationText(boxes);
    const key = JSON.stringify(on.map((p) => p.prompt));
    if (key === decodedKey.current) return;
    if (on.length === 0) {
      dropPreview();
      decodedKey.current = key;
      setSam({ preview: null });
      return;
    }
    const slice = planeSlice(vol, plane);
    if (!slice) return;
    try {
      const res = (await samApi().decode({
        kind: 'decode',
        manifest: s.manifest,
        decoderBytes: s.decoderBytes,
        ...(s.decoderExternalData ? { decoderExternalData: s.decoderExternalData } : {}),
        embedding: emb.bytes,
        prompts: on.map((p) => p.prompt),
        width: slice.width,
        height: slice.height,
      })) as SamMaskResult;
      // Started again on another slice in the meantime: this mask is for the old one.
      if (useAppStore.getState().sam.embedding !== emb) return;
      await showPreview(vol, plane, res.mask);
      decodedKey.current = key;
      setSam({
        preview: {
          mask: res.mask,
          width: res.width,
          height: res.height,
          score: res.score,
          sliceIndex: slice.index,
          voxelAxis: plane.axis,
          orientation: plane.orientation,
        },
      });
    } catch (e) {
      const err = e as Error;
      pushError(`SAM decode failed: ${err.message}`, err.stack ? { stack: err.stack } : undefined);
    }
  }, [loadVolume, samApi, setSam, pushError, dropPreview, showPreview]);

  /**
   * Read the prompts on the started plane from the viewer and, when they
   * changed, decode them and draw the preview. Runs on every
   * `measurements-changed` (debounced); a change during a decode runs once
   * more after it.
   */
  const refreshPreview = useCallback(async () => {
    if (decoding.current) {
      decodeAgain.current = true;
      return;
    }
    // Until the preview matches the prompts again, Keep waits (it would keep an older mask).
    setUpdating(true);
    decoding.current = true;
    try {
      await updatePreview();
    } finally {
      decoding.current = false;
      if (decodeAgain.current) {
        decodeAgain.current = false;
        void refreshRef.current();
      } else setUpdating(false);
    }
  }, [updatePreview]);
  const refreshRef = useRef(refreshPreview);
  refreshRef.current = refreshPreview;


  // Once a slice is started: every change of a mark in the viewer updates the preview.
  useEffect(() => {
    if (!sam.embedding) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = ohifBridge.subscribe((e) => {
      if (e.type !== 'measurements-changed') return;
      setUpdating(true);
      clearTimeout(timer);
      timer = setTimeout(() => void refreshRef.current(), PREVIEW_DEBOUNCE_MS);
    });
    void refreshRef.current();
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [sam.embedding]);

  // The preview layer and the worker go with the panel.
  useEffect(
    () => () => {
      dropPreview();
      stopWorker();
    },
    [dropPreview, stopWorker]
  );

  const handleStart = useCallback(async () => {
    if (!sam.modelLoaded || !sam.manifest || !sam.encoderBytes) return;
    let slice: ReturnType<typeof planeSlice> = null;
    let plane: ViewPlane;
    try {
      const vol = await loadVolume();
      plane = await ohifBridge.getViewPlane(vol.displaySetInstanceUID);
      slice = planeSlice(vol, plane);
    } catch (e) {
      pushError(`SAM: ${(e as Error).message}`);
      return;
    }
    if (!slice) {
      pushError('No slice is displayed in the viewer.');
      return;
    }
    dropPreview();
    setPlanePrompts([]);
    setNote(null);
    const run = newRun();
    runRef.current = run;
    setSam({
      embedding: null,
      preview: null,
      prompts: [],
      busy: { stage: 'encoding', label: `Encoding ${plane.orientation} slice ${slice.index + 1}…`, startedAt: Date.now() },
    });
    try {
      const res = await Promise.race([
        samApi().encode({
          kind: 'encode',
          manifest: sam.manifest,
          encoderBytes: sam.encoderBytes,
          ...(sam.encoderExternalData ? { encoderExternalData: sam.encoderExternalData } : {}),
          // Raw values: the worker windows CT, MR and PET itself (1st to 99th percentile).
          pixels: slice.pixels,
          inputMode: 'gray',
          width: slice.width,
          height: slice.height,
        }) as Promise<SamSliceEmbedding>,
        run.stopped,
      ]);
      if (res === STOPPED) {
        setNote('Stopped. Nothing was encoded.');
        return;
      }
      setSam({ embedding: { axis: plane.orientation, voxelAxis: plane.axis, index: slice.index, bytes: res.embedding }, busy: null });
      void appendAudit({ kind: 'export', message: `SAM encode: ${plane.orientation} slice in ${res.encodeMs.toFixed(0)}ms` });
    } catch (e) {
      const err = e as Error;
      pushError(`SAM encode failed: ${err.message}`, err.stack ? { stack: err.stack } : undefined);
    } finally {
      if (runRef.current === run) runRef.current = null;
      if (useAppStore.getState().sam.busy?.stage === 'encoding') setSam({ busy: null });
    }
  }, [sam, setSam, pushError, loadVolume, samApi, dropPreview]);

  /** The working segmentation of the series (one for all structures), made on the first Keep. */
  const ensureWorking = useCallback(async (vol: OhifVolume, spec: SegmentSpec): Promise<string> => {
    const w = workingRef.current;
    const listId = labelList?.id ?? null;
    if (w && w.displaySetInstanceUID === vol.displaySetInstanceUID && w.listId === listId && ohifBridge.listSegmentations().some((s) => s.segmentationId === w.id)) {
      return w.id;
    }
    const id = await ohifBridge.writeLabelmap({
      labels: new Uint8Array(vol.dims[0] * vol.dims[1] * vol.dims[2]),
      dims: vol.dims,
      name: WORKING_NAME,
      segments: [spec],
      ...(sam.manifest ? { algorithm: { name: sam.manifest.name, version: sam.manifest.version, type: 'SEMIAUTOMATIC' as const } } : {}),
      displaySetInstanceUID: vol.displaySetInstanceUID,
    });
    workingRef.current = { id, displaySetInstanceUID: vol.displaySetInstanceUID, listId };
    return id;
  }, [labelList?.id, sam.manifest]);

  /**
   * Write masks into the target label of the working segmentation, as one
   * step of the viewer's undo history. Voxels of another label are left as
   * they are (overwrite.ts); returns how many were.
   */
  const keepPlanes = useCallback(async (vol: OhifVolume, spec: SegmentSpec, planes: { plane: ViewPlane; mask: Uint8Array }[]) => {
    const id = await ensureWorking(vol, spec);
    let skipped = 0;
    const masks = planes.map(({ plane, mask }) => {
      const current = ohifBridge.readSegmentationPlane({ segmentationId: id, plane });
      const k = keptMask(current, mask, spec.index);
      skipped += k.skipped;
      return { plane, mask: k.mask };
    });
    await ohifBridge.writePlanesIntoSegmentation({
      segmentationId: id,
      segmentValue: spec.index,
      planes: masks,
      mode: KEEP_MODE,
      segment: spec,
      origin: 'semiautomatic',
      ...(sam.manifest ? { algorithm: { name: sam.manifest.name, version: sam.manifest.version } } : {}),
    });
    readStructures();
    return skipped;
  }, [ensureWorking, readStructures, sam.manifest]);

  const handleKeep = useCallback(async () => {
    const p = useAppStore.getState().sam.preview;
    if (!p) return;
    let vol: OhifVolume;
    try {
      vol = await loadVolume();
    } catch (e) {
      pushError(`SAM: ${(e as Error).message}`);
      return;
    }
    const plane = planeOf({ axis: p.orientation ?? 'axial', voxelAxis: p.voxelAxis ?? 2 }, p.sliceIndex);
    const { width: W, height: H } = planeSize(vol.dims, plane.axis);
    if (p.width !== W || p.height !== H) {
      pushError(`The preview (${p.width}×${p.height}) does not match the slice (${W}×${H}). Start on the slice again.`);
      return;
    }
    const spec = target;
    // The prompts are used up: their marks leave the viewer first, so undo takes back the mask before them.
    ohifBridge.removeAnnotations(planePrompts.map((x) => x.uid));
    let skipped: number;
    try {
      skipped = await keepPlanes(vol, spec, [{ plane, mask: p.mask }]);
    } catch (e) {
      pushError(`SAM: ${(e as Error).message}`);
      return;
    }
    dropPreview();
    setPlanePrompts([]);
    setSam({ preview: null, prompts: [] });
    setLastKept({ plane, mask: p.mask, width: p.width, height: p.height, spec });
    setKept(true);
    if (!labelList) {
      setChosenStructure(spec.index);
      setNewName('');
    }
    setNote(
      `Kept in ${spec.label} on ${plane.orientation} slice ${plane.index + 1}.` +
        (skipped ? ` ${skipped} voxels of another label were left as they are.` : '')
    );
    void appendAudit({ kind: 'export', message: 'SAM mask kept in the working segmentation' });
  }, [loadVolume, pushError, target, planePrompts, keepPlanes, dropPreview, setSam, labelList]);

  const handleDiscard = useCallback(() => {
    dropPreview();
    // The same prompts would draw it again: Discard leaves them for an edit, and waits for one.
    decodedKey.current = JSON.stringify(planePrompts.map((p) => p.prompt));
    setSam({ preview: null });
  }, [dropPreview, planePrompts, setSam]);

  /** Clear: the prompts leave the viewer too, not only this list (F-09). */
  const handleClear = useCallback(() => {
    ohifBridge.removeAnnotations(planePrompts.map((p) => p.uid));
    setPlanePrompts([]);
    dropPreview();
    setSam({ prompts: [], preview: null });
  }, [planePrompts, dropPreview, setSam]);

  const handleRemovePrompt = useCallback(
    (i: number) => {
      const p = planePrompts[i];
      if (p) ohifBridge.removeAnnotations([p.uid]);
    },
    [planePrompts]
  );

  const handleUndo = useCallback(() => {
    if (!ohifBridge.undo()) setNote('Nothing to undo.');
    else {
      setLastKept(null);
      setNote(null);
    }
  }, []);
  const handleRedo = useCallback(() => {
    if (!ohifBridge.redo()) setNote('Nothing to redo.');
    else setNote(null);
  }, []);

  /**
   * Carry a mask to the neighbouring slices of its plane: each slice is
   * encoded and decoded with the previous slice's mask outline as a box
   * prompt, and stops in a direction once the mask is empty. Starts from
   * the preview (kept with it) or from the last mask kept. Shows slices done
   * of the total and the time left; Cancel stops after the slice under way
   * and keeps what is done. Written into the same label, as one undo step.
   */
  const handlePropagate = useCallback(
    async (radius: number) => {
      const s = useAppStore.getState().sam;
      if (!s.modelLoaded || !s.manifest || !s.encoderBytes || !s.decoderBytes) {
        pushError('Load a SAM model first.');
        return;
      }
      const fromPreview = s.preview
        ? {
            plane: planeOf({ axis: s.preview.orientation ?? 'axial', voxelAxis: s.preview.voxelAxis ?? 2 }, s.preview.sliceIndex),
            mask: s.preview.mask,
            width: s.preview.width,
            height: s.preview.height,
            spec: target,
          }
        : null;
      const start = fromPreview ?? lastKept;
      if (!start) {
        pushError('Keep a mask first.');
        return;
      }
      let vol: OhifVolume;
      try {
        vol = await loadVolume();
      } catch (e) {
        pushError(`SAM: ${(e as Error).message}`);
        return;
      }
      const initialBox = bboxOfMask(start.mask, start.width, start.height);
      if (!initialBox) {
        pushError('The mask is empty: nothing to carry to the next slices.');
        return;
      }
      if (fromPreview) {
        ohifBridge.removeAnnotations(planePrompts.map((x) => x.uid));
        dropPreview();
        setPlanePrompts([]);
        setSam({ preview: null, prompts: [] });
      }
      const order = neighbourPlanes(vol.dims, start.plane, radius);
      const planes: { plane: ViewPlane; mask: Uint8Array }[] = fromPreview ? [{ plane: start.plane, mask: start.mask }] : [];
      const run = newRun();
      runRef.current = run;
      const startedAt = Date.now();
      const label = 'Carrying the mask to the next slices';
      setNote(null);
      setSam({ busy: { stage: 'encoding', label, done: 0, total: order.length, startedAt } });
      // Each direction goes on from its own last mask, and stops at its own end.
      const boxes = new Map<number, Box | null>([
        [1, initialBox],
        [-1, initialBox],
      ]);
      let done = 0;
      let failed: string | null = null;
      try {
        const api = samApi();
        for (const z of order) {
          if (run.cancelled) break;
          const dir = z > start.plane.index ? 1 : -1;
          const box = boxes.get(dir);
          if (box) {
            const slice = planeSlice(vol, { ...start.plane, index: z });
            if (slice) {
              const enc = await api.encode({
                kind: 'encode',
                manifest: s.manifest,
                encoderBytes: s.encoderBytes,
                ...(s.encoderExternalData ? { encoderExternalData: s.encoderExternalData } : {}),
                pixels: slice.pixels,
                inputMode: 'gray',
                width: slice.width,
                height: slice.height,
              });
              const dec = await api.decode({
                kind: 'decode',
                manifest: s.manifest,
                decoderBytes: s.decoderBytes,
                ...(s.decoderExternalData ? { decoderExternalData: s.decoderExternalData } : {}),
                embedding: enc.embedding,
                prompts: [{ kind: 'box', xyxy: [box.x0, box.y0, box.x1, box.y1] }],
                width: slice.width,
                height: slice.height,
              });
              const next = bboxOfMask(dec.mask, dec.width, dec.height);
              boxes.set(dir, next);
              if (next) planes.push({ plane: { ...start.plane, index: z }, mask: dec.mask });
            }
          }
          done++;
          setSam({ busy: { stage: 'encoding', label, done, total: order.length, startedAt } });
        }
      } catch (e) {
        failed = (e as Error).message;
      } finally {
        if (runRef.current === run) runRef.current = null;
      }
      let skipped = 0;
      try {
        if (planes.length) skipped = await keepPlanes(vol, start.spec, planes);
      } catch (e) {
        failed = failed ?? (e as Error).message;
      }
      setSam({ busy: null });
      if (fromPreview) {
        setLastKept(start);
        setKept(true);
        if (!labelList) setChosenStructure(start.spec.index);
      }
      if (planes.length) setKept(true);
      const what = `${planes.length} ${planes.length === 1 ? 'slice' : 'slices'} kept in ${start.spec.label}`;
      const extra = skipped ? ` ${skipped} voxels of another label were left as they are.` : '';
      if (failed) pushError(`Carrying the mask stopped: ${failed}`);
      setNote(
        run.cancelled
          ? `Stopped after ${done} of ${order.length} slices. ${what}.${extra}`
          : `${what} (${done} of ${order.length} slices looked at).${extra}`
      );
      void appendAudit({ kind: 'export', message: `SAM mask carried to ${planes.length} slices` });
    },
    [target, lastKept, loadVolume, pushError, planePrompts, dropPreview, setSam, samApi, keepPlanes, labelList]
  );

  const handleCancel = useCallback(() => {
    const run = runRef.current;
    if (!run) return;
    run.cancel();
    // An encode is one long call into the worker: stop the worker. A propagation stops after its slice.
    const busy = useAppStore.getState().sam.busy;
    if (busy?.stage === 'encoding' && busy.total === undefined) {
      stopWorker();
      setSam({ busy: null });
    }
  }, [stopWorker, setSam]);

  const handleForget = useCallback(() => {
    runRef.current?.cancel();
    dropPreview();
    stopWorker();
    setPlanePrompts([]);
    setLastKept(null);
    setKept(false);
    setNote(null);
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
      busy: null,
    });
  }, [setSam, dropPreview, stopWorker]);

  /** The labels keys 1 to 9 choose: the list's, or the structures made so far. */
  const choices = useMemo(
    () =>
      labelList
        ? orderedLabels(labelList).map((l) => ({ value: l.value, name: l.name }))
        : structures.map((s) => ({ value: s.index, name: s.label })),
    [labelList, structures]
  );
  const chooseValue = useCallback(
    (value: number | 'new') => {
      if (labelList && value !== 'new') setLabelValue(value);
      else setChosenStructure(value);
      const name = value === 'new' ? 'New structure' : choices.find((c) => c.value === value)?.name;
      if (name) setAnnouncement(`Label: ${name}`);
    },
    [labelList, setLabelValue, choices]
  );

  /**
   * Keys of the Segment step: 1 to 9 choose a label, Ctrl+Z / Ctrl+Shift+Z
   * (⌘ on a Mac) and Ctrl+Y undo and redo in the viewer. Not while typing.
   */
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod && !e.altKey && (e.key === 'y' || e.key === 'Y')) {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (mod || e.altKey || !sam.embedding) return;
      const i = labelIndexForKey(e.key, choices.length);
      if (i === null) return;
      e.preventDefault();
      chooseValue(choices[i]!.value);
    },
    [handleUndo, handleRedo, choices, chooseValue, sam.embedding]
  );

  return (
    <>
      <Section title="Segment with SAM">
        {/* Focusable, so a click anywhere in the step gives it the keys (1 to 9, Ctrl+Z). */}
        <div className="space-y-2.5 outline-none" tabIndex={-1} onKeyDown={onKeyDown}>
          <p className="text-body-sm text-muted">
            Place points or a box in the viewer and SAM draws the mask on that slice. Runs on this device.
          </p>
          <LabelListChooser />
          {/*
            Same flash guard as InferencePanel: cached encode/decode can
            finish in under 100 ms, so BusyView only shows after 150 ms and
            then stays at least 400 ms.
          */}
          <ThrottledSamBusyView busy={sam.busy} onCancel={handleCancel} />

          {!sam.modelLoaded && !sam.busy && (
            <>
              {/* The last failed download, to try again after a network fix. */}
              {lastDownload && (
                <div className="flex items-center justify-between gap-2 text-body-sm text-warning" role="status">
                  <span className="truncate">The last download failed.</span>
                  <Button
                    size="xs"
                    className="shrink-0"
                    onClick={() => {
                      if (lastDownload.kind === 'preset') {
                        void handleDownloadPreset(lastDownload.presetId);
                      } else {
                        void runCustomUrlFlow(lastDownload.family);
                      }
                    }}
                  >
                    Retry
                  </Button>
                </div>
              )}
              <SamModelChooser
                intro="Load a SAM model to start. Downloads come from Hugging Face once and are then kept on this device."
                onChooseFiles={handlePickLocal}
                chooseFilesReopen="radiology-segment"
                onDownload={handleDownloadPreset}
                onCustomUrl={() => runCustomUrlFlow()}
              />
            </>
          )}

          {customUrlForm.open && !sam.busy && (
            <CustomUrlForm
              name={customUrlForm.name}
              encoderUrl={customUrlForm.encoderUrl}
              decoderUrl={customUrlForm.decoderUrl}
              isSam3={customUrlForm.family === 'sam3'}
              onChange={(patch) => setCustomUrlForm((prev) => ({ ...prev, ...patch }))}
              onSubmit={() => void submitCustomUrlForm()}
              onCancel={closeCustomUrlForm}
            />
          )}

          {sam.modelLoaded && !sam.busy && (
            <ReadyView
              modelName={sam.modelName}
              forget={handleForget}
              volumeLoaded={volumeLoaded}
              started={sam.embedding ? { plane: PLANE_NAME[sam.embedding.axis], index: sam.embedding.index } : null}
              onStart={handleStart}
              prompts={sam.prompts}
              onRemovePrompt={handleRemovePrompt}
              onClear={handleClear}
              labels={labelList ? orderedLabels(labelList) : null}
              labelValue={labelValue}
              structures={structures}
              chosenStructure={chosenStructure}
              nextStructure={structureName(nextValue)}
              newName={newName}
              setNewName={setNewName}
              onRename={(index, name) => {
                const w = workingRef.current;
                if (w && ohifBridge.renameSegment(w.id, index, name)) readStructures();
              }}
              onChoose={chooseValue}
              target={target}
              hasPreview={!!sam.preview}
              previewScore={sam.preview?.score ?? null}
              updating={updating}
              onKeep={handleKeep}
              onDiscard={handleDiscard}
              canPropagate={!!sam.preview || !!lastKept}
              onPropagate={handlePropagate}
              kept={kept}
              onUndo={handleUndo}
              onRedo={handleRedo}
            />
          )}

          {note && (
            <p className="text-caption text-muted" role="status">
              {note}
            </p>
          )}
          <div className="sr-only" aria-live="polite">
            {announcement}
          </div>

          <p className="text-caption text-subtle">
            Compatible exports and the bring-your-own-model contract:{' '}
            <ExternalLink href={SAM_DOC_URL}>docs/SAM.md</ExternalLink>
          </p>
        </div>
      </Section>
    </>
  );
}

/** A mask kept on a plane, and the segment it went into. */
interface KeptMask {
  plane: ViewPlane;
  mask: Uint8Array;
  width: number;
  height: number;
  spec: SegmentSpec;
}

type Box = { x0: number; y0: number; x1: number; y1: number };

const STOPPED = Symbol('stopped');

/** A long run Cancel can stop: `stopped` settles at once on cancel, `cancelled` is read between steps. */
interface Run {
  cancelled: boolean;
  stopped: Promise<typeof STOPPED>;
  cancel(): void;
}

function newRun(): Run {
  let settle: (v: typeof STOPPED) => void = () => undefined;
  const run: Run = {
    cancelled: false,
    stopped: new Promise((r) => (settle = r)),
    cancel() {
      run.cancelled = true;
      settle(STOPPED);
    },
  };
  return run;
}

/**
 * Throttles BusyView visibility so a cached encode or decode (under 100 ms)
 * does not flash: the most recent busy value is held while the hide delay
 * runs, and a 1 s tick keeps the elapsed time and the time left current.
 */
function ThrottledSamBusyView({ busy, onCancel }: { busy: SamBusy | null; onCancel(): void }) {
  const visible = useThrottledBusy(!!busy);
  const [snapshot, setSnapshot] = useState(busy);
  useEffect(() => {
    if (busy) setSnapshot(busy);
  }, [busy]);
  const toRender = busy ?? snapshot;
  // The download fraction restarts at 0 every stage; smoothing keeps one 0 to 100 fill.
  const rawFraction = toRender && toRender.stage === 'fetching' && toRender.bytesTotal ? toRender.bytesLoaded / toRender.bytesTotal : -1;
  const smoothed = useSmoothedProgress(!!busy, rawFraction);
  const [now, setNow] = useState(() => Date.now());
  const ticking = !!busy && busy.stage === 'encoding';
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);
  const tracker = useRef(new TimeLeftTracker());
  if (!visible || !toRender) return null;
  return (
    <BusyView
      busy={toRender}
      smoothedPct={smoothed.fraction >= 0 ? Math.round(smoothed.fraction * 100) : -1}
      hasDeterminate={smoothed.hasDeterminate}
      now={Math.max(now, Date.now())}
      tracker={tracker.current}
      {...(busy && busy.stage === 'encoding' ? { onCancel } : {})}
    />
  );
}

/**
 * What SAM is doing. A download shows its real size; an encode the seconds
 * it has taken; carrying a mask to the next slices shows slices done of the
 * total, a bar at that share and the time left once it can be told (never a
 * bar that looks full from the start). Cancel where the run can stop.
 */
export function BusyView({
  busy,
  smoothedPct,
  hasDeterminate,
  now,
  tracker,
  onCancel,
}: {
  busy: SamBusy;
  /** Pre-smoothed download percent (monotonic); -1 for none. */
  smoothedPct: number;
  hasDeterminate: boolean;
  /** The time now (ms), for the elapsed time and the time left. */
  now: number;
  tracker?: TimeLeftTracker;
  onCancel?: () => void;
}) {
  const counted = busy.stage === 'encoding' && busy.total !== undefined && busy.total > 0 ? { done: busy.done ?? 0, total: busy.total } : null;
  let left: string | null = null;
  if (counted && tracker) {
    tracker.update({ active: true, stage: busy.label, fraction: counted.done / counted.total }, now);
    left = tracker.text(now);
  }
  const elapsed = busy.stage === 'encoding' && busy.startedAt !== undefined && !counted ? Math.max(0, Math.floor((now - busy.startedAt) / 1000)) : null;
  const loaded = busy.stage === 'fetching' ? formatMegabytes(busy.bytesLoaded) : null;
  const total = busy.stage === 'fetching' ? formatMegabytes(busy.bytesTotal) : null;
  return (
    <div className="space-y-1.5 rounded border border-line p-2">
      <div className="text-caption font-medium text-accent">{busy.label}</div>
      {counted ? (
        <Progress value={Math.round((100 * counted.done) / counted.total)} aria-label={busy.label} />
      ) : hasDeterminate && smoothedPct >= 0 ? (
        <Progress value={smoothedPct} aria-label={busy.label} />
      ) : (
        <Progress aria-label={busy.label} />
      )}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
        <span className="min-w-0 text-caption tabular-nums text-muted">
          {counted
            ? propagationText(counted.done, counted.total, left)
            : elapsed !== null
              ? `${elapsed} s`
              : loaded
                ? total
                  ? `${loaded} of ${total}`
                  : loaded
                : ''}
        </span>
        {onCancel && (
          <Button size="xs" onClick={onCancel}>
            <XIcon /> Cancel
          </Button>
        )}
      </div>
    </div>
  );
}

/** The prompts read from the started slice, counted live, each removable from the viewer, and all of them with Clear. */
export function PromptList({ prompts, onRemove, onClear }: { prompts: SamPrompt[]; onRemove(i: number): void; onClear(): void }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-caption font-medium text-muted">
        <span>Prompts ({prompts.length})</span>
        {prompts.length > 0 && (
          <Button size="xs" variant="ghost" onClick={onClear} title="Remove these prompts from the viewer">
            Clear
          </Button>
        )}
      </div>
      {prompts.length === 0 ? (
        <div className="text-caption text-muted">None yet. The preview updates as you place them.</div>
      ) : (
        <ul className="space-y-1">
          {prompts.map((p, i) => (
            <li key={i} className="flex items-center justify-between gap-2 rounded border border-line bg-raised px-2 py-1 text-caption">
              <span className="min-w-0 truncate font-mono text-muted">{summarisePrompt(p)}</span>
              <button
                type="button"
                onClick={() => onRemove(i)}
                aria-label={`Remove prompt ${i + 1} from the viewer`}
                className="rounded p-0.5 text-subtle hover:bg-hover hover:text-danger"
              >
                <XIcon className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ReadyView(props: {
  modelName: string | null;
  forget: () => void;
  /** A primary volume is loaded: Start is offered only then. */
  volumeLoaded: boolean;
  /** The started slice, or null before Start. */
  started: { plane: string; index: number } | null;
  onStart: () => void;
  prompts: SamPrompt[];
  onRemovePrompt: (i: number) => void;
  onClear: () => void;
  /** The annotation list's labels, in its order; null without one (structures are named then). */
  labels: SchemaLabel[] | null;
  labelValue: number | null;
  structures: { index: number; label: string }[];
  chosenStructure: number | 'new';
  nextStructure: string;
  newName: string;
  setNewName: (s: string) => void;
  onRename: (index: number, name: string) => void;
  onChoose: (value: number | 'new') => void;
  target: SegmentSpec;
  hasPreview: boolean;
  previewScore: number | null;
  /** A new preview is being worked out. */
  updating: boolean;
  onKeep: () => void;
  onDiscard: () => void;
  canPropagate: boolean;
  onPropagate: (radius: number) => void;
  /** Something was kept: Undo and Redo are offered. */
  kept: boolean;
  onUndo: () => void;
  onRedo: () => void;
}) {
  const { started, labels, target, structures, chosenStructure } = props;
  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2 rounded border border-line px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5 text-success">
          <Sparkles className="h-3 w-3 shrink-0" />
          <span className="truncate text-caption" title={props.modelName ?? undefined}>
            {props.modelName ?? 'Model loaded'}
          </span>
        </div>
        <button
          type="button"
          onClick={props.forget}
          aria-label="Forget loaded SAM model"
          className="rounded p-1 text-subtle hover:bg-hover hover:text-danger"
          title="Unload model"
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>

      <Button
        size="sm"
        variant={started ? 'secondary' : 'primary'}
        onClick={props.onStart}
        disabled={!props.volumeLoaded}
        title={
          props.volumeLoaded
            ? 'Encode the slice shown in the active viewport (axial, coronal or sagittal)'
            : 'Open an image first (Open, on the left)'
        }
        className="w-full gap-1.5"
      >
        <Wand2 className="h-3.5 w-3.5" /> {started ? 'Start on the slice shown' : 'Start on this slice'}
      </Button>
      {!props.volumeLoaded && <div className="text-caption text-warning">No image is open. Open one, then come back.</div>}

      {started && (
        <>
          <div className="rounded border border-line bg-raised px-2 py-1.5 text-caption leading-snug text-muted">
            {started.plane} slice {started.index + 1}. With the viewer&apos;s <span className="font-semibold">Measurement tools</span>,
            place a <span className="font-semibold">Probe</span> on the structure or draw a{' '}
            <span className="font-semibold">Rectangle ROI</span> around it. Label a probe &quot;exclude&quot; to leave a part out.
          </div>

          {labels && labels.length > 0 ? (
            <div className="flex min-w-0 items-center gap-1.5">
              <label className="shrink-0 text-caption text-muted" htmlFor="sam-label">
                Label
              </label>
              <select
                id="sam-label"
                value={String(target.index)}
                onChange={(e) => props.onChoose(Number(e.target.value))}
                className="min-w-0 flex-1 rounded border border-line bg-raised px-1.5 py-0.5 text-caption"
                aria-describedby="sam-label-keys"
              >
                {labels.map((l, i) => (
                  <option key={l.value} value={l.value}>
                    {i < 9 ? `${i + 1}. ` : ''}
                    {l.name}
                  </option>
                ))}
              </select>
              <span aria-hidden className="h-3 w-3 shrink-0 rounded-sm border border-line" style={{ backgroundColor: target.color }} />
            </div>
          ) : (
            <div className="space-y-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <label className="shrink-0 text-caption text-muted" htmlFor="sam-label">
                  Label
                </label>
                <select
                  id="sam-label"
                  value={chosenStructure === 'new' || !structures.some((s) => s.index === chosenStructure) ? 'new' : String(chosenStructure)}
                  onChange={(e) => props.onChoose(e.target.value === 'new' ? 'new' : Number(e.target.value))}
                  className="min-w-0 flex-1 rounded border border-line bg-raised px-1.5 py-0.5 text-caption"
                  aria-describedby="sam-label-keys"
                >
                  {structures.map((s, i) => (
                    <option key={s.index} value={s.index}>
                      {i < 9 ? `${i + 1}. ` : ''}
                      {s.label}
                    </option>
                  ))}
                  <option value="new">New structure</option>
                </select>
                <span aria-hidden className="h-3 w-3 shrink-0 rounded-sm border border-line" style={{ backgroundColor: target.color }} />
              </div>
              <RenameField
                key={`${chosenStructure}:${target.label}`}
                value={chosenStructure === 'new' ? props.newName : target.label}
                placeholder={props.nextStructure}
                onCommit={(name) => (chosenStructure === 'new' ? props.setNewName(name) : props.onRename(target.index, name))}
              />
            </div>
          )}
          <p id="sam-label-keys" className="text-caption text-subtle">
            Keys 1 to 9 choose a label.
          </p>

          <PromptList prompts={props.prompts} onRemove={props.onRemovePrompt} onClear={props.onClear} />

          {props.hasPreview && (
            <div className="space-y-1.5 rounded border border-line p-2">
              <div className="flex items-center justify-between gap-2 text-caption">
                <span className="font-medium text-fg">{props.updating ? 'Updating preview…' : 'Preview on the image'}</span>
                {props.previewScore !== null && (
                  <Badge variant="ok" className="text-caption">
                    IoU {(props.previewScore * 100).toFixed(0)}%
                  </Badge>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={props.onKeep}
                  disabled={props.updating}
                  className="min-w-0"
                  title={props.updating ? 'Wait for the preview to match the prompts' : `Add the preview to ${target.label}`}
                >
                  <Check className="h-3.5 w-3.5" /> Keep
                </Button>
                <Button size="sm" onClick={props.onDiscard} className="min-w-0">
                  <XIcon className="h-3.5 w-3.5" /> Discard
                </Button>
              </div>
              <div className="truncate text-caption text-muted" title={target.label}>
                Keep adds it to {target.label}.
              </div>
            </div>
          )}
          {!props.hasPreview && props.updating && <div className="text-caption text-muted">Updating preview…</div>}
        </>
      )}

      {props.kept && (
        <div className="grid grid-cols-2 gap-1.5">
          <Button size="sm" onClick={props.onUndo} className="min-w-0" title="Take back the last step in the viewer (Ctrl+Z)">
            <Undo2 className="h-3.5 w-3.5" /> Undo
          </Button>
          <Button size="sm" onClick={props.onRedo} className="min-w-0" title="Make the last step taken back again (Ctrl+Shift+Z)">
            <Redo2 className="h-3.5 w-3.5" /> Redo
          </Button>
        </div>
      )}

      {(started || props.kept) && (
        <PropagateControls onPropagate={props.onPropagate} {...(props.canPropagate ? {} : { disabledReason: 'Keep a mask first, or wait for the preview.' })} />
      )}
    </div>
  );
}

/** The name of a structure, changed in place: on Enter or when the field is left. */
function RenameField({ value, placeholder, onCommit }: { value: string; placeholder: string; onCommit(name: string): void }) {
  const [text, setText] = useState(value);
  const commit = () => {
    if (text.trim() !== value.trim()) onCommit(text.trim());
  };
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <label className="shrink-0 text-caption text-muted" htmlFor="sam-structure-name">
        Name
      </label>
      <input
        id="sam-structure-name"
        type="text"
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
        className="min-w-0 flex-1 rounded border border-line bg-raised px-1.5 py-0.5 text-caption"
      />
    </div>
  );
}

/**
 * Cross-slice propagation. SAM is 2D: it encodes one slice at a time, so a
 * full-volume mask comes from a kept slice grown outward; each neighbour
 * reuses the prior mask's bounding box as its box prompt. "Whole volume"
 * propagates far enough to cover the plane's range (capped at ±200 slices).
 * The two small steps share a row and "Whole volume" has its own, so
 * nothing runs past the narrow sidebar.
 */
export function PropagateControls({ onPropagate, disabledReason }: { onPropagate: (radius: number) => void; disabledReason?: string }) {
  const disabled = !!disabledReason;
  return (
    <div className="min-w-0 space-y-1.5 border-t border-line pt-1.5">
      <div className="text-caption font-medium">Propagate to neighbours</div>
      <div className="text-caption text-muted">
        SAM works on one slice at a time. Propagate grows the mask through the neighbouring
        slices of this plane, using each new slice&apos;s mask outline as the next prompt.
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <Button
          size="sm"
          variant="outline"
          onClick={() => onPropagate(5)}
          disabled={disabled}
          className="min-w-0 gap-1.5"
          title="Encode 5 slices on each side (about 10 in total)"
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0" /> ±5 slices
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => onPropagate(15)}
          disabled={disabled}
          className="min-w-0 gap-1.5"
          title="Encode 15 slices on each side (about 30 in total)"
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0" /> ±15 slices
        </Button>
        <Button
          size="sm"
          variant="ink"
          onClick={() => onPropagate(200)}
          disabled={disabled}
          className="col-span-2 min-w-0 gap-1.5"
          title="Encode every slice of this plane (at most 200 on each side). Stops by itself when the mask becomes empty."
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0" /> Whole volume
        </Button>
      </div>
      {disabledReason && <div className="text-caption text-subtle">{disabledReason}</div>}
    </div>
  );
}

function bboxOfMask(mask: Uint8Array, width: number, height: number): Box | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] !== 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x0: minX, y0: minY, x1: maxX, y1: maxY };
}

function summarisePrompt(p: SamPrompt): string {
  if (p.kind === 'point') return `point ${p.label === 1 ? '+' : '−'} (${Math.round(p.xy[0])}, ${Math.round(p.xy[1])})`;
  if (p.kind === 'box') return `box [${p.xyxy.map((n) => Math.round(n)).join(', ')}]`;
  return `text "${p.value}"`;
}

/**
 * Inline BYO/Custom URL form. Replaces the v0.7.1 `window.prompt()`
 * trio that Tauri WKWebView silently blocked. Lives inside the SAM
 * onboarding card so the user never leaves the panel.
 */
function CustomUrlForm({
  name,
  encoderUrl,
  decoderUrl,
  isSam3,
  onChange,
  onSubmit,
  onCancel,
}: {
  name: string;
  encoderUrl: string;
  decoderUrl: string;
  isSam3: boolean;
  onChange: (patch: { name?: string; encoderUrl?: string; decoderUrl?: string }) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const canSubmit = name.trim() && encoderUrl.trim() && decoderUrl.trim();
  return (
    <div className="space-y-2 rounded border border-line bg-raised p-2">
      <div className="text-caption font-medium text-muted">
        {isSam3 ? 'SAM 3 — bring your own URL' : 'Custom SAM URL'}
      </div>
      {/* v0.7.9 — quick-fill SAM 3 URLs. The user asked "the sam3 is BYO
          link but there are also links to download it directly". The
          official `facebook/sam3` repo ships only `.safetensors` (no
          ONNX), but `onnx-community/sam3-tracker-ONNX` has a fully
          working Transformers.js export. Caveat: that export uses ONNX
          external-data format (`.onnx` + sibling `.onnx_data`), which
          our single-file loader doesn't read yet — adding that needs a
          loader rewrite landing in v0.8.x. Until then the smaller
          `vietanhdev/segment-anything-3-onnx-models` zip is the closest
          drop-in. We surface BOTH options inline so the user can pick. */}
      {isSam3 && (
        <div className="space-y-1.5 rounded border border-line p-2 text-caption text-warning">
          <div className="font-medium">Known SAM 3 ONNX exports</div>
          <ul className="list-disc space-y-1 pl-4">
            <li>
              <code className="font-mono">onnx-community/sam3-tracker-ONNX</code>{' '}
              — Transformers.js-compatible split (vision_encoder +
              prompt_encoder_mask_decoder). <strong>Uses external-data
              `.onnx_data` sidecar files</strong> which the current loader
              doesn&apos;t read. Pending preset support in v0.8.x.
            </li>
            <li>
              <code className="font-mono">vietanhdev/segment-anything-3-onnx-models</code>{' '}
              — single zip (~3.41 GB ViT-H, Apache-2.0). Closest one-tap
              drop-in for BYO; unzip locally and load via{' '}
              <strong>Pick local manifest + ONNX</strong>.
            </li>
            <li>
              <code className="font-mono">facebook/sam3</code> — official repo,
              .safetensors only (no ONNX export upstream).
            </li>
          </ul>
        </div>
      )}
      <label className="block space-y-1">
        <span className="text-caption text-muted">Name</span>
        <input
          type="text"
          value={name}
          onChange={(e) => onChange({ name: e.target.value })}
          placeholder="My SAM"
          className="w-full rounded border border-line bg-raised px-2 py-1 text-body-sm placeholder:text-subtle focus:border-line-strong"
        />
      </label>
      <label className="block space-y-1">
        <span className="text-caption text-muted">
          Encoder ONNX URL
        </span>
        <input
          type="url"
          value={encoderUrl}
          onChange={(e) => onChange({ encoderUrl: e.target.value })}
          placeholder="https://huggingface.co/.../encoder.onnx"
          spellCheck={false}
          className="w-full rounded border border-line bg-raised px-2 py-1 font-mono text-caption placeholder:text-subtle focus:border-line-strong"
        />
      </label>
      <label className="block space-y-1">
        <span className="text-caption text-muted">
          Decoder ONNX URL
        </span>
        <input
          type="url"
          value={decoderUrl}
          onChange={(e) => onChange({ decoderUrl: e.target.value })}
          placeholder="https://huggingface.co/.../decoder.onnx"
          spellCheck={false}
          className="w-full rounded border border-line bg-raised px-2 py-1 font-mono text-caption placeholder:text-subtle focus:border-line-strong"
        />
      </label>
      <div className="flex gap-1.5 pt-1">
        <Button
          size="sm"
          variant="ink"
          onClick={onSubmit}
          disabled={!canSubmit}
          className="flex-1 gap-1.5"
        >
          <Download className="h-3.5 w-3.5" /> Download &amp; load
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel} className="flex-1 gap-1.5">
          <XIcon className="h-3.5 w-3.5" /> Cancel
        </Button>
      </div>
    </div>
  );
}
