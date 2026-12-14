"""Write the ONNX fixtures of the native-runtime tests (issue #192, S4 review).

    python3 tests/fixtures/onnx/make_native_fixtures.py   (needs `onnx` and `numpy`; written with onnx 1.23.2;
    a throwaway virtual environment outside the repository works, as for make_fixtures.py)

Models the desktop app's native ONNX Runtime must refuse before it loads them
(src-tauri/src/native_ort.rs, src/lib/inference/native-backend.ts), and one it must run:

  native_ext_abs.onnx       an initializer whose data is "in" an absolute path (/etc/passwd)
  native_ext_rel.onnx       the same with a relative path (../../../etc/passwd)
  native_ext_sparse.onnx    a sparse initializer whose values use external data
  native_ext_function.onnx  a Constant with external data inside a model-local function
  native_ext_training.onnx  external data in a TrainingInfoProto's initialization graph
  native_ort_config.onnx    an `ort_config` metadata entry (ONNX Runtime can read session options from it)
  native_two_inputs.onnx    two inputs (the native path sends one)
  native_int64_input.onnx   an int64 input
  native_int64_output.onnx  an int64 first output
  conv3_asym.onnx           a 3 x 3 x 3 convolution with fixed, non-symmetric weights and a bias,
                            two output channels: a real float kernel for the parity test

Nothing points at a file that is kept: the external-data models are refused before any read.
No weights here are trained.
"""
import os
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

HERE = os.path.dirname(os.path.abspath(__file__))


def _mark_external(t, location):
    n = len(t.raw_data) or 16
    t.ClearField('raw_data')
    t.ClearField('float_data')
    t.data_location = TensorProto.EXTERNAL
    for k, v in (('location', location), ('offset', '0'), ('length', str(n))):
        e = t.external_data.add()
        e.key, e.value = k, v


def _add_model(name, bias, opset=17):
    x = helper.make_tensor_value_info('x', TensorProto.FLOAT, [1, 4])
    y = helper.make_tensor_value_info('y', TensorProto.FLOAT, [1, 4])
    g = helper.make_graph([helper.make_node('Add', ['x', 'bias'], ['y'])], name, [x], [y], [bias] if bias else [])
    m = helper.make_model(g, opset_imports=[helper.make_opsetid('', opset)])
    m.ir_version = 8
    return m


def save(m, name):
    onnx.save(m, os.path.join(HERE, name))


def ext(location, name):
    b = numpy_helper.from_array(np.ones((1, 4), np.float32), 'bias')
    _mark_external(b, location)
    save(_add_model(name, b), f'{name}.onnx')


def ext_sparse():
    m = _add_model('native_ext_sparse', None)
    values = numpy_helper.from_array(np.ones((4,), np.float32), 'bias_values')
    _mark_external(values, '/etc/passwd')
    indices = numpy_helper.from_array(np.arange(4, dtype=np.int64), 'bias_indices')
    sp = helper.make_sparse_tensor(values, indices, [1, 4])
    sp.values.name = 'bias'
    m.graph.sparse_initializer.append(sp)
    save(m, 'native_ext_sparse.onnx')


def ext_function():
    value = numpy_helper.from_array(np.ones((1, 4), np.float32), 'c')
    _mark_external(value, '/etc/passwd')
    body = [helper.make_node('Constant', [], ['c'], value=value), helper.make_node('Add', ['a', 'c'], ['b'])]
    fn = helper.make_function('local', 'AddConst', ['a'], ['b'], body, [helper.make_opsetid('', 17)])
    x = helper.make_tensor_value_info('x', TensorProto.FLOAT, [1, 4])
    y = helper.make_tensor_value_info('y', TensorProto.FLOAT, [1, 4])
    g = helper.make_graph([helper.make_node('AddConst', ['x'], ['y'], domain='local')], 'native_ext_function', [x], [y])
    m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 17), helper.make_opsetid('local', 1)], functions=[fn])
    m.ir_version = 8
    save(m, 'native_ext_function.onnx')


def ext_training():
    m = _add_model('native_ext_training', numpy_helper.from_array(np.ones((1, 4), np.float32), 'bias'))
    w = numpy_helper.from_array(np.ones((1, 4), np.float32), 'w0')
    _mark_external(w, '/etc/passwd')
    init_graph = helper.make_graph([], 'init', [], [], [w])
    ti = m.training_info.add()
    ti.initialization.CopyFrom(init_graph)
    save(m, 'native_ext_training.onnx')


def ort_config():
    m = _add_model('native_ort_config', numpy_helper.from_array(np.ones((1, 4), np.float32), 'bias'))
    e = m.metadata_props.add()
    e.key, e.value = 'ort_config', '{"session_options": {"enable_profiling": true}}'
    save(m, 'native_ort_config.onnx')


def two_inputs():
    x = helper.make_tensor_value_info('x', TensorProto.FLOAT, [1, 4])
    z = helper.make_tensor_value_info('z', TensorProto.FLOAT, [1, 4])
    y = helper.make_tensor_value_info('y', TensorProto.FLOAT, [1, 4])
    g = helper.make_graph([helper.make_node('Add', ['x', 'z'], ['y'])], 'native_two_inputs', [x, z], [y])
    m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 17)])
    m.ir_version = 8
    save(m, 'native_two_inputs.onnx')


def int64_input():
    x = helper.make_tensor_value_info('x', TensorProto.INT64, [1, 4])
    y = helper.make_tensor_value_info('y', TensorProto.FLOAT, [1, 4])
    g = helper.make_graph([helper.make_node('Cast', ['x'], ['y'], to=TensorProto.FLOAT)], 'native_int64_input', [x], [y])
    m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 17)])
    m.ir_version = 8
    save(m, 'native_int64_input.onnx')


def int64_output():
    x = helper.make_tensor_value_info('x', TensorProto.FLOAT, [1, 4])
    y = helper.make_tensor_value_info('y', TensorProto.INT64, [1, 4])
    g = helper.make_graph([helper.make_node('Cast', ['x'], ['y'], to=TensorProto.INT64)], 'native_int64_output', [x], [y])
    m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 17)])
    m.ir_version = 8
    save(m, 'native_int64_output.onnx')


def conv3_asym():
    rng = np.random.default_rng(192)
    w = rng.normal(0, 0.2, (2, 1, 3, 3, 3)).astype(np.float32)
    b = np.array([0.05, -0.05], np.float32)
    x = helper.make_tensor_value_info('voxels', TensorProto.FLOAT, [1, 1, 'z', 'y', 'x'])
    y = helper.make_tensor_value_info('seg', TensorProto.FLOAT, [1, 2, 'z', 'y', 'x'])
    node = helper.make_node('Conv', ['voxels', 'w', 'b'], ['seg'], kernel_shape=[3, 3, 3], pads=[1, 1, 1, 1, 1, 1])
    g = helper.make_graph([node], 'conv3_asym', [x], [y], [numpy_helper.from_array(w, 'w'), numpy_helper.from_array(b, 'b')])
    m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 13)])
    m.ir_version = 8
    onnx.checker.check_model(m)
    save(m, 'conv3_asym.onnx')


if __name__ == '__main__':
    ext('/etc/passwd', 'native_ext_abs')
    ext('../../../etc/passwd', 'native_ext_rel')
    ext_sparse()
    ext_function()
    ext_training()
    ort_config()
    two_inputs()
    int64_input()
    int64_output()
    conv3_asym()
