use std::path::{Path, PathBuf};

/// Where ort-sys keeps the ONNX Runtime it fetched (its `internal::dirs::cache_dir`), or
/// $ORT_LIB_LOCATION when a build points ort-sys at its own copy. Newest first.
fn ort_lib_dirs(target: &str) -> Vec<PathBuf> {
    if let Some(dir) = std::env::var_os("ORT_LIB_LOCATION") {
        let dir = PathBuf::from(dir);
        return vec![dir.join("lib"), dir];
    }
    let cache = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("ort.pyke.io"))
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|d| PathBuf::from(d).join("Library/Caches/ort.pyke.io"))
    } else {
        std::env::var_os("XDG_CACHE_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| std::env::var_os("HOME").map(|d| PathBuf::from(d).join(".cache/ort.pyke.io")))
    };
    let Some(root) = cache.map(|c| c.join("dfbin").join(target)) else {
        return Vec::new();
    };
    let mut dirs: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path().join("onnxruntime").join("lib"))
        .filter(|p| p.is_dir())
        .map(|p| (p.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH), p))
        .collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0));
    dirs.into_iter().map(|(_, p)| p).collect()
}

/// The profile folder (target/[triple/]release) of this build, from OUT_DIR, in Cargo's old
/// build-directory layout (build/<pkg>-<hash>/out) and the one of Cargo 1.101 (build/<pkg>/<hash>/out).
fn profile_dir() -> Option<PathBuf> {
    let out = PathBuf::from(std::env::var_os("OUT_DIR")?);
    out.ancestors()
        .find(|p| p.file_name().is_some_and(|n| n == "build"))
        .and_then(Path::parent)
        .map(Path::to_path_buf)
}

/// Copy a library ONNX Runtime loads at run time next to the executable, the tests and the
/// examples (a real file, not a link: the bundler and Windows want one).
fn stage(name: &str, target: &str) {
    let src = ort_lib_dirs(target)
        .into_iter()
        .map(|d| d.join(name))
        .find(|p| p.is_file())
        .unwrap_or_else(|| {
            panic!(
                "{name} not found where ort-sys keeps ONNX Runtime for {target}. If the target folder was \
                 restored from a cache without ort-sys's download folder (ort.pyke.io), ort-sys did not run \
                 again: clear the target folder or cache both together. Or set ORT_LIB_LOCATION."
            )
        });
    println!("cargo:rerun-if-changed={}", src.display());
    let profile = profile_dir().expect("cannot tell the target folder from OUT_DIR");
    for dir in [profile.clone(), profile.join("deps"), profile.join("examples")] {
        std::fs::create_dir_all(&dir).unwrap_or_else(|e| panic!("cannot create {}: {e}", dir.display()));
        let dst = dir.join(name);
        let same = !dst.is_symlink() && dst.metadata().ok().map(|m| m.len()) == src.metadata().ok().map(|m| m.len());
        if !same {
            let _ = std::fs::remove_file(&dst);
            std::fs::copy(&src, &dst).unwrap_or_else(|e| panic!("cannot copy {name} to {}: {e}", dir.display()));
        }
    }
}

fn main() {
    let target = std::env::var("TARGET").unwrap_or_default();
    let static_ort = std::env::var_os("CARGO_FEATURE_ORT_STATIC").is_some();
    // ONNX Runtime's WebGPU build links libwebgpu_dawn.so (ort-webgpu). It sits next to the
    // executable, tests and examples, and in /usr/lib/Tamias in the Linux packages
    // (tauri.linux-ort.conf.json), so the loader looks in both places.
    if target.contains("linux") && std::env::var_os("CARGO_FEATURE_ORT_WEBGPU").is_some() {
        if static_ort {
            stage("libwebgpu_dawn.so", &target);
        }
        println!("cargo:rustc-link-arg=-Wl,-rpath,$ORIGIN:$ORIGIN/../lib/Tamias:$ORIGIN/..");
    }
    // ONNX Runtime's Windows build links DirectML.dll; the redistributable that comes with it
    // ships next to tamias.exe (tauri.windows-ort.conf.json), ahead of the older one in System32.
    if target.contains("windows") && static_ort {
        stage("DirectML.dll", &target);
    }
    // The CoreML provider in ONNX Runtime's macOS build calls the CoreML framework.
    if target.contains("apple") {
        println!("cargo:rustc-link-lib=framework=CoreML");
    }
    tauri_build::build()
}
