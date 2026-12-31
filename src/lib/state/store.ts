import { create } from 'zustand';
import type { RuntimeTimings } from '../benchmark/runtime-log';
import type { BackendKind, BackendReport } from '../inference/backend-plan';
import type { NativeOrtStatus } from '../inference/native-backend';
import type { RecordedRun } from '../inference/run-inputs';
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
import { loadRecentFiles, saveRecentFiles, withRecentFile, type RecentFile } from './recent-files';
import { nextTask } from '../ohif/next-task';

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
  /**
   * Set when the NIfTI file does not say how it is oriented (#176): shown on
   * the study for as long as it is open, and written into exports.
   */
  orientationWarning?: string;
}

export interface ModelRecord {
  source: PickedFile;
  /** The network; for an ensemble, its first member (the members run from `members`). */
  bytes: Bytes;
  /** The network's SHA-256; for an ensemble, the run identity (src/lib/inference/manifest.ts `ensembleDigestInput`). */
  hash: string;
  manifest: ModelManifest;
  /** Ensembles: every member's network, in `manifest.ensemble.members` order. */
  members?: Bytes[];
}

export interface ProgressState {
  active: boolean;
  stage: string;
  fraction: number;
  message?: string;
}

export interface RunMeta {
  /** Resolved EP: `native` is ONNX Runtime in the desktop app's own process. */
  provider: 'webgpu' | 'webnn' | 'wasm' | 'native';
  /** EPs attempted, in order. */
  attempted: string[];
  /** Why the native runtime was tried and not used for this run. */
  nativeError?: string;
  /** ISO timestamp the run started. */
  startedAt: string;
  /** Time per stage of the run (absent before the run finishes). */
  timings?: RuntimeTimings;
  /**
   * The identity the run's result is recorded under (src/lib/inference/run-inputs.ts): an
   * ensemble run without its mirror TTA is another model than one with it, in Score, Export
   * and Details too.
   */
  model?: RecordedRun;
}

export interface AppState {
  backend: BackendInfo | null;
  setBackend(b: BackendInfo): void;

  /** Desktop app only: whether native ONNX Runtime loaded (null in a browser). */
  nativeOrt: NativeOrtStatus | null;
  setNativeOrt(s: NativeOrtStatus): void;

  /** The backend each model kind last ran on in this window's workers, and why (issue #40). */
  backendReports: Partial<Record<BackendKind, BackendReport>>;
  setBackendReport(r: BackendReport): void;

  volume: VolumeRecord | null;
  setVolume(v: VolumeRecord | null): void;

  model: ModelRecord | null;
  setModel(m: ModelRecord | null): void;

  /** True once the embedded OHIF viewer has started. */
  viewerReady: boolean;
  setViewerReady(ready: boolean): void;
  /**
   * A way back to the page that opened the study (a comparison's case, #155):
   * shown beside the study name while `study` (its file name) is the one open.
   */
  returnTo: { href: string; label: string; study: string } | null;
  setReturnTo(r: { href: string; label: string; study: string } | null): void;
  /** /ohif/ could not load: offline before the viewer was ever downloaded. */
  viewerUnavailable: boolean;
  setViewerUnavailable(on: boolean): void;
  /** The viewer did not start, after one automatic reload; "Try again" is offered (#190). */
  viewerStartFailed: boolean;
  setViewerStartFailed(on: boolean): void;

  /** OHIF segmentations (labelmaps) currently loaded, for panel pickers. */
  segmentations: SegmentationSummary[];
  setSegmentations(list: SegmentationSummary[]): void;

  /**
   * Recent-files history of the profile shown (`recentFilesProfile`): every
   * image, mask and model loaded, newest first, kept across reloads in that
   * profile's storage (lib/state/recent-files.ts). Only metadata is kept,
   * never file contents. Browsers expose no absolute paths, so `path` is the
   * file name there; the desktop file picker gives full paths.
   */
  recentFiles: RecentFile[];
  /** The profile whose recent files are shown and recorded; null when signed out (nothing is kept). */
  recentFilesProfile: string | null;
  /** Show (and from now on record into) a profile's recent files. */
  showRecentFilesOf(profileId: string | null): void;
  addRecentFile(f: RecentFile): void;
  clearRecentFiles(): void;

  result: RunResult | null;
  setResult(r: RunResult | null): void;

  runMeta: RunMeta | null;
  setRunMeta(m: RunMeta | null): void;

  progress: ProgressState;
  setProgress(p: Partial<ProgressState>): void;

  /** What opening a local study is doing (NIfTI / NRRD conversion), or null. */
  studyProgress: string | null;
  setStudyProgress(text: string | null): void;

  /** The latest 10 different errors; a repeat moves to the end with its count raised. */
  errors: AppError[];
  /** Different errors dropped from `errors` to keep it at 10 (the Problems list says "and N earlier"). */
  errorsEarlier: number;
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
  | {
      stage: 'encoding';
      label: string;
      /** When it started (ms since the epoch), for the seconds it has taken. */
      startedAt?: number;
      /** A run over slices (propagation): slices done of `total`. */
      done?: number;
      total?: number;
    }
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

/**
 * Device-wide preferences. The Hugging Face token used to be one of them; it
 * is now kept per profile (src/lib/state/hf-token.ts).
 */
export interface UserPrefs {
  /**
   * v0.8.2 — directory the user picked in Settings for model downloads.
   * When null (default), OPFS is used. The handle lives in IDB; the display
   * name in localStorage.
   */
  modelDownloadDirHandle: FileSystemDirectoryHandle | null;
  modelDownloadDirName: string | null;
  /**
   * Where models are saved was chosen in Settings: a folder, or browser
   * storage kept on purpose ("Keep browser storage"). Home's Getting started
   * reads it. Per device, like the folder itself.
   */
  modelStorageChosen: boolean;
}

/**
 * One entry in the in-app error list. `stack` is captured when available
 * (typically the original Error.stack from a worker / async catch) so users
 * without DevTools can still copy the trace from the UI.
 */
export interface AppError {
  message: string;
  stack?: string;
  /** How many times this message happened; 1 when absent. */
  count?: number;
  /**
   * 'study': the study failed to open or load. Such errors are stale once
   * another open starts, and the session clears them then.
   */
  kind?: 'study';
}

/** Where the user prefs live (read by loadPrefs while the store below is created, so declared first). */
const PREFS_KEY = 'tamias.userPrefs.v2';
/**
 * Before v2. Its prefs were never read back (the key was declared after the
 * store), and it held a device-wide Hugging Face token: the folder choice is
 * carried over once, the token is dropped, and the key is deleted.
 */
const LEGACY_PREFS_KEY = 'tamias.userPrefs.v1';

/**
 * Counts of the problems dropped from `errors` (past the latest 10), so one
 * that comes back is not counted twice and keeps its count (N3). At most 200
 * are remembered; a problem forgotten past that is counted as new again.
 */
const droppedErrors = new Map<string, number>();
function rememberDropped(e: AppError): void {
  droppedErrors.set(e.message, e.count ?? 1);
  if (droppedErrors.size > 200) droppedErrors.delete(droppedErrors.keys().next().value!);
}

/** Progress with nothing running and nothing to say. */
function isIdle(p: ProgressState): boolean {
  return !p.active && p.stage === 'idle' && p.fraction === 0 && p.message === undefined;
}

export const useAppStore = create<AppState>((set) => ({
  backend: null,
  setBackend: (b) => set({ backend: b }),

  nativeOrt: null,
  setNativeOrt: (s) => set({ nativeOrt: s }),

  backendReports: {},
  setBackendReport: (r) => set((st) => ({ backendReports: { ...st.backendReports, [r.kind]: r } })),

  volume: null,
  setVolume: (v) => {
    // A real file landed: it joins the profile's recent files. The browser
    // gives no absolute path, so `path` is the name hint (the desktop file
    // picker gives a full path).
    // In a task after the one that shows the study: the list is saved, and
    // the views showing it render again (#240).
    if (v?.source) {
      const file: RecentFile = {
        id: `${Date.now()}-${(v.source.name ?? '?').slice(-12)}`,
        kind: 'image',
        name: v.source.name ?? '(unnamed)',
        path: v.source.hint ?? v.source.name ?? '',
        bytes: v.source.bytes?.byteLength ?? 0,
        loadedAt: new Date().toISOString(),
        workspace: 'radiology',
      };
      // The profile it was opened in: a profile switch can come before that task.
      const profile = useAppStore.getState().recentFilesProfile;
      void nextTask().then(() => {
        if (useAppStore.getState().recentFilesProfile === profile) useAppStore.getState().addRecentFile(file);
        else saveRecentFiles(profile, withRecentFile(loadRecentFiles(profile), file));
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
    // Another series: what the Run tab said about the last run (finished, failed) was about the
    // series before (#157, F-33). A run under way keeps its progress.
    set((s) =>
      s.volume?.seriesInstanceUID === v.seriesInstanceUID || s.progress.active
        ? { volume: v, result: null }
        : {
            volume: v,
            result: null,
            runMeta: null,
            // Already idle: the same object, so what shows the progress does not render again (#240).
            progress: isIdle(s.progress) ? s.progress : { active: false, stage: 'idle', fraction: 0 },
          }
    );
  },

  model: null,
  setModel: (m) => {
    if (m?.source) {
      useAppStore.getState().addRecentFile({
        id: `${Date.now()}-${(m.source.name ?? '?').slice(-12)}`,
        kind: 'model',
        name: m.source.name ?? '(unnamed)',
        path: m.source.hint ?? m.source.name ?? '',
        bytes: m.bytes?.byteLength ?? 0,
        loadedAt: new Date().toISOString(),
        workspace: 'radiology',
        // Home loads it again from browser storage while it is cached there.
        ...(m.hash ? { hash: m.hash } : {}),
      });
    }
    set({ model: m, result: null });
  },

  viewerReady: false,
  setViewerReady: (ready) => set({ viewerReady: ready }),
  returnTo: null,
  setReturnTo: (returnTo) => set({ returnTo }),
  viewerUnavailable: false,
  setViewerUnavailable: (on) => set({ viewerUnavailable: on }),
  viewerStartFailed: false,
  setViewerStartFailed: (on) => set({ viewerStartFailed: on }),

  segmentations: [],
  setSegmentations: (list) => set({ segmentations: list }),

  // Empty until lib/state/profile-switch.ts shows the active profile's list.
  recentFiles: [],
  recentFilesProfile: null,
  showRecentFilesOf: (profileId) => set({ recentFilesProfile: profileId, recentFiles: loadRecentFiles(profileId) }),
  addRecentFile: (f) =>
    set((s) => {
      const next = withRecentFile(s.recentFiles, f);
      saveRecentFiles(s.recentFilesProfile, next);
      return { recentFiles: next };
    }),
  clearRecentFiles: () =>
    set((s) => {
      saveRecentFiles(s.recentFilesProfile, []);
      return { recentFiles: [] };
    }),

  result: null,
  setResult: (r) => set({ result: r }),

  runMeta: null,
  setRunMeta: (m) => set({ runMeta: m }),

  studyProgress: null,
  setStudyProgress: (text) => set({ studyProgress: text }),

  progress: { active: false, stage: 'idle', fraction: 0 },
  setProgress: (p) =>
    set((s) => ({ progress: { ...s.progress, ...p } as ProgressState })),

  errors: [],
  errorsEarlier: 0,
  pushError: (message, opts) =>
    set((s) => {
      const same = s.errors.find((e) => e.message === message);
      // A problem dropped earlier that comes back is the same problem: its count goes on (N3).
      const before = same ? 0 : (droppedErrors.get(message) ?? 0);
      droppedErrors.delete(message);
      const stack = opts?.stack ?? same?.stack;
      const count = same ? (same.count ?? 1) + 1 : before + 1;
      const kept = [
        ...s.errors.filter((e) => e !== same),
        {
          message,
          ...(count > 1 ? { count } : {}),
          ...(stack !== undefined ? { stack } : {}),
          ...(opts?.kind !== undefined ? { kind: opts.kind } : {}),
        },
      ];
      const drop = Math.max(0, kept.length - 10);
      for (const e of kept.slice(0, drop)) rememberDropped(e);
      return { errors: kept.slice(drop), errorsEarlier: Math.max(0, s.errorsEarlier + drop - (before > 0 ? 1 : 0)) };
    }),
  clearErrors: (kind) =>
    set((s) => {
      // Nothing to clear: the same list, so nothing showing it renders again (#240).
      if (kind) return s.errors.some((e) => e.kind === kind) ? { errors: s.errors.filter((e) => e.kind !== kind) } : s;
      droppedErrors.clear();
      return { errors: [], errorsEarlier: 0 };
    }),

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

// PREFS_KEY is declared above the store: loadPrefs() runs while the store is created.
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

interface PrefsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The persistable prefs in a stored JSON value; anything else in it (an old token) is ignored. */
function parsePrefs(raw: string): UserPrefs {
  const o = JSON.parse(raw) as Record<string, unknown> | null;
  const prefs = defaultPrefs();
  if (o && typeof o === 'object') {
    if (typeof o.modelDownloadDirName === 'string') prefs.modelDownloadDirName = o.modelDownloadDirName;
    if (typeof o.modelStorageChosen === 'boolean') prefs.modelStorageChosen = o.modelStorageChosen;
  }
  return prefs;
}

/**
 * Read the prefs, moving v1's over once: its folder choice is kept, its
 * Hugging Face token is not, and the v1 key is removed. The dir handle never
 * round-trips through localStorage; the IDB rehydrate IIFE above patches it
 * in once permission is granted.
 */
function readPrefs(ls: PrefsStorage): UserPrefs {
  let prefs = defaultPrefs();
  try {
    const raw = ls.getItem(PREFS_KEY);
    const legacy = raw === null ? ls.getItem(LEGACY_PREFS_KEY) : null;
    if (raw !== null) prefs = parsePrefs(raw);
    else if (legacy !== null) {
      try {
        prefs = parsePrefs(legacy);
      } catch {
        /* unreadable: defaults */
      }
      writePrefs(ls, prefs);
    }
  } catch {
    /* unreadable or blocked: defaults */
  }
  try {
    ls.removeItem(LEGACY_PREFS_KEY);
  } catch {
    /* blocked storage holds nothing to remove */
  }
  return prefs;
}

function loadPrefs(): UserPrefs {
  if (typeof window === 'undefined') return defaultPrefs();
  try {
    return readPrefs(window.localStorage);
  } catch {
    return defaultPrefs();
  }
}

function writePrefs(ls: PrefsStorage, p: UserPrefs): void {
  try {
    // Only the display name of the folder persists, so Settings can show
    // "Last used: …" before the post-reload permission re-prompt clears.
    const persistable = {
      modelDownloadDirName: p.modelDownloadDirName,
      modelStorageChosen: p.modelStorageChosen,
    };
    ls.setItem(PREFS_KEY, JSON.stringify(persistable));
  } catch {
    /* quota / privacy mode — silently ignore */
  }
}

function savePrefs(p: UserPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    writePrefs(window.localStorage, p);
  } catch {
    /* storage blocked: the prefs last for this session */
  }
}

function defaultPrefs(): UserPrefs {
  return {
    modelDownloadDirHandle: null,
    modelDownloadDirName: null,
    modelStorageChosen: false,
  };
}
