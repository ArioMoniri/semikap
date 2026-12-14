"""Write the ONNX fixtures and the reference of the ensemble tests (issue #192, S8).

    python3 tests/fixtures/onnx/make_ensemble_fixtures.py   (needs `onnx`, `numpy` and `onnxruntime`;
    written with onnx 1.23.2, numpy 2.5.5 and onnxruntime 1.32.0; a throwaway virtual environment
    outside the repository works, as for make_fixtures.py)

  ens_fold0.onnx, ens_fold1.onnx, ens_fold2.onnx
      Three "folds" of one small 3-D network, each with its own fixed random weights (seeds 0, 1, 2):
      a 3 x 3 x 3 convolution to 4 channels, ReLU, a 1 x 1 x 1 convolution to 3 classes, with biases.
      The kernels are not symmetric, so a flipped input does not give the flipped output: mirror
      test-time augmentation changes the result, and flipping back the wrong way would show.
      Nothing here is a trained model.

  ensemble_reference.json
      An independent reference for one patch, computed here with onnxruntime (CPU) the way
      nnUNetv2_predict combines folds and mirrors: for every fold, the network is run on the input
      and on its 7 mirrored copies (every non-empty subset of the x, y and z axes); each output is
      flipped back over the same axes; the 8 outputs are averaged; then the folds are averaged.
        logit-mean:   the mean of the raw outputs (what nnUNetv2_predict does);
        softmax-mean: the mean of the per-run softmax probabilities.
      The input is a 16 x 16 x 8 crop of the real chest CT examples/real/chest_ct.nii.gz (IDC,
      CC BY 4.0), x 120-135, y 90-105, z 16-23, its stored values divided by 1000 (float64 division,
      then float32). `inputSha256` is the SHA-256 of that float32 input, so the test can check it read
      the same voxels. Arrays are float32, base64, x fastest then y then z, class after class.

Re-running leaves the files byte-identical.
"""
import base64
import gzip
import hashlib
import json
import os
import struct

import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto, helper, numpy_helper

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
CHEST = os.path.join(ROOT, 'examples', 'real', 'chest_ct.nii.gz')
FOLDS = 3
CLASSES = 3
HIDDEN = 4
CROP = {'x': (120, 16), 'y': (90, 16), 'z': (16, 8)}


def fold(seed):
    rng = np.random.default_rng(seed)
    w1 = rng.normal(0, 0.6, (HIDDEN, 1, 3, 3, 3)).astype(np.float32)
    b1 = rng.normal(0, 0.1, (HIDDEN,)).astype(np.float32)
    w2 = rng.normal(0, 0.8, (CLASSES, HIDDEN, 1, 1, 1)).astype(np.float32)
    b2 = rng.normal(0, 0.1, (CLASSES,)).astype(np.float32)
    x = helper.make_tensor_value_info('voxels', TensorProto.FLOAT, [1, 1, 'z', 'y', 'x'])
    y = helper.make_tensor_value_info('logits', TensorProto.FLOAT, [1, CLASSES, 'z', 'y', 'x'])
    nodes = [
        helper.make_node('Conv', ['voxels', 'w1', 'b1'], ['h'], kernel_shape=[3, 3, 3], pads=[1, 1, 1, 1, 1, 1]),
        helper.make_node('Relu', ['h'], ['r']),
        helper.make_node('Conv', ['r', 'w2', 'b2'], ['logits'], kernel_shape=[1, 1, 1]),
    ]
    inits = [numpy_helper.from_array(a, n) for a, n in ((w1, 'w1'), (b1, 'b1'), (w2, 'w2'), (b2, 'b2'))]
    g = helper.make_graph(nodes, f'ens_fold{seed}', [x], [y], inits)
    m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 13)], producer_name='make_ensemble_fixtures')
    m.ir_version = 8
    onnx.checker.check_model(m)
    path = os.path.join(HERE, f'ens_fold{seed}.onnx')
    onnx.save(m, path)
    return path


def read_nifti(path):
    raw = gzip.open(path, 'rb').read()
    le = struct.unpack('<i', raw[:4])[0] == 348
    e = '<' if le else '>'
    dim = struct.unpack(e + '8h', raw[40:56])
    datatype = struct.unpack(e + 'h', raw[70:72])[0]
    vox_offset = int(struct.unpack(e + 'f', raw[108:112])[0])
    slope, inter = struct.unpack(e + '2f', raw[112:120])
    X, Y, Z = dim[1], dim[2], dim[3]
    dtypes = {2: 'u1', 4: 'i2', 8: 'i4', 16: 'f4', 512: 'u2'}
    data = np.frombuffer(raw, dtype=np.dtype(e + dtypes[datatype]), count=X * Y * Z, offset=vox_offset).astype(np.float64)
    if np.isfinite(slope) and slope != 0 and (slope != 1 or inter != 0):
        data = data * slope + inter
    # NIfTI is x fastest: (Z, Y, X) in C order.
    return data.reshape(Z, Y, X)


def mirror_variants():
    # bit 0 = x (axis 4), bit 1 = y (axis 3), bit 2 = z (axis 2) of a [1, C, Z, Y, X] array.
    for flip in range(8):
        yield tuple(a for bit, a in ((1, 4), (2, 3), (4, 2)) if flip & bit)


def softmax(a):
    m = a.max(axis=1, keepdims=True)
    e = np.exp(a - m)
    return e / e.sum(axis=1, keepdims=True)


def b64(a):
    return base64.b64encode(np.ascontiguousarray(a, dtype='<f4').tobytes()).decode('ascii')


def main():
    paths = [fold(s) for s in range(FOLDS)]
    vol = read_nifti(CHEST)
    (x0, nx), (y0, ny), (z0, nz) = CROP['x'], CROP['y'], CROP['z']
    crop = vol[z0:z0 + nz, y0:y0 + ny, x0:x0 + nx]
    x = (crop / 1000.0).astype(np.float32)[None, None]
    sessions = [ort.InferenceSession(p, providers=['CPUExecutionProvider']) for p in paths]

    logit = np.zeros((1, CLASSES, nz, ny, nx), np.float64)
    prob = np.zeros_like(logit)
    plain = np.zeros_like(logit)
    for s in sessions:
        fold_logit = np.zeros_like(logit)
        fold_prob = np.zeros_like(logit)
        for axes in mirror_variants():
            inp = np.ascontiguousarray(np.flip(x, axes) if axes else x)
            out = s.run(None, {'voxels': inp})[0].astype(np.float64)
            back = np.flip(out, axes) if axes else out
            fold_logit += back
            fold_prob += softmax(back)
            if not axes:
                plain += out
        logit += fold_logit / 8
        prob += fold_prob / 8
    logit /= FOLDS
    prob /= FOLDS
    plain /= FOLDS

    ref = {
        'source': 'examples/real/chest_ct.nii.gz',
        'crop': {k: list(v) for k, v in CROP.items()},
        'dims': [nx, ny, nz],
        'classes': CLASSES,
        'folds': [os.path.basename(p) for p in paths],
        'inputSha256': hashlib.sha256(x.astype('<f4').tobytes()).hexdigest(),
        'logitMeanMirror': b64(logit),
        'softmaxMeanMirror': b64(prob),
        'logitMeanPlain': b64(plain),
    }
    with open(os.path.join(HERE, 'ensemble_reference.json'), 'w') as f:
        json.dump(ref, f, indent=1)
        f.write('\n')


if __name__ == '__main__':
    main()
