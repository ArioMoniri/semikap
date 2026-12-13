"""Write tests/fixtures/onnx/box3_mean.onnx, the neighbourhood model of the sliding-window tests (issue #148).

    python3 tests/fixtures/onnx/make_box_mean.py   (needs the `onnx` package; a throwaway virtual
    environment outside the repository works, as for make_fixtures.py)

Input "voxels" [1, 1, z, y, x]. Each voxel is averaged with its neighbours in a 3 x 3 x 3 box,
over the positions that lie inside the patch only (AveragePool with count_include_pad = 0), and
the output "seg" [1, 2, z, y, x] is background 0.5 - mean, foreground mean - 0.5: label 1 where
the mean is over 0.5. Unlike a per-voxel model, its answer near the edge of the patch depends on
what the padding holds. No weights; nothing here is trained.
"""
import os
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

HERE = os.path.dirname(os.path.abspath(__file__))

x = helper.make_tensor_value_info('voxels', TensorProto.FLOAT, [1, 1, 'z', 'y', 'x'])
y = helper.make_tensor_value_info('seg', TensorProto.FLOAT, [1, 2, 'z', 'y', 'x'])
half = numpy_helper.from_array(np.array([0.5], np.float32), 'half')
nodes = [
    helper.make_node('AveragePool', ['voxels'], ['m'], kernel_shape=[3, 3, 3], pads=[1, 1, 1, 1, 1, 1],
                     strides=[1, 1, 1], count_include_pad=0),
    helper.make_node('Sub', ['m', 'half'], ['fg']),
    helper.make_node('Sub', ['half', 'm'], ['bg']),
    helper.make_node('Concat', ['bg', 'fg'], ['seg'], axis=1),
]
model = helper.make_model(helper.make_graph(nodes, 'box3', [x], [y], [half]), opset_imports=[helper.make_opsetid('', 13)])
model.ir_version = 8
onnx.checker.check_model(model)
onnx.save(model, os.path.join(HERE, 'box3_mean.onnx'))
