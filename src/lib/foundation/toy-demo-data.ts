/**
 * The bytes of the Foundation toy demo, inlined into this chunk so it is
 * precached with the app (no download): two tiny made-up ONNX encoders
 * (examples/foundation, built by scripts/build_foundation_fixtures.py) and
 * 24 real 32 × 32 image patches (chest CT and colon H&E, examples/foundation/SOURCES.json) with their labels. Loaded on demand by
 * toy-demo.ts; about 120 KB.
 */

import encoderA from '../../../examples/foundation/toy_encoder.onnx?url&inline';
import encoderB from '../../../examples/foundation/toy_encoder_b.onnx?url&inline';
import labelsCsv from '../../../examples/foundation/images/labels.csv?raw';

const IMAGES = import.meta.glob<string>('../../../examples/foundation/images/*.png', {
  query: '?inline',
  import: 'default',
  eager: true,
});

/** Bytes of a base64 data URL (decoded here, so no fetch and no CSP rule is involved). */
export function dataUrlBytes(url: string): Uint8Array<ArrayBuffer> {
  const comma = url.indexOf(',');
  if (!url.startsWith('data:') || comma < 0 || !url.slice(0, comma).endsWith(';base64')) {
    throw new Error('The toy demo files are not part of this build.');
  }
  const bin = atob(url.slice(comma + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function toyDemoFiles(): { encoders: [Blob, Blob]; images: File[]; labels: File } {
  const images = Object.entries(IMAGES)
    .map(([path, url]) => new File([dataUrlBytes(url)], path.slice(path.lastIndexOf('/') + 1), { type: 'image/png' }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    encoders: [new Blob([dataUrlBytes(encoderA)]), new Blob([dataUrlBytes(encoderB)])],
    images,
    // The benchmark names the dataset after this file: "Toy demo (real image patches, not real models)".
    labels: new File([labelsCsv], 'Toy demo (real image patches, not real models).csv', { type: 'text/csv' }),
  };
}
