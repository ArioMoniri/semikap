// Tile reads of the slide view, with cancellation (#285).
//
// OpenSeadragon asks for every tile it may draw, and keeps asking while a
// zoom animates through the levels in between; it never cancels a request
// it has started. Each request here holds an AbortController. Whenever the
// view moves, `review()` aborts the reads of tiles that left the view (the
// tile decode pool then drops them before they reach a worker) and parks
// them. OpenSeadragon still counts a parked tile as loading, so it does not
// ask again: a parked tile is read again as soon as it is back in view, and
// after `resumeAfterMs` in any case, so no request is left open for good.

import type { TileBitmap } from '../../types';
import type { TileRegion } from './tile-geometry';

/** What the queue needs of an OpenSeadragon image job. */
export interface TileJob {
  finish(bitmap: TileBitmap): void;
  fail(message: string): void;
  /** The tile will never be drawn (`clear`): close the request quietly. */
  drop(): void;
}

interface Entry {
  job: TileJob;
  region: TileRegion;
  controller: AbortController | null;
  parkedAt: number | null;
}

export interface TileQueue {
  start(job: TileJob, region: TileRegion): void;
  /** Park tiles that left the view; read parked tiles that are back. */
  review(): void;
  /** Abort every read and drop every tile (new tiles, viewer closed). */
  clear(): void;
  /** Reads in flight and tiles parked, for tests. */
  stats(): { reading: number; parked: number };
}

export function createTileQueue(opts: {
  read(region: TileRegion, signal: AbortSignal): Promise<TileBitmap>;
  wanted(region: TileRegion): boolean;
  isAbort(e: unknown): boolean;
  resumeAfterMs: number;
  now?: () => number;
  /** Called whenever the number of reads in flight or parked tiles changes. */
  onChange?(stats: { reading: number; parked: number }): void;
}): TileQueue {
  const now = opts.now ?? (() => Date.now());
  const entries = new Set<Entry>();
  const stats = () => {
    let reading = 0;
    let parked = 0;
    for (const e of entries) {
      if (e.controller) reading++;
      else parked++;
    }
    return { reading, parked };
  };
  const changed = () => opts.onChange?.(stats());

  const run = (entry: Entry) => {
    const controller = new AbortController();
    entry.controller = controller;
    entry.parkedAt = null;
    opts.read(entry.region, controller.signal).then(
      (bitmap) => {
        if (entry.controller !== controller) return;
        entries.delete(entry);
        entry.job.finish(bitmap);
        changed();
      },
      (e: unknown) => {
        if (entry.controller !== controller) return;
        if (controller.signal.aborted && opts.isAbort(e)) return;
        entries.delete(entry);
        entry.job.fail((e as Error)?.message ?? String(e));
        changed();
      }
    );
  };

  const park = (entry: Entry) => {
    const controller = entry.controller;
    entry.controller = null;
    entry.parkedAt = now();
    controller?.abort();
  };

  return {
    start(job, region) {
      const entry: Entry = { job, region, controller: null, parkedAt: null };
      entries.add(entry);
      if (opts.wanted(region)) run(entry);
      else entry.parkedAt = now();
      changed();
    },
    review() {
      const t = now();
      for (const entry of entries) {
        const wanted = opts.wanted(entry.region);
        if (entry.controller && !wanted) park(entry);
        else if (entry.parkedAt !== null && (wanted || t - entry.parkedAt >= opts.resumeAfterMs)) run(entry);
      }
      changed();
    },
    clear() {
      const all = [...entries];
      entries.clear();
      for (const entry of all) {
        const controller = entry.controller;
        entry.controller = null;
        controller?.abort();
        entry.job.drop();
      }
      changed();
    },
    stats,
  };
}
