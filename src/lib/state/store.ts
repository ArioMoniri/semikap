import { create } from 'zustand';
import type { RuntimeTimings } from '../benchmark/runtime-log';
import type {
  BackendInfo,
  Bytes,
  ModelManifest,
  RunResult,
  SourceFormat,
  VolumeMetadata,
} from '../../types';
import type { PickedFile } from '../fs/filesystem';
import type { SamPrompt, SamManifest } from '../sam/types';
import type { SegmentationSummary } from '../ohif/bridge';

/**
 * The series shown in the OHIF viewer. Pixel data is not kept here: OHIF
 * owns it, and panels read it on demand through `ohifBridge.getVolume()`.
 * `meta` describes the series grid in OHIF slice order (RAS affine rows).
 */
export interface VolumeRecord {
  /** Display name of the open study. */
  name: string;
  /** First local file the study was opened from (null for IDC studies). */
  source: PickedFile | null;
  /** On-disk format of the source ('dicom' for IDC). */
  sourceFormat: SourceFormat;
  origin: 'local' | 'idc';
  studyInstanceUID: string;
  seriesInstanceUID: string;
  displaySetInstanceUID: string;
  meta: VolumeMetadata;
  /** Set when the series' slices are unevenly spaced (shown, not fatal). */
  spacingWarning?: string;
}

export interface ModelRecord {
  source: PickedFile;
  bytes: Bytes;
  hash: string;
  manifest: ModelManifest;
}

/**
 * v0.8.6 — one entry in the recent-files history. Logged each time
 * the user loads an image / model / mask, so the Settings → Files
 * browser can list them with their path (when available) and a
 * "Show in Finder" button.
 */
export interface RecentFile {
  /** Stable id (timestamp + hash). */
  id: string;
  /** What this file is — drives the Settings panel grouping. */
  kind: 'image' | 'mask' | 'model' | 'sam-model';
  /** Display name (always present) — typically the filename. */
  name: string;
  /** Absolute path when available (Tauri file picker, drag-and-drop
   *  on Tauri). Empty string in PWA mode where the browser doesn't
   *  expose absolute paths for security reasons. */
  path: string;
  /** Size in bytes — informational. */
  bytes: number;
  /** ISO timestamp when the file was loaded. */
  loadedAt: string;
}

export interface ProgressState {
  active: boolean;
  stage: string;
  fraction: number;
  message?: string;
}

export interface RunMeta {
  /** Resolved EP. */
  provider: 'webgpu' | 'webnn' | 'wasm';
  /** EPs attempted, in order. */
  attempted: string[];
  /** ISO timestamp the run started. */
  startedAt: string;
  /** Time per stage of the run (absent before the run finishes). */
  timings?: RuntimeTimings;
}

interface AppState {
  backend: BackendInfo | null;
  setBackend(b: BackendInfo): void;

  volume: VolumeRecord | null;
  setVolume(v: VolumeRecord | null): void;

  model: ModelRecord | null;
  setModel(m: ModelRecord | null): void;

  /** True once the embedded OHIF viewer has started. */
  viewerReady: boolean;
  setViewerReady(ready: boolean): void;

  /** OHIF segmentations (labelmaps) currently loaded, for panel pickers. */
  segmentations: SegmentationSummary[];
  setSegmentations(list: SegmentationSummary[]): void;

  /**
   * v0.8.6 — recent-files history. Captures every image / model /
   * mask the user has loaded this session (and across reloads via
   * localStorage), so the Settings → Files browser can list them
   * with whatever path/name we have.
   *
   * Fundamental constraint: browsers don't expose absolute paths for
   * files picked via <input type="file"> or drag-and-drop — only
   * the basename. So in PWA mode the `path` field is the basename;
   * in Tauri mode (where the Tauri file picker DOES return absolute
   * paths) the `path` is fully resolved.
   *
   * Bytes are NEVER persisted — only metadata (name, kind, size,
   * timestamp). The actual content lives in the active `volume` /
   * `model` slot until the user closes it.
   */
  recentFiles: RecentFile[];
  addRecentFile(f: RecentFile): void;
  clearRecentFiles(): void;

  result: RunResult | null;
  setResult(r: RunResult | null): void;

  runMeta: RunMeta | null;
  setRunMeta(m: RunMeta | null): void;

  progress: ProgressState;
  setProgress(p: Partial<ProgressState>): void;

  errors: AppError[];
  pushError(message: string, opts?: { stack?: string; kind?: AppError['kind'] }): void;
  /** Clear every error, or only those of one kind (a new study open clears 'study'). */
  clearErrors(kind?: AppError['kind']): void;

  /** SAM (Segment Anything) interactive-annotation state — see docs/SAM.md. */
  sam: SamState;
  setSam(patch: Partial<SamState>): void;
  addSamPrompt(p: SamPrompt): void;
  removeSamPrompt(idx: number): void;
  clearSamPrompts(): void;

  /** SAM state for Pathology mode. Independent from `sam` so loading SAM
   *  in radiology doesn't auto-load it in pathology (users may want
   *  different backbones — e.g. MedSAM on radiology, SAM 2 Tiny on
   *  pathology — or no SAM at all on one side). */
  samPathology: SamPathologyState;
  setSamPathology(patch: Partial<SamPathologyState>): void;
  addSamPathologyPrompt(p: SamPrompt): void;
  removeSamPathologyPrompt(idx: number): void;
  clearSamPathologyPrompts(): void;

  /** User-level UI preferences that persist across sessions. */
  prefs: UserPrefs;
  setPrefs(patch: Partial<UserPrefs>): void;

}

export interface SamState {
  /** True once an encoder + decoder ONNX have been loaded (from disk or
   *  HuggingFace cache) and verified. Drives the SamPanel UI. */
  modelLoaded: boolean;
  /** Friendly name shown when `modelLoaded` is true (e.g. "SAM 2 Tiny"). */
  modelName: string | null;
  /** Active prompt list — see SamPrompt for the shape. The decoder runs
   *  against the cached embedding + this list every time it changes. */
  prompts: SamPrompt[];
  /** Loaded model assets — only populated when modelLoaded === true.
   *  Held in zustand alongside the rest of the SAM slice; React components
   *  rely on `modelLoaded` rather than these fields for re-render gating
   *  so the 30-360 MB ONNX bytes don't cause UI churn. */
  manifest: SamManifest | null;
  encoderBytes: Bytes | null;
  decoderBytes: Bytes | null;
  /** v0.8.0 — external-data sidecars for ONNX exports that ship as
   *  graph + weight-blob pairs (SAM 3, large multi-GB exports). Worker
   *  passes these to ORT-Web's `externalData` session option. */
  encoderExternalData: { filename: string; data: Uint8Array } | null;
  decoderExternalData: { filename: string; data: Uint8Array } | null;
  /** Cache of the most recently encoded slice, keyed by axis+index, so
   *  re-running the decoder with new prompts skips the encoder. */
  embedding: {
    axis: 'axial' | 'coronal' | 'sagittal';
    /** Voxel axis normal to the encoded plane (OHIF voxel order); 2 when absent. */
    voxelAxis?: 0 | 1 | 2;
    index: number;
    bytes: Bytes;
  } | null;
  /** Most recent decoder output — drives the live overlay before the user
   *  decides to commit. */
  preview: {
    mask: Uint8Array;
    width: number;
    height: number;
    score: number;
    sliceIndex: number;
    voxelAxis?: 0 | 1 | 2;
    orientation?: 'axial' | 'coronal' | 'sagittal';
  } | null;
  /** Stage of the user-visible long-running task. `null` means idle. */
  busy: SamBusy | null;
}

export type SamBusy =
  | { stage: 'fetching'; label: string; bytesLoaded: number; bytesTotal?: number }
  | { stage: 'encoding'; label: string }
  | { stage: 'decoding'; label: string };

export interface SamPathologyState {
  modelLoaded: boolean;
  modelName: string | null;
  prompts: SamPrompt[];
  manifest: SamManifest | null;
  encoderBytes: Bytes | null;
  decoderBytes: Bytes | null;
  /** External-data sidecars (.onnx_data) for exports that split graph and
   *  weights, e.g. SAM 2.1. Same shape as SamState. */
  encoderExternalData: { filename: string; data: Uint8Array } | null;
  decoderExternalData: { filename: string; data: Uint8Array } | null;
  /** Cache of the most recently encoded ROI tile, keyed by ROI rect. */
  embedding:
    | { axis: 'axial' | 'coronal' | 'sagittal'; index: number; bytes: Bytes }
    | null;
  /** Decoder preview, in 1024² space (the encoded patch dims). */
  preview:
    | {
        mask: Uint8Array;
        width: number;
        height: number;
        score: number;
        sliceIndex: number;
      }
    | null;
  /** User-picked level-0 region of interest. The encoder runs on a 1024²
   *  downsample of this region; prompts are mapped from level-0 →
   *  ROI-local → 1024² inside the panel + worker. */
  roi: { x: number; y: number; width: number; height: number } | null;
  busy: SamBusy | null;
}

export interface UserPrefs {
  /**
   * v0.8.0 — HuggingFace personal access token, only needed for gated
   * repos. Attached as `Authorization: Bearer …` ONLY on requests against
   * `huggingface.co`. Stored in localStorage with the rest of UserPrefs.
   * Empty string = no token set.
   */
  huggingfaceToken: string;
  /**
   * v0.8.2 — directory the user picked in Settings for model downloads.
   * When null (default), OPFS is used. The handle lives in IDB; the display
   * name in localStorage.
   */
  modelDownloadDirHandle: FileSystemDirectoryHandle | null;
  modelDownloadDirName: string | null;
}

/**
 * One entry in the in-app error list. `stack` is captured when available
 * (typically the original Error.stack from a worker / async catch) so users
 * without DevTools can still copy the trace from the UI.
 */
export interface AppError {
  message: string;
  stack?: string;
  /**
   * 'study': the study failed to open or load. Such errors are stale once
   * another open starts, and the session clears them then.
   */
  kind?: 'study';
}

export const useAppStore = create<AppState>((set) => ({
  backend: null,
  setBackend: (b) => set({ backend: b }),

  volume: null,
  setVolume: (v) => {
    // v0.8.6 — log to recent-files history when a real volume lands.
    // Browser FSA doesn't expose absolute paths, so `path` ends up as
    // the basename hint. Tauri picker returns absolute paths in
    // future; this code is path-agnostic and will pick those up.
    if (v?.source) {
      const f: RecentFile = {
        id: `${Date.now()}-${(v.source.name ?? '?').slice(-12)}`,
        kind: 'image',
        name: v.source.name ?? '(unnamed)',
        path: v.source.hint ?? v.source.name ?? '',
        bytes: v.source.bytes?.byteLength ?? 0,
        loadedAt: new Date().toISOString(),
      };
      useAppStore.setState((s) => {
        const filtered = s.recentFiles.filter(
          (x) => !(x.kind === f.kind && x.name === f.name && x.bytes === f.bytes)
        );
        const next = [f, ...filtered].slice(0, 50);
        saveRecentFiles(next);
        return { recentFiles: next };
      });
    }
    // v0.8.16 — when the volume is unloaded (v === null), cascade-clear
    // every slice that's tied to "the currently-loaded series": run
    // result, run meta, persistent measurements, SAM embedding/preview
    // /prompts on both the radiology + pathology slices. Without this,
    // the next series the user loads inherits stale state (a SAM mask
    // from the previous patient drawn on top of the new anatomy, an
    // angle measurement at coords that no longer exist, etc.) and the
    // UI gets stuck in a half-loaded zombie state — the bug the user
    // reported as "cant remove the addded series and the images are not
    // deleted from environemet ... and cant add new ones".
    if (!v) {
      set((s) => ({
        volume: null,
        result: null,
        runMeta: null,
        sam: {
          ...s.sam,
          prompts: [],
          embedding: null,
          preview: null,
          busy: null,
        },
        samPathology: {
          ...s.samPathology,
          prompts: [],
          embedding: null,
          preview: null,
          roi: null,
          busy: null,
        },
      }));
      return;
    }
    set({ volume: v, result: null });
  },

  model: null,
  setModel: (m) => {
    if (m?.source) {
      const f: RecentFile = {
        id: `${Date.now()}-${(m.source.name ?? '?').slice(-12)}`,
        kind: 'model',
        name: m.source.name ?? '(unnamed)',
        path: m.source.hint ?? m.source.name ?? '',
        bytes: m.bytes?.byteLength ?? 0,
        loadedAt: new Date().toISOString(),
      };
      useAppStore.setState((s) => {
        const filtered = s.recentFiles.filter(
          (x) => !(x.kind === f.kind && x.name === f.name && x.bytes === f.bytes)
        );
        const next = [f, ...filtered].slice(0, 50);
        saveRecentFiles(next);
        return { recentFiles: next };
      });
    }
    set({ model: m, result: null });
  },

  viewerReady: false,
  setViewerReady: (ready) => set({ viewerReady: ready }),

  segmentations: [],
  setSegmentations: (list) => set({ segmentations: list }),

  /*
   * v0.8.6 — recent-files history. Initialised from localStorage on
   * load; capped at 50 entries (LRU on add). Bytes never persisted.
   */
  recentFiles: loadRecentFiles(),
  addRecentFile: (f) =>
    set((s) => {
      // Dedup by name+kind+bytes — re-loading the same file twice
      // bumps the existing entry to the top instead of duplicating.
      const filtered = s.recentFiles.filter(
        (x) => !(x.kind === f.kind && x.name === f.name && x.bytes === f.bytes)
      );
      const next = [f, ...filtered].slice(0, 50);
      saveRecentFiles(next);
      return { recentFiles: next };
    }),
  clearRecentFiles: () => {
    saveRecentFiles([]);
    return set({ recentFiles: [] });
  },

  result: null,
  setResult: (r) => set({ result: r }),

  runMeta: null,
  setRunMeta: (m) => set({ runMeta: m }),

  progress: { active: false, stage: 'idle', fraction: 0 },
  setProgress: (p) =>
    set((s) => ({ progress: { ...s.progress, ...p } as ProgressState })),

  errors: [],
  pushError: (message, opts) =>
    set((s) => ({
      errors: [
        ...s.errors.slice(-9),
        {
          message,
          ...(opts?.stack !== undefined ? { stack: opts.stack } : {}),
          ...(opts?.kind !== undefined ? { kind: opts.kind } : {}),
        },
      ],
    })),
  clearErrors: (kind) =>
    set((s) => ({ errors: kind ? s.errors.filter((e) => e.kind !== kind) : [] })),

  sam: {
    modelLoaded: false,
    modelName: null,
    prompts: [],
    manifest: null,
    encoderBytes: null,
    decoderBytes: null,
    encoderExternalData: null,
    decoderExternalData: null,
    embedding: null,
    preview: null,
    busy: null,
  },
  setSam: (patch) => set((s) => ({ sam: { ...s.sam, ...patch } })),
  addSamPrompt: (p) =>
    set((s) => ({ sam: { ...s.sam, prompts: [...s.sam.prompts, p] } })),
  removeSamPrompt: (idx) =>
    set((s) => ({
      sam: { ...s.sam, prompts: s.sam.prompts.filter((_, i) => i !== idx) },
    })),
  clearSamPrompts: () => set((s) => ({ sam: { ...s.sam, prompts: [] } })),

  samPathology: {
    modelLoaded: false,
    modelName: null,
    prompts: [],
    manifest: null,
    encoderBytes: null,
    decoderBytes: null,
    encoderExternalData: null,
    decoderExternalData: null,
    embedding: null,
    preview: null,
    roi: null,
    busy: null,
  },
  setSamPathology: (patch) =>
    set((s) => ({ samPathology: { ...s.samPathology, ...patch } })),
  addSamPathologyPrompt: (p) =>
    set((s) => ({
      samPathology: { ...s.samPathology, prompts: [...s.samPathology.prompts, p] },
    })),
  removeSamPathologyPrompt: (idx) =>
    set((s) => ({
      samPathology: {
        ...s.samPathology,
        prompts: s.samPathology.prompts.filter((_, i) => i !== idx),
      },
    })),
  clearSamPathologyPrompts: () =>
    set((s) => ({ samPathology: { ...s.samPathology, prompts: [] } })),

  prefs: loadPrefs(),
  setPrefs: (patch) =>
    set((s) => {
      const next = { ...s.prefs, ...patch };
      savePrefs(next);
      return { prefs: next };
    }),

}));

// ── Local-storage backed preferences ────────────────────────────────────
//
// Keep the prefs simple.
// We persist to localStorage so the user's choice survives reload + the
// auto-update self-restart, but each pref is optional so missing keys
// degrade to safe defaults.

const PREFS_KEY = 'tamias.userPrefs.v1';
/** v0.8.6 — recent-files history persistence key. Bumped to v2
 *  whenever the RecentFile shape changes. */
const RECENT_KEY = 'tamias.recentFiles.v1';

function loadRecentFiles(): RecentFile[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    // Defensive shape check — drop anything that doesn't look right
    // so a corrupt entry can't break the panel.
    return (parsed as Partial<RecentFile>[]).filter(
      (x): x is RecentFile =>
        typeof x?.id === 'string' &&
        typeof x?.kind === 'string' &&
        typeof x?.name === 'string' &&
        typeof x?.bytes === 'number'
    );
  } catch {
    return [];
  }
}

function saveRecentFiles(list: RecentFile[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* quota / privacy mode */
  }
}

// Phase E.2 — rehydrate the model-download directory handle from IDB once the
// store is set up. The store creator can't await IDB synchronously so
// we do this as a fire-and-forget IIFE that calls setPrefs when the
// stored handle resolves. If IDB is unavailable (Safari private mode,
// SSR) the handle stays null and the user re-picks via Settings.
(async () => {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') return;
  try {
    const { readStoredHandle, requestHandlePermission, MODEL_DIR_KEY } = await import('../fs/idb-handle');

    // v0.8.2 — model download dir handle.
    const modelHandle = await readStoredHandle(MODEL_DIR_KEY);
    if (modelHandle) {
      const ok = await requestHandlePermission(modelHandle).catch(() => false);
      if (ok) {
        useAppStore.setState((s) => ({
          prefs: {
            ...s.prefs,
            modelDownloadDirHandle: modelHandle,
            modelDownloadDirName: modelHandle.name,
          },
        }));
      }
    }
  } catch {
    /* IDB read failed — falls back to user re-pick */
  }
})();

function loadPrefs(): UserPrefs {
  if (typeof window === 'undefined') return defaultPrefs();
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return defaultPrefs();
    const parsed = JSON.parse(raw) as Partial<UserPrefs>;
    // The dir handle never round-trips through localStorage (it's not
    // serialisable). Always restore as null; the user re-picks once per
    // session if auto-save is enabled.
    return {
      ...defaultPrefs(),
      ...parsed,
      // FSA handles never round-trip through localStorage. The IDB
      // rehydrate IIFE above patches them in once permission is granted.
      modelDownloadDirHandle: null,
    };
  } catch {
    return defaultPrefs();
  }
}

function savePrefs(p: UserPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    // Strip the live handles before serialising — they'd JSON-stringify
    // to `{}` and confuse the load path. The display-name companions
    // (`modelDownloadDirName`) DOES persist so the
    // Settings panel can show "Last used: …" before the post-reload
    // permission re-prompt clears.
    const { modelDownloadDirHandle: _handle, ...persistable } = p;
    void _handle;
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(persistable));
  } catch {
    /* quota / privacy mode — silently ignore */
  }
}

function defaultPrefs(): UserPrefs {
  return {
    modelDownloadDirHandle: null,
    modelDownloadDirName: null,
    huggingfaceToken: '',
  };
}
