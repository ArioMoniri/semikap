// What a model must not ask of the native runtime, read from the ONNX protobuf
// before ONNX Runtime sees it (issue #192, S4 review).
//
// A TensorProto can say its data lives in another file (data_location =
// EXTERNAL, with external_data entries naming the file). Loaded from memory,
// ONNX Runtime would open that file, at an absolute path or relative to the
// process's working directory, and the page would get its bytes back as model
// output. So every tensor a model can hold is looked at, wherever it is: graph
// initializers and sparse initializers, tensors in node attributes (a
// Constant's value; t, tensors, sparse_tensor, sparse_tensors), the subgraphs
// of control-flow nodes (attributes g and graphs, to any depth), model-local
// functions (their nodes and default attributes) and the graphs of
// TrainingInfoProto. A model with an `ort_config` metadata entry is refused
// too: ONNX Runtime reads session options from it (profiling output files
// among them) when ORT_LOAD_CONFIG_FROM_MODEL is set. Same field numbers as
// src/lib/registry/onnx-validate.ts:
//
//   ModelProto: graph=7, metadata_props=14, training_info=20, functions=25
//   TrainingInfoProto: initialization=1, algorithm=2
//   GraphProto: node=1, initializer=5, sparse_initializer=15
//   NodeProto: attribute=5
//   AttributeProto: t=5, g=6, tensors=10, graphs=11, sparse_tensor=22, sparse_tensors=23
//   SparseTensorProto: values=1, indices=2
//   FunctionProto: node=7, attribute_proto=11
//   TensorProto: external_data=13, data_location=14 (EXTERNAL = 1)
//   StringStringEntryProto: key=1
//
// A file that does not parse as a ModelProto with a graph is refused: what this
// check cannot read, ONNX Runtime does not get (an ORT-format flatbuffer
// included). Error messages never quote anything from the model.

/// Nesting deeper than this is refused (a crafted file cannot exhaust the stack).
const MAX_DEPTH: usize = 64;

pub const EXTERNAL_DATA: &str =
    "the model refers to data in other files (external data); the desktop app's native runtime only runs self-contained models";
pub const ORT_CONFIG: &str =
    "the model carries ONNX Runtime session options (ort_config metadata); the native runtime does not take them";
const NOT_ONNX: &str = "the file is not an ONNX model the native runtime can read";

struct Field<'a> {
    number: u64,
    wire: u8,
    varint: u64,
    bytes: &'a [u8],
}

fn varint(buf: &[u8], pos: &mut usize) -> Result<u64, String> {
    let mut v: u64 = 0;
    for i in 0..10 {
        let b = *buf.get(*pos).ok_or(NOT_ONNX)?;
        *pos += 1;
        v |= u64::from(b & 0x7f) << (7 * i);
        if b & 0x80 == 0 {
            return Ok(v);
        }
    }
    Err(NOT_ONNX.into())
}

fn fields(buf: &[u8]) -> Result<Vec<Field<'_>>, String> {
    let mut out = Vec::new();
    let mut pos = 0;
    while pos < buf.len() {
        let key = varint(buf, &mut pos)?;
        let number = key >> 3;
        let wire = (key & 7) as u8;
        if number == 0 {
            return Err(NOT_ONNX.into());
        }
        let mut f = Field { number, wire, varint: 0, bytes: &[] };
        match wire {
            0 => f.varint = varint(buf, &mut pos)?,
            1 | 5 => {
                let n = if wire == 1 { 8 } else { 4 };
                f.bytes = buf.get(pos..pos + n).ok_or(NOT_ONNX)?;
                pos += n;
            }
            2 => {
                let n = usize::try_from(varint(buf, &mut pos)?).map_err(|_| NOT_ONNX)?;
                let end = pos.checked_add(n).ok_or(NOT_ONNX)?;
                f.bytes = buf.get(pos..end).ok_or(NOT_ONNX)?;
                pos = end;
            }
            // Groups (3, 4) are not used by onnx.proto.
            _ => return Err(NOT_ONNX.into()),
        }
        out.push(f);
    }
    Ok(out)
}

fn depth_ok(depth: usize) -> Result<(), String> {
    if depth > MAX_DEPTH {
        Err("the model's subgraphs are nested too deep for the native runtime".into())
    } else {
        Ok(())
    }
}

fn tensor(buf: &[u8]) -> Result<(), String> {
    for f in fields(buf)? {
        match (f.number, f.wire) {
            (13, 2) => return Err(EXTERNAL_DATA.into()),
            (14, 0) if f.varint != 0 => return Err(EXTERNAL_DATA.into()),
            _ => {}
        }
    }
    Ok(())
}

fn sparse(buf: &[u8]) -> Result<(), String> {
    for f in fields(buf)? {
        if (f.number == 1 || f.number == 2) && f.wire == 2 {
            tensor(f.bytes)?;
        }
    }
    Ok(())
}

fn attribute(buf: &[u8], depth: usize) -> Result<(), String> {
    for f in fields(buf)? {
        if f.wire != 2 {
            continue;
        }
        match f.number {
            5 | 10 => tensor(f.bytes)?,
            22 | 23 => sparse(f.bytes)?,
            6 | 11 => graph(f.bytes, depth + 1)?,
            _ => {}
        }
    }
    Ok(())
}

fn node(buf: &[u8], depth: usize) -> Result<(), String> {
    for f in fields(buf)? {
        if f.number == 5 && f.wire == 2 {
            attribute(f.bytes, depth)?;
        }
    }
    Ok(())
}

fn graph(buf: &[u8], depth: usize) -> Result<(), String> {
    depth_ok(depth)?;
    for f in fields(buf)? {
        if f.wire != 2 {
            continue;
        }
        match f.number {
            1 => node(f.bytes, depth)?,
            5 => tensor(f.bytes)?,
            15 => sparse(f.bytes)?,
            _ => {}
        }
    }
    Ok(())
}

fn function(buf: &[u8]) -> Result<(), String> {
    for f in fields(buf)? {
        if f.wire != 2 {
            continue;
        }
        match f.number {
            7 => node(f.bytes, 1)?,
            11 => attribute(f.bytes, 1)?,
            _ => {}
        }
    }
    Ok(())
}

fn training_info(buf: &[u8]) -> Result<(), String> {
    for f in fields(buf)? {
        if (f.number == 1 || f.number == 2) && f.wire == 2 {
            graph(f.bytes, 1)?;
        }
    }
    Ok(())
}

fn metadata_key(buf: &[u8]) -> Result<Option<&[u8]>, String> {
    Ok(fields(buf)?
        .into_iter()
        .find(|f| f.number == 1 && f.wire == 2)
        .map(|f| f.bytes))
}

/// Ok when the model is a self-contained ONNX ModelProto the native runtime may load.
pub fn check_model(model: &[u8]) -> Result<(), String> {
    // ORT-format models are flatbuffers with the identifier "ORTM" at bytes 4..8.
    if model.get(4..8) == Some(b"ORTM") {
        return Err(NOT_ONNX.into());
    }
    let mut has_graph = false;
    for f in fields(model)? {
        if f.wire != 2 {
            continue;
        }
        match f.number {
            7 => {
                has_graph = true;
                graph(f.bytes, 0)?;
            }
            14 => {
                if metadata_key(f.bytes)? == Some(b"ort_config".as_slice()) {
                    return Err(ORT_CONFIG.into());
                }
            }
            20 => training_info(f.bytes)?,
            25 => function(f.bytes)?,
            _ => {}
        }
    }
    if has_graph {
        Ok(())
    } else {
        Err(NOT_ONNX.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::cell::Cell;

    // Counts the bytes this thread allocates, so a test can bound what the scan costs.
    struct Counting;
    thread_local! {
        static ALLOCATED: Cell<usize> = const { Cell::new(0) };
    }
    unsafe impl GlobalAlloc for Counting {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            let _ = ALLOCATED.try_with(|a| a.set(a.get() + layout.size()));
            unsafe { System.alloc(layout) }
        }
        unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
            unsafe { System.dealloc(ptr, layout) }
        }
    }
    #[global_allocator]
    static COUNTING: Counting = Counting;

    #[test]
    fn scanning_many_small_fields_allocates_almost_nothing() {
        // ModelProto { ir_version (2 bytes) x 1,000,000; graph { node {} } }: a 2 MB model.
        let mut model = Vec::with_capacity(2_000_010);
        for _ in 0..1_000_000 {
            model.extend_from_slice(&[0x08, 0x08]);
        }
        model.extend_from_slice(&wrap(0x3a, &wrap(0x0a, &[])));
        let before = ALLOCATED.with(Cell::get);
        assert_eq!(check_model(&model), Ok(()));
        let used = ALLOCATED.with(Cell::get) - before;
        assert!(used < 4096, "the scan allocated {used} bytes for a 2 MB model");
    }

    #[test]
    fn refuses_ort_config_under_any_key_of_an_entry() {
        // StringStringEntryProto { key: "x", key: "ort_config", value: "{}" }: protobuf keeps the last key.
        let graph = wrap(0x3a, &wrap(0x0a, &[]));
        for keys in [&[b"x".as_slice(), b"ort_config"][..], &[b"ort_config", b"x"], &[b"ort_config"]] {
            let mut entry = Vec::new();
            for k in keys {
                entry.extend_from_slice(&wrap(0x0a, k));
            }
            entry.extend_from_slice(&wrap(0x12, b"{}"));
            let mut model = graph.clone();
            model.extend_from_slice(&wrap(0x72, &entry)); // ModelProto.metadata_props
            assert_eq!(check_model(&model), Err(ORT_CONFIG.into()), "{keys:?}");
        }
        let mut model = graph.clone();
        model.extend_from_slice(&wrap(0x72, &[wrap(0x0a, b"x"), wrap(0x12, b"ort_config")].concat()));
        assert_eq!(check_model(&model), Ok(()), "a value of ort_config is only a value");
    }

    #[test]
    fn reads_the_shipped_models_and_refuses_garbage() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/..");
        for m in ["threshold_seg", "avm_vessel_bandpass", "liver_vessel_band"] {
            let bytes = std::fs::read(format!("{root}/examples/{m}.onnx")).unwrap();
            assert_eq!(check_model(&bytes), Ok(()), "{m}");
        }
        assert!(check_model(b"").is_err());
        assert!(check_model(&[0x3a, 0x80]).is_err()); // a length that runs past the end
        assert!(check_model(&[0x0b]).is_err()); // a group
    }

    #[test]
    fn refuses_deep_nesting_without_overflowing_the_stack() {
        // graph { node { attribute { g { node { attribute { g ... } } } } } }
        let mut g: Vec<u8> = Vec::new();
        for _ in 0..200 {
            let attr = wrap(0x32, &g); // AttributeProto.g
            let node = wrap(0x2a, &attr); // NodeProto.attribute
            g = wrap(0x0a, &node); // GraphProto.node
        }
        let model = wrap(0x3a, &g); // ModelProto.graph
        assert!(check_model(&model).unwrap_err().contains("nested too deep"));
    }

    fn wrap(tag: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = vec![tag];
        push_len_into(&mut out, payload);
        out
    }

    fn push_len_into(out: &mut Vec<u8>, payload: &[u8]) {
        let mut n = payload.len();
        loop {
            let b = (n & 0x7f) as u8;
            n >>= 7;
            if n == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
        out.extend_from_slice(payload);
    }
}
