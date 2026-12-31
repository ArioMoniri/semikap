# Security policy

## Threat model

TAMIAS is a **browser-only** PWA. The privacy claim — *no patient data leaves the device* — is enforced by three layers:

1. **In-page CSP** (`index.html`): `default-src 'self'`; `connect-src` allows the app's origin plus the hosts of downloads the user starts (Hugging Face, raw.githubusercontent.com) and the IDC archive. The browser refuses any `fetch()` / `XHR` to another host. Verifiable in DevTools → Network.
2. **Local file I/O**: local image and model bytes are read via the File System Access API (Chromium) or `<input type="file">`. Remote reads happen only for downloads and IDC studies the user starts; nothing is sent.
3. **No analytics, no telemetry**: nothing in the bundle phones home. One operating-system component is noted here: on Windows the desktop app ships Microsoft's `DirectML.dll` (the graphics-card path), which writes Windows event-tracing records (DirectML version, GPU adapter id, which GPU kernels it could or could not create, error codes). They contain no images, model inputs or outputs, file names or patient data. They leave the computer only as Windows diagnostic data, under the user's Windows setting (Settings › Privacy & security › Diagnostics & feedback). Settings › Compute › Graphics card › Show › Use the graphics card: Off keeps models off DirectML. See [docs/COMPUTE.md](docs/COMPUTE.md).

The only network traffic the user should ever see is the initial download of static assets from the host you deployed TAMIAS on.

> **Out of scope:** the security of the host you deploy on, the trustworthiness of an ONNX file the user picks, or the operating system the browser runs on.

## Reporting a vulnerability

If you find a vulnerability in TAMIAS, please **do not** open a public GitHub issue.

Instead, email the maintainer privately at the address listed on the GitHub profile of [@ArioMoniri](https://github.com/ArioMoniri). Include:

- a description of the issue and impact,
- a reproduction (HTML, screen recording, or PoC repo),
- the affected version (commit hash or release tag),
- whether you intend to disclose publicly and on what timeline.

We aim to acknowledge reports within **72 hours** and ship a fix within **14 days** for confirmed vulnerabilities, faster for ones with a credible upload-bypass or RCE pathway.

## Verifying the privacy promise yourself

After deploying:

1. Open the app, then DevTools → Network.
2. Disable cache, reload, then load a real DICOM/NIfTI and run a model.
3. Confirm that **no** request is made to anything other than your own origin.
4. Optional: run the page with the network unplugged after the first load — every operation should still work because the service worker has cached everything.

If you observe a request leaving your host that isn't part of the static bundle, that is a vulnerability. Please report it.

## Crash reports

TAMIAS keeps a crash log so that a failure can be reported without sending anything automatically. It records:

- uncaught errors and rejected promises,
- interface (render) errors,
- errors inside the OHIF viewer and the inference workers,
- content security policy violations,
- sessions that ended without closing (a crashed or out-of-memory tab or window),
- Rust panics of the desktop app.

Before an entry is stored, these are removed from its message and stack:

- DICOM UIDs and person names,
- file names and paths of images and tables, and home directories,
- e-mail addresses, dates, and runs of six or more digits,
- URL query strings and tokens.

The scrubbing rules are in `src/lib/diagnostics/scrub.ts`, with tests in `tests/crash-log.test.ts`.

The log is kept in the browser's localStorage, up to 50 entries; the desktop app's panics go first to its log folder. Nothing is uploaded. **Settings → Privacy and audit → Crash reports** shows the log, and has buttons to save it as JSON (`tamias.crash-report.v1`), copy it, or clear it. Attach the saved report to a bug report. Read it before you send it: free text in an error message can still name something.
