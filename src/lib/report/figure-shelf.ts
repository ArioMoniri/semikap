// Figures waiting for the next PDF evaluation report (#379): views added from
// Pathology, kept in memory for this session only (never stored, never sent).

import { create } from 'zustand';
import type { ReportFigure } from './evaluation-pdf';

export const MAX_FIGURES = 8;

export interface ShelfFigure extends ReportFigure {
  id: string;
}

export const useFigureShelf = create<{
  figures: ShelfFigure[];
  add(f: ReportFigure): void;
  remove(id: string): void;
  clear(): void;
}>((set) => ({
  figures: [],
  add: (f) => set((s) => ({ figures: [...s.figures, { ...f, id: crypto.randomUUID() }].slice(-MAX_FIGURES) })),
  remove: (id) => set((s) => ({ figures: s.figures.filter((f) => f.id !== id) })),
  clear: () => set({ figures: [] }),
}));

/** Micrometres per image pixel of a view: the slide's µm/px over the view's zoom, over the image's pixels per CSS pixel. */
export function viewUmPerPx(mppX: number | null, transform: { a: number; b: number; c: number; d: number }, cssWidth: number, imageWidth: number): number | null {
  if (!mppX || !(cssWidth > 0) || !(imageWidth > 0)) return null;
  const zoom = Math.sqrt(Math.abs(transform.a * transform.d - transform.b * transform.c));
  if (!(zoom > 0)) return null;
  return mppX / zoom / (imageWidth / cssWidth);
}
