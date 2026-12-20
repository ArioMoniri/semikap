export const BINARY: string;
export const LABELMAP: string;
export function checkDicomSeg(bytes: Uint8Array): {
  problems: string[];
  type: 'binary' | 'labelmap' | null;
  frames: number;
  rows: number;
  columns: number;
  transferSyntax: string;
  segments: Record<string, { label: string; voxels: number | null }>;
};
