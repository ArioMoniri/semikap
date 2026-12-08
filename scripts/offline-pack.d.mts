export interface PackFile {
  url: string;
  size: number;
}

export interface OfflinePack {
  viewer: PackFile[];
  runtime: PackFile[];
  foundation: PackFile[];
}

/** The files "Make available offline" fetches, from the build output. */
export function buildOfflinePack(dirs: { ohifDir: string; assetsDir: string }): OfflinePack;

export const PACK_BUDGET: { maxBytes: number; maxRuntimeWasm: number };

/** Why the pack is over budget (size, or more than one ONNX Runtime binary); [] when it is not. */
export function packBudgetProblems(pack: OfflinePack, budget?: { maxBytes: number; maxRuntimeWasm: number }): string[];
