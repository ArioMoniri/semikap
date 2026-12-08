/**
 * Library's shared state: whether the Add model sheet is open (it is the one
 * place a model is added, opened from Library, Review › Run, Evaluate, Home
 * and the palette), what happens once a model is added, and a request to try
 * a model in Review (Library › Details › "Try on the open series"), and
 * whether Pathology has a slide open (for that button's words).
 *
 * Memory only: nothing here is stored.
 */

import { create } from 'zustand';
import type { PathologyModelRecord } from '../pathology/model-record';
import type { ModelRecord } from './store';
import type { FoundationManifest } from '../foundation/manifest';

/** Where the sheet was opened from; Review adds the model and loads it. */
export type AddModelFrom = 'library' | 'radiology' | 'pathology' | 'evaluate' | 'home';

/** A model the sheet added, as the opener needs it. */
export type AddedModel =
  | { family: 'task'; viewer: 'radiology'; key: string; model: ModelRecord }
  | { family: 'task'; viewer: 'pathology'; key: string; model: PathologyModelRecord }
  | { family: 'foundation'; key: string };

export interface AddModelRequest {
  from: AddModelFrom;
  /** A foundation model whose files are needed again (Library lists it, but it is not in memory). */
  manifest?: FoundationManifest;
  /** Files to start with (a stored model whose settings must be confirmed for this profile). */
  files?: File[];
  /** Why the sheet opened, shown at its top. */
  note?: string;
}

/** Try a Library model in Review: the viewer loads it and, for an encoder, embeds the images. */
export interface TryRequest {
  key: string;
  family: 'task' | 'foundation';
  viewer: 'radiology' | 'pathology';
  /** Increases with each request, so the same model can be tried twice. */
  seq: number;
}

interface LibraryState {
  add: AddModelRequest | null;
  openAdd(req?: Partial<AddModelRequest>): void;
  closeAdd(): void;
  /** The last model added (Review's pickers load it when they opened the sheet). */
  added: (AddedModel & { from: AddModelFrom; seq: number }) | null;
  notifyAdded(m: AddedModel, from: AddModelFrom): void;
  tryRequest: TryRequest | null;
  requestTry(t: Omit<TryRequest, 'seq'>): void;
  /** Review handled the request. */
  takeTry(seq: number): void;
  /** A slide is open in Pathology (Details says "Try on the open slide"). */
  slideOpen: boolean;
  setSlideOpen(open: boolean): void;
}

let seq = 0;

export const useLibraryStore = create<LibraryState>((set) => ({
  add: null,
  openAdd: (req = {}) =>
    set({
      add: {
        from: req.from ?? 'library',
        ...(req.manifest ? { manifest: req.manifest } : {}),
        ...(req.files?.length ? { files: req.files } : {}),
        ...(req.note ? { note: req.note } : {}),
      },
    }),
  closeAdd: () => set({ add: null }),
  added: null,
  notifyAdded: (m, from) => set({ added: { ...m, from, seq: ++seq } }),
  tryRequest: null,
  requestTry: (t) => set({ tryRequest: { ...t, seq: ++seq } }),
  takeTry: (n) => set((s) => (s.tryRequest?.seq === n ? { tryRequest: null } : s)),
  slideOpen: false,
  setSlideOpen: (open) => set({ slideOpen: open }),
}));

/** Open the Add model sheet (palette, Home, empty states). */
export function openAddModel(from: AddModelFrom = 'library', manifest?: FoundationManifest): void {
  useLibraryStore.getState().openAdd({ from, ...(manifest ? { manifest } : {}) });
}

/**
 * Open the Add model sheet with a stored model file whose settings this
 * profile has to confirm (its manifest for this profile is not known).
 */
export function openConfirmModel(from: AddModelFrom, file: File, note: string): void {
  useLibraryStore.getState().openAdd({ from, files: [file], note });
}
