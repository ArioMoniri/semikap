// Test harness: the native_ort module over stdin and stdout, for
// tests/native-ort-parity.test.ts, which runs the app's sliding window against
// it and against onnxruntime-web on the same images. Not part of the app.
//
// It calls the functions the ort_* commands call (create_session, run_session,
// release_session) and returns the same bytes; only the transport differs (in
// the app: Tauri IPC from the main window).
//
// Frames in:  [u32 LE header length][header JSON][u32 LE body length][body]
//   {"op":"available"} | {"op":"create"} body = model
//   {"op":"run","id":1,"input":"x","dims":[1,1,64,64,64]} body = f32 LE tile
//   {"op":"run_named","id":1} body = named tensors (native_ort::encode_named)
//   {"op":"report","id":1} | {"op":"release","id":1} | {"op":"release_all"} | {"op":"sessions"}
// Frames out: [u8 0 = ok, 1 = error][u32 LE length][payload]
//   JSON, or the ort_run wire format for "run" (named tensors for "run_named"), or the error text.
// TAMIAS_NATIVE_EP=cpu|webgpu|coreml|directml|cuda|tensorrt picks the provider, as in the app.
//
// cargo build --release --example ort_stdio --no-default-features --features custom-protocol,ort-static

use std::io::{self, Read, Write};

use serde_json::{json, Value};
use tamias_lib::native_ort::{
    available, create_session, create_session_cpu_only, decode_named, encode_named, open_sessions, release_all,
    release_session, run_named, run_session, session_report,
};

fn read_u32(r: &mut impl Read) -> io::Result<Option<u32>> {
    let mut b = [0u8; 4];
    match r.read_exact(&mut b) {
        Ok(()) => Ok(Some(u32::from_le_bytes(b))),
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => Ok(None),
        Err(e) => Err(e),
    }
}

fn read_bytes(r: &mut impl Read, n: u32) -> io::Result<Vec<u8>> {
    let mut v = vec![0u8; n as usize];
    r.read_exact(&mut v)?;
    Ok(v)
}

fn handle(header: &Value, body: &[u8]) -> Result<Vec<u8>, String> {
    let id = || header["id"].as_u64().map(|n| n as u32).ok_or("missing id");
    match header["op"].as_str() {
        Some("available") => Ok(serde_json::to_vec(&available()).unwrap()),
        Some("create") if header["cpu_only"].as_bool() == Some(true) => {
            create_session_cpu_only(body).map(|(_, info)| serde_json::to_vec(&info).unwrap())
        }
        Some("create") => create_session(body).map(|(_, info)| serde_json::to_vec(&info).unwrap()),
        Some("run") => {
            let input = header["input"].as_str().ok_or("missing input")?;
            let dims = header["dims"]
                .as_array()
                .ok_or("missing dims")?
                .iter()
                .map(|d| d.as_i64().ok_or("bad dims"))
                .collect::<Result<Vec<i64>, _>>()?;
            run_session(id()?, input, dims, body)
        }
        Some("run_named") => run_named(id()?, &decode_named(body)?).map(|t| encode_named(&t)),
        Some("report") => session_report(id()?).map(|r| serde_json::to_vec(&r).unwrap()),
        Some("release") => {
            release_session(id()?);
            Ok(b"null".to_vec())
        }
        Some("release_all") => {
            release_all();
            Ok(b"null".to_vec())
        }
        Some("sessions") => Ok(serde_json::to_vec(&json!({ "open": open_sessions().len() })).unwrap()),
        _ => Err(format!("unknown op {header}")),
    }
}

fn main() -> io::Result<()> {
    let mut stdin = io::stdin().lock();
    let mut stdout = io::stdout().lock();
    while let Some(hlen) = read_u32(&mut stdin)? {
        let header: Value = serde_json::from_slice(&read_bytes(&mut stdin, hlen)?)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        let blen = read_u32(&mut stdin)?.ok_or(io::ErrorKind::UnexpectedEof)?;
        let body = read_bytes(&mut stdin, blen)?;
        let (status, payload) = match handle(&header, &body) {
            Ok(p) => (0u8, p),
            Err(e) => (1u8, e.into_bytes()),
        };
        stdout.write_all(&[status])?;
        stdout.write_all(&(payload.len() as u32).to_le_bytes())?;
        stdout.write_all(&payload)?;
        stdout.flush()?;
    }
    Ok(())
}
