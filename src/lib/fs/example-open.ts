/**
 * Opening an example and loading its model: the same two steps for the
 * example that ships with the app and for the downloaded ones, so every row
 * of Open › Examples ends the same way (study drawn, one next step).
 */
import type { Bytes, ModelManifest } from '../../types';
import { parseManifest } from '../inference/manifest';
import { openLocalFiles } from '../ohif/session';
import { useAppStore } from '../state/store';
import { bundledStudy, ensureBundledModel } from './bundled-examples';
import { exampleById, isTheListedFile, readExample, type Example } from './examples';
import { sha256Hex } from './opfs';
import { exampleHint } from './shipped-example';

const FILES_MISSING = 'Its files are no longer saved on this device. Download it again.';

/**
 * A saved file of an example is not the file the list names: another size or
 * another SHA-256. Downloads are checked before they are written
 * (lib/fs/examples.ts), so this is a copy an earlier version saved unchecked,
 * or one the browser's storage damaged. The panel removes the example's
 * files and offers the download again.
 */
export class SavedExampleError extends Error {
  constructor(readonly exampleId: string) {
    super('The saved copy could not be read.');
    this.name = 'SavedExampleError';
  }
}

/** A saved file of `ex`, checked against the list before anything reads it. */
async function readSaved(ex: Example, name: string): Promise<Bytes> {
  const bytes = await readExample(name);
  if (!bytes) throw new Error(FILES_MISSING);
  const spec = ex.files.find((f) => f.name === name);
  if (spec && !(await isTheListedFile(spec, bytes))) throw new SavedExampleError(ex.id);
  return bytes;
}

type Hinted = { source: { hint: string } | null } | null;

/**
 * The example that is open now, if any: the one the open study was opened
 * as, or (for an example that is only a model) the one whose model is loaded.
 */
export function openExampleOf(volume: Hinted, model: Hinted): Example | null {
  const of = (hint: string | undefined) => (hint?.startsWith('example:') ? exampleById(hint.slice('example:'.length)) : null);
  const byStudy = of(volume?.source?.hint);
  if (byStudy) return byStudy;
  const byModel = of(model?.source?.hint);
  return byModel && byModel.image === null ? byModel : null;
}

/** Load the example's model unless it is the one already loaded (a second click keeps its result). */
export async function loadExampleModel(ex: Example): Promise<void> {
  const { model, setModel } = useAppStore.getState();
  if (!ex.model) return;
  if (ex.model.kind === 'shipped') {
    await ensureBundledModel(() => useAppStore.getState().model, setModel);
    return;
  }
  const hint = exampleHint(ex.id);
  if (model?.source?.hint === hint) return;
  const [onnx, manifestBytes] = await Promise.all([readSaved(ex, ex.model.onnx), readSaved(ex, ex.model.manifest)]);
  const manifest: ModelManifest = parseManifest(JSON.parse(new TextDecoder().decode(manifestBytes)));
  const hash = await sha256Hex(onnx);
  if (manifest.sha256 && manifest.sha256.toLowerCase() !== hash.toLowerCase()) {
    throw new Error('The downloaded model does not match its settings file. Remove it under Manage downloads and download it again.');
  }
  setModel({ source: { name: ex.model.onnx, hint, bytes: onnx }, bytes: onnx, hash, manifest });
}

/**
 * Open an example whose files are on this device. True when it is open
 * afterwards; false when the user kept the study that was open, or a newer
 * open replaced this one. Viewer warnings go to the shell's error list.
 */
export async function openExample(ex: Example): Promise<boolean> {
  if (ex.image === null) {
    // Only a model: the open study stays as it is.
    await loadExampleModel(ex);
    return true;
  }
  const hint = exampleHint(ex.id);
  let file;
  if (ex.image.kind === 'shipped') file = await bundledStudy(hint);
  else {
    file = { name: ex.image.name, hint, bytes: await readSaved(ex, ex.image.name) };
  }
  const warnings = await openLocalFiles([file]);
  const { pushError } = useAppStore.getState();
  for (const w of warnings) pushError(w, { kind: 'study' });
  return useAppStore.getState().volume?.source?.hint === hint;
}
