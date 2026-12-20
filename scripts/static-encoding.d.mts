export const COMPRESSIBLE: Set<string>;
export const ENCODINGS: readonly [{ name: 'br'; suffix: '.br' }, { name: 'gzip'; suffix: '.gz' }];
export const MIN_BYTES: number;
export function isCompressible(path: string): boolean;
export function pickEncoding(acceptEncoding: string | undefined | null, available: readonly string[]): 'br' | 'gzip' | null;
export function parseRange(header: string | undefined | null, size: number): { start: number; end: number } | 'unsatisfiable' | null;
export function precompressDir(dir: string, opts?: { concurrency?: number }): Promise<{ files: number; bytes: number; br: number; gzip: number }>;
export const MANIFEST: string;
export function copyChecker(root: string): (path: string, fileStat: { size: number; mtimeMs: number }) => Promise<boolean>;
