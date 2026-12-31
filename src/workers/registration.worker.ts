/// <reference lib="webworker" />
//
// Serial-section registration (issue #375): opens both slides from their
// bytes, reads each as a thumbnail at one common µm/px, registers slide B onto
// slide A (rigid, then non-rigid) and sends back the registration and small
// preview images. Off the main thread; nothing leaves the device.

import * as Comlink from 'comlink';
import type { MppPair, SlideFile } from '../types';
import { openSlide } from '../lib/pathology/tilesources/index';
import { runSlideMpp } from '../lib/pathology/run-inputs';
import { stainDensity } from '../lib/pathology/registration/image';
import { mapForward, registerImages } from '../lib/pathology/registration/register';
import { describeRegistration, workMpp, workSize, type SlideRegistration, type SlideSize } from '../lib/pathology/registration/slides';

export interface SlideInput {
  bytes: Uint8Array;
  name: string;
  files?: SlideFile[];
  mppOverride?: MppPair;
}

export interface RegistrationPreview {
  width: number;
  height: number;
  /** Slide A's work image. */
  fixed: Uint8ClampedArray;
  /** Slide B resampled into A's frame through the registration. */
  moving: Uint8ClampedArray;
  /** Slide B's own work image. */
  other: { width: number; height: number; rgba: Uint8ClampedArray };
}

export interface RegistrationApi {
  register(a: SlideInput, b: SlideInput, opts: { nonRigid: boolean; maxSide?: number }): Promise<{ reg: SlideRegistration; preview: RegistrationPreview; durationMs: number }>;
}

async function open(s: SlideInput) {
  const loader = await openSlide({ bytes: s.bytes, filename: s.name, ...(s.files ? { files: s.files } : {}) });
  const mpp = runSlideMpp(loader.meta, s.mppOverride);
  if (!mpp) {
    loader.dispose();
    throw new Error('Both slides need a scan resolution (µm/px).');
  }
  return { loader, size: { width: loader.meta.width, height: loader.meta.height, mpp } as SlideSize };
}

function white(rgba: Uint8ClampedArray): Uint8ClampedArray {
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3]! / 255;
    if (a === 1) continue;
    for (let c = 0; c < 3; c++) rgba[i + c] = rgba[i + c]! * a + 255 * (1 - a);
    rgba[i + 3] = 255;
  }
  return rgba;
}

const api: RegistrationApi = {
  async register(a, b, opts) {
    const t0 = performance.now();
    const A = await open(a);
    const B = await open(b);
    try {
      const mpp = workMpp(A.size, B.size, opts.maxSide ?? 512);
      const wa = workSize(A.size, mpp);
      const wb = workSize(B.size, mpp);
      const ta = white((await A.loader.readRegion(0, 0, A.size.width, A.size.height, wa.width, wa.height)).rgba);
      const tb = white((await B.loader.readRegion(0, 0, B.size.width, B.size.height, wb.width, wb.height)).rgba);
      const result = registerImages(stainDensity(ta, wa.width, wa.height), stainDensity(tb, wb.width, wb.height), { nonRigid: opts.nonRigid });
      const reg = describeRegistration(A.size, B.size, mpp, result);
      // B in A's frame, for the checkerboard preview.
      const moving = new Uint8ClampedArray(wa.width * wa.height * 4);
      for (let y = 0; y < wa.height; y++)
        for (let x = 0; x < wa.width; x++) {
          const [u, v] = mapForward(result, x, y);
          const o = (y * wa.width + x) * 4;
          const i = Math.round(u);
          const j = Math.round(v);
          if (i >= 0 && j >= 0 && i < wb.width && j < wb.height) moving.set(tb.subarray((j * wb.width + i) * 4, (j * wb.width + i) * 4 + 4), o);
          else moving.set([255, 255, 255, 255], o);
        }
      const preview: RegistrationPreview = { width: wa.width, height: wa.height, fixed: ta, moving, other: { width: wb.width, height: wb.height, rgba: tb } };
      return Comlink.transfer({ reg, preview, durationMs: performance.now() - t0 }, [ta.buffer, moving.buffer, tb.buffer]);
    } finally {
      A.loader.dispose();
      B.loader.dispose();
    }
  },
};

Comlink.expose(api);
