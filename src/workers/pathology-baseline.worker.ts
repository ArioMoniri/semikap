/// <reference lib="webworker" />
//
// The built-in pathology tools' arithmetic (#388, #389, #391): slide QC masks, tile
// sharpness and the QC report; nuclei, their stain and their bins; stain
// normalisation fits. Off the
// page's thread. The page reads the slide's pixels and sends them here;
// nothing leaves the device.

import * as Comlink from 'comlink';
import { cellsOverlay, segmentNuclei, type NucleiSettings, type Picture } from '../lib/pathology/baseline/nuclei';
import { QC_COMPUTE } from '../lib/pathology/baseline/qc';
import { fitStains } from '../lib/pathology/baseline/stain-norm';

const api = {
  ...QC_COMPUTE,
  fitStains,
  segment(p: Picture, settings: NucleiSettings) {
    const r = segmentNuclei(p, settings);
    const overlay = cellsOverlay(r);
    const { labels: _labels, ...result } = r;
    return Comlink.transfer({ result, overlay }, [overlay.buffer]);
  },
};

export type BaselineWorkerApi = typeof api;

Comlink.expose(api);
