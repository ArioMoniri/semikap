// Desktop wrapper entry point.
//
// The Tauri shell embeds the same Vite-built TAMIAS frontend as the PWA. The
// only difference is that the user gets a real OS application window with no
// browser chrome and no need to install/start a server. Inference still runs
// 100% locally: in the embedded WebView, or for segmentation models in this
// process with native ONNX Runtime (native_ort.rs), falling back to the WebView.
//
// The auto-updater is wired in via the official Tauri updater plugin. It
// polls a manifest URL (configured in tauri.conf.json's `plugins.updater`),
// verifies any new bundle against the public key embedded at compile time,
// downloads it, and offers the user a one-click install. See README → Auto
// updates.
//
// Origin: release builds serve the frontend from http://127.0.0.1:26427
// (src/localhost.rs) instead of tauri://localhost, so WKWebView gives the
// page cross-origin isolation, WebGPU and http(s) URLs like the browser
// build. `tauri dev` keeps the Vite dev server (devUrl). See docs/DEPLOY.md,
// "Desktop app origin".

mod dicomweb;
pub mod accel;
mod localhost;
mod move_to_applications;
pub mod native_ort;
mod onnx_scan;
mod secrets;

use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{App, Manager, WebviewUrl, WebviewWindowBuilder};

/// Where Rust panics are written: <app log dir>/crashes. The frontend reads
/// and deletes them on the next start (`take_native_crashes`) and adds them,
/// scrubbed, to the crash log in Settings. Nothing is sent anywhere.
static CRASH_DIR: OnceLock<PathBuf> = OnceLock::new();
const MAX_REPORTS: usize = 20;
const MAX_REPORT_CHARS: usize = 16_000;

fn install_panic_hook() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(dir) = CRASH_DIR.get() {
            let payload = info.payload();
            let message = payload
                .downcast_ref::<&str>()
                .map(|s| (*s).to_string())
                .or_else(|| payload.downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "panic".to_string());
            let location = info
                .location()
                .map(|l| format!(" at {}:{}:{}", l.file(), l.line(), l.column()))
                .unwrap_or_default();
            let thread = std::thread::current().name().unwrap_or("unnamed").to_string();
            let backtrace = std::backtrace::Backtrace::force_capture();
            let millis = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let text = format!("{message}{location}\nthread '{thread}'\n{backtrace}");
            let _ = fs::create_dir_all(dir);
            let _ = fs::write(dir.join(format!("panic-{millis}.txt")), text);
        }
        default_hook(info);
    }));
}

/// Panic reports from earlier runs, oldest first; each is deleted once read.
#[tauri::command]
fn take_native_crashes() -> Vec<String> {
    let Some(dir) = CRASH_DIR.get() else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "txt"))
        .collect();
    files.sort();
    let mut reports = Vec::new();
    for (i, path) in files.iter().enumerate() {
        // Keep the newest few; older ones are dropped unread.
        if files.len() - i <= MAX_REPORTS {
            if let Ok(text) = fs::read_to_string(path) {
                reports.push(text.chars().take(MAX_REPORT_CHARS).collect());
            }
        }
        let _ = fs::remove_file(path);
    }
    reports
}

/// What the frontend needs to know about the shell, as
/// `window.__TAMIAS_DESKTOP__` (set before any page script runs).
fn desktop_info_script(origin: Option<&str>, port_busy: bool) -> String {
    let info = serde_json::json!({
        // Debug builds skip the update check: they are never the version
        // that is published, so every check would offer an "update".
        "debugBuild": cfg!(debug_assertions),
        "origin": origin,
        // The fixed port was taken: the page runs from tauri://localhost
        // with a different origin (and storage) and no isolation.
        "portBusy": port_busy,
        "port": localhost::PORT,
    });
    format!(
        "Object.defineProperty(window, '__TAMIAS_DESKTOP__', {{ value: Object.freeze({info}), configurable: false }});"
    )
}

/// Create the main window (tauri.conf.json has it with `create: false`),
/// pointed at the localhost origin when this process could bind it.
fn create_main_window(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
        .ok_or("tauri.conf.json has no window labelled \"main\"")?;
    // `tauri dev` loads the Vite dev server, which already sends the
    // cross-origin isolation headers.
    let served = if tauri::is_dev() {
        None
    } else {
        localhost::start(app.handle())
    };
    if let Some(origin) = &served {
        app.add_capability(localhost::remote_capability(origin)?)?;
        config.url = WebviewUrl::External(format!("{origin}/").parse()?);
    }
    let port_busy = !tauri::is_dev() && served.is_none();
    WebviewWindowBuilder::from_config(app.handle(), &config)?
        .initialization_script(desktop_info_script(served.as_deref(), port_busy))
        .build()?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    install_panic_hook();
    tauri::Builder::default()
        .setup(|app| {
            if let Ok(dir) = app.path().app_log_dir() {
                let _ = CRASH_DIR.set(dir.join("crashes"));
            }
            // DICOMweb servers the user allowed, before the first page is served (A3).
            dicomweb::init(app.handle());
            // Compiled models of the GPU providers (CoreML, TensorRT) are kept here.
            if let Ok(dir) = app.path().app_cache_dir() {
                native_ort::set_cache_dir(dir.join("compiled-models"));
            }
            create_main_window(app)?;
            // Run from outside Applications (the disk image, Downloads): offer once to move there (#312).
            #[cfg(target_os = "macos")]
            move_to_applications::offer(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            take_native_crashes,
            native_ort::ort_available,
            native_ort::ort_create,
            native_ort::ort_run,
            native_ort::ort_run_named,
            native_ort::ort_report,
            native_ort::ort_release,
            native_ort::ort_release_all,
            dicomweb::dicomweb_servers,
            dicomweb::dicomweb_add_server,
            dicomweb::dicomweb_remove_server,
            secrets::hf_token_get,
            secrets::hf_token_set,
            secrets::hf_token_delete,
        ])
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_shell::init())
        // v0.8.5 — `revealItemInDir` for the Settings → Files browser
        // (so clicking a cached-model row opens its parent folder in
        // Finder/Explorer/the default Linux file manager).
        .plugin(tauri_plugin_opener::init())
        .run(tauri::generate_context!())
        .expect("error while running TAMIAS desktop app");
}
