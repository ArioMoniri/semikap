// Which ONNX Runtime execution provider the desktop app's native runtime tries, in what
// order, and how it reports what it got (issue #40: GPU use in the desktop app).
//
// Everything here is plain data, so the order and the reporting are unit tested on every
// platform (tests/accel.rs) without a GPU. native_ort.rs turns each step into a session
// builder and falls back down the list:
//
//   macOS     CoreML (Apple GPU; compute units CPU and GPU, ML Program, fp32)      → CPU
//   Windows   [TensorRT → CUDA, source builds with ort-cuda and NVIDIA files present]
//             → DirectML (any DirectX 12 GPU: AMD, Intel, NVIDIA, Qualcomm)       → CPU
//   Linux x64 [TensorRT → CUDA, as on Windows]
//             → WebGPU (ONNX Runtime's own WebGPU, Dawn on Vulkan: AMD, Intel, NVIDIA)
//                                                                                 → CPU
//
// A provider that is not part of this build, has no driver, or refuses the model is skipped
// with a reason in plain words, which the page shows in Settings › Compute and the status bar.
// `TAMIAS_NATIVE_EP` (cpu, coreml, directml, webgpu, cuda, tensorrt) limits the list to one
// provider and the CPU, for comparing backends by hand; it changes nothing else.

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Accel {
    CoreMl,
    DirectMl,
    TensorRt,
    Cuda,
    WebGpu,
    Cpu,
}

impl Accel {
    /// The provider's name as people know it.
    pub fn label(self) -> &'static str {
        match self {
            Accel::CoreMl => "CoreML",
            Accel::DirectMl => "DirectML",
            Accel::TensorRt => "TensorRT",
            Accel::Cuda => "CUDA",
            Accel::WebGpu => "WebGPU",
            Accel::Cpu => "CPU",
        }
    }

    /// ONNX Runtime's internal name, as used in its logs ("Node(s) placed on [...]").
    pub fn ort_name(self) -> &'static str {
        match self {
            Accel::CoreMl => "CoreMLExecutionProvider",
            Accel::DirectMl => "DmlExecutionProvider",
            Accel::TensorRt => "TensorrtExecutionProvider",
            Accel::Cuda => "CUDAExecutionProvider",
            Accel::WebGpu => "WebGpuExecutionProvider",
            Accel::Cpu => "CPUExecutionProvider",
        }
    }

    pub fn is_gpu(self) -> bool {
        self != Accel::Cpu
    }

    pub fn parse(s: &str) -> Option<Accel> {
        match s.trim().to_ascii_lowercase().as_str() {
            "coreml" => Some(Accel::CoreMl),
            "directml" | "dml" => Some(Accel::DirectMl),
            "tensorrt" | "trt" => Some(Accel::TensorRt),
            "cuda" => Some(Accel::Cuda),
            "webgpu" => Some(Accel::WebGpu),
            "cpu" => Some(Accel::Cpu),
            _ => None,
        }
    }
}

/// What this build contains, for the platform it runs on.
#[derive(Clone, Debug)]
pub struct Build {
    pub os: &'static str,
    pub arch: &'static str,
    /// ONNX Runtime with its WebGPU provider linked in (`ort-webgpu`, Linux x86_64 releases).
    pub webgpu: bool,
    /// ONNX Runtime with the CUDA and TensorRT provider bridge (`ort-cuda`, source builds).
    pub cuda: bool,
    /// The library is loaded at run time (`ort-dynamic`); it may have any provider.
    pub dynamic: bool,
}

impl Build {
    pub fn this() -> Build {
        Build {
            os: std::env::consts::OS,
            arch: std::env::consts::ARCH,
            webgpu: cfg!(feature = "ort-webgpu"),
            cuda: cfg!(feature = "ort-cuda"),
            dynamic: cfg!(feature = "ort-dynamic"),
        }
    }
}

/// What was found on this computer before any session is made.
#[derive(Clone, Debug, Default)]
pub struct Probe {
    /// An NVIDIA driver is installed (Linux: /proc/driver/nvidia/version; Windows: nvcuda.dll).
    pub nvidia_driver: bool,
    /// ONNX Runtime's CUDA provider files are next to the app (they are not shipped: ~190 MB).
    pub cuda_files: bool,
    /// ONNX Runtime's TensorRT provider file is next to the app.
    pub tensorrt_files: bool,
    /// `TAMIAS_NATIVE_EP`, when set to a known provider.
    pub forced: Option<Accel>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Skip {
    pub provider: Accel,
    /// In plain words, for Settings and the status bar.
    pub reason: String,
    /// ONNX Runtime's own message, shortened and without paths (for the tooltip and bug reports).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl Skip {
    pub fn new(provider: Accel, reason: impl Into<String>) -> Self {
        Skip { provider, reason: reason.into(), detail: None }
    }
    /// A provider that failed: the plain reason from `explain`, ONNX Runtime's words as the detail.
    pub fn failed(provider: Accel, err: &str) -> Self {
        Skip { provider, reason: explain(provider, err), detail: Some(short_reason(err)) }
    }
}

/// Why a provider failed, in words a person can act on, from ONNX Runtime's error text.
pub fn explain(provider: Accel, err: &str) -> String {
    let e = err.to_ascii_lowercase();
    if e.contains("adapter") || e.contains("no suitable device") || e.contains("vk_error") || e.contains("dxgi_error")
        || e.contains("no gpu") || e.contains("device not found") || e.contains("failed to create d3d12 device")
    {
        return "no graphics card it can use was found".into();
    }
    if e.contains("not built") || e.contains("missing feature") || e.contains("not compiled") || e.contains("not enabled in this build") {
        return "not part of this build".into();
    }
    if e.contains("cudnn") || e.contains("cublas") || e.contains("cudart") || e.contains("libnvinfer") || e.contains("nvinfer") {
        return "the NVIDIA libraries it needs (CUDA, cuDNN or TensorRT) are not installed".into();
    }
    if e.contains("not implemented") || e.contains("could not find an implementation") || e.contains("unsupported")
        || e.contains("not supported")
    {
        return format!("{} does not support an operation in this model", provider.label());
    }
    if e.contains("out of memory") || e.contains("e_outofmemory") {
        return "the graphics card ran out of memory".into();
    }
    format!("{} could not run this model", provider.label())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Plan {
    /// Providers to try, best first; always ends with the CPU.
    pub order: Vec<Accel>,
    /// Providers this build could use and that were not tried, and why.
    pub skipped: Vec<Skip>,
}

/// The order in which native sessions try providers on this platform.
pub fn plan(build: &Build, probe: &Probe) -> Plan {
    let mut order = Vec::new();
    let mut skipped = Vec::new();
    let x64 = build.arch == "x86_64";
    let nvidia_possible = (build.cuda || build.dynamic) && x64 && (build.os == "linux" || build.os == "windows");
    if nvidia_possible {
        if !probe.nvidia_driver {
            let reason = "no NVIDIA driver found".to_string();
            skipped.push(Skip::new(Accel::TensorRt, reason.clone()));
            skipped.push(Skip::new(Accel::Cuda, reason));
        } else if !probe.cuda_files {
            let reason = "the ONNX Runtime CUDA files are not installed next to the app".to_string();
            skipped.push(Skip::new(Accel::TensorRt, reason.clone()));
            skipped.push(Skip::new(Accel::Cuda, reason));
        } else {
            if probe.tensorrt_files {
                order.push(Accel::TensorRt);
            } else {
                skipped.push(Skip::new(Accel::TensorRt, "the ONNX Runtime TensorRT file is not installed next to the app"));
            }
            order.push(Accel::Cuda);
        }
    }
    match build.os {
        "macos" => order.push(Accel::CoreMl),
        "windows" => {
            order.push(Accel::DirectMl);
            if build.webgpu || build.dynamic {
                order.push(Accel::WebGpu);
            }
        }
        "linux" => {
            if build.webgpu || build.dynamic {
                order.push(Accel::WebGpu);
            } else {
                skipped.push(Skip::new(Accel::WebGpu, "this build has no GPU provider for Linux"));
            }
        }
        _ => {}
    }
    order.push(Accel::Cpu);
    if let Some(f) = probe.forced {
        let mut forced_skips = Vec::new();
        for a in &order {
            if *a != f && *a != Accel::Cpu {
                forced_skips.push(Skip::new(*a, "TAMIAS_NATIVE_EP asks for another provider"));
            }
        }
        let available = order.contains(&f);
        order = if available && f != Accel::Cpu { vec![f, Accel::Cpu] } else { vec![Accel::Cpu] };
        skipped.retain(|s| s.provider == f);
        skipped.extend(forced_skips);
        if !available {
            skipped.push(Skip::new(f, "TAMIAS_NATIVE_EP names a provider that is not available here"));
        }
    }
    Plan { order, skipped }
}

/// How the graph was split between providers, read from ONNX Runtime's own session log.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Placement {
    /// Graph nodes per provider after partitioning, e.g. [("WebGPU", 40), ("CPU", 2)]. A provider
    /// that compiles what it takes (CoreML, DirectML, TensorRT) shows one node per part it took.
    pub nodes: Vec<(String, u32)>,
    /// CoreML's own count: parts it took, nodes in the graph, nodes it supports.
    pub coreml: Option<CoreMlCapability>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct CoreMlCapability {
    pub partitions: u32,
    pub graph_nodes: u32,
    pub supported_nodes: u32,
}

fn label_for(ort_name: &str) -> String {
    for a in [Accel::CoreMl, Accel::DirectMl, Accel::TensorRt, Accel::Cuda, Accel::WebGpu, Accel::Cpu] {
        if a.ort_name() == ort_name {
            return a.label().to_string();
        }
    }
    ort_name.trim_end_matches("ExecutionProvider").to_string()
}

fn number_after(line: &str, key: &str) -> Option<u32> {
    let rest = &line[line.find(key)? + key.len()..];
    let digits: String = rest.trim_start().chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

/// True for the log lines `parse_placement` reads (the collector keeps only these).
pub fn is_placement_line(line: &str) -> bool {
    line.contains("placed on [") || line.contains("number of partitions supported by CoreML")
}

/// Read node placements from ONNX Runtime's verbose session log:
///   " All nodes placed on [CPUExecutionProvider]. Number of nodes: 3"
///   " Node(s) placed on [WebGpuExecutionProvider]. Number of nodes: 40"
///   "CoreMLExecutionProvider::GetCapability, number of partitions supported by CoreML: 2
///    number of nodes in the graph: 57 number of nodes supported by CoreML: 55"
pub fn parse_placement<'a>(lines: impl IntoIterator<Item = &'a str>) -> Option<Placement> {
    let mut p = Placement::default();
    for line in lines {
        if let Some(start) = line.find("placed on [") {
            let rest = &line[start + "placed on [".len()..];
            if let Some(end) = rest.find(']') {
                let name = label_for(&rest[..end]);
                if let Some(n) = number_after(rest, "Number of nodes:") {
                    match p.nodes.iter_mut().find(|(k, _)| *k == name) {
                        Some(e) => e.1 = n,
                        None => p.nodes.push((name, n)),
                    }
                }
            }
        } else if line.contains("number of partitions supported by CoreML") {
            p.coreml = Some(CoreMlCapability {
                partitions: number_after(line, "number of partitions supported by CoreML:").unwrap_or(0),
                graph_nodes: number_after(line, "number of nodes in the graph:").unwrap_or(0),
                supported_nodes: number_after(line, "number of nodes supported by CoreML:").unwrap_or(0),
            });
        }
    }
    if p.nodes.is_empty() && p.coreml.is_none() {
        None
    } else {
        Some(p)
    }
}

/// Which provider a session ended up on, what it took of the graph, and why better ones were not used.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct EpReport {
    pub provider: Accel,
    pub label: &'static str,
    pub gpu: bool,
    pub placement: Option<Placement>,
    /// Providers that were tried and failed (registration, the model, or its first run), in order.
    pub fallbacks: Vec<Skip>,
    /// Providers not tried on this computer.
    pub skipped: Vec<Skip>,
}

impl EpReport {
    pub fn new(provider: Accel, placement: Option<Placement>, fallbacks: Vec<Skip>, skipped: Vec<Skip>) -> Self {
        EpReport { provider, label: provider.label(), gpu: provider.is_gpu(), placement, fallbacks, skipped }
    }
}

/// Shorten an ONNX Runtime error to one line a person can read; paths are removed by the caller.
pub fn short_reason(err: &str) -> String {
    let first = err.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("failed");
    let mut s: String = first.chars().take(200).collect();
    if first.chars().count() > 200 {
        s.push('…');
    }
    s
}

/// Look for an NVIDIA driver and ONNX Runtime's CUDA files (next to the executable, where ONNX
/// Runtime looks for its provider libraries in a statically linked build).
pub fn probe_system() -> Probe {
    let forced = std::env::var("TAMIAS_NATIVE_EP").ok().and_then(|v| Accel::parse(&v));
    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let has = |name: &str| exe_dir.as_ref().map(|d| d.join(name).is_file()).unwrap_or(false);
    let (driver, cuda, trt) = if cfg!(windows) {
        let sysroot = std::env::var_os("SystemRoot").map(std::path::PathBuf::from);
        let driver = sysroot.map(|r| r.join("System32").join("nvcuda.dll").is_file()).unwrap_or(false);
        (
            driver,
            has("onnxruntime_providers_cuda.dll") && has("onnxruntime_providers_shared.dll"),
            has("onnxruntime_providers_tensorrt.dll"),
        )
    } else if cfg!(target_os = "linux") {
        (
            std::path::Path::new("/proc/driver/nvidia/version").is_file(),
            has("libonnxruntime_providers_cuda.so") && has("libonnxruntime_providers_shared.so"),
            has("libonnxruntime_providers_tensorrt.so"),
        )
    } else {
        (false, false, false)
    };
    Probe { nvidia_driver: driver, cuda_files: cuda, tensorrt_files: trt, forced }
}
