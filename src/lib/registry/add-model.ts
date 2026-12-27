/**
 * The Add model sheet's automatic check (UX spec §12, "ONNX validator"):
 * given the files a person chose or dropped, work out what kind of model they
 * are, read the manifest, check that it belongs to the model file and run the
 * structural ONNX check and the browser-runtime check. The result is shown in
 * the sheet before anything is saved.
 *
 * Three kinds of manifest are told apart by their content:
 *  - `"schema": "tamias.foundation.v1"`: a foundation model (encoder, world model, VLM);
 *  - a manifest with `mpp` (microns per pixel): a pathology patch model;
 *  - otherwise a radiology segmentation model.
 *
 * Pure apart from reading the files it is given; tests/add-model.test.ts.
 */

import type { ModelManifest } from '../../types';
import { manifestWarnings, parseManifest } from '../inference/manifest';
import { parsePathologyManifest } from '../pathology/manifest';
import type { PathologyModelRecord } from '../pathology/model-record';
import { licenseAttention, parseFoundationManifest, type FoundationManifest } from '../foundation/manifest';
import { collectLocalFiles } from '../foundation/runtime';
import { validateOnnx, type OnnxValidation } from './onnx-validate';
import { assessCompatibility } from './onnx-compat';
import { count } from '../ui/format';

export type CheckTone = 'ok' | 'warning' | 'danger';
export interface CheckLine {
  tone: CheckTone;
  text: string;
}

/** A file as the sheet holds it: a name (with its folder path, for model folders) and its bytes on demand. */
export interface ChosenFile {
  name: string;
  /** Path inside a chosen folder, `onnx/model.onnx`; the name for single files. */
  path: string;
  size: number;
  bytes(): Promise<Uint8Array>;
  /** The original File, for loading a foundation model. */
  file: File;
}

export type ModelCheck =
  | { state: 'empty' }
  /** Part of a model is there; the message says what to add. */
  | { state: 'incomplete'; message: string }
  /** Cannot be added: the message says why. */
  | { state: 'invalid'; message: string }
  | {
      state: 'ready';
      family: 'task';
      viewer: 'radiology';
      name: string;
      version: string;
      what: string;
      hash: string;
      bytes: Uint8Array;
      manifest: ModelManifest;
      validation: OnnxValidation;
      lines: CheckLine[];
    }
  | {
      state: 'ready';
      family: 'task';
      viewer: 'pathology';
      name: string;
      version: string;
      what: string;
      record: PathologyModelRecord;
      validation: OnnxValidation;
      lines: CheckLine[];
    }
  | {
      state: 'ready';
      family: 'foundation';
      name: string;
      version: string;
      what: string;
      manifest: FoundationManifest;
      files: Record<string, Blob>;
      lines: CheckLine[];
    };

/** Whether a check found a problem serious enough that adding needs a second thought ("Add anyway"). */
export function checkFailed(c: ModelCheck): boolean {
  return c.state === 'ready' && c.lines.some((l) => l.tone === 'danger');
}

/** Plain lines for an ONNX check and the browser-runtime check. */
function onnxCheckLines(v: OnnxValidation, labels?: Record<number, string>): CheckLine[] {
  const out: CheckLine[] = [];
  if (!v.ok || v.errors.length > 0) {
    for (const e of v.errors.slice(0, 3)) out.push({ tone: 'danger', text: e });
    if (v.errors.length > 3) out.push({ tone: 'danger', text: `${count(v.errors.length - 3, 'more problem')}.` });
    if (out.length === 0) out.push({ tone: 'danger', text: 'This file is not a valid ONNX model.' });
    return out;
  }
  const names = labels ? Object.values(labels).filter((l) => l && l !== 'background') : [];
  out.push({
    tone: 'ok',
    text: names.length
      ? `Inputs, outputs and labels look right (${names.slice(0, 3).join(', ')}${names.length > 3 ? ', …' : ''}).`
      : 'Inputs and outputs look right.',
  });
  for (const w of v.warnings.slice(0, 3)) out.push({ tone: 'warning', text: w });
  const compat = assessCompatibility(v);
  if (compat.wasm.status === 'fail' && compat.webgpu.status === 'fail') {
    out.push({ tone: 'danger', text: `Will not run in this browser. ${compat.wasm.notes[0] ?? ''}`.trim() });
  } else if (compat.webgpu.status !== 'ok' || compat.wasm.status !== 'ok') {
    const note = compat.webgpu.notes[0] ?? compat.wasm.notes[0];
    out.push({ tone: 'warning', text: `Runs in this browser with limits${note ? `: ${note}` : '.'}` });
  } else {
    out.push({ tone: 'ok', text: 'Runs in this browser (WASM and WebGPU).' });
  }
  return out;
}

const isJson = (f: ChosenFile) => f.name.toLowerCase().endsWith('.json');
const isOnnx = (f: ChosenFile) => /\.(onnx|ort)$/i.test(f.name);

async function sha256(bytes: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Box decoders as the check names them. */
const DECODER_NAME = {
  'rf-detr': 'RF-DETR',
  'deformable-detr': 'Deformable DETR',
  detr: 'DETR',
  solo: 'SOLO',
  'decoupled-solo': 'Decoupled SOLO',
  solov2: 'SOLOv2',
} as const;

/** Said for an ensemble manifest chosen from files. */
const ENSEMBLE_FROM_FILES = 'This is an ensemble of several models. Add it from Add a model › Download.';

/** What a manifest describes, read from its content. */
type Parsed =
  | { kind: 'foundation'; manifest: FoundationManifest }
  | { kind: 'pathology'; raw: unknown }
  | { kind: 'radiology'; manifest: ModelManifest; warnings: string[] };

function parseAny(raw: unknown): Parsed {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (o.schema === 'tamias.foundation.v1') return { kind: 'foundation', manifest: parseFoundationManifest(raw) };
  if ('mpp' in o) {
    parsePathologyManifest(raw);
    return { kind: 'pathology', raw };
  }
  return { kind: 'radiology', manifest: parseManifest(raw), warnings: manifestWarnings(raw) };
}

const FOUNDATION_WHAT: Record<FoundationManifest['task'], string> = {
  embedding: 'Image encoder',
  'world-model': 'World model (JEPA)',
  vlm: 'Vision-language model',
};

/** Largest foundation model file read for the ONNX check here; bigger ones are checked as they load. */
const MAX_CHECKED_BYTES = 300 * 1024 * 1024;

async function checkFoundation(manifest: FoundationManifest, files: readonly ChosenFile[]): Promise<ModelCheck> {
  const models = files.filter((f) => !isJson(f) || manifest.runtime === 'transformers.js');
  if (models.length === 0) {
    return { state: 'incomplete', message: `Now add the model files of ${manifest.name} (a folder works too).` };
  }
  const local = collectLocalFiles(
    manifest,
    files.map((f) => f.file)
  );
  if (local.missing.length > 0) {
    return { state: 'incomplete', message: `Missing model files: ${local.missing.join(', ')}.` };
  }
  const lines: CheckLine[] = [];
  const main = manifest.runtime === 'ort' ? (manifest.files.find((f) => f.role === 'encoder') ?? manifest.files[0]) : undefined;
  const blob = main ? local.files[main.path] : undefined;
  if (blob && blob.size <= MAX_CHECKED_BYTES && !main?.externalData?.length) {
    lines.push(...onnxCheckLines(validateOnnx(new Uint8Array(await blob.arrayBuffer()))));
  } else {
    lines.push({ tone: 'ok', text: 'All the files the manifest names are here. They are checked as the model loads.' });
  }
  for (const w of licenseAttention(manifest.license)) lines.push({ tone: 'warning', text: w.text });
  return {
    state: 'ready',
    family: 'foundation',
    name: manifest.name,
    version: manifest.version,
    what: FOUNDATION_WHAT[manifest.task],
    manifest,
    files: local.files,
    lines,
  };
}

/**
 * Check the chosen files. `foundation` is a foundation manifest chosen
 * elsewhere (a recommended model whose files come from disk, or a Library
 * model loaded again); then the files are its model files.
 */
export async function checkModelFiles(files: readonly ChosenFile[], foundation?: FoundationManifest | null): Promise<ModelCheck> {
  if (foundation) return files.length ? checkFoundation(foundation, files) : { state: 'empty' };
  if (files.length === 0) return { state: 'empty' };
  const manifests = files.filter(isJson);
  let parsed: Parsed | null = null;
  let manifestFile: ChosenFile | null = null;
  const problems: string[] = [];
  for (const f of manifests) {
    try {
      parsed = parseAny(JSON.parse(new TextDecoder().decode(await f.bytes())));
      manifestFile = f;
      break;
    } catch (e) {
      problems.push(e instanceof SyntaxError ? `${f.name} is not valid JSON.` : `${f.name}: ${(e as Error).message}`);
    }
  }
  if (!parsed) {
    if (problems.length) return { state: 'invalid', message: `The manifest was not accepted. ${problems[0]}` };
    return { state: 'incomplete', message: 'Now add its manifest (.json), the file that says how to run the model.' };
  }
  if (parsed.kind === 'foundation') return checkFoundation(parsed.manifest, files.filter((f) => f !== manifestFile));
  // An ensemble runs several networks, each pinned by its SHA-256: they come from the catalogue, not one chosen file.
  if (parsed.kind === 'radiology' && parsed.manifest.ensemble) return { state: 'invalid', message: ENSEMBLE_FROM_FILES };

  const others = files.filter((f) => !isJson(f));
  if (others.length === 0) return { state: 'incomplete', message: 'Now add the model file (.onnx) that goes with this manifest.' };
  if (others.length > 1) {
    const onnx = others.filter(isOnnx);
    if (onnx.length !== 1) return { state: 'invalid', message: `Choose one model file; got ${others.length} (${others.map((f) => f.name).join(', ')}).` };
  }
  const model = others.length === 1 ? others[0]! : others.filter(isOnnx)[0]!;
  const bytes = await model.bytes();
  const hash = await sha256(bytes);
  if (parsed.kind === 'pathology') {
    const manifest = parsePathologyManifest(parsed.raw);
    if (manifest.sha256 && manifest.sha256.toLowerCase() !== hash) {
      return { state: 'invalid', message: `${manifestFile!.name} does not belong to ${model.name}: the file's SHA-256 differs.` };
    }
    const validation = validateOnnx(bytes);
    const label = manifest.output.type === 'heatmap' ? { 1: manifest.output.label } : manifest.output.labels;
    return {
      state: 'ready',
      family: 'task',
      viewer: 'pathology',
      name: manifest.name,
      version: manifest.version,
      what:
        manifest.output.type === 'detection' && 'decoder' in manifest.output
          ? `Pathology box detector (${DECODER_NAME[manifest.output.decoder]}), ${manifest.mpp} µm per pixel, ${manifest.patch.join(' × ')} px patches`
          : manifest.output.type === 'instance-segmentation'
            ? `Pathology instance segmentation (${DECODER_NAME[manifest.output.decoder]}, ${manifest.output.export}), ${manifest.mpp} µm per pixel, ${manifest.patch.join(' × ')} px patches`
            : `Pathology ${manifest.output.type} model, ${manifest.mpp} µm per pixel`,
      record: { fileName: model.name, bytes, hash, manifest },
      validation,
      lines: onnxCheckLines(validation, label),
    };
  }
  const manifest = parsed.manifest;
  if (manifest.sha256 && manifest.sha256.toLowerCase() !== hash) {
    return { state: 'invalid', message: `${manifestFile!.name} does not belong to ${model.name}: the file's SHA-256 differs.` };
  }
  const validation = validateOnnx(bytes);
  const modality = manifest.modality && manifest.modality !== 'Other' ? ` for ${manifest.modality}` : '';
  return {
    state: 'ready',
    family: 'task',
    viewer: 'radiology',
    name: manifest.name,
    version: manifest.version,
    what:
      manifest.output.type === 'detection'
        ? `Radiology box detector (${DECODER_NAME[manifest.output.decoder]})${modality}, on each image at ${manifest.inference.type === 'slice' ? manifest.inference.inputSize.join(' × ') : ''} px`
        : manifest.output.type === 'instance-segmentation'
          ? `Radiology instance segmentation (${DECODER_NAME[manifest.output.decoder]}, ${manifest.output.export})${modality}, on each image at ${manifest.inference.type === 'slice' ? manifest.inference.inputSize.join(' × ') : ''} px`
          : `Radiology segmentation model${modality}`,
    hash,
    bytes,
    manifest,
    validation,
    lines: [
      ...onnxCheckLines(validation, manifest.output.labels),
      ...parsed.warnings.map((text): CheckLine => ({ tone: 'warning', text })),
    ],
  };
}

/** Files as the sheet holds them, from a file dialog, a folder or a drop. */
export function chosenFiles(files: readonly File[]): ChosenFile[] {
  return files.map((file) => ({
    name: file.name,
    path: file.webkitRelativePath || file.name,
    size: file.size,
    bytes: async () => new Uint8Array(await file.arrayBuffer()),
    file,
  }));
}

/**
 * Add newly chosen files to those held, so a model and its manifest can be
 * chosen one after the other. A file with the same path replaces the old one;
 * a new manifest replaces the old manifest, and a single new model file the
 * old model file (people pick the right one after a wrong one).
 */
export function mergeChosen(held: readonly ChosenFile[], added: readonly ChosenFile[]): ChosenFile[] {
  const paths = new Set(added.map((f) => f.path));
  const newManifest = added.some(isJson);
  const newModel = added.filter(isOnnx).length === 1;
  const kept = held.filter((f) => !paths.has(f.path) && !(newManifest && isJson(f)) && !(newModel && isOnnx(f)));
  return [...kept, ...added];
}

/**
 * What the check says when the chosen file is already in the profile's
 * Library: adding it again keeps its entry (the day it was added, its notes)
 * and takes the new manifest's name and version.
 */
export function alreadyInLibraryNote(
  existing: { name: string; version: string } | null | undefined,
  next: { name: string; version: string }
): string | null {
  if (!existing) return null;
  const as = `${existing.name} ${existing.version}`;
  if (existing.name === next.name && existing.version === next.version) {
    return `Already in Library as ${as}. Adding it again keeps it and updates its check.`;
  }
  return `Already in Library as ${as}. Adding replaces its name and version.`;
}
