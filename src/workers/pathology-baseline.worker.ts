/// <reference lib="webworker" />
//
// The built-in pathology tools' arithmetic (#C1): slide QC masks, tile
// sharpness and the QC report, off the page's thread. The page reads the
// slide's pixels and sends them here; nothing leaves the device.

import * as Comlink from 'comlink';
import { QC_COMPUTE } from '../lib/pathology/baseline/qc';

const api = {
  ...QC_COMPUTE,
};

export type BaselineWorkerApi = typeof api;

Comlink.expose(api);
