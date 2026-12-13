"""Write tests/fixtures/onnx/rising_x.onnx, a stand-in model whose answer depends on the voxel order (issue #167).

    python3 tests/fixtures/onnx/make_rising_x.py   (needs the `onnx` package; a throwaway virtual
    environment outside the repository works, as for make_fixtures.py)

Input "voxels" [1, 1, z, y, x]. Label 1 where the value rises by more than 100.5 from the previous
voxel along the network's x axis (the last axis), the voxel before the first counting as 0:
fg = voxels[x] - voxels[x - 1] - 100.5, bg = 0, output "seg" [1, 2, z, y, x]. Given the same image
with x running the other way, it marks the other side of every edge, so a run that feeds it another
voxel order than the manifest's `orientation` asks for gives another mask. No weights; nothing here
is trained. With normalisation "none" the threshold is in the image's own units (HU for a CT).
"""
import os
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

HERE = os.path.dirname(os.path.abspath(__file__))

x = helper.make_tensor_value_info('voxels', TensorProto.FLOAT, [1, 1, 'z', 'y', 'x'])
y = helper.make_tensor_value_info('seg', TensorProto.FLOAT, [1, 2, 'z', 'y', 'x'])
inits = [
    # Kernel [out 1, in 1, 1, 1, 2]: -1 on the previous voxel, +1 on this one.
    numpy_helper.from_array(np.array([-1.0, 1.0], np.float32).reshape(1, 1, 1, 1, 2), 'step'),
    numpy_helper.from_array(np.array([100.5], np.float32), 'rise'),
    numpy_helper.from_array(np.array([0.0], np.float32), 'zero'),
]
nodes = [
    # One voxel of zero padding before the first x, none after: the output keeps the input's size.
    helper.make_node('Conv', ['voxels', 'step'], ['d'], kernel_shape=[1, 1, 2], pads=[0, 0, 1, 0, 0, 0]),
    helper.make_node('Sub', ['d', 'rise'], ['fg']),
    helper.make_node('Mul', ['voxels', 'zero'], ['bg']),
    helper.make_node('Concat', ['bg', 'fg'], ['seg'], axis=1),
]
model = helper.make_model(helper.make_graph(nodes, 'rising_x', [x], [y], inits), opset_imports=[helper.make_opsetid('', 13)])
model.ir_version = 8
onnx.checker.check_model(model)
onnx.save(model, os.path.join(HERE, 'rising_x.onnx'))
