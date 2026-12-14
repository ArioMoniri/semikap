// What the desktop bundle and its access rules carry for native ONNX Runtime (issue #192, S4).

use serde_json::Value;

fn read(rel: &str) -> String {
    std::fs::read_to_string(format!("{}/{rel}", env!("CARGO_MANIFEST_DIR")))
        .unwrap_or_else(|e| panic!("{rel}: {e}"))
}

fn json(rel: &str) -> Value {
    serde_json::from_str(&read(rel)).unwrap()
}

/// Release builds link ONNX Runtime into the executable, so its notices must ship with it.
#[test]
fn the_onnx_runtime_licence_notices_are_bundled() {
    let conf = json("tauri.conf.json");
    let resources = conf["bundle"]["resources"]
        .as_object()
        .expect("bundle.resources maps source files to bundle paths");
    for (src, dest) in [
        ("licenses/ONNXRUNTIME-LICENSE.txt", "licenses/ONNXRUNTIME-LICENSE.txt"),
        ("licenses/ONNXRUNTIME-ThirdPartyNotices.txt", "licenses/ONNXRUNTIME-ThirdPartyNotices.txt"),
        ("licenses/ORT-RS-LICENSE.txt", "licenses/ORT-RS-LICENSE.txt"),
    ] {
        assert_eq!(resources.get(src).and_then(Value::as_str), Some(dest), "{src}");
        assert!(!read(src).trim().is_empty(), "{src} is empty");
    }
    let lic = read("licenses/ONNXRUNTIME-LICENSE.txt");
    assert!(lic.contains("MIT License"), "ONNX Runtime is MIT");
    assert!(lic.contains("Copyright (c) Microsoft Corporation"));
    assert!(read("licenses/ONNXRUNTIME-ThirdPartyNotices.txt").contains("THIRD PARTY SOFTWARE NOTICES"));
    let ort_rs = read("licenses/ORT-RS-LICENSE.txt");
    assert!(ort_rs.contains("pyke"), "the ort crate's own notice");
}

/// The page is served from http://127.0.0.1 (src/localhost.rs), which Tauri treats as remote:
/// each ort_* command needs a permission and a capability entry, or the native path never runs.
#[test]
fn the_native_commands_are_allowed_for_the_app_page() {
    let perms = read("permissions/native-ort.toml");
    assert!(perms.contains("identifier = \"allow-native-ort\""));
    for cmd in ["ort_available", "ort_create", "ort_run", "ort_release", "ort_release_all"] {
        assert!(perms.contains(&format!("\"{cmd}\"")), "{cmd} missing from native-ort.toml");
    }
    let cap = json("capabilities/default.json");
    let list = cap["permissions"].as_array().unwrap();
    assert!(list.iter().any(|p| p == "allow-native-ort"));
}

/// No host is added for native inference: the commands take model bytes and tiles only.
#[test]
fn the_content_security_policy_is_unchanged_by_native_inference() {
    let conf = json("tauri.conf.json");
    let csp = conf["app"]["security"]["csp"].as_str().unwrap();
    assert!(!csp.contains("pyke"));
    assert!(!csp.contains("onnxruntime"));
}
