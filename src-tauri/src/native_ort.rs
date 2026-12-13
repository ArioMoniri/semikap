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
//   ort_release id                          → ()
//
// Nothing here opens a file or a connection: the commands take model bytes and
// tiles from the page and give tiles back.
//
// Linking: release builds link ONNX Runtime 1.22 statically (`ort-static`,
// pyke's prebuilt library, fetched by ort-sys when the app is BUILT; see
// .github/workflows/tauri-release.yml). The installed app downloads nothing.
// Default (dev) builds use `ort-dynamic`: the library is loaded at run time
// from $ORT_DYLIB_PATH, next to the executable, or the system search path. If
// it cannot be loaded, `ort_available` says so and the page runs models with
// onnxruntime-web, as the browser does.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;
use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};

type Shared = Arc<Mutex<Session>>;

fn sessions() -> &'static Mutex<HashMap<u32, Shared>> {
    static S: OnceLock<Mutex<HashMap<u32, Shared>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashMap::new()))
}
static NEXT_ID: AtomicU32 = AtomicU32::new(1);
/// Time spent inside `Session::run` (all sessions), for benchmarking.
static RUN_MICROS: AtomicU64 = AtomicU64::new(0);

/// Intra-op threads: all logical cores (ORT's own default is physical cores).
fn threads() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
}

/// Initialise the ORT environment once. Loading a missing or incompatible
/// library panics inside `ort`, so it is contained here and turned into an error.
fn ensure_env() -> Result<&'static str, String> {
    static ENV: OnceLock<Result<String, String>> = OnceLock::new();
    ENV.get_or_init(|| {
        let r = std::panic::catch_unwind(|| {
            ort::init()
                .with_name("tamias")
                .commit()
                .map_err(|e| e.to_string())?;
            Ok::<String, String>(ort::info().to_string())
        });
        match r {
            Ok(v) => v,
            Err(p) => Err(p
                .downcast_ref::<String>()
                .cloned()
                .or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string()))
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
}

/// Whether ONNX Runtime loads here, and how many threads it gets.
pub fn available() -> NativeInfo {
    let run_ms = RUN_MICROS.load(Ordering::Relaxed) / 1000;
    match ensure_env() {
        Ok(info) => NativeInfo {
            available: true,
            threads: threads(),
            info: Some(info.to_string()),
            error: None,
            run_ms,
        },
        Err(e) => NativeInfo {
            available: false,
            threads: 0,
            info: None,
            error: Some(e),
            run_ms,
        },
    }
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
        })
}

#[derive(Serialize, Debug, Clone)]
pub struct SessionInfo {
    pub id: u32,
    pub inputs: Vec<String>,
    pub outputs: Vec<String>,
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

pub fn create_session(model: &[u8]) -> Result<(u32, SessionInfo), String> {
    ensure_env()?;
    let session = Session::builder()
        .and_then(|b| b.with_optimization_level(GraphOptimizationLevel::Level3))
        .and_then(|b| b.with_intra_threads(threads()))
        .and_then(|b| b.commit_from_memory(model))
        .map_err(|e| format!("ONNX Runtime could not load the model: {e}"))?;
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let info = SessionInfo {
        id,
        inputs: session.inputs.iter().map(|i| i.name.clone()).collect(),
        outputs: session.outputs.iter().map(|o| o.name.clone()).collect(),
    };
    sessions()
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id, Arc::new(Mutex::new(session)));
    Ok((id, info))
}

#[tauri::command]
pub async fn ort_create(request: Request<'_>) -> Result<SessionInfo, String> {
    let model = raw_body(&request)?;
    tauri::async_runtime::spawn_blocking(move || create_session(&model).map(|(_, i)| i))
        .await
        .map_err(|e| e.to_string())?
}

pub fn parse_dims(s: &str) -> Result<Vec<i64>, String> {
    s.split(',')
        .map(|d| match d.trim().parse::<i64>() {
            Ok(n) if n >= 0 => Ok(n),
            _ => Err(format!("bad dims header: {s}")),
        })
        .collect()
}

/// Run one tile. Returns the first output as [u32 ndim][u32 dims…][f32 LE data].
pub fn run_session(id: u32, input: &str, dims: Vec<i64>, body: &[u8]) -> Result<Vec<u8>, String> {
    let n: i64 = dims.iter().product();
    if body.len() % 4 != 0 || n < 0 || body.len() / 4 != n as usize {
        return Err(format!(
            "tile has {} bytes, dims {:?} need {}",
            body.len(),
            dims,
            n * 4
        ));
    }
    let data: Vec<f32> = body
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    let shared = sessions()
        .lock()
        .map_err(|e| e.to_string())?
        .get(&id)
        .cloned()
        .ok_or_else(|| format!("unknown native session {id}"))?;
    let mut session = shared.lock().map_err(|e| e.to_string())?;
    let tensor = Tensor::from_array((dims, data)).map_err(|e| e.to_string())?;
    let out_name = session
        .outputs
        .first()
        .map(|o| o.name.clone())
        .ok_or("model has no outputs")?;
    let t0 = std::time::Instant::now();
    let outputs = session
        .run(ort::inputs![input => tensor])
        .map_err(|e| format!("ONNX Runtime inference failed: {e}"))?;
    RUN_MICROS.fetch_add(t0.elapsed().as_micros() as u64, Ordering::Relaxed);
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

/// Drop a session: its model, weights and memory arena are freed once no tile
/// of it is still running. Releasing an unknown id does nothing.
pub fn release_session(id: u32) {
    let removed = sessions().lock().ok().and_then(|mut s| s.remove(&id));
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
pub async fn ort_release(id: u32) {
    // Off the IPC thread: dropping a large session takes a moment.
    let _ = tauri::async_runtime::spawn_blocking(move || release_session(id)).await;
}
