//! Serves the embedded frontend on `http://127.0.0.1:26427`.
//!
//! Why: on macOS, WKWebView does not treat Tauri's `tauri://localhost`
//! custom scheme like an http(s) origin. Pages loaded from it are not
//! cross-origin isolated (no SharedArrayBuffer, so ONNX Runtime falls back to
//! one WASM thread), get no `navigator.gpu`, and OHIF refuses the local-study
//! manifest URL ("Only HTTP(S) URLs are allowed"). `http://127.0.0.1` is a
//! potentially trustworthy origin in every engine, so the same files served
//! from it behave like the browser build.
//!
//! The design follows the official `tauri-plugin-localhost` (v2.4): a
//! `tiny_http` server that answers from the app's embedded assets. TAMIAS
//! serves them itself because the plugin, as of 2.4:
//!   - binds on a background thread and panics there when the port is taken,
//!     so the app cannot notice and fall back;
//!   - panics when a response cannot be written (the WebView cancelled the
//!     request, e.g. when the OHIF iframe restarts), which stops the server
//!     for the rest of the session;
//!   - resolves unknown paths to the root `index.html`, so an OHIF route
//!     (`/ohif/viewer/...`) reloaded in the iframe gets the TAMIAS page;
//!   - sends nothing at all (a dropped request) for a missing file.
//!
//! The server:
//!   - binds 127.0.0.1 only (never the network). Any local process can still
//!     read what it serves; that is the app's own static, public files (the
//!     same ones in the release download). No study, model or profile data
//!     goes through it: those stay in the WebView (memory, IndexedDB, OPFS).
//!   - answers GET/HEAD only, and only for `Host: 127.0.0.1:26427` /
//!     `localhost:26427` (a web page in a browser cannot read it through DNS
//!     rebinding).
//!   - adds the configured `app.security.headers` (COOP/COEP/CORP) to every
//!     response and the configured CSP to HTML documents, like the web build.
//!
//! The port is fixed: the origin keys localStorage, IndexedDB and OPFS, so a
//! different port each launch would lose profiles and the crash log. When it
//! is taken (after a short retry for the previous instance to exit, e.g. on
//! an update restart) the app falls back to `tauri://localhost` and the
//! frontend tells the user what is limited.

use std::collections::HashSet;
use std::io::Cursor;
use std::panic::AssertUnwindSafe;
use std::sync::{Arc, OnceLock};
use std::thread;
use std::time::Duration;

use tauri::http::response::Builder as HttpResponseBuilder;
use tauri::utils::config::{Config, HeaderAddition};
use tauri::{AppHandle, Runtime};
use tiny_http::{Header, Method, Request, Response, Server};

pub const HOST: &str = "127.0.0.1";
/// Fixed: see the module docs. Below the Linux (32768+) and macOS/Windows
/// (49152+) ephemeral ranges, so the OS never hands it to an outgoing socket.
pub const PORT: u16 = 26427;
const WORKERS: usize = 4;
const BIND_ATTEMPTS: u32 = 15;
const BIND_RETRY: Duration = Duration::from_millis(200);

/// Keeps the listener open for the life of the process, so the port is
/// never released to another program while the window still points at it.
static SERVER: OnceLock<Arc<Server>> = OnceLock::new();

/// `http://127.0.0.1:26427`
pub fn origin() -> String {
    format!("http://{HOST}:{PORT}")
}

/// Bind the port and start serving the embedded assets. Returns the origin,
/// or `None` when the port stays taken.
pub fn start<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let server = bind()?;
    let resolver = app.asset_resolver();
    let keys: HashSet<String> = resolver
        .iter()
        .map(|(key, _)| normalize_key(&key))
        .collect();
    let ctx = Arc::new(Context {
        resolver,
        keys,
        headers: configured_headers(app.config()),
        csp: app
            .config()
            .app
            .security
            .csp
            .as_ref()
            .map(|c| c.to_string()),
    });
    let server = SERVER.get_or_init(|| Arc::new(server)).clone();
    for i in 0..WORKERS {
        let server = server.clone();
        let ctx = ctx.clone();
        let spawned = thread::Builder::new()
            .name(format!("tamias-localhost-{i}"))
            .spawn(move || {
                while let Ok(request) = server.recv() {
                    // A bug in one request must not stop the server.
                    let _ = std::panic::catch_unwind(AssertUnwindSafe(|| ctx.handle(request)));
                }
            });
        if spawned.is_err() && i == 0 {
            return None;
        }
    }
    Some(origin())
}

fn bind() -> Option<Server> {
    let addr = format!("{HOST}:{PORT}");
    for attempt in 1..=BIND_ATTEMPTS {
        match Server::http(&addr) {
            Ok(server) => return Some(server),
            Err(e) => {
                if attempt == BIND_ATTEMPTS {
                    eprintln!(
                        "TAMIAS: cannot serve the app on {addr} ({e}); using tauri://localhost"
                    );
                    return None;
                }
                thread::sleep(BIND_RETRY);
            }
        }
    }
    None
}

/// `app.security.headers` from tauri.conf.json, as name/value pairs.
fn configured_headers(config: &Config) -> Vec<(String, String)> {
    let builder =
        HttpResponseBuilder::new().add_configured_headers(config.app.security.headers.as_ref());
    builder
        .headers_ref()
        .map(|headers| {
            headers
                .iter()
                .filter_map(|(name, value)| {
                    Some((name.to_string(), value.to_str().ok()?.to_string()))
                })
                .collect()
        })
        .unwrap_or_default()
}

struct Context<R: Runtime> {
    resolver: tauri::AssetResolver<R>,
    keys: HashSet<String>,
    headers: Vec<(String, String)>,
    csp: Option<String>,
}

impl<R: Runtime> Context<R> {
    fn handle(&self, request: Request) {
        let response = self.respond(&request);
        // The WebView may have cancelled the request; nothing to do then.
        let _ = request.respond(response);
    }

    fn respond(&self, request: &Request) -> Response<Cursor<Vec<u8>>> {
        if !matches!(request.method(), Method::Get | Method::Head) {
            return self.status(405, "Method not allowed");
        }
        let host = request
            .headers()
            .iter()
            .find(|h| h.field.equiv("Host"))
            .map(|h| h.value.as_str());
        if !host.is_some_and(host_allowed) {
            return self.status(403, "Forbidden");
        }
        let Some(key) = resolve(request.url(), |k| self.keys.contains(k)) else {
            return self.status(404, "Not found");
        };
        let Some(asset) = self.resolver.get(key.clone()) else {
            return self.status(404, "Not found");
        };
        let is_html = key.ends_with(".html");
        // DICOMweb servers the user allowed join connect-src (dicomweb.rs, A3).
        let origins = if is_html { crate::dicomweb::allowed_origins() } else { Vec::new() };
        let body = if is_html { crate::dicomweb::html_with_connect_sources(&asset.bytes, &origins) } else { asset.bytes };
        let mut response = Response::from_data(body);
        response.add_header(header(
            "Content-Type",
            &content_type(&key, &asset.mime_type),
        ));
        response.add_header(header("Cache-Control", "no-cache"));
        if is_html {
            // Tauri's per-document CSP (configured policy plus hashes of the
            // document's inline scripts), else the configured one.
            if let Some(csp) = asset.csp_header.as_ref().or(self.csp.as_ref()) {
                let csp = crate::dicomweb::with_connect_sources(csp, &origins);
                response.add_header(header("Content-Security-Policy", &csp));
            }
        }
        self.with_security_headers(response)
    }

    fn status(&self, code: u16, text: &str) -> Response<Cursor<Vec<u8>>> {
        let response = Response::from_string(text)
            .with_status_code(code)
            .with_header(header("Content-Type", "text/plain; charset=utf-8"));
        self.with_security_headers(response)
    }

    fn with_security_headers(
        &self,
        mut response: Response<Cursor<Vec<u8>>>,
    ) -> Response<Cursor<Vec<u8>>> {
        for (name, value) in &self.headers {
            response.add_header(header(name, value));
        }
        response.add_header(header("X-Content-Type-Options", "nosniff"));
        response
    }
}

fn header(name: &str, value: &str) -> Header {
    // Names and values here are ASCII constants or come from tauri.conf.json.
    Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("valid HTTP header")
}

fn host_allowed(host: &str) -> bool {
    let host = host.trim().to_ascii_lowercase();
    host == format!("{HOST}:{PORT}") || host == format!("localhost:{PORT}")
}

/// Asset keys as `/path/to/file` (Tauri stores them with a leading slash).
fn normalize_key(key: &str) -> String {
    let key = key.replace('\\', "/");
    if key.starts_with('/') {
        key
    } else {
        format!("/{key}")
    }
}

/// MIME types Tauri's guesser leaves generic.
fn content_type(key: &str, guessed: &str) -> String {
    let ext = key.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "wasm" => "application/wasm".into(),
        "webmanifest" => "application/manifest+json".into(),
        "html" => "text/html; charset=utf-8".into(),
        _ => guessed.to_string(),
    }
}

/// Map a request target (path and query) to an embedded asset key, or
/// `None` for a 404.
///
/// - an existing file is served as is; `/dir/` and `/dir` serve
///   `/dir/index.html` when it exists;
/// - `/ohif/__tamias__/…` is the shell's in-memory namespace (local-study
///   manifests, OHIF AI models): never a file, always 404 on the wire;
/// - any other extension-less path is an SPA route: `/ohif/<route>` gets the
///   OHIF page, everything else the TAMIAS page;
/// - a missing file with an extension is a 404, not an HTML page.
pub(crate) fn resolve(target: &str, exists: impl Fn(&str) -> bool) -> Option<String> {
    let raw = target.split(['?', '#']).next().unwrap_or("");
    let path = percent_decode(raw)?;
    if !path.starts_with('/') || path.contains('\0') || path.contains('\\') {
        return None;
    }
    if path.split('/').any(|seg| seg == ".." || seg == ".") {
        return None;
    }
    if path == "/ohif/__tamias__" || path.starts_with("/ohif/__tamias__/") {
        return None;
    }
    if !path.ends_with('/') && exists(&path) {
        return Some(path);
    }
    let index = format!("{}/index.html", path.trim_end_matches('/'));
    if exists(&index) {
        return Some(index);
    }
    let last = path.rsplit('/').next().unwrap_or("");
    if last.contains('.') {
        return None;
    }
    let page = if path == "/ohif" || path.starts_with("/ohif/") {
        "/ohif/index.html"
    } else {
        "/index.html"
    };
    exists(page).then(|| page.to_string())
}

fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The capability that lets the page served from `origin` use the same
/// commands as the local app page: `capabilities/default.json`, made remote
/// for exactly that origin. Tauri treats any http(s) page other than its own
/// `tauri://` / dev URL as remote and refuses its IPC calls without one.
/// It is added at runtime, and only once this process owns the port.
pub fn remote_capability(origin: &str) -> Result<String, serde_json::Error> {
    let mut capability: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/default.json"))?;
    if let Some(obj) = capability.as_object_mut() {
        obj.remove("$schema");
        obj.insert("identifier".into(), "localhost-origin".into());
        obj.insert(
            "description".into(),
            "The default capability for the app page served from its own 127.0.0.1 origin (src/localhost.rs).".into(),
        );
        obj.insert("local".into(), false.into());
        obj.insert("remote".into(), serde_json::json!({ "urls": [origin] }));
    }
    serde_json::to_string(&capability)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILES: &[&str] = &[
        "/index.html",
        "/assets/index-abc.js",
        "/ort/ort-wasm-simd-threaded.jsep.wasm",
        "/ohif/index.html",
        "/ohif/app.bundle.js",
        "/ohif/fonts/Inter Regular.woff2",
    ];

    fn r(target: &str) -> Option<String> {
        resolve(target, |k| FILES.contains(&k))
    }

    #[test]
    fn serves_files_and_directory_indexes() {
        assert_eq!(r("/").as_deref(), Some("/index.html"));
        assert_eq!(r("/index.html?x=1").as_deref(), Some("/index.html"));
        assert_eq!(
            r("/assets/index-abc.js").as_deref(),
            Some("/assets/index-abc.js")
        );
        assert_eq!(r("/ohif/").as_deref(), Some("/ohif/index.html"));
        assert_eq!(r("/ohif").as_deref(), Some("/ohif/index.html"));
        assert_eq!(
            r("/ohif/fonts/Inter%20Regular.woff2").as_deref(),
            Some("/ohif/fonts/Inter Regular.woff2")
        );
    }

    #[test]
    fn spa_routes_get_their_own_page() {
        assert_eq!(
            r("/ohif/segmentation/dicomjson?url=http://127.0.0.1:26427/ohif/__tamias__/s.json")
                .as_deref(),
            Some("/ohif/index.html")
        );
        assert_eq!(r("/foundation").as_deref(), Some("/index.html"));
    }

    #[test]
    fn missing_files_and_the_shell_namespace_are_404() {
        assert_eq!(r("/ohif/__tamias__/study-1.json"), None);
        assert_eq!(r("/ohif/__tamias__/ai/sam-b/model"), None);
        assert_eq!(r("/missing.js"), None);
        assert_eq!(r("/ohif/missing.bundle.js"), None);
    }

    #[test]
    fn rejects_traversal_and_bad_encoding() {
        assert_eq!(r("/../etc/passwd"), None);
        assert_eq!(r("/ohif/%2e%2e/index.html"), None);
        assert_eq!(r("/%zz"), None);
        assert_eq!(r("/%ff"), None);
        assert_eq!(r("relative"), None);
    }

    #[test]
    fn only_the_own_host_is_answered() {
        assert!(host_allowed("127.0.0.1:26427"));
        assert!(host_allowed("localhost:26427"));
        assert!(!host_allowed("evil.example:26427"));
        assert!(!host_allowed("127.0.0.1"));
    }

    #[test]
    fn wasm_gets_its_mime_type() {
        assert_eq!(
            content_type("/a/b.wasm", "application/octet-stream"),
            "application/wasm"
        );
        assert_eq!(
            content_type("/a/b.js", "text/javascript"),
            "text/javascript"
        );
    }

    #[test]
    fn remote_capability_mirrors_the_default_one_for_the_origin() {
        let json = remote_capability(&origin()).unwrap();
        let parsed: tauri::utils::acl::capability::Capability =
            serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.identifier, "localhost-origin");
        assert!(!parsed.local);
        assert_eq!(
            parsed.remote.unwrap().urls,
            vec!["http://127.0.0.1:26427".to_string()]
        );
        let default: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let ours: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(ours["permissions"], default["permissions"]);
        assert_eq!(ours["windows"], default["windows"]);
    }

    #[test]
    fn configured_headers_include_cross_origin_isolation() {
        let config: Config = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let headers = configured_headers(&config);
        let get = |n: &str| {
            headers
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(n))
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(get("Cross-Origin-Opener-Policy"), Some("same-origin"));
        assert_eq!(get("Cross-Origin-Embedder-Policy"), Some("require-corp"));
        assert_eq!(get("Cross-Origin-Resource-Policy"), Some("same-origin"));
    }
}
