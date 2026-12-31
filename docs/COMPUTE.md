# Where models run: GPU, WebGPU and the CPU

Every model TAMIAS runs (segmentation, detection, SAM, pathology tissue and cell models,
foundation and JEPA encoders, vision-language models) takes its session from one backend
selector, `createSession` in `src/lib/inference/ort.ts`, which follows the plan in
`src/lib/inference/backend-plan.ts`. Transformers.js models use the same plan
(`src/lib/foundation/engines/device.ts`). Nothing in this document sends data anywhere: every
backend runs on this computer.

## Order

| Where | 1st | 2nd | 3rd | Last |
|---|---|---|---|---|
| Browser, PWA | WebGPU, when the browser grants an adapter | WASM SIMD, multi-threaded (up to 8 threads; needs a cross-origin isolated page) | WASM SIMD, one thread | |
| Desktop app, macOS | Native ONNX Runtime with CoreML (Apple GPU) | Native ONNX Runtime, CPU | Web view WebGPU (the macOS web view offers none today, #40) | Web view WASM |
| Desktop app, Windows | Native ONNX Runtime with DirectML (any DirectX 12 GPU: AMD, Intel, NVIDIA, Qualcomm) | Native ONNX Runtime, CPU | Web view WebGPU (WebView2 offers it on most GPUs) | Web view WASM |
| Desktop app, Linux x86_64 | Native ONNX Runtime with its WebGPU provider (Dawn on Vulkan: AMD, Intel, NVIDIA) | Native ONNX Runtime, CPU | Web view WebGPU (WebKitGTK does not offer it today) | Web view WASM |
| Desktop app, source build with `ort-cuda` (Linux or Windows x86_64) | TensorRT, then CUDA, when an NVIDIA driver and ONNX Runtime 1.22's CUDA provider files are next to the app | the row above | | |

- A manifest with `"preferredEP": "wasm"` keeps the model on the CPU in the web view. `"webnn"`
  tries WebNN before WebGPU; WebNN is not tried otherwise.
- Native sessions fall back per model: a GPU provider that cannot start (no driver, no device),
  refuses the model (an operator it lacks), or fails the model's first run is left for the next
  one, and the session is rebuilt on the CPU provider. Measured example: the SAM stand-in decoder
  hits a WGSL compile error in ONNX Runtime 1.22's WebGPU provider on its first run and runs on
  the CPU, with that reason in Settings.
- The native runtime cannot take a model whose weights are in separate files (external data):
  ONNX Runtime would open those files. Such models (large SAM encoders, some foundation encoders)
  run in the web view. Transformers.js models build their own sessions and also run in the web view.
- Settings › Compute › Graphics card › Show › Use the graphics card: **Off** keeps every model on the CPU (WASM in a browser,
  the native CPU provider in the desktop app); the reports then say "CPU, because the graphics
  card is turned off in Settings".
- `TAMIAS_NATIVE_EP=cpu` (or `coreml`, `directml`, `webgpu`, `cuda`, `tensorrt`) set before the
  desktop app starts limits native sessions to that provider and the CPU, to compare backends.

## What each session records

`BackendReport` (backend-plan.ts): the backend, whether a GPU runs it, the WASM thread count, for
native sessions the provider and ONNX Runtime's own account of how it split the graph ("62 of 69
graph steps on the GPU, 7 on the CPU"; CoreML's own count of the operations it takes), and every
better backend that was skipped or failed, with the reason in plain words and ONNX Runtime's
message as detail. Settings › Compute and the status bar show the latest report per model kind.

## Accuracy across backends

- `tests/parity/cases.ts`: every bundled example model, fed from `examples/CT_AVM.nii.gz` and
  `examples/pathology/colon_he_cptac_coad.jpg`. Masks are compared by Dice (≥ 0.99), embeddings
  by the smallest row cosine (≥ 0.999), against WASM on the CPU.
- `tests/backend-parity.test.ts` (Node, the desktop app's Rust runtime through
  `src-tauri/examples/ort_stdio.rs`): native CPU and the native provider the machine picks.
- `e2e/backend-parity.spec.ts` (Chromium): WebGPU against WASM.
- In CI both run on software devices (Chromium's SwiftShader, Mesa's llvmpipe): they check the
  GPU kernels compute what the CPU computes, not a real graphics card. CoreML and DirectML are
  checked by hand (the test script in the pull request that added them).
- CoreML runs on the CPU and GPU, not the Neural Engine: the Neural Engine computes in float16.
  TensorRT is set to float32 (no fp16 or int8).

## What ships

| Installer | Adds | Size |
|---|---|---|
| macOS (both) | CoreML glue in the app (the CoreML provider is in ONNX Runtime's macOS build) | not measured; Rust glue only |
| Windows | `DirectML.dll` next to `tamias.exe` (Microsoft's DirectML 1.15.4 redistributable, from ONNX Runtime 1.22's Windows build, with its licence `DirectML-LICENSE.txt` and `DirectML-ThirdPartyNotices.txt` next to it, verbatim from the Microsoft.AI.DirectML 1.15.4 package) | +18.5 MB installed, about +9 MB compressed |
| Linux deb, rpm, AppImage | `libwebgpu_dawn.so` in `/usr/lib/Tamias` (Dawn, from ONNX Runtime 1.22's WebGPU build); ONNX Runtime's WebGPU provider in the app | +13.4 MB and +2.1 MB installed, about +4 MB compressed |

Not shipped: ONNX Runtime's CUDA provider (about 190 MB, plus CUDA 12 and cuDNN 9, which the user
installs), its TensorRT provider, ROCm and MIGraphX (no prebuilt ONNX Runtime has them) and
OpenVINO (none prebuilt). The release, tag and publish triggers are unchanged; only the build
features and bundle files of each target differ (`tauri-release.yml` matrix).

CoreML keeps compiled models in the app's cache folder (`compiled-models/coreml`, keyed by the
model's SHA-256); TensorRT keeps engines next to them when used. Nothing else is written.

## DirectML and Windows diagnostic data

DirectML's licence (§2a) says it "may collect information about you and your use of the
software, and send that to Microsoft". What `DirectML.dll` 1.15.4 does, from its imports and the
event metadata in the file:

- It has no network code of its own: it imports no socket, HTTP or WinINet API (its only URLs are
  in its code-signing certificates). It imports the event-tracing API (`EventRegister`,
  `EventWriteTransfer`): Windows TraceLogging.
- Its providers are `Microsoft.Windows.AI.MachineLearning.Dml` and `…Dml.Diagnostics`. The events
  carry: DirectML's version and whether it is the redistributable (`ProcessInfo`), which
  meta-commands (vendor GPU kernels) it could or could not create, with their GUID and the GPU
  adapter's locally unique id (`MetaCommandCreationOK`, `…Fail`, `…NotSupported`), and error codes.
  None carries tensor data, images, model inputs or outputs, file names or anything from the case.
- Such events reach Microsoft only through Windows' own diagnostic data service, as the Windows
  setting allows (Settings › Privacy & security › Diagnostics & feedback; organisations set it by
  policy). The app opens no connection for them and adds no host to its CSP or allow-lists.
  Whether Windows counts these events as required or optional diagnostic data was not determined.
- To keep models off DirectML: Settings › Compute › Graphics card › Show › Use the graphics card: Off. `DirectML.dll` is still
  loaded with the app (ONNX Runtime links it); whether it logs anything before a model uses it was
  not checked.
- ONNX Runtime's own Windows telemetry is switched off by the app (`with_telemetry(false)`).

## Server and cluster runtimes (not used)

NVIDIA Dynamo and Triton Inference Server serve models from a data centre to many clients over
the network. TAMIAS runs each model on the computer the images are on, and patient data never
leaves it; the models it runs fit on one device. The one place either could fit is the
self-hosted team deployment (docs/DEPLOY.md): an optional back end on the team's own server that
the app is pointed at, off by default. That would be a new network path for image data, with its
own access control, audit and consent, and it would add nothing for models that already run on
one laptop GPU. Not built.

Exo (exo labs) splits one large model across several of the user's own devices on the local
network. Every model TAMIAS runs fits on one device, and splitting it would send image tensors
between machines. Not built; it would only be worth a look for a model that cannot run on one
device, and then off by default and limited to the local network.
