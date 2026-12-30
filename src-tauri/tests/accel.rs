// The native runtime's provider order, its fallbacks and its report (issue #40, src/accel.rs).
// Plain data: these run on every platform, with or without a GPU.

use tamias_lib::accel::{explain, parse_placement, plan, Accel, Build, Probe, Skip};

fn build(os: &'static str, arch: &'static str) -> Build {
    Build { os, arch, webgpu: false, cuda: false, dynamic: false }
}

#[test]
fn macos_tries_coreml_then_the_cpu() {
    for arch in ["aarch64", "x86_64"] {
        let p = plan(&build("macos", arch), &Probe::default());
        assert_eq!(p.order, vec![Accel::CoreMl, Accel::Cpu]);
        assert!(p.skipped.is_empty());
    }
}

#[test]
fn windows_tries_directml_for_every_gpu_vendor_then_the_cpu() {
    let p = plan(&build("windows", "x86_64"), &Probe::default());
    assert_eq!(p.order, vec![Accel::DirectMl, Accel::Cpu]);
    // An NVIDIA driver alone changes nothing without the CUDA build and its files.
    let p = plan(&build("windows", "x86_64"), &Probe { nvidia_driver: true, ..Probe::default() });
    assert_eq!(p.order, vec![Accel::DirectMl, Accel::Cpu]);
    let p = plan(&build("windows", "aarch64"), &Probe::default());
    assert_eq!(p.order, vec![Accel::DirectMl, Accel::Cpu]);
}

#[test]
fn linux_release_tries_webgpu_then_the_cpu_and_says_why_without_it() {
    let mut b = build("linux", "x86_64");
    b.webgpu = true;
    assert_eq!(plan(&b, &Probe::default()).order, vec![Accel::WebGpu, Accel::Cpu]);
    let p = plan(&build("linux", "aarch64"), &Probe::default());
    assert_eq!(p.order, vec![Accel::Cpu]);
    assert_eq!(p.skipped, vec![Skip::new(Accel::WebGpu, "this build has no GPU provider for Linux")]);
}

#[test]
fn nvidia_providers_come_first_only_with_the_cuda_build_a_driver_and_the_files() {
    let mut b = build("linux", "x86_64");
    b.cuda = true;
    let p = plan(&b, &Probe::default());
    assert_eq!(p.order, vec![Accel::Cpu]);
    assert_eq!(p.skipped.iter().map(|s| (s.provider, s.reason.as_str())).collect::<Vec<_>>(), vec![
        (Accel::TensorRt, "no NVIDIA driver found"),
        (Accel::Cuda, "no NVIDIA driver found"),
        (Accel::WebGpu, "this build has no GPU provider for Linux"),
    ]);
    let driver = Probe { nvidia_driver: true, ..Probe::default() };
    let p = plan(&b, &driver);
    assert_eq!(p.order, vec![Accel::Cpu]);
    assert!(p.skipped[0].reason.contains("CUDA files are not installed"), "{:?}", p.skipped);
    let files = Probe { nvidia_driver: true, cuda_files: true, ..Probe::default() };
    assert_eq!(plan(&b, &files).order, vec![Accel::Cuda, Accel::Cpu]);
    let all = Probe { nvidia_driver: true, cuda_files: true, tensorrt_files: true, ..Probe::default() };
    assert_eq!(plan(&b, &all).order, vec![Accel::TensorRt, Accel::Cuda, Accel::Cpu]);
    let mut w = build("windows", "x86_64");
    w.cuda = true;
    assert_eq!(plan(&w, &all).order, vec![Accel::TensorRt, Accel::Cuda, Accel::DirectMl, Accel::Cpu]);
}

#[test]
fn a_dynamic_build_tries_every_provider_its_library_may_have() {
    let mut b = build("windows", "x86_64");
    b.dynamic = true;
    assert_eq!(plan(&b, &Probe::default()).order, vec![Accel::DirectMl, Accel::WebGpu, Accel::Cpu]);
}

#[test]
fn tamias_native_ep_limits_the_order_to_one_provider_and_the_cpu() {
    let mut b = build("linux", "x86_64");
    b.webgpu = true;
    let cpu = plan(&b, &Probe { forced: Some(Accel::Cpu), ..Probe::default() });
    assert_eq!(cpu.order, vec![Accel::Cpu]);
    assert_eq!(cpu.skipped, vec![Skip::new(Accel::WebGpu, "TAMIAS_NATIVE_EP asks for another provider")]);
    let gpu = plan(&b, &Probe { forced: Some(Accel::WebGpu), ..Probe::default() });
    assert_eq!(gpu.order, vec![Accel::WebGpu, Accel::Cpu]);
    let none = plan(&b, &Probe { forced: Some(Accel::CoreMl), ..Probe::default() });
    assert_eq!(none.order, vec![Accel::Cpu]);
    assert!(none.skipped.iter().any(|s| s.provider == Accel::CoreMl));
    assert_eq!(Accel::parse(" DirectML "), Some(Accel::DirectMl));
    assert_eq!(Accel::parse("dml"), Some(Accel::DirectMl));
    assert_eq!(Accel::parse("metal"), None);
}

#[test]
fn reads_node_placements_from_the_session_log() {
    let log = [
        "Node placements",
        " Node(s) placed on [WebGpuExecutionProvider]. Number of nodes: 62",
        " Node(s) placed on [CPUExecutionProvider]. Number of nodes: 7",
    ];
    let p = parse_placement(log).unwrap();
    assert_eq!(p.nodes, vec![("WebGPU".to_string(), 62), ("CPU".to_string(), 7)]);
    let all = parse_placement([" All nodes placed on [CPUExecutionProvider]. Number of nodes: 3"]).unwrap();
    assert_eq!(all.nodes, vec![("CPU".to_string(), 3)]);
    let coreml = parse_placement([
        "CoreMLExecutionProvider::GetCapability, number of partitions supported by CoreML: 2 number of nodes in the graph: 57 number of nodes supported by CoreML: 55",
        " Node(s) placed on [CoreMLExecutionProvider]. Number of nodes: 2",
        " Node(s) placed on [CPUExecutionProvider]. Number of nodes: 2",
    ])
    .unwrap();
    let c = coreml.coreml.unwrap();
    assert_eq!((c.partitions, c.graph_nodes, c.supported_nodes), (2, 57, 55));
    assert_eq!(coreml.nodes[0], ("CoreML".to_string(), 2));
    assert!(parse_placement(["Some other line"]).is_none());
}

#[test]
fn explains_provider_failures_in_plain_words() {
    assert_eq!(
        explain(Accel::WebGpu, "WebGpuContext::Initialize ... RequestAdapterStatus, wgpu::Adapter"),
        "no graphics card it can use was found"
    );
    assert_eq!(
        explain(Accel::CoreMl, "Could not find an implementation for GridSample(16) node"),
        "CoreML does not support an operation in this model"
    );
    assert!(explain(Accel::Cuda, "libcudnn.so.9: cannot open shared object file").contains("NVIDIA libraries"));
    assert_eq!(explain(Accel::DirectMl, "something else"), "DirectML could not run this model");
    let s = Skip::failed(Accel::WebGpu, "first line\nsecond");
    assert_eq!(s.detail.as_deref(), Some("first line"));
}
