// Native ONNX Runtime for the desktop app (issue #192, slice S4; ported from v0.16.2).
//
// Run with the release features to test the ONNX Runtime that ships:
//   cargo test --release --no-default-features --features custom-protocol,ort-static
// With the default (dev) features ONNX Runtime is loaded from $ORT_DYLIB_PATH; without one the
// tests that need a runtime say so and pass, as the app then runs models in the web view.

use tamias_lib::native_ort::{
    available, create_session, open_sessions, parse_dims, release_session, run_session,
};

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
    if !runtime_or_skip() {
        return;
    }
    let e = create_session(b"not an onnx model").unwrap_err();
    assert!(e.contains("could not load the model"), "{e}");
}

#[test]
fn the_shipped_example_model_marks_voxels_over_the_threshold() {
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
