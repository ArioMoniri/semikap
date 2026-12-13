/**
 * The radiology examples of Open › Examples: one list, the example that ships
 * with the app first, then the ones downloaded once into browser storage
 * (OPFS, or memory for the session where OPFS is blocked).
 *
 * Every image is a real, public one. Each entry says what it is, where it is
 * from and under which licence, in one line (`summary`) and in full (`credit`);
 * examples/README.md has the same. Sizes are the files' real sizes in bytes,
 * so a row can say "7.4 MB download" before anything is fetched
 * (tests/examples-list.test.ts checks the ones that are in this repository).
 *
 * Downloads come only from the host the examples have always used
 * (raw.githubusercontent.com, for this repository and for
 * niivue/niivue-demo-images). {@link downloadExample} reads each response as a
 * stream, so the row shows bytes done of bytes expected; a file is written to
 * storage only once it has arrived whole, so cancelling or losing the
 * connection never leaves part of a file behind.
 */

import type { Bytes } from '../../types';
import { asBytes } from '../../types';
import { sessionStore } from './storage-probe';
import { SHIPPED_EXAMPLE } from './shipped-example';

const ROOT_DIR = 'tamias-examples';

/** One file of a downloadable example. */
export interface ExampleFileSpec {
  name: string;
  /** What the file is, for Manage downloads. */
  description: string;
  /** Absolute URL it is fetched from. */
  url: string;
  /** Its size in bytes, used until the server says (Content-Length). */
  bytes: number;
}

export interface ExampleFile extends Omit<ExampleFileSpec, 'bytes'> {
  /** Size the list expects. */
  expected: number;
  /** Bytes in the saved copy, or null if not downloaded. */
  bytes: number | null;
}

export interface Example {
  id: string;
  /** Row title. */
  name: string;
  /** One plain line: what it is, its source and licence. At most 120 characters. */
  summary: string;
  /** Source, licence and attribution in full (Manage downloads). */
  credit: string;
  /**
   * What opening it shows: the study that ships with the app, a downloaded
   * file, or nothing (a model for the study that is already open).
   */
  image: { kind: 'shipped' } | { kind: 'file'; name: string } | null;
  /** The model run by its next step: the shipped one, downloaded files, or none (image only). */
  model: { kind: 'shipped' } | { kind: 'files'; onnx: string; manifest: string } | null;
  /** Said under the next step's button. At most 120 characters. */
  nextHelper: string;
  /** Files to download; empty for the example that ships with the app. */
  files: ExampleFileSpec[];
}

const SELF_BASE_URL = 'https://raw.githubusercontent.com/ArioMoniri/semikap/main/examples';
const NIIVUE_DEMO_BASE = 'https://raw.githubusercontent.com/niivue/niivue-demo-images/main';

const NIIVUE_REPO = 'github.com/niivue/niivue-demo-images (BSD 2-Clause, © 2022 Chris Rorden)';
const OWN_MODEL = 'Model made for TAMIAS (CC0), from github.com/ArioMoniri/semikap.';

/** The head CT angiogram: one file, shared by its two rows. */
const HEAD_CTA_FILE: ExampleFileSpec = {
  name: 'CT_AVM.nii.gz',
  description: 'Head CT angiogram',
  url: `${SELF_BASE_URL}/CT_AVM.nii.gz`,
  bytes: 474_370,
};
const HEAD_CTA_CREDIT =
  `CT_AVM.nii.gz from ${NIIVUE_REPO}. That repository names github.com/IbisNeuronav/PRISMDatabase as its origin.`;

const LIVER_MODEL_FILES: ExampleFileSpec[] = [
  {
    name: 'liver_vessel_band.onnx',
    description: 'Threshold model, 100 to 280 HU',
    url: `${SELF_BASE_URL}/liver_vessel_band.onnx`,
    bytes: 466,
  },
  {
    name: 'liver_vessel_band.json',
    description: 'Settings of the threshold model',
    url: `${SELF_BASE_URL}/liver_vessel_band.json`,
    bytes: 550,
  },
];

/**
 * The list, in the order the panel shows it. The first entry is the example
 * that ships with the app (lib/fs/shipped-example.ts); the rest are downloads.
 * Ids are kept from earlier versions, so recent files still name them.
 */
export const EXAMPLES: readonly Example[] = [
  {
    id: SHIPPED_EXAMPLE.id,
    name: SHIPPED_EXAMPLE.name,
    summary: SHIPPED_EXAMPLE.summary,
    credit: SHIPPED_EXAMPLE.credit,
    image: { kind: 'shipped' },
    model: { kind: 'shipped' },
    nextHelper: SHIPPED_EXAMPLE.model.helper,
    files: [],
  },
  {
    id: 'liver-vessels-ct-abdo',
    name: 'Abdominal CT',
    summary: 'Real abdominal CT with a simple threshold model. From niivue-demo-images, BSD 2-Clause.',
    credit:
      `CT_Abdo.nii.gz from ${NIIVUE_REPO}. That repository says it was provided by Steve Pieper ` +
      `and comes from a 3D Slicer example dataset (CTA-cardio). ${OWN_MODEL}`,
    image: { kind: 'file', name: 'CT_Abdo.nii.gz' },
    model: { kind: 'files', onnx: 'liver_vessel_band.onnx', manifest: 'liver_vessel_band.json' },
    nextHelper: 'Marks every voxel between 100 and 280 HU: vessels with contrast, and bone too. Not a clinical model.',
    files: [
      {
        name: 'CT_Abdo.nii.gz',
        description: 'Abdominal CT',
        url: `${NIIVUE_DEMO_BASE}/CT_Abdo.nii.gz`,
        bytes: 7_753_434,
      },
      ...LIVER_MODEL_FILES,
    ],
  },
  {
    id: 'brain-mr-mni',
    name: 'Brain MR template',
    summary: 'Average T1 brain of 152 people (ICBM 152). Image only. From niivue-demo-images, BSD 2-Clause.',
    credit:
      `mni152.nii.gz from ${NIIVUE_REPO}. That repository says it is derived from the ICBM 152 ` +
      'Nonlinear atlases, version 2009 (McConnell Brain Imaging Centre, Montreal Neurological Institute).',
    image: { kind: 'file', name: 'mni152.nii.gz' },
    model: null,
    nextHelper: 'No model comes with this image. Outline a structure yourself with a click or a box.',
    files: [
      {
        name: 'mni152.nii.gz',
        description: 'Brain MR template',
        url: `${NIIVUE_DEMO_BASE}/mni152.nii.gz`,
        bytes: 4_336_029,
      },
    ],
  },
  {
    // CT_AVM.nii.gz holds scaled values from 0 to 563, not Hounsfield units: the row says so.
    id: 'avm-threshold',
    name: 'Head CT angiogram',
    summary: 'Real CT angiogram of the head, vessels only; values are not in HU. From niivue-demo-images, BSD 2-Clause.',
    credit: `${HEAD_CTA_CREDIT} ${OWN_MODEL}`,
    image: { kind: 'file', name: 'CT_AVM.nii.gz' },
    model: { kind: 'files', onnx: 'threshold_seg.onnx', manifest: 'threshold_seg.json' },
    nextHelper: 'Marks the brightest voxels: the larger vessels. Not a clinical model.',
    files: [
      HEAD_CTA_FILE,
      {
        name: 'threshold_seg.onnx',
        description: 'Threshold model, brightest voxels',
        url: `${SELF_BASE_URL}/threshold_seg.onnx`,
        bytes: 310,
      },
      {
        name: 'threshold_seg.json',
        description: 'Settings of the threshold model',
        url: `${SELF_BASE_URL}/threshold_seg.json`,
        bytes: 531,
      },
    ],
  },
  {
    id: 'avm-vessel-bandpass-model',
    name: 'Head CT angiogram, second model',
    summary: 'The same image with a second model, to compare two models in Evaluate. Model made for TAMIAS, CC0.',
    credit: `${HEAD_CTA_CREDIT} ${OWN_MODEL}`,
    image: { kind: 'file', name: 'CT_AVM.nii.gz' },
    model: { kind: 'files', onnx: 'avm_vessel_bandpass.onnx', manifest: 'avm_vessel_bandpass.json' },
    nextHelper: 'Marks mid-bright voxels and leaves out the brightest. Not a clinical model.',
    files: [
      HEAD_CTA_FILE,
      {
        name: 'avm_vessel_bandpass.onnx',
        description: 'Second model for the head CT angiogram',
        url: `${SELF_BASE_URL}/avm_vessel_bandpass.onnx`,
        bytes: 462,
      },
      {
        name: 'avm_vessel_bandpass.json',
        description: 'Settings of the second model',
        url: `${SELF_BASE_URL}/avm_vessel_bandpass.json`,
        bytes: 547,
      },
    ],
  },
  {
    id: 'liver-vessel-band-model',
    name: 'Threshold model, for your own CT',
    summary: 'Only a model, no image: it marks 100 to 280 HU on a CT of your own. Made for TAMIAS, CC0.',
    credit: OWN_MODEL,
    image: null,
    model: { kind: 'files', onnx: 'liver_vessel_band.onnx', manifest: 'liver_vessel_band.json' },
    nextHelper: 'Marks every voxel between 100 and 280 HU on the open study, bone included. Not a clinical model.',
    files: LIVER_MODEL_FILES,
  },
];

/** The id an earlier version used for the example that ships with the app. */
const FORMER_IDS: Record<string, string> = {
  'synthetic-ct': SHIPPED_EXAMPLE.id,
};

export function exampleById(id: string): Example | null {
  const now = FORMER_IDS[id] ?? id;
  return EXAMPLES.find((e) => e.id === now) ?? null;
}

/** OPFS folder, or memory for the session where OPFS is blocked (private window). */
const store = sessionStore(ROOT_DIR);
const root = () => store.dir();

async function savedSize(dir: FileSystemDirectoryHandle, name: string): Promise<number | null> {
  try {
    const fh = await dir.getFileHandle(name);
    return (await fh.getFile()).size;
  } catch {
    return null;
  }
}

/** The files of one example with the size of each saved copy. */
export async function listExampleFiles(id: string): Promise<ExampleFile[]> {
  const ex = exampleById(id);
  if (!ex) return [];
  const dir = await root();
  return Promise.all(
    ex.files.map(async (f) => ({
      name: f.name,
      description: f.description,
      url: f.url,
      expected: f.bytes,
      bytes: await savedSize(dir, f.name),
    }))
  );
}

/** Saved size of every downloadable file, by name (null: not downloaded). Files shared by two examples appear once. */
export async function savedExampleFiles(): Promise<Map<string, number | null>> {
  const dir = await root();
  const names = [...new Set(EXAMPLES.flatMap((e) => e.files.map((f) => f.name)))];
  const sizes = await Promise.all(names.map((n) => savedSize(dir, n)));
  return new Map(names.map((n, i) => [n, sizes[i]!]));
}

export async function readExample(name: string): Promise<Bytes | null> {
  const dir = await root();
  try {
    const fh = await dir.getFileHandle(name);
    const f = await fh.getFile();
    return asBytes(new Uint8Array(await f.arrayBuffer()));
  } catch {
    return null;
  }
}

export async function deleteExample(name: string): Promise<void> {
  const dir = await root();
  await dir.removeEntry(name).catch(() => undefined);
}

/** Remove every downloaded example file. */
export async function deleteAllExamples(): Promise<void> {
  const dir = await root();
  const names = new Set(EXAMPLES.flatMap((e) => e.files.map((f) => f.name)));
  for (const name of names) {
    await dir.removeEntry(name).catch(() => undefined);
  }
}

// --- Download ----------------------------------------------------------------

/** Why a download stopped. One message and one action per kind (lib/ui/example-copy.ts). */
export type DownloadFailure =
  /** The request or its stream failed: the network went away. */
  | { kind: 'connection'; saved: number; total: number }
  /** The server answered with an error status. */
  | { kind: 'server'; status: number }
  /** The browser would not keep the file. */
  | { kind: 'storage'; bytes: number };

export class ExampleDownloadError extends Error {
  constructor(readonly failure: DownloadFailure) {
    super(`Example download failed (${failure.kind})`);
    this.name = 'ExampleDownloadError';
  }
}

export interface DownloadProgress {
  /** Bytes received so far, over all files of this download. */
  loaded: number;
  /** Bytes expected: Content-Length where the server gives it, else the list's size. */
  total: number;
  /** Milliseconds since the first bytes arrived (0 before that). */
  dataMs: number;
  /** No bytes for `stallMs`: the row says it is still waiting. */
  stalled: boolean;
}

/** Where downloaded files go. The default is the examples folder in browser storage. */
export interface ExampleStore {
  has(name: string): Promise<boolean>;
  write(name: string, data: Uint8Array): Promise<void>;
  remove(name: string): Promise<void>;
}

const browserStore: ExampleStore = {
  has: async (name) => (await savedSize(await root(), name)) !== null,
  write: (name, data) => store.write(name, data),
  remove: (name) => deleteExample(name),
};

export interface DownloadOptions {
  /** Cancel: aborts the request in flight. Files already saved whole stay. */
  signal?: AbortSignal;
  onProgress?(p: DownloadProgress): void;
  /** Milliseconds without data before `stalled` is reported (20 s). */
  stallMs?: number;
  fetch?: typeof fetch;
  store?: ExampleStore;
  now?(): number;
}

const isAbort = (e: unknown, signal?: AbortSignal) =>
  signal?.aborted === true || (e instanceof DOMException && e.name === 'AbortError');

/** The server's size for the body as the stream delivers it, or null when it does not say. */
function contentLength(resp: Response): number | null {
  // With a content encoding the header counts compressed bytes, the stream decoded ones.
  if (resp.headers.get('content-encoding')) return null;
  const n = Number(resp.headers.get('content-length'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Fetch the files of an example that are not saved yet, one after the other.
 * Resolves 'done' when every file is saved, 'cancelled' when `signal` aborted.
 * Throws {@link ExampleDownloadError} otherwise. Files saved before a failure
 * or a cancel stay, so trying again continues from there; the file in flight
 * is never written in part.
 */
export async function downloadExample(id: string, opts: DownloadOptions = {}): Promise<'done' | 'cancelled'> {
  const ex = exampleById(id);
  if (!ex) throw new Error(`Unknown example "${id}"`);
  const { signal, onProgress } = opts;
  const fetchFn = opts.fetch ?? fetch;
  const files = opts.store ?? browserStore;
  const now = opts.now ?? (() => performance.now());
  const stallMs = opts.stallMs ?? 20_000;

  const saved = await Promise.all(ex.files.map((f) => files.has(f.name)));
  const missing = ex.files.filter((_, i) => !saved[i]);
  let savedCount = ex.files.length - missing.length;
  const sizes = new Map(missing.map((f) => [f.name, f.bytes]));
  const total = () => [...sizes.values()].reduce((a, b) => a + b, 0);
  let before = 0; // bytes of the files finished in this call
  let firstData: number | null = null;
  let stalled = false;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;

  const report = (inFile: number) =>
    onProgress?.({
      loaded: before + inFile,
      total: Math.max(total(), before + inFile),
      dataMs: firstData === null ? 0 : now() - firstData,
      stalled,
    });
  const watch = (inFile: number) => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      stalled = true;
      report(inFile);
    }, stallMs);
  };
  const connectionLost = () =>
    new ExampleDownloadError({ kind: 'connection', saved: savedCount, total: ex.files.length });

  try {
    report(0);
    for (const f of missing) {
      if (signal?.aborted) return 'cancelled';
      let inFile = 0;
      watch(inFile);
      let resp: Response;
      try {
        resp = await fetchFn(f.url, { cache: 'no-store', ...(signal ? { signal } : {}) });
      } catch (e) {
        if (isAbort(e, signal)) return 'cancelled';
        throw connectionLost();
      }
      if (!resp.ok) throw new ExampleDownloadError({ kind: 'server', status: resp.status });
      const declared = contentLength(resp);
      if (declared !== null) sizes.set(f.name, declared);

      const chunks: Uint8Array[] = [];
      try {
        const reader = resp.body?.getReader();
        if (!reader) {
          chunks.push(new Uint8Array(await resp.arrayBuffer()));
          inFile = chunks[0]!.byteLength;
        } else {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            inFile += value.byteLength;
            firstData ??= now();
            stalled = false;
            if (inFile > sizes.get(f.name)!) sizes.set(f.name, inFile);
            watch(inFile);
            report(inFile);
          }
        }
      } catch (e) {
        if (isAbort(e, signal)) return 'cancelled';
        throw connectionLost();
      }
      if (signal?.aborted) return 'cancelled';
      clearTimeout(stallTimer);
      // The file arrived whole: its real size replaces the expected one.
      sizes.set(f.name, inFile);
      const whole = new Uint8Array(inFile);
      let at = 0;
      for (const c of chunks) {
        whole.set(c, at);
        at += c.byteLength;
      }
      try {
        await files.write(f.name, whole);
      } catch {
        // Whatever the browser kept of it goes: a later try starts this file afresh.
        await files.remove(f.name).catch(() => undefined);
        throw new ExampleDownloadError({ kind: 'storage', bytes: total() });
      }
      before += inFile;
      savedCount += 1;
      report(0);
    }
    return 'done';
  } finally {
    clearTimeout(stallTimer);
  }
}
