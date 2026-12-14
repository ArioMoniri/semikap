import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateOnnx } from '../src/lib/registry/onnx-validate';
import { assessCompatibility, webgpuHasKernel } from '../src/lib/registry/onnx-compat';
import { WEBGPU_OPS, WEBGPU_OPS_VERSION } from '../src/lib/registry/webgpu-ops';
import { parseOperatorTable } from '../scripts/gen-webgpu-ops.mjs';

/** Fixtures written by tests/fixtures/onnx/make_fixtures.py with the onnx Python package. */
function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(`tests/fixtures/onnx/${name}`));
}

describe('WebGPU operator table', () => {
  it('matches the table shipped with the installed onnxruntime-web', () => {
    const md = readFileSync('node_modules/onnxruntime-web/docs/webgpu-operators.md', 'utf8');
    const pkg = JSON.parse(readFileSync('node_modules/onnxruntime-web/package.json', 'utf8')) as {
      version: string;
    };
    expect(WEBGPU_OPS_VERSION).toBe(pkg.version);
    expect(parseOperatorTable(md)).toEqual(WEBGPU_OPS);
  });

  it('keeps the opset ranges of each kernel, closed and open', () => {
    const t = parseOperatorTable(
      [
        '| Operator | Opset | Comments |',
        '|---|---|---|',
        '| GridSample | ai.onnx(16-19); com.ms.internal.nhwc(16-19) |  |',
        '| Resize | ai.onnx(10,11-12,13-17,18,19+) | note |',
      ].join('\n')
    );
    expect(t).toEqual({
      'ai.onnx': {
        GridSample: { ranges: [[16, 19]] },
        Resize: {
          ranges: [
            [10, 10],
            [11, 12],
            [13, 17],
            [18, 18],
            [19, null],
          ],
          comment: 'note',
        },
      },
    });
    expect(WEBGPU_OPS['ai.onnx']!.GridSample).toEqual({ ranges: [[16, 19]] });
  });

  it('has a kernel only for opsets inside a range', () => {
    expect(webgpuHasKernel('ai.onnx', 'GridSample', 16)).toBe(true);
    expect(webgpuHasKernel('ai.onnx', 'GridSample', 19)).toBe(true);
    expect(webgpuHasKernel('ai.onnx', 'GridSample', 20)).toBe(false);
    expect(webgpuHasKernel('ai.onnx', 'GridSample', 15)).toBe(false);
    expect(webgpuHasKernel('ai.onnx', 'Conv', 22)).toBe(true);
    expect(webgpuHasKernel('ai.onnx', 'NoSuchOp', 17)).toBe(false);
  });

  it('GridSample at opset 20 is not "WebGPU ok"', () => {
    const v = validateOnnx(fixture('cnn2d_norm.onnx'));
    const at = (opset: number) =>
      assessCompatibility({
        ...v,
        opsets: [{ domain: '', version: opset }],
        nodeOps: [...v.nodeOps, { domain: 'ai.onnx', opType: 'GridSample' }],
      });
    expect(at(17).webgpu.status).toBe('ok');
    expect(at(20).webgpu.status).toBe('warn');
    expect(at(20).webgpu.cpuFallbackOps).toEqual(['GridSample']);
  });
});

describe('validateOnnx: graph details for the runtime check', () => {
  it('reads node domains, input consumers, metadata and initializer types', () => {
    const v = validateOnnx(fixture('cnn2d_norm.onnx'));
    expect(v.ok).toBe(true);
    expect(v.nodeOps).toContainEqual({ domain: 'ai.onnx', opType: 'Conv' });
    expect(v.inputConsumers).toEqual(['Sub']);
    expect(v.metadata).toEqual({ normalization: 'imagenet mean/std' });
    expect(v.producer).toBe('tamias-fixtures');
    expect(v.initializerTypes).toEqual({ float32: 4 });
    expect(v.externalData).toBe(false);
    expect(v.conv3d).toBe(false);
  });

  it('flags external data and 3-D convolutions', () => {
    expect(validateOnnx(fixture('external_data.onnx')).externalData).toBe(true);
    expect(validateOnnx(fixture('seg3d_fp16.onnx')).conv3d).toBe(true);
  });

  it('flags data_location read as the whole varint, as protobuf and the Rust check do (2^32 + 1 is EXTERNAL)', () => {
    expect(validateOnnx(fixture('native_dl_bigvarint.onnx')).externalData).toBe(true);
  });

  it('flags external data in any graph field, not only the last (protobuf merges repeated graph fields)', () => {
    expect(validateOnnx(fixture('native_graph_twice.onnx')).externalData).toBe(true);
  });

  it('does not count initializers listed as graph inputs (IR < 4 style) as real inputs', () => {
    // threshold_seg.onnx has one real input; its consumers are what the graph does first.
    const v = validateOnnx(new Uint8Array(readFileSync('examples/threshold_seg.onnx')));
    expect(v.inputConsumers).toEqual(['Sub']);
  });
});

describe('assessCompatibility', () => {
  it('2-D NCHW classifier that normalises itself: runs on both providers', () => {
    const c = assessCompatibility(validateOnnx(fixture('cnn2d_norm.onnx')));
    expect(c.wasm.status).toBe('ok');
    expect(c.webgpu.status).toBe('ok');
    expect(c.webgpu.cpuFallbackOps).toEqual([]);
    expect(c.inputs).toEqual([
      {
        name: 'image',
        elemTypeName: 'float32',
        shape: ['N', 3, 16, 16],
        dynamicDims: ['N'],
        layout: 'NCHW',
      },
    ]);
    expect(c.normalisation).toMatch(/Sub/);
    expect(c.normalisation).toMatch(/normalization: imagenet mean\/std/);
    expect(c.volumePipeline.fits).toBe(false);
    expect(c.volumePipeline.note).toMatch(/5-D/);
    expect(c.quantized).toBe(false);
  });

  it('3-D float16 segmentation: conv3d falls back to the CPU on WebGPU, fp16 noted', () => {
    const c = assessCompatibility(validateOnnx(fixture('seg3d_fp16.onnx')));
    expect(c.webgpu.status).toBe('warn');
    expect(c.webgpu.cpuFallbackOps).toEqual(['Conv (3-D)']);
    expect(c.precision).toBe('inputs float16; weights float16');
    expect(c.webgpu.notes.join(' ')).toMatch(/shader-f16/);
    expect(c.inputs[0]!.layout).toBe('NCDHW');
    expect(c.volumePipeline.fits).toBe(false);
    expect(c.volumePipeline.note).toMatch(/float32/);
  });

  it('custom-domain operator: cannot load in the browser', () => {
    const c = assessCompatibility(validateOnnx(fixture('custom_ops.onnx')));
    expect(c.wasm.status).toBe('fail');
    expect(c.wasm.notes.join(' ')).toMatch(/com\.example/);
    expect(c.webgpu.status).toBe('fail');
    expect(c.webgpu.cpuFallbackOps).toContain('Mod');
  });

  it('external data: refused, since only the .onnx file is loaded', () => {
    const c = assessCompatibility(validateOnnx(fixture('external_data.onnx')));
    expect(c.wasm.status).toBe('fail');
    expect(c.wasm.notes.join(' ')).toMatch(/external/i);
  });

  it('int8 QDQ model: quantized, QuantizeLinear runs on the CPU under WebGPU', () => {
    const c = assessCompatibility(validateOnnx(fixture('quant_int8.onnx')));
    expect(c.quantized).toBe(true);
    expect(c.precision).toBe('inputs float32; weights float32, int8');
    expect(c.webgpu.cpuFallbackOps).toEqual(['QuantizeLinear']);
    expect(c.webgpu.status).toBe('warn');
  });

  it('the bundled threshold model fits the volume pipeline', () => {
    const c = assessCompatibility(
      validateOnnx(new Uint8Array(readFileSync('examples/threshold_seg.onnx')))
    );
    expect(c.volumePipeline.fits).toBe(true);
    expect(c.inputs[0]!.dynamicDims).toEqual(['z', 'y', 'x']);
    expect(c.wasm.status).toBe('ok');
  });

  it('an opset newer than the runtime supports is a warning on both providers', () => {
    const v = validateOnnx(fixture('cnn2d_norm.onnx'));
    const c = assessCompatibility({ ...v, opsets: [{ domain: '', version: 99 }] });
    expect(c.wasm.status).toBe('warn');
    expect(c.webgpu.status).toBe('warn');
  });

  it('an unparseable file fails', () => {
    const c = assessCompatibility(validateOnnx(new Uint8Array([1, 2, 3])));
    expect(c.wasm.status).toBe('fail');
    expect(c.webgpu.status).toBe('fail');
  });
});

describe('load blockers inside subgraphs, attribute tensors and local functions', () => {
  it('a custom operator inside an If branch cannot load', () => {
    const v = validateOnnx(fixture('custom_in_if.onnx'));
    expect(v.nodeOps).toContainEqual({ domain: 'com.example', opType: 'MyNorm' });
    expect(v.nodeCount).toBe(1); // the top-level graph has one node, the If
    const c = assessCompatibility(v);
    expect(c.wasm.status).toBe('fail');
    expect(c.wasm.notes.join(' ')).toMatch(/com\.example\.MyNorm/);
  });

  it('an initializer with external data inside an If branch is refused', () => {
    const v = validateOnnx(fixture('external_in_if.onnx'));
    expect(v.externalData).toBe(true);
    const c = assessCompatibility(v);
    expect(c.wasm.status).toBe('fail');
    expect(c.wasm.notes.join(' ')).toMatch(/external/i);
  });

  it('a Constant whose value tensor uses external data is refused', () => {
    const v = validateOnnx(fixture('constant_external.onnx'));
    expect(v.externalData).toBe(true);
    expect(assessCompatibility(v).wasm.status).toBe('fail');
  });

  it('a model-local function is not a custom operator, but the operators in its body are checked', () => {
    const v = validateOnnx(fixture('local_function.onnx'));
    expect(v.localFunctions).toEqual([{ domain: 'local.fn', name: 'ModRelu' }]);
    expect(v.nodeOps).toEqual(
      expect.arrayContaining([
        { domain: 'ai.onnx', opType: 'Mod' },
        { domain: 'ai.onnx', opType: 'Relu' },
      ])
    );
    const c = assessCompatibility(v);
    expect(c.wasm.status).toBe('ok');
    expect(c.wasm.notes.join(' ')).not.toMatch(/local\.fn|Custom/);
    expect(c.webgpu.cpuFallbackOps).toEqual(['Mod']);
  });

  it('a custom operator inside a local function body cannot load', () => {
    const v = validateOnnx(fixture('local_function.onnx'));
    const c = assessCompatibility({
      ...v,
      nodeOps: [...v.nodeOps, { domain: 'com.example', opType: 'MyNorm' }],
    });
    expect(c.wasm.status).toBe('fail');
  });
});
