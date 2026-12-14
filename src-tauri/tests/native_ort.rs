// Native ONNX Runtime for the desktop app (issue #192, slice S4; ported from v0.16.2).
//
// Run with the release features to test the ONNX Runtime that ships:
//   cargo test --release --no-default-features --features custom-protocol,ort-static
// With the default (dev) features ONNX Runtime is loaded from $ORT_DYLIB_PATH; without one the
// tests that need a runtime say so and pass, as the app then runs models in the web view.

use std::sync::Mutex;

use tamias_lib::native_ort::{
    available, check_model_size, create_session, open_sessions, parse_dims, release_all,
    release_session, run_session, scrub_paths, MAX_MODEL_BYTES, MAX_SESSIONS,
};

/// Tests that open sessions run one at a time: the session cap and release_all are process-wide.
static SESSIONS: Mutex<()> = Mutex::new(());
fn serial() -> std::sync::MutexGuard<'static, ()> {
    SESSIONS.lock().unwrap_or_else(|e| e.into_inner())
}

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!("{}/../tests/fixtures/onnx/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

// onnx.helper.make_model(Add(x, x) -> y), opset 13, ir_version 7. Input x, float32 [1,1,2,2].
const TINY_ADD_ONNX: &[u8] = include_bytes!("add.onnx");

/// In a release (static) build the runtime is part of the executable and must load.
fn runtime_or_skip() -> bool {
    let info = available();
    if cfg!(feature = "ort-static") {
        assert!(info.available, "static ONNX Runtime did not load: {:?}", info.error);
    }
    if !info.available {
        eprintln!("ONNX Runtime not loadable here ({:?}); skipping", info.error);
    }
    info.available
}

fn tile(values: &[f32]) -> Vec<u8> {
    values.iter().flat_map(|v| v.to_le_bytes()).collect()
}

fn decode(out: &[u8]) -> (Vec<u32>, Vec<f32>) {
    let nd = u32::from_le_bytes(out[0..4].try_into().unwrap()) as usize;
    let dims = (0..nd)
        .map(|i| u32::from_le_bytes(out[4 + 4 * i..8 + 4 * i].try_into().unwrap()))
        .collect();
    let data = out[4 + nd * 4..]
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes(c.try_into().unwrap()))
        .collect();
    (dims, data)
}

#[test]
fn parses_the_dims_header() {
    assert_eq!(parse_dims("1,1,96, 96,96").unwrap(), vec![1, 1, 96, 96, 96]);
    assert!(parse_dims("1,x").is_err());
    assert!(parse_dims("").is_err());
    assert!(parse_dims("1,-2").is_err());
    // A zero-sized axis is refused too: there is no tile to run.
    assert!(parse_dims("1,1,0,2").is_err());
}

#[test]
fn refuses_dims_whose_product_overflows_without_panicking() {
    let e = run_session(9999, "x", vec![65536, 65536, 65536, 65536], &[]).unwrap_err();
    assert!(e.contains("too large"), "{e}");
    let e = run_session(9999, "x", vec![i64::MAX, 2], &[]).unwrap_err();
    assert!(e.contains("too large"), "{e}");
    let e = run_session(9999, "x", vec![1, 0, 2], &[]).unwrap_err();
    assert!(e.contains("bad dims"), "{e}");
}

/// A model may say its weights are in another file (TensorProto data_location = EXTERNAL).
/// ONNX Runtime would then read that file, at an absolute path or relative to the process's
/// working directory, and hand its bytes back to the page as model output. Refused before
/// ONNX Runtime sees the model, wherever the tensor is, and the error names no path.
#[test]
fn refuses_models_whose_tensors_live_in_other_files() {
    for name in [
        "native_ext_abs.onnx",
        "native_ext_rel.onnx",
        "external_data.onnx",
        "external_in_if.onnx",
        "constant_external.onnx",
        "native_ext_sparse.onnx",
        "native_ext_function.onnx",
        "native_ext_training.onnx",
        "native_dl_bigvarint.onnx",
        "native_graph_twice.onnx",
    ] {
        let e = create_session(&fixture(name)).unwrap_err();
        assert!(e.contains("refers to data in other files"), "{name}: {e}");
        for leak in ["/etc", "passwd", "weights.bin", ".data", "No such file"] {
            assert!(!e.contains(leak), "{name}: the error names a path: {e}");
        }
    }
}

/// ONNX Runtime can take session options (profiling output files among them) from a model's
/// `ort_config` metadata when ORT_LOAD_CONFIG_FROM_MODEL is set: such models are refused.
#[test]
fn refuses_a_model_that_carries_session_options() {
    for name in ["native_ort_config.onnx", "native_meta_dupkey.onnx"] {
        let e = create_session(&fixture(name)).unwrap_err();
        assert!(e.contains("ort_config"), "{name}: {e}");
    }
}

#[test]
fn refuses_what_is_not_an_onnx_model_before_onnx_runtime_reads_it() {
    // An ORT-format (flatbuffer) model: ONNX Runtime would accept it, the check cannot read it.
    let mut ort_format = vec![0u8; 64];
    ort_format[4..8].copy_from_slice(b"ORTM");
    assert!(create_session(&ort_format).is_err());
    assert!(create_session(&[0x0a, 0xff, 0xff]).is_err());
    assert!(create_session(&[]).is_err());
}

/// The native path sends one float32 input and reads one float32 output. Other models are
/// refused when the session is created, so the page runs them in the web view instead of
/// failing halfway through a run.
#[test]
fn refuses_models_the_native_path_cannot_feed() {
    if !runtime_or_skip() {
        return;
    }
    let _g = serial();
    for (name, why) in [
        ("native_two_inputs.onnx", "one input"),
        ("native_int64_input.onnx", "float32 input"),
        ("native_int64_output.onnx", "float32 output"),
    ] {
        let before = open_sessions().len();
        let e = create_session(&fixture(name)).unwrap_err();
        assert!(e.contains(why), "{name}: {e}");
        assert_eq!(open_sessions().len(), before, "{name}: a refused model must not stay open");
    }
}

#[test]
fn refuses_models_over_the_size_cap() {
    assert!(check_model_size(MAX_MODEL_BYTES).is_ok());
    let e = check_model_size(MAX_MODEL_BYTES + 1).unwrap_err();
    assert!(e.contains("too large"), "{e}");
}

#[test]
fn caps_the_number_of_open_sessions_and_release_all_frees_them() {
    if !runtime_or_skip() {
        return;
    }
    let _g = serial();
    release_all();
    let mut opened = Vec::new();
    for _ in 0..MAX_SESSIONS {
        opened.push(create_session(TINY_ADD_ONNX).expect("create").0);
    }
    let e = create_session(TINY_ADD_ONNX).unwrap_err();
    assert!(e.contains("open"), "{e}");
    // A page that reloaded or crashed left these behind: the new page frees them all.
    release_all();
    assert!(open_sessions().is_empty());
    assert!(run_session(opened[0], "x", vec![1, 1, 2, 2], &tile(&[1.0; 4])).is_err());
}

#[test]
fn a_load_error_names_no_path() {
    let raw = "An error occurred while attempting to load the ONNX Runtime binary at `/opt/secret/lib/libonnxruntime.so`: /opt/secret/lib/libonnxruntime.so: cannot open shared object file: No such file or directory";
    let s = scrub_paths(raw);
    assert!(!s.contains("/opt"), "{s}");
    assert!(!s.contains("secret"), "{s}");
    assert!(s.contains("cannot open shared object file"), "{s}");
    let w = scrub_paths(r"LoadLibrary failed for C:\Users\someone\onnxruntime.dll (126)");
    assert!(!w.contains("someone"), "{w}");
}

#[test]
fn refuses_a_tile_whose_size_does_not_match_its_dims_before_touching_ort() {
    let e = run_session(9999, "x", vec![1, 2], &[0u8; 4]).unwrap_err();
    assert!(e.contains("need 8"), "{e}");
}

#[test]
fn reports_whether_the_runtime_loads() {
    let info = available();
    assert_eq!(info.available, info.error.is_none());
    if info.available {
        assert!(info.threads > 0);
        assert!(info.info.is_some());
    }
}

#[test]
fn runs_a_tile_and_releases_the_session() {
    let _g = serial();
    if !runtime_or_skip() {
        return;
    }
    let (id, info) = create_session(TINY_ADD_ONNX).expect("create");
    assert_eq!(info.inputs, vec!["x".to_string()]);
    assert_eq!(info.outputs, vec!["y".to_string()]);
    let t = tile(&[1.0, 2.0, 3.0, -4.0]);
    let (dims, data) = decode(&run_session(id, "x", vec![1, 1, 2, 2], &t).expect("run"));
    assert_eq!(dims, vec![1, 1, 2, 2]);
    assert_eq!(data, vec![2.0, 4.0, 6.0, -8.0]);
    release_session(id);
    // Released: the session and its memory are gone; a second release is harmless.
    assert!(run_session(id, "x", vec![1, 1, 2, 2], &t).is_err());
    release_session(id);
}

#[test]
fn no_session_is_left_open_after_create_run_release() {
    let _g = serial();
    if !runtime_or_skip() {
        return;
    }
    // Tests run in parallel threads of one process: count only what this test opens.
    let ids: Vec<u32> = (0..3)
        .map(|_| create_session(TINY_ADD_ONNX).expect("create").0)
        .collect();
    for id in &ids {
        assert!(open_sessions().contains(id));
    }
    for id in &ids {
        release_session(*id);
    }
    for id in &ids {
        assert!(!open_sessions().contains(id));
    }
}

#[test]
fn a_model_it_cannot_load_is_an_error_not_a_crash() {
    let _g = serial();
    if !runtime_or_skip() {
        return;
    }
    let e = create_session(b"not an onnx model").unwrap_err();
    assert!(e.contains("not an ONNX model"), "{e}");
    // Well formed, but with an operator ONNX Runtime does not have.
    let e = create_session(&fixture("custom_ops.onnx")).unwrap_err();
    assert!(e.contains("could not load the model"), "{e}");
}

#[test]
fn the_shipped_example_model_marks_voxels_over_the_threshold() {
    let _g = serial();
    if !runtime_or_skip() {
        return;
    }
    let model = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../examples/threshold_seg.onnx")).unwrap();
    let (id, info) = create_session(&model).expect("create");
    let input: Vec<f32> = (0..8).map(|i| i as f32 / 7.0).collect();
    let (dims, data) =
        decode(&run_session(id, &info.inputs[0], vec![1, 1, 2, 2, 2], &tile(&input)).expect("run"));
    release_session(id);
    assert_eq!(dims, vec![1, 2, 2, 2, 2]);
    for (i, x) in input.iter().enumerate() {
        let (bg, fg) = (data[i], data[8 + i]);
        assert_eq!(fg > bg, *x > 0.5, "voxel {i}: input {x}, scores {bg} {fg}");
    }
}
