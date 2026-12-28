/// <reference lib="webworker" />
//
// SAM worker — runs the encoder once per slice, the decoder per prompt
// revision. Comlink-exposed so the main thread can `await` each operation
// while the GL UI thread stays responsive.
//
// The worker holds the encoder + decoder InferenceSessions in module
// scope so consecutive decode() calls reuse the same compiled graphs
// without re-loading the ONNX bytes (~30-360 MB depending on backbone).

import * as Comlink from 'comlink';
import { ort } from '../lib/inference/ort-runtime';
import type {
  SamEncodeRequest,
  SamDecodeRequest,
  SamSliceEmbedding,
  SamMaskResult,
  SamPrompt,
} from '../lib/sam/types';
import type { Provider } from '../lib/inference/ort';
import { asBytes } from '../types';
import { preprocessSliceForSam, sourceToSamCoords } from '../lib/sam/preprocess';
import { preprocessRgbPatchForSam } from '../lib/sam/preprocess-rgb';
import { upsampleSamMask, pickBestSamMask } from '../lib/sam/postprocess';
import {
  embeddingFor,
  maskGeometry,
  packEmbeddings,
  pointShapes,
  unpackEmbeddings,
  type NamedTensor,
} from '../lib/sam/tensors';
import {
  createSamEncoderSession,
  createSamDecoderSession,
  packSamPointPrompts,
  type SamEncoderSession,
  type SamDecoderSession,
} from '../lib/sam/session';
import { validateSamDecodeRequest, validateSamEncodeRequest } from '../lib/sam/validate';

export interface SamApi {
  encode(req: SamEncodeRequest): Promise<SamSliceEmbedding & { provider: Provider }>;
  decode(req: SamDecodeRequest): Promise<SamMaskResult & { provider: Provider }>;
  /**
   * Make the decoder's session now, while the person places the first prompt,
   * so the first preview does not wait for it (#127). A decode that comes
   * meanwhile waits for the same session.
   */
  prepareDecoder(req: Pick<SamDecodeRequest, 'manifest' | 'decoderBytes' | 'decoderExternalData'>): Promise<void>;
  /** Drop both sessions + cached embedding. Call when the user unloads
   *  the SAM model from the panel so we don't pin GPU memory. */
  reset(): Promise<void>;
}

// Module-scope session cache — survives across encode/decode calls.
let encoderSession: SamEncoderSession | null = null;
let decoderSession: SamDecoderSession | null = null;
/** Tracks which encoder/decoder bytes the cached session was built from,
 *  so we re-create when the user swaps SAM models. */
let encoderBytesId: string | null = null;
let decoderBytesId: string | null = null;
/** The decoder session being made, and for which bytes: a decode and prepareDecoder share it. */
let decoderMaking: { id: string; ready: Promise<SamDecoderSession> } | null = null;

/** Cheap byte-identity hash used to know when to rebuild a session.
 *  Hashes byte length + first / last 32 bytes — no collision resistance
 *  needed, just "did the user pick a different ONNX". */
function bytesId(b: Uint8Array): string {
  const hex = (chunk: Uint8Array) =>
    Array.from(chunk)
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('');
  return `${b.byteLength}-${hex(b.slice(0, 32))}-${hex(b.slice(Math.max(0, b.byteLength - 32)))}`;
}

/** The decoder session for these bytes: the one there, the one being made, or a new one. */
function decoderFor(req: Pick<SamDecodeRequest, 'manifest' | 'decoderBytes' | 'decoderExternalData'>): Promise<SamDecoderSession> {
  const newId = bytesId(req.decoderBytes);
  if (decoderSession && decoderBytesId === newId) return Promise.resolve(decoderSession);
  if (decoderMaking?.id === newId) return decoderMaking.ready;
  const making: { id: string; ready: Promise<SamDecoderSession> } = { id: newId, ready: Promise.resolve(null as never) };
  making.ready = (async () => {
    const made = await createSamDecoderSession(req.decoderBytes, req.manifest.preferredEP ?? 'webgpu', req.decoderExternalData);
    // Reset, or other bytes asked for meanwhile: this one serves the calls that waited for it, and is not kept.
    if (decoderMaking !== making) return made;
    (decoderSession?.session as { release?: () => void } | undefined)?.release?.();
    decoderSession = made;
    decoderBytesId = newId;
    decoderMaking = null;
    return made;
  })();
  decoderMaking = making;
  making.ready.catch(() => {
    if (decoderMaking === making) decoderMaking = null;
  });
  return making.ready;
}

const api: SamApi = {
  async encode(req) {
    validateSamEncodeRequest(req);
    const t0 = performance.now();

    const newId = bytesId(req.encoderBytes);
    if (!encoderSession || encoderBytesId !== newId) {
      const old = encoderSession?.session as { release?: () => void } | undefined;
      old?.release?.();
      encoderSession = await createSamEncoderSession(
        req.encoderBytes,
        req.manifest.preferredEP ?? 'webgpu',
        // v0.8.0 — pass the external-data sidecar (.onnx_data) when the
        // manifest declared one (SAM 3 / large multi-GB exports). The
        // session helper forwards it to ORT-Web's `externalData` option.
        req.encoderExternalData
      );
      encoderBytesId = newId;
    }

    // Branch on input mode — radiology slices come in as grayscale uint8
    // (auto-window + replicate to 3 channels); pathology ROI tiles come in
    // as RGBA uint8 (drop alpha + ImageNet-normalise, no contrast windowing
    // since stain colour IS the signal). The decoder doesn't care which.
    //
    // Type narrowing note: the `pixels` union admits Float32Array et al.
    // for the gray path but the rgb preprocessor only accepts
    // Uint8(Clamped)Array. TS can't narrow on `inputMode === 'rgb'`
    // because the discriminator and the pixel type aren't tied together.
    // The cast is safe — PathologySamPanel always passes a
    // Uint8ClampedArray RGBA tile when inputMode is 'rgb'.
    /*
     * v0.8.13 — thread the manifest's declared encoder input HxW
     * into the preprocess functions so the resized tensor matches
     * the model's expected shape. Pre-v0.8.13 the preprocess was
     * hard-coded to 1024 — the v0.8.12 SAM 3 fix updated the
     * manifest to 1008 but the preprocessor still produced
     * 1024×1024, so ORT bailed with "Got: 1024 Expected: 1008".
     *
     * SAM models are square (H === W); we pass a single dim.
     */
    const [inputH, inputW] = req.manifest.size.input;
    const targetHW = inputH;
    const preData =
      req.inputMode === 'rgb'
        ? preprocessRgbPatchForSam(
            req.pixels as Uint8Array | Uint8ClampedArray,
            req.width,
            req.height,
            targetHW
          ).data
        : preprocessSliceForSam(req.pixels, req.width, req.height, targetHW).data;
    const tensor = new ort.Tensor('float32', preData, [1, 3, inputH, inputW]);
    const out = await encoderSession.session.run({ [encoderSession.inputName]: tensor });
    // Keep every float output: SAM 2 decoders need all three feature maps.
    const outputs: NamedTensor[] = Object.entries(out)
      .filter(([, v]) => v.type === 'float32')
      .map(([name, v]) => ({ name, dims: [...v.dims], data: v.data as Float32Array }));

    return {
      volumeHash: '',
      axis: 'axial',
      index: 0,
      embedding: asBytes(packEmbeddings(outputs)),
      encodeMs: performance.now() - t0,
      provider: encoderSession.provider,
    };
  },

  async decode(req) {
    validateSamDecodeRequest(req);
    const t0 = performance.now();

    const session = await decoderFor(req);

    // Map prompts from source-slice coords into 1024² model coords.
    const [inputH, inputW] = req.manifest.size.input;
    const scaleX = inputW / req.width;
    const scaleY = inputH / req.height;
    const mapped: SamPrompt[] = req.prompts
      .filter((p) => p.kind !== 'text') // text prompts go via a separate text encoder
      .map((p) => {
        if (p.kind === 'point') {
          const [x, y] = sourceToSamCoords(p.xy[0], p.xy[1], scaleX, scaleY);
          return { kind: 'point', xy: [x, y], label: p.label } as SamPrompt;
        }
        // box
        const [x0, y0] = sourceToSamCoords(p.xyxy[0], p.xyxy[1], scaleX, scaleY);
        const [x1, y1] = sourceToSamCoords(p.xyxy[2], p.xyxy[3], scaleX, scaleY);
        return { kind: 'box', xyxy: [x0, y0, x1, y1] } as SamPrompt;
      });

    const { coords, labels, n } = packSamPointPrompts(mapped);
    const embeddings = unpackEmbeddings(req.embedding);
    const meta = new Map(
      session.session.inputMetadata.map((m) => [
        m.name,
        m.isTensor ? { rank: m.shape.length, type: m.type } : { rank: 0, type: '' },
      ])
    );
    const maskInput = new ort.Tensor('float32', new Float32Array(1 * 1 * 256 * 256), [
      1, 1, 256, 256,
    ]);
    const hasMaskInput = new ort.Tensor('float32', new Float32Array([0]), [1]);

    // Feed by input name; the conventions differ between the original SAM
    // export (point_coords, float labels, rank 3), the transformers.js /
    // onnx-community exports (input_points, int64 labels, rank 4) and SAM 2
    // (three image_embeddings.N feature maps, separate input_boxes). Boxes
    // are always sent as two corner points with labels 2 and 3, which every
    // SAM prompt encoder understands, so input_boxes gets an empty tensor.
    const pointsInput = session.inputs.find((name) => /point_coord|input_point/i.test(name));
    const shapes = pointShapes((pointsInput && meta.get(pointsInput)?.rank) || 3, n);
    const feeds: Record<string, ort.Tensor> = {};
    for (const inputName of session.inputs) {
      const lower = inputName.toLowerCase();
      const info = meta.get(inputName) ?? { rank: 0, type: 'float32' };
      const emb = embeddingFor(inputName, embeddings);
      if (emb) {
        feeds[inputName] = new ort.Tensor('float32', emb.data, emb.dims);
      } else if (lower.includes('point_coord') || lower.includes('input_point')) {
        feeds[inputName] = new ort.Tensor('float32', coords, shapes.coords);
      } else if (lower.includes('point_label') || lower.includes('input_label')) {
        feeds[inputName] =
          info.type === 'int64'
            ? new ort.Tensor('int64', BigInt64Array.from(labels, (v) => BigInt(v)), shapes.labels)
            : new ort.Tensor('float32', labels, shapes.labels);
      } else if (lower.includes('input_box')) {
        feeds[inputName] = new ort.Tensor('float32', new Float32Array(0), [1, 0, 4]);
      } else if (
        (lower.includes('mask_input') || lower === 'input_mask') &&
        !lower.includes('has')
      ) {
        feeds[inputName] = maskInput;
      } else if (lower.includes('has_mask')) {
        feeds[inputName] = hasMaskInput;
      } else if (lower.includes('orig_im_size') || lower.includes('orig_size')) {
        feeds[inputName] = new ort.Tensor(
          'float32',
          new Float32Array([req.height, req.width]),
          [2]
        );
      }
    }

    const decoderOut = await session.session.run(feeds);

    // Pull masks + iou predictions out — names vary between exports, so
    // do a substring match instead of hardcoding.
    const maskOutName =
      session.outputs.find((n) => n.toLowerCase().includes('mask')) ??
      session.outputs[0]!;
    const iouOutName =
      session.outputs.find((n) => n.toLowerCase().includes('iou')) ??
      session.outputs[1] ??
      session.outputs[0]!;
    const masksOut = decoderOut[maskOutName]!;
    const iouOut = decoderOut[iouOutName];
    const masksF32 = masksOut.data as Float32Array;
    const { numMasks, h: maskH, w: maskW } = maskGeometry(masksOut.dims);
    const iouF32 = (iouOut?.data as Float32Array | undefined) ?? new Float32Array([1]);

    const { logits, score } = pickBestSamMask(masksF32, iouF32, numMasks, maskW, maskH);
    const post = upsampleSamMask(logits, maskW, maskH, req.width, req.height);

    return {
      width: post.width,
      height: post.height,
      mask: post.mask,
      score,
      decodeMs: performance.now() - t0,
      provider: session.provider,
    };
  },

  async prepareDecoder(req) {
    if (!(req?.decoderBytes instanceof Uint8Array) || req.decoderBytes.byteLength === 0) return;
    await decoderFor(req);
  },

  async reset() {
    const e = encoderSession?.session as { release?: () => void } | undefined;
    const d = decoderSession?.session as { release?: () => void } | undefined;
    e?.release?.();
    d?.release?.();
    encoderSession = null;
    decoderSession = null;
    decoderMaking = null;
    encoderBytesId = null;
    decoderBytesId = null;
  },
};

Comlink.expose(api);
