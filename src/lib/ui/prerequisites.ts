/**
 * Prerequisite checklists (UX spec §5, rule 3): when a primary action is
 * blocked, list what is missing instead of showing a wall of disabled
 * buttons. Pure, so the order and wording are unit-tested
 * (tests/prerequisites.test.ts); `ui/Prerequisites.tsx` renders them.
 */

export interface Prerequisite {
  id: string;
  /** What to do, as an instruction ("Run a model in Radiology"). */
  label: string;
  done: boolean;
}

export interface PrerequisiteSummary {
  ready: boolean;
  done: number;
  total: number;
  /** The first item still to do. */
  next: Prerequisite | null;
  /** "1 of 3 done". */
  progress: string;
}

export function summarizePrerequisites(items: readonly Prerequisite[]): PrerequisiteSummary {
  const done = items.filter((i) => i.done).length;
  return {
    ready: done === items.length,
    done,
    total: items.length,
    next: items.find((i) => !i.done) ?? null,
    progress: `${done} of ${items.length} done`,
  };
}

/** Status in words, so colour is never the only cue. */
export function prerequisiteStatus(done: boolean): string {
  return done ? 'Done' : 'To do';
}

/** Score cases › Score the current result. */
export function scorePrerequisites(s: {
  hasPrediction: boolean;
  hasReference: boolean;
}): Prerequisite[] {
  return [
    {
      id: 'prediction',
      label: 'Run a model in Radiology, or pick a viewer segmentation',
      done: s.hasPrediction,
    },
    { id: 'reference', label: 'Set a reference under Reference', done: s.hasReference },
  ];
}

/** Score cases › Batch. */
export function batchPrerequisites(s: { models: number }): Prerequisite[] {
  return [
    {
      id: 'models',
      label: `Add two models under Library (${Math.min(s.models, 2)} of 2)`,
      done: s.models >= 2,
    },
  ];
}

/** Analysis and governance › Governance: one item per output it unlocks. */
export function governancePrerequisites(s: {
  loadedModel: boolean;
  registered: number;
  records: number;
}): Prerequisite[] {
  return [
    {
      id: 'model-card',
      // The card needs the model's metadata: the loaded model's, or what the
      // registry kept for a model added or cached before.
      label: 'Load a model in Radiology, or add one under Library, for its model card',
      done: s.loadedModel || s.registered > 0,
    },
    {
      id: 'definition',
      label: 'Add a model under Library to download a benchmark definition',
      done: s.registered > 0,
    },
    {
      id: 'reference-set',
      label: 'Score or import results to download the reference set and write the addendum',
      done: s.records > 0,
    },
  ];
}

export type FoundationBenchMode = 'encoder' | 'vqa' | 'hallucination' | 'world-model';

/** Foundation models › Benchmark, once a model of the kind is loaded. */
export function foundationBenchPrerequisites(s: {
  chosen: number;
  images: number;
  csv: boolean;
  mode: FoundationBenchMode;
  /** Set when a custom vocabulary is needed: whether its file is chosen. */
  vocabulary?: boolean;
}): Prerequisite[] {
  const items: Prerequisite[] = [
    { id: 'models', label: 'Tick at least one model', done: s.chosen > 0 },
    {
      id: 'images',
      label: s.mode === 'world-model' ? 'Choose the frames of a clip' : 'Choose the image folder',
      done: s.images > 0,
    },
  ];
  if (s.mode !== 'world-model') {
    items.push({
      id: 'csv',
      label:
        s.mode === 'encoder'
          ? 'Choose the labels CSV'
          : s.mode === 'hallucination'
            ? 'Choose the object annotations'
            : 'Choose the questions CSV',
      done: s.csv,
    });
  }
  if (s.vocabulary !== undefined) {
    items.push({ id: 'vocabulary', label: 'Choose the vocabulary JSON', done: s.vocabulary });
  }
  return items;
}
