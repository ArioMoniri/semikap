fn main() {
    // ONNX Runtime's WebGPU build links libwebgpu_dawn.so (ort-webgpu). It ships next to the
    // executable in tests and examples (copy-dylibs) and in /usr/lib/Tamias in the Linux
    // packages (tauri.linux-ort.conf.json), so the loader looks in both places.
    let target = std::env::var("TARGET").unwrap_or_default();
    if target.contains("linux") && std::env::var_os("CARGO_FEATURE_ORT_WEBGPU").is_some() {
        println!("cargo:rustc-link-arg=-Wl,-rpath,$ORIGIN:$ORIGIN/../lib/Tamias:$ORIGIN/..");
    }
    // The CoreML provider in ONNX Runtime's macOS build calls the CoreML framework.
    if target.contains("apple") {
        println!("cargo:rustc-link-lib=framework=CoreML");
    }
    tauri_build::build()
}
