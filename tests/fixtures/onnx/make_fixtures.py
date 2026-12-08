"""Write the small ONNX fixtures used by tests/onnx-compat.test.ts.

    python3 tests/fixtures/onnx/make_fixtures.py   (needs the `onnx` package; written with onnx 1.23.2)

The `onnx` package need not be installed in the repository: a throwaway virtual
environment outside it works (python3 -m venv /tmp/onnx && /tmp/onnx/bin/pip install onnx numpy).
Only the generated .onnx files are committed. Re-running leaves the existing files byte-identical.

Each model is tiny (a few kB) and exercises one thing the browser-runtime check
looks at. The weights are constants; nothing here is a trained model.
"""
import os
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

HERE = os.path.dirname(os.path.abspath(__file__))


def save(model, name):
    onnx.checker.check_model(model)
    onnx.save(model, os.path.join(HERE, name))


def cnn2d_norm():
    """2-D classifier, NCHW with a symbolic batch, normalises its own input (Sub, Div)."""
    x = helper.make_tensor_value_info('image', TensorProto.FLOAT, ['N', 3, 16, 16])
    y = helper.make_tensor_value_info('prob', TensorProto.FLOAT, ['N', 1])
    inits = [
        numpy_helper.from_array(np.array([0.485, 0.456, 0.406], np.float32).reshape(1, 3, 1, 1), 'mean'),
        numpy_helper.from_array(np.array([0.229, 0.224, 0.225], np.float32).reshape(1, 3, 1, 1), 'std'),
        numpy_helper.from_array(np.full((4, 3, 3, 3), 0.01, np.float32), 'w'),
        numpy_helper.from_array(np.full((1, 4), 0.1, np.float32), 'fc'),
    ]
    nodes = [
        helper.make_node('Sub', ['image', 'mean'], ['c']),
        helper.make_node('Div', ['c', 'std'], ['n']),
        helper.make_node('Conv', ['n', 'w'], ['f'], pads=[1, 1, 1, 1]),
        helper.make_node('Relu', ['f'], ['r']),
        helper.make_node('GlobalAveragePool', ['r'], ['g']),
        helper.make_node('Flatten', ['g'], ['v']),
        helper.make_node('Gemm', ['v', 'fc'], ['z'], transB=1),
        helper.make_node('Sigmoid', ['z'], ['prob']),
    ]
    g = helper.make_graph(nodes, 'cnn2d', [x], [y], inits)
    m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 17)], producer_name='tamias-fixtures')
    helper.set_model_props(m, {'normalization': 'imagenet mean/std'})
    m.ir_version = 8
    save(m, 'cnn2d_norm.onnx')


def seg3d_fp16():
    """3-D segmentation, [1, 1, D, H, W] float16, Conv with a 5-D kernel (conv3d)."""
    x = helper.make_tensor_value_info('volume', TensorProto.FLOAT16, [1, 1, 8, 8, 8])
    y = helper.make_tensor_value_info('logits', TensorProto.FLOAT16, [1, 2, 8, 8, 8])
    w = numpy_helper.from_array(np.full((2, 1, 3, 3, 3), 0.01, np.float16), 'w')
    nodes = [helper.make_node('Conv', ['volume', 'w'], ['logits'], pads=[1, 1, 1, 1, 1, 1])]
    g = helper.make_graph(nodes, 'seg3d', [x], [y], [w])
    m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 18)])
    m.ir_version = 8
    save(m, 'seg3d_fp16.onnx')


def custom_ops():
    """A custom-domain operator and a standard one the WebGPU EP has no kernel for."""
    x = helper.make_tensor_value_info('x', TensorProto.FLOAT, [1, 4])
    y = helper.make_tensor_value_info('y', TensorProto.FLOAT, [1, 4])
    nodes = [
        helper.make_node('Mod', ['x', 'x'], ['m'], fmod=1),
        helper.make_node('MyNorm', ['m'], ['y'], domain='com.example'),
    ]
    g = helper.make_graph(nodes, 'custom', [x], [y])
    m = helper.make_model(
        g, opset_imports=[helper.make_opsetid('', 17), helper.make_opsetid('com.example', 1)]
    )
    m.ir_version = 8
    onnx.save(m, os.path.join(HERE, 'custom_ops.onnx'))  # the checker rejects unknown domains


def external_data():
    """Weights stored in a separate file (only the .onnx is kept, as a user would pick it)."""
    x = helper.make_tensor_value_info('x', TensorProto.FLOAT, [1, 4096])
    y = helper.make_tensor_value_info('y', TensorProto.FLOAT, [1, 4096])
    b = numpy_helper.from_array(np.ones((1, 4096), np.float32), 'bias')
    g = helper.make_graph([helper.make_node('Add', ['x', 'bias'], ['y'])], 'ext', [x], [y], [b])
    m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 17)])
    m.ir_version = 8
    onnx.save(m, os.path.join(HERE, 'external_data.onnx'), save_as_external_data=True,
              all_tensors_to_one_file=True, location='external_data.onnx.data', size_threshold=0)
    os.remove(os.path.join(HERE, 'external_data.onnx.data'))


def quant_int8():
    """int8 weights with DequantizeLinear (QDQ) and a QuantizeLinear on the input."""
    x = helper.make_tensor_value_info('x', TensorProto.FLOAT, [1, 4])
    y = helper.make_tensor_value_info('y', TensorProto.FLOAT, [1, 4])
    inits = [
        numpy_helper.from_array(np.array(0.05, np.float32), 's'),
        numpy_helper.from_array(np.array(0, np.int8), 'zp'),
        numpy_helper.from_array(np.full((4, 4), 3, np.int8), 'wq'),
    ]
    nodes = [
        helper.make_node('QuantizeLinear', ['x', 's', 'zp'], ['xq']),
        helper.make_node('DequantizeLinear', ['xq', 's', 'zp'], ['xd']),
        helper.make_node('DequantizeLinear', ['wq', 's', 'zp'], ['w']),
        helper.make_node('MatMul', ['xd', 'w'], ['y']),
    ]
    g = helper.make_graph(nodes, 'qdq', [x], [y], inits)
    m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 13)])
    m.ir_version = 7
    save(m, 'quant_int8.onnx')


def _mark_external(t, location='weights.bin'):
    """Point a tensor's data at an external file (the file itself is not kept)."""
    n = len(t.raw_data) or 16
    t.ClearField('raw_data')
    t.ClearField('float_data')
    t.data_location = TensorProto.EXTERNAL
    for k, v in (('location', location), ('offset', '0'), ('length', str(n))):
        e = t.external_data.add()
        e.key, e.value = k, v


def _if_model(then_nodes, then_inits, name, extra_opsets=()):
    """Top level: If(cond) whose then-branch is the given graph and else-branch an Identity."""
    cond = helper.make_tensor_value_info('cond', TensorProto.BOOL, [])
    x = helper.make_tensor_value_info('x', TensorProto.FLOAT, [1, 4])
    y = helper.make_tensor_value_info('y', TensorProto.FLOAT, [1, 4])
    out = helper.make_tensor_value_info('b', TensorProto.FLOAT, [1, 4])
    then_g = helper.make_graph(then_nodes, 'then', [], [out], then_inits)
    else_g = helper.make_graph([helper.make_node('Identity', ['x'], ['b'])], 'else', [], [out])
    node = helper.make_node('If', ['cond'], ['y'], then_branch=then_g, else_branch=else_g)
    g = helper.make_graph([node], name, [cond, x], [y])
    m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 17), *extra_opsets])
    m.ir_version = 8
    return m


def custom_in_if():
    """A custom-domain operator hidden inside an If branch."""
    m = _if_model([helper.make_node('MyNorm', ['x'], ['b'], domain='com.example')], [], 'custom_in_if',
                  [helper.make_opsetid('com.example', 1)])
    onnx.save(m, os.path.join(HERE, 'custom_in_if.onnx'))  # the checker rejects unknown domains


def external_in_if():
    """An initializer of an If branch whose data lives in a separate file."""
    w = numpy_helper.from_array(np.ones((1, 4), np.float32), 'w')
    _mark_external(w)
    m = _if_model([helper.make_node('Add', ['x', 'w'], ['b'])], [w], 'external_in_if')
    onnx.save(m, os.path.join(HERE, 'external_in_if.onnx'))


def constant_external():
    """A Constant node whose value tensor uses external data."""
    x = helper.make_tensor_value_info('x', TensorProto.FLOAT, [1, 4])
    y = helper.make_tensor_value_info('y', TensorProto.FLOAT, [1, 4])
    value = numpy_helper.from_array(np.ones((1, 4), np.float32), 'c')
    _mark_external(value)
    nodes = [helper.make_node('Constant', [], ['c'], value=value), helper.make_node('Add', ['x', 'c'], ['y'])]
    m = helper.make_model(helper.make_graph(nodes, 'const_ext', [x], [y]), opset_imports=[helper.make_opsetid('', 17)])
    m.ir_version = 8
    onnx.save(m, os.path.join(HERE, 'constant_external.onnx'))


def local_function():
    """A model-local function (domain local.fn) called from the graph; its body uses Mod and Relu."""
    fn = helper.make_function(
        'local.fn', 'ModRelu', ['a'], ['r'],
        [helper.make_node('Mod', ['a', 'a'], ['m'], fmod=1), helper.make_node('Relu', ['m'], ['r'])],
        opset_imports=[helper.make_opsetid('', 17)],
    )
    x = helper.make_tensor_value_info('x', TensorProto.FLOAT, [1, 4])
    y = helper.make_tensor_value_info('y', TensorProto.FLOAT, [1, 4])
    g = helper.make_graph([helper.make_node('ModRelu', ['x'], ['y'], domain='local.fn')], 'local_fn', [x], [y])
    m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 17), helper.make_opsetid('local.fn', 1)], functions=[fn])
    m.ir_version = 8
    save(m, 'local_function.onnx')


if __name__ == '__main__':
    cnn2d_norm()
    seg3d_fp16()
    custom_ops()
    external_data()
    quant_int8()
    custom_in_if()
    external_in_if()
    constant_external()
    local_function()
    for f in sorted(os.listdir(HERE)):
        if f.endswith('.onnx'):
            print(f, os.path.getsize(os.path.join(HERE, f)))
