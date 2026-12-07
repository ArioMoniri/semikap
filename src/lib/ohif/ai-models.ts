/**
 * Model files for OHIF's own AI-assisted labelmap tools (Marker Guided
 * Labelmap, Labelmap Assist; @cornerstonejs/ai).
 *
 * Upstream OHIF downloads SAM ViT-B (fp16 encoder + decoder ONNX) from
 * huggingface.co on first use. TAMIAS does not let the viewer reach that
 * host (CSP, on-prem invariant): scripts/vendor-ohif.mjs rewrites the URLs to
 * a same-origin path that no server answers, and the user installs the two
 * files here instead. They go into the browser's Cache Storage under the
 * cache name and URLs OHIF's ONNXSegmentationController checks before any
 * download, so the tool finds them and never touches the network.
 */

/** Must match OHIF_AI_MODEL_BASE in scripts/vendor-ohif.mjs. */
export const OHIF_AI_MODEL_BASE = '/ohif/__tamias__/ai/sam-b/';
/** Cache Storage bucket @cornerstonejs/ai reads models from. */
export const OHIF_AI_CACHE = 'onnx';

export const OHIF_AI_MODEL_FILES = [
  { key: 'encoder', file: 'sam_vit_b_01ec64.encoder-fp16.onnx', label: 'SAM ViT-B encoder (fp16)' },
  { key: 'decoder', file: 'sam_vit_b_01ec64.decoder.onnx', label: 'SAM ViT-B decoder' },
] as const;

export type OhifAiModelKey = (typeof OHIF_AI_MODEL_FILES)[number]['key'];

export interface CacheLike {
  match(url: string): Promise<Response | undefined>;
  put(url: string, res: Response): Promise<void>;
  delete(url: string): Promise<boolean>;
}
export interface CacheStorageLike {
  open(name: string): Promise<CacheLike>;
}

function storage(given?: CacheStorageLike): CacheStorageLike {
  const s = given ?? (globalThis as { caches?: CacheStorageLike }).caches;
  if (!s) throw new Error('This browser has no Cache Storage (needed for the OHIF AI model)');
  return s;
}

/** Absolute URL OHIF requests a model file from. */
export function ohifAiModelUrl(file: string, origin: string = globalThis.location?.origin ?? ''): string {
  return `${origin}${OHIF_AI_MODEL_BASE}${file}`;
}

/** Which OHIF model slot a file name fills, or null when it is not one of them. */
export function ohifAiModelSlot(name: string): (typeof OHIF_AI_MODEL_FILES)[number] | null {
  const base = name.split(/[\\/]/).pop() ?? name;
  return OHIF_AI_MODEL_FILES.find((f) => f.file === base) ?? null;
}

/**
 * Store model files for OHIF's AI tools. Files must carry the upstream file
 * names; anything else is returned in `skipped`.
 */
export async function installOhifAiModels(
  files: { name: string; bytes: Uint8Array }[],
  opts: { caches?: CacheStorageLike; origin?: string } = {}
): Promise<{ installed: OhifAiModelKey[]; skipped: string[] }> {
  const cache = await storage(opts.caches).open(OHIF_AI_CACHE);
  const installed: OhifAiModelKey[] = [];
  const skipped: string[] = [];
  for (const f of files) {
    const slot = ohifAiModelSlot(f.name);
    if (!slot) {
      skipped.push(f.name);
      continue;
    }
    if (f.bytes.length < 1024) throw new Error(`${f.name} is too small to be an ONNX model`);
    const body = new Blob([f.bytes as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' });
    await cache.put(
      ohifAiModelUrl(slot.file, opts.origin),
      new Response(body, { status: 200, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(f.bytes.length) } })
    );
    installed.push(slot.key);
  }
  return { installed, skipped };
}

/** Which of the OHIF AI model files are installed. */
export async function ohifAiModelStatus(opts: { caches?: CacheStorageLike; origin?: string } = {}): Promise<Record<OhifAiModelKey, boolean>> {
  const cache = await storage(opts.caches).open(OHIF_AI_CACHE);
  const out = {} as Record<OhifAiModelKey, boolean>;
  for (const f of OHIF_AI_MODEL_FILES) {
    const hit = await cache.match(ohifAiModelUrl(f.file, opts.origin));
    out[f.key] = !!hit && hit.ok;
  }
  return out;
}

export async function removeOhifAiModels(opts: { caches?: CacheStorageLike; origin?: string } = {}): Promise<void> {
  const cache = await storage(opts.caches).open(OHIF_AI_CACHE);
  for (const f of OHIF_AI_MODEL_FILES) await cache.delete(ohifAiModelUrl(f.file, opts.origin));
}
