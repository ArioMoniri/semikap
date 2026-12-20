/**
 * Work that a reload or a closed tab would lose (#152): masks drawn or
 * written by a model, measurements, a slide's brush strokes and results.
 *
 * Each page that holds such work registers a probe. A probe lists the parts
 * of work it holds now, each with a signature that changes when the part
 * changes. An export marks a part saved with the signature it had then, so
 * the browser asks before leaving only while some part has changed since it
 * was last saved (or was never saved). Nothing is stored: this lives in the
 * page and goes with it.
 */

/** One piece of work: `key` names it, `signature` changes when it changes. */
export interface WorkPart {
  key: string;
  signature: string;
}

type Probe = () => readonly WorkPart[];

const probes = new Set<Probe>();
const saved = new Map<string, string>();

/** A page's work, read when the browser is about to leave. Returns the unregister function. */
export function registerWorkProbe(probe: Probe): () => void {
  probes.add(probe);
  return () => {
    probes.delete(probe);
  };
}

function currentParts(): WorkPart[] {
  const out: WorkPart[] = [];
  for (const p of probes) {
    try {
      out.push(...p());
    } catch {
      // A page part way through closing: it holds nothing to lose.
    }
  }
  return out;
}

/** The named parts were just exported or saved, as they are now. */
export function markWorkSaved(...keys: string[]): void {
  const wanted = new Set(keys);
  for (const part of currentParts()) if (wanted.has(part.key)) saved.set(part.key, part.signature);
}

/** Keys of the parts that changed since they were last saved. */
export function unsavedWork(): string[] {
  return currentParts()
    .filter((p) => saved.get(p.key) !== p.signature)
    .map((p) => p.key);
}

let leaveOnce = false;

/** The next leave is asked for by the app itself (the update dialog said what is lost): do not ask again. */
export function leaveWithoutAsking(): void {
  leaveOnce = true;
}

/** The `beforeunload` handler: the browser asks first only while there is unsaved work. */
export function askBeforeLeaving(e: BeforeUnloadEvent): void {
  if (leaveOnce) {
    leaveOnce = false;
    return;
  }
  if (unsavedWork().length === 0) return;
  e.preventDefault();
  // Older browsers need returnValue set; the text is the browser's own.
  e.returnValue = '';
}

/** The parts of a slide's work (components/pathology/PathologyShell.tsx lists them). */
export const PATHOLOGY_WORK = {
  result: 'pathology:result',
  brush: 'pathology:brush',
  measurement: 'pathology:measurement',
  sam: 'pathology:sam',
} as const;

// ------------------------------------------------- radiology segmentations

/** Edits seen on each segmentation of the open study, and on all of them at once (no id given). */
const segEdits = new Map<string, number>();
let segEpoch = 0;

/** The viewer reported changed labels (a brush stroke, an undo, a model result written). */
export function noteSegmentationEdited(segmentationId?: string): void {
  if (segmentationId === undefined) segEpoch++;
  else segEdits.set(segmentationId, (segEdits.get(segmentationId) ?? 0) + 1);
}

/** A segmentation's part, or null while nothing has been drawn or written in it. */
export function segmentationPart(segmentationId: string): WorkPart | null {
  const n = segEdits.get(segmentationId) ?? 0;
  if (n === 0 && segEpoch === 0) return null;
  return { key: segmentationKey(segmentationId), signature: `${n}.${segEpoch}` };
}

export const segmentationKey = (segmentationId: string): string => `segmentation:${segmentationId}`;

/** Simple checksum of a buffer (brush strokes): changes when any value changes, in practice. */
export function bufferSignature(buf: ArrayLike<number>): string | null {
  let h = 0x811c9dc5;
  let any = false;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i]!;
    if (v === 0) continue;
    any = true;
    h = Math.imul(h ^ (i & 0xffff), 16777619);
    h = Math.imul(h ^ (i >>> 16), 16777619);
    h = Math.imul(h ^ v, 16777619);
  }
  return any ? (h >>> 0).toString(16) : null;
}
