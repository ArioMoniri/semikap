import type { SamManifest } from './types';

/**
 * Model files chosen from disk for SAM (Review › Segment, "Choose model
 * files"): one dialog takes the manifest, the encoder and the decoder at
 * once, in any order, and each file is told apart here. A browser may refuse
 * a file dialog a page opens without a fresh click, so the app never opens a
 * second one by itself: what is still missing is named, and the person
 * chooses it with another click. Files chosen later join the ones already
 * held.
 */

export type SamModelPart = 'manifest' | 'encoder' | 'decoder';

export interface ChosenFile {
  name: string;
  bytes: Uint8Array<ArrayBuffer>;
}

/** What is held so far. */
export interface HeldModelFiles {
  manifest: SamManifest | null;
  encoder: Uint8Array<ArrayBuffer> | null;
  decoder: Uint8Array<ArrayBuffer> | null;
}

export interface MatchedModelFiles extends HeldModelFiles {
  /** Parts still to choose, in the order manifest, encoder, decoder. */
  missing: SamModelPart[];
  /** Names of chosen files that are none of the parts (shown on screen only). */
  unused: string[];
  /** Why a chosen file was refused, when it was (a JSON that is not a SAM manifest). */
  problem: string | null;
}

export const NO_MODEL_FILES: HeldModelFiles = { manifest: null, encoder: null, decoder: null };

const PARTS: SamModelPart[] = ['manifest', 'encoder', 'decoder'];
const isJson = (name: string) => /\.json$/i.test(name);
const isGraph = (name: string) => /\.(onnx|ort)$/i.test(name);
const baseName = (url: string | null | undefined) => (url ? (url.split(/[?#]/)[0]!.split('/').pop() ?? '').toLowerCase() : '');

/**
 * Tell the chosen files apart and add them to what is held: the manifest is
 * the JSON with `"kind": "sam"`; the encoder and the decoder are the graphs
 * whose names match the manifest's encoder and decoder URLs, or else whose
 * names say "encoder" and "decoder". When exactly one graph is left over and
 * exactly one graph part is still missing, it is that part (the file chosen
 * through "Choose the missing file").
 */
export function matchSamModelFiles(files: ChosenFile[], held: HeldModelFiles = NO_MODEL_FILES): MatchedModelFiles {
  const out: HeldModelFiles = { ...held };
  const unused: string[] = [];
  let problem: string | null = null;

  for (const f of files.filter((x) => isJson(x.name))) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(f.bytes));
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed === 'object' && (parsed as { kind?: unknown }).kind === 'sam') {
      out.manifest = parsed as SamManifest;
    } else {
      unused.push(f.name);
      problem = `${f.name} is not a SAM manifest (expected "kind": "sam").`;
    }
  }

  const graphs = files.filter((x) => isGraph(x.name));
  const left: ChosenFile[] = [];
  const named = { encoder: baseName(out.manifest?.encoder.url), decoder: baseName(out.manifest?.decoder.url) };
  for (const g of graphs) {
    const lower = g.name.toLowerCase();
    if (named.encoder && lower === named.encoder) out.encoder = g.bytes;
    else if (named.decoder && lower === named.decoder) out.decoder = g.bytes;
    else if (/encoder/.test(lower) && !/decoder/.test(lower)) out.encoder = g.bytes;
    else if (/decoder/.test(lower) && !/encoder/.test(lower)) out.decoder = g.bytes;
    else left.push(g);
  }
  const open = (['encoder', 'decoder'] as const).filter((p) => !out[p]);
  if (left.length === 1 && open.length === 1) out[open[0]!] = left.shift()!.bytes;
  unused.push(...left.map((g) => g.name));
  unused.push(...files.filter((x) => !isJson(x.name) && !isGraph(x.name)).map((x) => x.name));

  return { ...out, missing: PARTS.filter((p) => !out[p]), unused, problem };
}

const PART_TEXT: Record<SamModelPart, string> = {
  manifest: 'the manifest (.json)',
  encoder: 'the encoder (.onnx)',
  decoder: 'the decoder (.onnx)',
};

/** "Still needed: the encoder (.onnx) and the decoder (.onnx)." */
export function missingText(missing: SamModelPart[]): string {
  const parts = missing.map((p) => PART_TEXT[p]);
  const list = parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `Still needed: ${list}.`;
}
