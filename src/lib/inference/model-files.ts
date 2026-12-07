/**
 * A segmentation model is two files: the network (.onnx / .ort) and its
 * manifest (.json). They are chosen together in one file dialog (or dropped
 * together); this sorts a selection into the pair.
 */

/** File-dialog filter: the network and its manifest in one selection. */
export const MODEL_FILE_ACCEPT: Record<string, string[]> = {
  'application/octet-stream': ['.onnx', '.ort'],
  'application/json': ['.json'],
};

export interface ModelFileSelection<F extends { name: string }> {
  model?: F;
  manifest?: F;
  /** Set when the selection is not one model and one manifest at most. */
  error?: string;
}

/**
 * Split a selection into model and manifest. A .json file is the manifest;
 * any other file is the model (exports with unusual suffixes exist, and the
 * runtime checks the bytes when the model loads). Either half may be missing:
 * the caller keeps it until the other half is chosen.
 */
export function splitModelFiles<F extends { name: string }>(files: readonly F[]): ModelFileSelection<F> {
  const manifests = files.filter((f) => f.name.toLowerCase().endsWith('.json'));
  const models = files.filter((f) => !f.name.toLowerCase().endsWith('.json'));
  const names = (list: readonly F[]) => list.map((f) => f.name).join(', ');
  if (models.length > 1) {
    return { error: `Choose one model file and its manifest .json; got ${models.length} model files (${names(models)}).` };
  }
  if (manifests.length > 1) {
    return { error: `Choose one model file and its manifest .json; got ${manifests.length} manifests (${names(manifests)}).` };
  }
  return { ...(models[0] ? { model: models[0] } : {}), ...(manifests[0] ? { manifest: manifests[0] } : {}) };
}
