/**
 * The active label schema, kept in this browser's localStorage. One schema
 * at a time; null means labels are used as each file names them.
 */
import { create } from 'zustand';
import { parseLabelSchema, type LabelSchema } from './schema';

const KEY = 'tamias.labelschema.active';

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function readStored(): LabelSchema | null {
  try {
    const raw = storage()?.getItem(KEY);
    return raw ? parseLabelSchema(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

interface LabelSchemaState {
  schema: LabelSchema | null;
  setSchema(schema: LabelSchema | null): void;
}

export const useLabelSchemaStore = create<LabelSchemaState>((set) => ({
  schema: readStored(),
  setSchema(schema) {
    try {
      if (schema) storage()?.setItem(KEY, JSON.stringify(schema));
      else storage()?.removeItem(KEY);
    } catch {
      /* storage blocked: kept for this session only */
    }
    set({ schema });
  },
}));
