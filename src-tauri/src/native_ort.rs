// Native ONNX Runtime for the desktop app (ported from v0.16.2, issue #192 slice S4).
//
// In the web view, onnxruntime-web keeps the model, its weights and every
// intermediate activation in the web content process. During 3-D inference
// that process grew until WebKitGTK killed it (~9 GB, measured with SegFormer).
// These commands run the same ONNX graph with ONNX Runtime in this Rust process
// instead, multi-threaded, with native memory, one sliding-window tile per
// call. The web view keeps the pre- and post-processing and the blending
// (src/lib/inference/sliding-window.ts), so browser and desktop share the same
// sliding-window code; only `session.run` moves here
// (src/lib/inference/native-backend.ts).
//
// Wire format (binary IPC, no JSON for tensors):
//   ort_available                           → { available, threads, info, error, run_ms }
//   ort_create  body = model bytes          → { id, inputs, outputs }
//   ort_run     body = f32 LE tile, headers x-ort-session / x-ort-input /
//               x-ort-dims ("1,1,96,96,96") → [u32 ndim][u32 dims…][f32 LE data]
//   ort_run_named body = named tensors, header x-ort-session → named tensors
//               (any number of inputs and outputs; see encode_named / decode_named)
//   ort_report  id                          → EpReport (provider, graph split, fallbacks)
//   ort_release id                          → ()
//
// GPU (issue #40): each session tries this platform's providers in the order of
// accel.rs (CoreML on macOS, DirectML on Windows, WebGPU on Linux, then the CPU). A
// provider that fails to register, refuses the model, or fails its first run is left
// for the next one, and the session's EpReport says which provider runs it and why.
//
// The commands take model bytes and tiles from the page and give tiles back;
// they open no connection. ONNX Runtime itself would open a file in one case: a
// model whose tensors say their data is in another file (external data). Such
// models are refused before ONNX Runtime sees them (onnx_scan.rs), as are models
// that carry ONNX Runtime session options. The session options set here name no
// file: no optimized-model output, no profiling, no custom-operator libraries.
// Telemetry is off. Two providers keep compiled models on this computer: CoreML (in
// the app's cache folder, keyed by the model's SHA-256) and TensorRT (engines, same
// folder). Nothing is read from those folders but what the app wrote there.
//
// Linking: release builds link ONNX Runtime 1.22 statically (`ort-static`,
// pyke's prebuilt library, fetched by ort-sys when the app is BUILT; see
// .github/workflows/tauri-release.yml). The installed app downloads nothing.
// Default (dev) builds use `ort-dynamic`: the library is loaded at run time
// from $ORT_DYLIB_PATH, next to the executable, or the system search path. If
// it cannot be loaded, `ort_available` says so and the page runs models with
// onnxruntime-web, as the browser does.

use std::borrow::Cow;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use ort::execution_providers::coreml::{CoreMLComputeUnits, CoreMLModelFormat};
use ort::execution_providers::{
    CUDAExecutionProvider, CoreMLExecutionProvider, DirectMLExecutionProvider, ExecutionProvider,
    TensorRTExecutionProvider, WebGPUExecutionProvider,
};
use ort::logging::LogLevel;
use ort::session::builder::{GraphOptimizationLevel, SessionBuilder};
use ort::session::{Session, SessionInputValue};
use ort::tensor::TensorElementType;
use ort::value::{DynValue, Tensor, ValueType};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::ipc::{InvokeBody, Request, Response};

use crate::accel::{self, Accel, EpReport, Placement, Plan, Skip};
use crate::onnx_scan;

/// Largest model accepted: the protobuf limit, which is also what ONNX Runtime loads from memory.
pub const MAX_MODEL_BYTES: usize = 2 * 1024 * 1024 * 1024 - 1;
/// Sessions open at once. A run holds one; a page that was reloaded mid-run leaves
/// one behind until the next page starts (ort_release_all).
pub const MAX_SESSIONS: usize = 8;

struct Entry {
    session: Session,
    report: EpReport,
    /// Kept until the first run succeeds on a GPU provider, to rebuild on the CPU if it fails.
    model: Option<Vec<u8>>,
}

type Shared = Arc<Mutex<Entry>>;

fn sessions() -> &'static Mutex<HashMap<u32, Shared>> {
    static S: OnceLock<Mutex<HashMap<u32, Shared>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashMap::new()))
}
static NEXT_ID: AtomicU32 = AtomicU32::new(1);
/// Time spent inside `Session::run` (all sessions), for benchmarking.
static RUN_MICROS: AtomicU64 = AtomicU64::new(0);
/// Where CoreML and TensorRT keep compiled models (the app's cache folder; set at start).
static CACHE_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Called once at start with the app's cache folder.
pub fn set_cache_dir(dir: PathBuf) {
    let _ = CACHE_DIR.set(dir);
}

fn cache_subdir(name: &str) -> Option<String> {
    let dir = CACHE_DIR.get()?.join(name);
    std::fs::create_dir_all(&dir).ok()?;
    dir.to_str().map(str::to_string)
}

/// Intra-op threads: all logical cores (ORT's own default is physical cores).
fn threads() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
}

/// The provider order for this computer, worked out once.
pub fn plan() -> &'static Plan {
    static P: OnceLock<Plan> = OnceLock::new();
    P.get_or_init(|| accel::plan(&accel::Build::this(), &accel::probe_system()))
}

/// Initialise the ORT environment once. Loading a missing or incompatible
/// library panics inside `ort`, so it is contained here and turned into an error.
fn ensure_env() -> Result<&'static str, String> {
    static ENV: OnceLock<Result<String, String>> = OnceLock::new();
    ENV.get_or_init(|| {
        let r = std::panic::catch_unwind(|| {
            ort::init()
                .with_name("tamias")
                // A dynamic build could load a system ONNX Runtime (Windows ships one) that
                // would otherwise send usage events.
                .with_telemetry(false)
                .commit()
                .map_err(|e| scrub_paths(&e.to_string()))?;
            Ok::<String, String>(ort::info().to_string())
        });
        match r {
            Ok(v) => v,
            Err(p) => Err(p
                .downcast_ref::<String>()
                .map(|s| scrub_paths(s))
                .or_else(|| p.downcast_ref::<&str>().map(|s| scrub_paths(s)))
                .unwrap_or_else(|| "ONNX Runtime failed to load".into())),
        }
    })
    .as_ref()
    .map(|s| s.as_str())
    .map_err(|e| e.clone())
}

#[derive(Serialize, Debug, Clone)]
pub struct NativeInfo {
    pub available: bool,
    pub threads: usize,
    pub info: Option<String>,
    pub error: Option<String>,
    /// Cumulative ONNX Runtime compute time (ms) across all runs so far.
    pub run_ms: u64,
    /// Providers sessions try, best first (the CPU last).
    pub providers: Vec<Accel>,
    /// Providers not tried on this computer, and why.
    pub skipped: Vec<Skip>,
    /// Providers compiled into the ONNX Runtime that loaded.
    pub compiled: Vec<Accel>,
}

/// Providers the loaded ONNX Runtime was built with (of the ones this app knows).
fn compiled_providers() -> Vec<Accel> {
    let candidates: [(Accel, Box<dyn ExecutionProvider>); 5] = [
        (Accel::CoreMl, Box::new(CoreMLExecutionProvider::default())),
        (Accel::DirectMl, Box::new(DirectMLExecutionProvider::default())),
        (Accel::TensorRt, Box::new(TensorRTExecutionProvider::default())),
        (Accel::Cuda, Box::new(CUDAExecutionProvider::default())),
        (Accel::WebGpu, Box::new(WebGPUExecutionProvider::default())),
    ];
    let mut out: Vec<Accel> = candidates
        .into_iter()
        .filter(|(_, ep)| ep.is_available().unwrap_or(false))
        .map(|(a, _)| a)
        .collect();
    out.push(Accel::Cpu);
    out
}

/// Whether ONNX Runtime loads here, how many threads it gets, and which providers it tries.
pub fn available() -> NativeInfo {
    let run_ms = RUN_MICROS.load(Ordering::Relaxed) / 1000;
    match ensure_env() {
        Ok(info) => {
            let compiled = compiled_providers();
            let p = plan();
            let mut skipped = p.skipped.clone();
            let mut providers = Vec::new();
            for a in &p.order {
                // A dynamic build lists what its library has; a static one has what it was built with.
                if compiled.contains(a) {
                    providers.push(*a);
                } else {
                    skipped.push(Skip::new(*a, "not part of the ONNX Runtime that loaded"));
                }
            }
            NativeInfo {
                available: true,
                threads: threads(),
                info: Some(info.to_string()),
                error: None,
                run_ms,
                providers,
                skipped,
                compiled,
            }
        }
        Err(e) => NativeInfo {
            available: false,
            threads: 0,
            info: None,
            error: Some(e),
            run_ms,
            providers: Vec::new(),
            skipped: Vec::new(),
            compiled: Vec::new(),
        },
    }
}

/// Replace every path in a message with "<path>": load errors name where the
/// library was looked for, which can carry a user name into the status bar and
/// the crash log.
pub fn scrub_paths(message: &str) -> String {
    let delimiter = |c: char| c.is_whitespace() || "`'\"()[]{},;".contains(c);
    let mut out = String::with_capacity(message.len());
    let mut token = String::new();
    let flush = |token: &mut String, out: &mut String| {
        if token.contains('/') || token.contains('\\') {
            out.push_str("<path>");
        } else {
            out.push_str(token);
        }
        token.clear();
    };
    for c in message.chars() {
        if delimiter(c) {
            flush(&mut token, &mut out);
            out.push(c);
        } else {
            token.push(c);
        }
    }
    flush(&mut token, &mut out);
    out
}

pub fn check_model_size(len: usize) -> Result<(), String> {
    if len > MAX_MODEL_BYTES {
        Err(format!("the model is too large for the native runtime ({len} bytes)"))
    } else {
        Ok(())
    }
}

/// Tensor element types the native path carries, with their ONNX TensorProto codes.
const DTYPES: [(u8, TensorElementType); 6] = [
    (1, TensorElementType::Float32),
    (2, TensorElementType::Uint8),
    (3, TensorElementType::Int8),
    (6, TensorElementType::Int32),
    (7, TensorElementType::Int64),
    (9, TensorElementType::Bool),
];

fn dtype_code(t: &TensorElementType) -> Option<u8> {
    DTYPES.iter().find(|(_, d)| d == t).map(|(c, _)| *c)
}

fn element_size(code: u8) -> usize {
    match code {
        1 | 6 => 4,
        7 => 8,
        _ => 1,
    }
}

fn tensor_type(t: &ValueType) -> Option<&TensorElementType> {
    match t {
        ValueType::Tensor { ty, .. } => Some(ty),
        _ => None,
    }
}

fn is_f32_tensor(t: &ValueType) -> bool {
    matches!(tensor_type(t), Some(TensorElementType::Float32))
}

/// Every input and output must be a tensor of a type the wire format carries.
fn check_signature(session: &Session) -> Result<(), String> {
    if session.outputs.is_empty() {
        return Err("the model has no outputs".into());
    }
    for i in &session.inputs {
        if tensor_type(&i.input_type).and_then(dtype_code).is_none() {
            return Err("the native runtime takes float32, int64, int32, int8, uint8 and bool input tensors only".into());
        }
    }
    for o in &session.outputs {
        if tensor_type(&o.output_type).and_then(dtype_code).is_none() {
            return Err("the native runtime returns float32, int64, int32, int8, uint8 and bool output tensors only".into());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn ort_available() -> NativeInfo {
    tauri::async_runtime::spawn_blocking(available)
        .await
        .unwrap_or_else(|e| NativeInfo {
            available: false,
            threads: 0,
            info: None,
            error: Some(e.to_string()),
            run_ms: 0,
            providers: Vec::new(),
            skipped: Vec::new(),
            compiled: Vec::new(),
        })
}

#[derive(Serialize, Debug, Clone)]
pub struct SessionInfo {
    pub id: u32,
    pub inputs: Vec<String>,
    pub outputs: Vec<String>,
    /// ONNX TensorProto element type of each input and output (1 float32, 7 int64, ...).
    pub input_types: Vec<u8>,
    pub output_types: Vec<u8>,
    /// True when the model takes one float32 input and gives a float32 first output
    /// (the tile path, `ort_run`); every model can use `ort_run_named`.
    pub single_f32: bool,
    pub ep: EpReport,
}

fn raw_body(request: &Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        InvokeBody::Raw(b) => Ok(b.clone()),
        _ => Err("expected a raw binary request body".into()),
    }
}

fn header<'a>(request: &'a Request<'_>, name: &str) -> Result<&'a str, String> {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| format!("missing header {name}"))
}

/// CoreML caches compiled models only for models that carry a cache key in their metadata.
/// Append one (ModelProto.metadata_props = 14, StringStringEntryProto key = 1, value = 2): a
/// repeated field may be appended to a protobuf message. The key is the model's SHA-256.
pub fn with_coreml_cache_key(model: &[u8]) -> Vec<u8> {
    let hash = Sha256::digest(model);
    let key = hash.iter().map(|b| format!("{b:02x}")).collect::<String>();
    fn put_len(out: &mut Vec<u8>, field: u8, bytes: &[u8]) {
        out.push((field << 3) | 2);
        let mut n = bytes.len() as u64;
        loop {
            let b = (n & 0x7f) as u8;
            n >>= 7;
            if n == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
        out.extend_from_slice(bytes);
    }
    let mut entry = Vec::new();
    put_len(&mut entry, 1, b"COREML_CACHE_KEY");
    // CoreML takes at most 64 characters of the key.
    put_len(&mut entry, 2, key[..64].as_bytes());
    let mut out = Vec::with_capacity(model.len() + entry.len() + 8);
    out.extend_from_slice(model);
    put_len(&mut out, 14, &entry);
    out
}

fn register(builder: SessionBuilder, a: Accel) -> ort::Result<SessionBuilder> {
    match a {
        Accel::Cpu => Ok(builder),
        Accel::CoreMl => {
            // CPU and GPU, not the Neural Engine: the Neural Engine computes in float16, which
            // moves masks and embeddings away from the CPU's float32 results. ML Program is the
            // format CoreML runs float32 on the GPU with.
            let mut ep = CoreMLExecutionProvider::default()
                .with_model_format(CoreMLModelFormat::MLProgram)
                .with_compute_units(CoreMLComputeUnits::CPUAndGPU)
                .with_low_precision_accumulation_on_gpu(false);
            if let Some(dir) = cache_subdir("coreml") {
                ep = ep.with_model_cache_dir(dir);
            }
            builder.with_execution_providers([ep.build().error_on_failure()])
        }
        Accel::DirectMl => builder
            // DirectML needs both off (ONNX Runtime's DirectML documentation).
            .with_memory_pattern(false)?
            .with_parallel_execution(false)?
            .with_execution_providers([DirectMLExecutionProvider::default().build().error_on_failure()]),
        Accel::WebGpu => {
            builder.with_execution_providers([WebGPUExecutionProvider::default().build().error_on_failure()])
        }
        Accel::Cuda => builder.with_execution_providers([CUDAExecutionProvider::default().build().error_on_failure()]),
        Accel::TensorRt => {
            // float32 engines (no fp16 or int8), cached: building one takes seconds to minutes.
            let mut ep = TensorRTExecutionProvider::default().with_fp16(false).with_int8(false);
            if let Some(dir) = cache_subdir("tensorrt") {
                ep = ep.with_engine_cache(true).with_engine_cache_path(dir);
            }
            builder.with_execution_providers([ep.build().error_on_failure()])
        }
    }
}

/// ONNX Runtime's WebGPU provider keeps a Dawn instance that it frees when the ONNX Runtime
/// environment is destroyed. `ort` never destroys its environment, so ONNX Runtime does it
/// from a C++ static destructor at exit, after Dawn's own statics are gone: the process then
/// crashes on the way out (SIGSEGV in dawn::native::NativeInstanceRelease). Registered after
/// the first WebGPU session, this exit handler runs before those destructors: it closes the
/// sessions and releases the environment while Dawn is still whole.
fn release_runtime_at_exit() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    extern "C" fn on_exit() {
        release_all();
        if let Ok(env) = ort::environment::get_environment() {
            use ort::AsPointer;
            // SAFETY: the process is exiting; nothing uses the environment after this.
            unsafe { (ort::api().ReleaseEnv)(env.ptr().cast_mut()) };
        }
    }
    extern "C" {
        fn atexit(cb: extern "C" fn()) -> std::ffi::c_int;
    }
    // SAFETY: registers a plain function with the C runtime.
    ONCE.call_once(|| unsafe {
        atexit(on_exit);
    });
}

/// One session on one provider, with ONNX Runtime's own account of how it split the graph.
fn build_on(model: &[u8], a: Accel) -> Result<(Session, Option<Placement>), String> {
    let lines: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&lines);
    let coreml_model;
    let bytes: &[u8] = if a == Accel::CoreMl && CACHE_DIR.get().is_some() {
        coreml_model = with_coreml_cache_key(model);
        &coreml_model
    } else {
        model
    };
    let built = Session::builder()
        .and_then(|b| b.with_optimization_level(GraphOptimizationLevel::Level3))
        .and_then(|b| b.with_intra_threads(threads()))
        // The node placements are logged at the verbose level; only those lines are kept.
        .and_then(|b| {
            b.with_logger(Box::new(move |_l: LogLevel, _c: &str, _id: &str, _loc: &str, msg: &str| {
                if accel::is_placement_line(msg) {
                    if let Ok(mut v) = sink.lock() {
                        if v.len() < 64 {
                            v.push(msg.to_string());
                        }
                    }
                }
            }))
        })
        .and_then(|b| b.with_log_level(LogLevel::Verbose))
        .and_then(|b| register(b, a))
        .and_then(|b| b.commit_from_memory(bytes))
        .map_err(|e| scrub_paths(&e.to_string()))?;
    let placement = lines.lock().ok().and_then(|v| accel::parse_placement(v.iter().map(String::as_str)));
    if a == Accel::WebGpu {
        release_runtime_at_exit();
    }
    Ok((built, placement))
}

/// Providers to try for a session: the plan, less what the loaded runtime lacks.
fn session_order() -> (Vec<Accel>, Vec<Skip>) {
    let info = available();
    (info.providers, info.skipped)
}

pub fn create_session(model: &[u8]) -> Result<(u32, SessionInfo), String> {
    create_session_with(model, None)
}

/// As create_session, with the provider order given (tests).
pub fn create_session_with(model: &[u8], order: Option<Vec<Accel>>) -> Result<(u32, SessionInfo), String> {
    check_model_size(model.len())?;
    // Before ONNX Runtime sees the bytes: no external data, no session options in the model.
    onnx_scan::check_model(model)?;
    ensure_env()?;
    let full = || format!("{MAX_SESSIONS} native sessions are already open");
    if sessions().lock().map_err(|e| e.to_string())?.len() >= MAX_SESSIONS {
        return Err(full());
    }
    let (planned, skipped) = session_order();
    let order = order.unwrap_or(planned);
    let mut fallbacks: Vec<Skip> = Vec::new();
    let mut made: Option<(Session, Option<Placement>, Accel)> = None;
    let mut cpu_error = None;
    for a in order.iter().copied().chain(std::iter::once(Accel::Cpu)) {
        if made.is_some() || (a == Accel::Cpu && cpu_error.is_some()) {
            break;
        }
        match build_on(model, a) {
            Ok((s, p)) => {
                // A model the tile path cannot carry is refused on every provider alike.
                check_signature(&s)?;
                made = Some((s, p, a));
            }
            Err(e) if a == Accel::Cpu => cpu_error = Some(e),
            Err(e) => fallbacks.push(Skip::failed(a, &e)),
        }
    }
    let (session, placement, used) = match made {
        Some(m) => m,
        None => {
            return Err(format!(
                "ONNX Runtime could not load the model: {}",
                cpu_error.unwrap_or_else(|| "no provider".into())
            ))
        }
    };
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let ty = |t: &ValueType| tensor_type(t).and_then(dtype_code).unwrap_or(0);
    let single_f32 = session.inputs.len() == 1
        && is_f32_tensor(&session.inputs[0].input_type)
        && is_f32_tensor(&session.outputs[0].output_type);
    let report = EpReport::new(used, placement, fallbacks, skipped);
    let info = SessionInfo {
        id,
        inputs: session.inputs.iter().map(|i| i.name.clone()).collect(),
        outputs: session.outputs.iter().map(|o| o.name.clone()).collect(),
        input_types: session.inputs.iter().map(|i| ty(&i.input_type)).collect(),
        output_types: session.outputs.iter().map(|o| ty(&o.output_type)).collect(),
        single_f32,
        ep: report.clone(),
    };
    let mut open = sessions().lock().map_err(|e| e.to_string())?;
    if open.len() >= MAX_SESSIONS {
        return Err(full());
    }
    let keep = if used.is_gpu() { Some(model.to_vec()) } else { None };
    open.insert(id, Arc::new(Mutex::new(Entry { session, report, model: keep })));
    Ok((id, info))
}

#[tauri::command]
pub async fn ort_create(request: Request<'_>) -> Result<SessionInfo, String> {
    let model = raw_body(&request)?;
    // Settings › Compute › Graphics card set to Off: the CPU provider only.
    let cpu_only = request.headers().get("x-ort-provider").and_then(|v| v.to_str().ok()) == Some("cpu");
    tauri::async_runtime::spawn_blocking(move || {
        if cpu_only {
            create_session_cpu_only(&model).map(|(_, i)| i)
        } else {
            create_session(&model).map(|(_, i)| i)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The graphics card turned off in Settings: the CPU provider only, and the report says why.
pub fn create_session_cpu_only(model: &[u8]) -> Result<(u32, SessionInfo), String> {
    let (id, mut info) = create_session_with(model, Some(vec![Accel::Cpu]))?;
    let mut skipped: Vec<Skip> = available()
        .providers
        .into_iter()
        .filter(|a| a.is_gpu())
        .map(|a| Skip::new(a, "the graphics card is turned off in Settings"))
        .collect();
    skipped.extend(info.ep.skipped.drain(..));
    info.ep.skipped = skipped;
    if let Ok(shared) = entry(id) {
        if let Ok(mut e) = shared.lock() {
            e.report = info.ep.clone();
        }
    }
    Ok((id, info))
}

pub fn parse_dims(s: &str) -> Result<Vec<i64>, String> {
    s.split(',')
        .map(|d| match d.trim().parse::<i64>() {
            Ok(n) if n > 0 => Ok(n),
            _ => Err(format!("bad dims header: {s}")),
        })
        .collect()
}

fn checked_bytes(dims: &[i64], elem: usize) -> Result<usize, String> {
    dims.iter()
        .try_fold(elem, |acc, &d| acc.checked_mul(usize::try_from(d).ok()?))
        .ok_or_else(|| format!("tile dims {dims:?} are too large"))
}

fn entry(id: u32) -> Result<Shared, String> {
    sessions()
        .lock()
        .map_err(|e| e.to_string())?
        .get(&id)
        .cloned()
        .ok_or_else(|| format!("unknown native session {id}"))
}

/// Run `f` on the session; if the first run on a GPU provider fails, rebuild the session on
/// the CPU, say so in its report, and run again. After a first good run the model bytes go.
fn with_fallback<T>(e: &mut Entry, f: impl Fn(&mut Session) -> Result<T, String>) -> Result<T, String> {
    let t0 = std::time::Instant::now();
    let first = f(&mut e.session);
    RUN_MICROS.fetch_add(t0.elapsed().as_micros() as u64, Ordering::Relaxed);
    match first {
        Ok(v) => {
            e.model = None;
            Ok(v)
        }
        Err(err) => {
            let Some(model) = e.model.take() else { return Err(err) };
            let (session, placement) = build_on(&model, Accel::Cpu).map_err(|_| err.clone())?;
            let mut why = Skip::failed(e.report.provider, &scrub_paths(&err));
            why.reason = format!("its first run failed: {}", why.reason);
            e.report.fallbacks.push(why);
            e.report = EpReport::new(Accel::Cpu, placement, e.report.fallbacks.clone(), e.report.skipped.clone());
            e.session = session;
            let t0 = std::time::Instant::now();
            let r = f(&mut e.session);
            RUN_MICROS.fetch_add(t0.elapsed().as_micros() as u64, Ordering::Relaxed);
            r
        }
    }
}

/// Run one tile. Returns the first output as [u32 ndim][u32 dims…][f32 LE data].
pub fn run_session(id: u32, input: &str, dims: Vec<i64>, body: &[u8]) -> Result<Vec<u8>, String> {
    if dims.is_empty() || dims.iter().any(|&d| d <= 0) {
        return Err(format!("bad dims {dims:?}"));
    }
    let need = checked_bytes(&dims, 4)?;
    if body.len() != need {
        return Err(format!("tile has {} bytes, dims {:?} need {need}", body.len(), dims));
    }
    let data: Vec<f32> = body
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    let shared = entry(id)?;
    let mut e = shared.lock().map_err(|e| e.to_string())?;
    let out_name = e
        .session
        .outputs
        .first()
        .map(|o| o.name.clone())
        .ok_or("model has no outputs")?;
    with_fallback(&mut e, |session| {
        let tensor = Tensor::from_array((dims.clone(), data.clone())).map_err(|e| e.to_string())?;
        let outputs = session
            .run(ort::inputs![input => tensor])
            .map_err(|e| format!("ONNX Runtime inference failed: {e}"))?;
        let value = outputs
            .get(out_name.as_str())
            .ok_or_else(|| format!("output {out_name} missing"))?;
        let (shape, values) = value
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("output is not a float32 tensor: {e}"))?;
        let mut buf = Vec::with_capacity(4 + shape.len() * 4 + values.len() * 4);
        buf.extend_from_slice(&(shape.len() as u32).to_le_bytes());
        for d in shape.iter() {
            buf.extend_from_slice(&(*d as u32).to_le_bytes());
        }
        for v in values {
            buf.extend_from_slice(&v.to_le_bytes());
        }
        Ok(buf)
    })
}

#[tauri::command]
pub async fn ort_run(request: Request<'_>) -> Result<Response, String> {
    let id: u32 = header(&request, "x-ort-session")?
        .parse()
        .map_err(|_| "bad x-ort-session header".to_string())?;
    let input = header(&request, "x-ort-input")?.to_string();
    let dims = parse_dims(header(&request, "x-ort-dims")?)?;
    let body = raw_body(&request)?;
    let out = tauri::async_runtime::spawn_blocking(move || run_session(id, &input, dims, &body))
        .await
        .map_err(|e| e.to_string())??;
    Ok(Response::new(out))
}

/// One tensor of the named wire format.
#[derive(Debug, Clone, PartialEq)]
pub struct NamedTensor {
    pub name: String,
    /// ONNX TensorProto element type (see DTYPES).
    pub dtype: u8,
    pub dims: Vec<i64>,
    /// Little-endian element bytes (bool and int8 and uint8: one byte each).
    pub data: Vec<u8>,
}

/// Named tensors: [u32 count] then per tensor
/// [u32 name length][name, UTF-8][u8 dtype][u32 ndim][u32 dims…][u64 byte length][data].
/// Dimensions may be 0 (an empty tensor) or 1; all are counted in u32.
pub fn encode_named(tensors: &[NamedTensor]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&(tensors.len() as u32).to_le_bytes());
    for t in tensors {
        out.extend_from_slice(&(t.name.len() as u32).to_le_bytes());
        out.extend_from_slice(t.name.as_bytes());
        out.push(t.dtype);
        out.extend_from_slice(&(t.dims.len() as u32).to_le_bytes());
        for d in &t.dims {
            out.extend_from_slice(&(*d as u32).to_le_bytes());
        }
        out.extend_from_slice(&(t.data.len() as u64).to_le_bytes());
        out.extend_from_slice(&t.data);
    }
    out
}

pub fn decode_named(buf: &[u8]) -> Result<Vec<NamedTensor>, String> {
    let bad = || "malformed named-tensor body".to_string();
    let mut pos = 0usize;
    let mut take = |n: usize| -> Result<&[u8], String> {
        let end = pos.checked_add(n).ok_or_else(bad)?;
        let s = buf.get(pos..end).ok_or_else(bad)?;
        pos = end;
        Ok(s)
    };
    let u32_at = |s: &[u8]| u32::from_le_bytes([s[0], s[1], s[2], s[3]]);
    let count = u32_at(take(4)?) as usize;
    if count > 64 {
        return Err("too many tensors".into());
    }
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        let nlen = u32_at(take(4)?) as usize;
        if nlen > 4096 {
            return Err(bad());
        }
        let name = std::str::from_utf8(take(nlen)?).map_err(|_| bad())?.to_string();
        let dtype = take(1)?[0];
        if !DTYPES.iter().any(|(c, _)| *c == dtype) {
            return Err(format!("unsupported tensor type {dtype}"));
        }
        let nd = u32_at(take(4)?) as usize;
        if nd > 16 {
            return Err(bad());
        }
        let mut dims = Vec::with_capacity(nd);
        for _ in 0..nd {
            dims.push(i64::from(u32_at(take(4)?)));
        }
        let l = take(8)?;
        let len = u64::from_le_bytes([l[0], l[1], l[2], l[3], l[4], l[5], l[6], l[7]]);
        let need = checked_bytes(&dims, element_size(dtype))?;
        if len != need as u64 {
            return Err(format!("tensor {name:?} has {len} bytes, its dims need {need}"));
        }
        let data = take(need)?.to_vec();
        out.push(NamedTensor { name, dtype, dims, data });
    }
    if pos != buf.len() {
        return Err(bad());
    }
    Ok(out)
}

fn to_value(t: &NamedTensor) -> Result<DynValue, String> {
    let dims = t.dims.clone();
    let d = &t.data;
    let v = match t.dtype {
        1 => Tensor::from_array((dims, d.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect::<Vec<_>>()))
            .map(|t| t.into_dyn()),
        2 => Tensor::from_array((dims, d.clone())).map(|t| t.into_dyn()),
        3 => Tensor::from_array((dims, d.iter().map(|b| *b as i8).collect::<Vec<_>>())).map(|t| t.into_dyn()),
        6 => Tensor::from_array((dims, d.chunks_exact(4).map(|c| i32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect::<Vec<_>>()))
            .map(|t| t.into_dyn()),
        7 => Tensor::from_array((
            dims,
            d.chunks_exact(8).map(|c| i64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]])).collect::<Vec<_>>(),
        ))
        .map(|t| t.into_dyn()),
        9 => Tensor::from_array((dims, d.iter().map(|b| *b != 0).collect::<Vec<_>>())).map(|t| t.into_dyn()),
        other => return Err(format!("unsupported tensor type {other}")),
    };
    v.map_err(|e| e.to_string())
}

fn from_value(name: &str, v: &DynValue) -> Result<NamedTensor, String> {
    fn pack<T: ort::tensor::PrimitiveTensorElementType + Copy>(
        v: &DynValue,
        f: impl Fn(T, &mut Vec<u8>),
    ) -> Result<(Vec<i64>, Vec<u8>), String> {
        let (shape, values) = v.try_extract_tensor::<T>().map_err(|e| e.to_string())?;
        let mut data = Vec::with_capacity(values.len() * std::mem::size_of::<T>());
        for x in values {
            f(*x, &mut data);
        }
        Ok((shape.iter().copied().collect(), data))
    }
    let ty = match v.dtype() {
        ValueType::Tensor { ty, .. } => *ty,
        _ => return Err(format!("output {name:?} is not a tensor")),
    };
    let code = dtype_code(&ty).ok_or_else(|| format!("output {name:?} has a tensor type the native path does not carry"))?;
    let (dims, data) = match code {
        1 => pack::<f32>(v, |x, o| o.extend_from_slice(&x.to_le_bytes()))?,
        2 => pack::<u8>(v, |x, o| o.push(x))?,
        3 => pack::<i8>(v, |x, o| o.push(x as u8))?,
        6 => pack::<i32>(v, |x, o| o.extend_from_slice(&x.to_le_bytes()))?,
        7 => pack::<i64>(v, |x, o| o.extend_from_slice(&x.to_le_bytes()))?,
        _ => pack::<bool>(v, |x, o| o.push(u8::from(x)))?,
    };
    Ok(NamedTensor { name: name.to_string(), dtype: code, dims, data })
}

/// Run a model on named tensors of any supported type. Returns every output.
pub fn run_named(id: u32, feeds: &[NamedTensor]) -> Result<Vec<NamedTensor>, String> {
    let shared = entry(id)?;
    let mut e = shared.lock().map_err(|e| e.to_string())?;
    with_fallback(&mut e, |session| {
        let mut inputs: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = Vec::with_capacity(feeds.len());
        for t in feeds {
            inputs.push((Cow::Owned(t.name.clone()), SessionInputValue::from(to_value(t)?)));
        }
        let names: Vec<String> = session.outputs.iter().map(|o| o.name.clone()).collect();
        let outputs = session.run(inputs).map_err(|e| format!("ONNX Runtime inference failed: {e}"))?;
        names
            .iter()
            .map(|n| {
                let v = outputs.get(n.as_str()).ok_or_else(|| format!("output {n} missing"))?;
                from_value(n, v)
            })
            .collect()
    })
}

#[tauri::command]
pub async fn ort_run_named(request: Request<'_>) -> Result<Response, String> {
    let id: u32 = header(&request, "x-ort-session")?
        .parse()
        .map_err(|_| "bad x-ort-session header".to_string())?;
    let body = raw_body(&request)?;
    let out = tauri::async_runtime::spawn_blocking(move || {
        let feeds = decode_named(&body)?;
        run_named(id, &feeds).map(|t| encode_named(&t))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Response::new(out))
}

/// The provider report of an open session (it changes if a GPU run fell back to the CPU).
pub fn session_report(id: u32) -> Result<EpReport, String> {
    let shared = entry(id)?;
    let e = shared.lock().map_err(|e| e.to_string())?;
    Ok(e.report.clone())
}

#[tauri::command]
pub async fn ort_report(id: u32) -> Result<EpReport, String> {
    tauri::async_runtime::spawn_blocking(move || session_report(id))
        .await
        .map_err(|e| e.to_string())?
}

/// Drop a session: its model, weights and memory arena are freed once no tile
/// of it is still running. Releasing an unknown id does nothing.
pub fn release_session(id: u32) {
    let removed = sessions().lock().ok().and_then(|mut s| s.remove(&id));
    drop(removed);
}

/// Drop every session: called when the app page starts, so sessions a reloaded
/// or crashed page left behind do not stay in memory.
pub fn release_all() {
    let removed: Vec<Shared> = sessions()
        .lock()
        .map(|mut s| s.drain().map(|(_, v)| v).collect())
        .unwrap_or_default();
    drop(removed);
}

/// Ids of the sessions still open.
pub fn open_sessions() -> Vec<u32> {
    sessions()
        .lock()
        .map(|s| s.keys().copied().collect())
        .unwrap_or_default()
}

#[tauri::command]
pub async fn ort_release_all() {
    let _ = tauri::async_runtime::spawn_blocking(release_all).await;
}

#[tauri::command]
pub async fn ort_release(id: u32) {
    // Off the IPC thread: dropping a large session takes a moment.
    let _ = tauri::async_runtime::spawn_blocking(move || release_session(id)).await;
}
