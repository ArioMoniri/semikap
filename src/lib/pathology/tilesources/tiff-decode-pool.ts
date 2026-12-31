// Where TIFF tiles are decoded (#285). In a window (the slide viewer) every
// compressed tile goes to a small pool of module workers, so JPEG, LZW,
// Deflate and JPEG 2000 decoding never blocks the page; geotiff only reads
// the compressed bytes and assembles the decoded tiles on the main thread.
// The workers run the same geotiff decoders with the same parameters, so the
// pixels are the ones an in-thread decode gives. In a worker (pathology
// inference) or in Node (unit tests) there is no pool: geotiff decodes in
// the calling thread, which is already off the main thread.
//
// Each read can carry an AbortSignal. A tile still waiting for a worker when
// its read is aborted is dropped without being decoded; one already being
// decoded finishes in its worker, and the result is thrown away.

import * as Comlink from 'comlink';
import { watchWorker } from '../../diagnostics/crash-log';
import { MAX_WORKER_PROFILES } from '../colour-profile';
import type { TiffDecodeWorkerApi } from '../../../workers/tiff-decode.worker';
import type { FrameDecodeOptions, FrameFormat, FrameSamples } from './frame-image';
import type { RgbaImage } from './mosaic';

/** What geotiff hands a decoder: tile size, bits, predictor and codec tables. */
export type TiffDecoderParameters = Record<string, unknown>;

/** One decoding thread. */
export interface TiffDecodeBackend {
  decode(compression: number, params: TiffDecoderParameters, buffer: ArrayBuffer): Promise<ArrayBuffer>;
  /** Convert RGBA pixels through a colour profile to sRGB (#286). `profile`
   *  is sent the first time this thread sees `key`, null afterwards. */
  transformColour(key: string, profile: Uint8Array | null, rgba: ArrayBuffer): Promise<ArrayBuffer>;
  /** Resample an RGBA window into a target tile (see `ResampleJob`). */
  resample(job: ResampleJob, rgba: ArrayBuffer): Promise<ArrayBuffer>;
  /** Decode one compressed frame of a DICOM whole-slide image to RGBA. */
  decodeImage(format: FrameFormat, buffer: ArrayBuffer, opts: FrameDecodeOptions): Promise<DecodedImage>;
  /** Decode one compressed frame (not JPEG baseline) to its samples. */
  decodeSamples(format: SampleFormat, buffer: ArrayBuffer, opts: FrameDecodeOptions): Promise<FrameSamples>;
  terminate(): void;
}

/** The frame formats whose samples can be read (all but JPEG baseline). */
export type SampleFormat = Exclude<FrameFormat, 'jpeg'>;

/** A decoded image as it crosses from a worker: RGBA bytes and their size. */
export interface DecodedImage {
  width: number;
  height: number;
  rgba: ArrayBuffer;
}

/** A colour profile, with a key that names it for the workers. */
export interface PoolColourProfile {
  key: string;
  bytes: Uint8Array;
}

/** Draw a `width × height` RGBA window at (dx, dy) and `drawW × drawH` into
 *  a `targetW × targetH` tile, smoothed at high quality (as the page did). */
export interface ResampleJob {
  width: number;
  height: number;
  dx: number;
  dy: number;
  drawW: number;
  drawH: number;
  targetW: number;
  targetH: number;
}

/** The part of geotiff's Pool that readRasters / readRGB use. */
export interface GeotiffDecoderPool {
  bindParameters(
    compression: number,
    params: TiffDecoderParameters
  ): { decode(buffer: ArrayBufferLike): Promise<ArrayBufferLike> };
}

export interface TiffDecodePool {
  /** Decode one compressed tile on a free worker. */
  decode(
    compression: number,
    params: TiffDecoderParameters,
    buffer: ArrayBuffer,
    signal?: AbortSignal
  ): Promise<ArrayBuffer>;
  /** Convert RGBA pixels through `profile` to sRGB on a free worker. */
  transformColour(profile: PoolColourProfile, rgba: Uint8ClampedArray, signal?: AbortSignal): Promise<Uint8ClampedArray>;
  /** Resample a read window into its tile on a free worker (#285). */
  resample(job: ResampleJob, rgba: Uint8ClampedArray, signal?: AbortSignal): Promise<Uint8ClampedArray<ArrayBuffer>>;
  /** Decode a DICOM frame on a free worker; `bytes` is copied. */
  decodeImage(format: FrameFormat, bytes: Uint8Array, opts?: FrameDecodeOptions, signal?: AbortSignal): Promise<RgbaImage>;
  /** Decode a DICOM frame to its samples on a free worker; `bytes` is copied. */
  decodeSamples(format: SampleFormat, bytes: Uint8Array, opts?: FrameDecodeOptions, signal?: AbortSignal): Promise<FrameSamples>;
  /** A geotiff `pool` option whose tiles are all tied to `signal`. */
  forRead(signal?: AbortSignal): GeotiffDecoderPool;
  /** Tiles waiting for a worker plus tiles being decoded. */
  pending(): number;
  destroy(): void;
}

interface Job {
  run(slot: Slot): Promise<unknown>;
  signal?: AbortSignal;
  resolve(v: unknown): void;
  reject(e: unknown): void;
  onAbort?: () => void;
}

interface Slot {
  backend: TiffDecodeBackend;
  busy: boolean;
  /** Colour profiles this worker already holds. */
  profiles: Set<string>;
}

export function abortError(): Error {
  return typeof DOMException === 'function'
    ? new DOMException('The tile is no longer needed.', 'AbortError')
    : Object.assign(new Error('The tile is no longer needed.'), { name: 'AbortError' });
}

export function isAbortError(e: unknown): boolean {
  return (e as { name?: unknown } | null)?.name === 'AbortError';
}

export function createTiffDecodePool(opts: {
  size: number;
  spawn: () => TiffDecodeBackend;
  /** Stop the workers after this long without work (ms); 0 never. */
  idleMs?: number;
}): TiffDecodePool {
  const size = Math.max(1, Math.floor(opts.size));
  const idleMs = opts.idleMs ?? 0;
  let slots: Slot[] = [];
  const queue: Job[] = [];
  let running = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;

  const freeSlot = (): Slot | null => {
    const idle = slots.find((s) => !s.busy);
    if (idle) return idle;
    if (slots.length < size) {
      const slot: Slot = { backend: opts.spawn(), busy: false, profiles: new Set() };
      slots.push(slot);
      return slot;
    }
    return null;
  };

  const scheduleIdleStop = () => {
    if (!idleMs) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (running > 0 || queue.length > 0) return scheduleIdleStop();
      for (const s of slots) s.backend.terminate();
      slots = [];
    }, idleMs);
  };

  const pump = () => {
    while (queue.length > 0) {
      const slot = freeSlot();
      if (!slot) return;
      const job = queue.shift()!;
      if (job.onAbort) job.signal?.removeEventListener('abort', job.onAbort);
      if (job.signal?.aborted) {
        job.reject(abortError());
        continue;
      }
      slot.busy = true;
      running++;
      // An abort while decoding settles the read at once; the worker stays
      // busy until its decode returns, so no more than `size` run at a time.
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        job.reject(abortError());
      };
      job.signal?.addEventListener('abort', onAbort, { once: true });
      job
        .run(slot)
        .then(
          (out) => {
            if (!settled) {
              settled = true;
              job.resolve(out);
            }
          },
          (e) => {
            if (!settled) {
              settled = true;
              job.reject(e);
            }
          }
        )
        .finally(() => {
          job.signal?.removeEventListener('abort', onAbort);
          slot.busy = false;
          running--;
          if (!destroyed) {
            pump();
            scheduleIdleStop();
          }
        });
    }
  };

  const submit = <T>(run: (slot: Slot) => Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (destroyed) return Promise.reject(new Error('The tile decoder was stopped.'));
    if (signal?.aborted) return Promise.reject(abortError());
    return new Promise<T>((resolve, reject) => {
      const job: Job = { run, resolve: resolve as (v: unknown) => void, reject };
      if (signal) {
        job.signal = signal;
        job.onAbort = () => {
          const i = queue.indexOf(job);
          if (i < 0) return;
          queue.splice(i, 1);
          reject(abortError());
        };
        signal.addEventListener('abort', job.onAbort, { once: true });
      }
      queue.push(job);
      pump();
    });
  };

  const decode: TiffDecodePool['decode'] = (compression, params, buffer, signal) =>
    submit((slot) => slot.backend.decode(compression, params, buffer), signal);

  return {
    decode,
    async transformColour(profile, rgba, signal) {
      const copy = rgba.slice();
      const out = await submit((slot) => {
        const first = !slot.profiles.has(profile.key);
        if (first) {
          slot.profiles.add(profile.key);
          // The worker keeps the same number, dropping the oldest first.
          for (const old of slot.profiles) {
            if (slot.profiles.size <= MAX_WORKER_PROFILES) break;
            slot.profiles.delete(old);
          }
        }
        return slot.backend.transformColour(profile.key, first ? profile.bytes : null, copy.buffer);
      }, signal);
      return new Uint8ClampedArray(out);
    },
    async resample(job, rgba, signal) {
      const copy = rgba.buffer instanceof ArrayBuffer && rgba.byteOffset === 0 && rgba.byteLength === rgba.buffer.byteLength ? rgba : rgba.slice();
      const out = await submit((slot) => slot.backend.resample(job, copy.buffer as ArrayBuffer), signal);
      return new Uint8ClampedArray(out);
    },
    async decodeImage(format, bytes, opts = {}, signal) {
      const copy = bytes.slice();
      const out = await submit((slot) => slot.backend.decodeImage(format, copy.buffer, opts), signal);
      return { width: out.width, height: out.height, rgba: new Uint8ClampedArray(out.rgba) };
    },
    async decodeSamples(format, bytes, opts = {}, signal) {
      const copy = bytes.slice();
      return submit((slot) => slot.backend.decodeSamples(format, copy.buffer, opts), signal);
    },
    forRead(signal) {
      return {
        bindParameters(compression, params) {
          return {
            decode: (buffer) => decode(compression, params, ownBuffer(buffer), signal),
          };
        },
      };
    },
    pending: () => queue.length + running,
    destroy() {
      destroyed = true;
      if (idleTimer) clearTimeout(idleTimer);
      for (const job of queue.splice(0)) job.reject(new Error('The tile decoder was stopped.'));
      for (const s of slots) s.backend.terminate();
      slots = [];
    },
  };
}

/** A buffer the worker can take over: geotiff's ArrayBuffer source already
 *  hands out a copy of the tile's bytes; anything else is copied. */
function ownBuffer(buffer: ArrayBufferLike): ArrayBuffer {
  if (buffer instanceof ArrayBuffer) return buffer;
  return new Uint8Array(buffer).slice().buffer;
}

function poolSize(): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
  return Math.max(1, Math.min(4, cores - 1));
}

function spawnWorker(): TiffDecodeBackend {
  const worker = watchWorker(
    new Worker(new URL('../../../workers/tiff-decode.worker.ts', import.meta.url), { type: 'module' }),
    'tiff-decode'
  );
  const api = Comlink.wrap<TiffDecodeWorkerApi>(worker);
  return {
    decode: (compression, params, buffer) =>
      api.decode(compression, params, Comlink.transfer(buffer, [buffer])),
    transformColour: (key, profile, rgba) => api.transformColour(key, profile, Comlink.transfer(rgba, [rgba])),
    resample: (job, rgba) => api.resample(job, Comlink.transfer(rgba, [rgba])),
    decodeImage: (format, buffer, opts) => api.decodeImage(format, Comlink.transfer(buffer, [buffer]), opts),
    decodeSamples: (format, buffer, opts) => api.decodeSamples(format, Comlink.transfer(buffer, [buffer]), opts),
    terminate: () => worker.terminate(),
  };
}

let shared: TiffDecodePool | null = null;

/** The page's pool, or null where geotiff should decode in the calling
 *  thread (a worker, or Node). */
export function sharedTiffDecodePool(): TiffDecodePool | null {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') return null;
  shared ??= createTiffDecodePool({ size: poolSize(), spawn: spawnWorker, idleMs: 60_000 });
  return shared;
}
