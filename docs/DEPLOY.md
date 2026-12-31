# Deploy TAMIAS

TAMIAS is a static PWA — once built, any HTTP server that can set `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers can host it. The bundled Node static server (`scripts/serve.mjs`) does this out of the box, picks a default port (`5180`), auto-shifts upward when busy, and prints `TAMIAS_PORT=<port>` to stdout.

## Deploy options at a glance

```mermaid
flowchart LR
  Start[git clone] --> A{Pick a path}
  A --> B[Node only]
  A --> C[Docker]
  A --> D[Kubernetes / Helm]
  A --> E[systemd]
  A --> F[Tauri desktop]
  B --> Z[npm run setup]
  C --> Z2[docker compose up -d --build]
  D --> Z3[helm install tamias deploy/helm/tamias]
  E --> Z4[systemctl enable --now tamias]
  F --> Z5[npm run desktop:build]
```

## Option A — Node only

```sh
git clone https://github.com/ArioMoniri/semikap.git
cd semikap
npm run setup            # = npm ci && npm run build && npm start
```

`npm run setup` prints `TAMIAS_PORT=<port>`. Point a reverse proxy at that port. Examples:

> The build fetches the OHIF viewer (`@ohif/app`, version and sha512 pinned in
> `package.json` → `ohifViewer`) with `npm pack` on first run and keeps the
> verified tarball and its `dist/` in `.cache/ohif/`. `npm pack` goes through
> npm's cache, so a machine with a warm npm cache builds offline. For an
> air-gapped build, copy the tarball over and point `TAMIAS_OHIF_TARBALL` at it
> (it is still checked against the pinned integrity); `TAMIAS_OHIF_CACHE` moves
> the cache folder.

**Caddy:**

```caddy
tamias.example.com {
  reverse_proxy 127.0.0.1:5180
}
```

**Nginx (preserving COOP/COEP from the upstream):**

```nginx
server {
  listen 443 ssl http2;
  server_name tamias.example.com;
  location / {
    proxy_pass http://127.0.0.1:5180;
    proxy_set_header Host $host;
    proxy_pass_header Cross-Origin-Opener-Policy;
    proxy_pass_header Cross-Origin-Embedder-Policy;
  }
}
```

### Compressed files

`npm run build` writes a Brotli (`.br`) and a gzip (`.gz`) copy beside every compressible file of `dist/` (HTML, JS, CSS, JSON, SVG, WASM, ICO and TTF; not PNG/JPEG images, WOFF2 fonts, which are compressed already, source maps or the `.gz` examples) when the copy is at least 10% smaller. `scripts/serve.mjs` sends the copy the browser accepts (Brotli first) and the file itself otherwise; the entry script goes from about 0.85 MB to 0.24 MB on the wire. A request with a usable `Range` header (one byte range) gets bytes of the file itself; a copy is never sent for a file changed after the build; a path that is not valid percent-encoding gets 400, and an error in one request answers 500 without stopping the server. The desktop build skips the copies (the app embeds `dist/`). The build also writes `dist/precompressed.json`, the size and SHA-256 of each file when its copies were made: the server sends a copy only while its file still matches, so a file edited after the build is sent as it is, and copying `dist/` in any way (times kept or not) changes nothing. Without that file no copy is sent.

Behind a reverse proxy, keep what `serve.mjs` sends: `Content-Encoding`, `Vary: Accept-Encoding`, `Content-Type`, the COOP/COEP/CORP headers, and do not compress again (nginx: leave `gzip` off for this location, or `gzip_proxied off`). To serve `dist/` with another server instead, have it send the precompressed copies itself, with the same headers:

```nginx
location / {
  root /srv/tamias/dist;
  brotli_static on;       # ngx_brotli module
  gzip_static on;
  try_files $uri $uri/ /index.html;
  add_header Cross-Origin-Opener-Policy same-origin always;
  add_header Cross-Origin-Embedder-Policy require-corp always;
  add_header Cross-Origin-Resource-Policy same-origin always;
}
```

`gzip_static` and `brotli_static` set `Content-Encoding` and `Vary: Accept-Encoding` and keep the original `Content-Type`. The viewer under `/ohif/` needs its own fallback to `/ohif/index.html` (see `scripts/serve.mjs`), and `/ohif/__tamias__/` must answer 404.

Override the port via env:

```sh
PORT=8080 HOST=127.0.0.1 npm start
```

## Option B — Docker

```sh
git clone https://github.com/ArioMoniri/semikap.git
cd semikap
docker compose up -d --build
docker compose logs -f tamias    # look for TAMIAS_PORT=…
```

Override the port:

```sh
PORT=8080 docker compose up -d --build
```

The image runs as a non-root user, has a `HEALTHCHECK` against `/healthz`, and weighs in around 200 MB.

## Option C — Kubernetes via Helm

```sh
helm install tamias deploy/helm/tamias \
  --set image.repository=ghcr.io/ariomoniri/semikap \
  --set image.tag=latest \
  --set ingress.enabled=true \
  --set ingress.hosts[0].host=tamias.example.com \
  --set ingress.hosts[0].paths[0].path=/ \
  --set ingress.hosts[0].paths[0].pathType=Prefix
```

> The ingress controller must **preserve `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy`** from the upstream. See the comment in [`deploy/helm/tamias/values.yaml`](../deploy/helm/tamias/values.yaml) for the nginx-ingress snippet.

The chart deploys a non-root pod with a read-only root FS, drops every Linux capability, and probes `/healthz` for liveness + readiness. HPA on CPU is opt-in via `--set autoscaling.enabled=true`.

## Option D — Desktop app (Tauri)

For users who want TAMIAS as a native application:

```sh
git clone https://github.com/ArioMoniri/semikap.git
cd semikap
npm ci
npm run desktop:dev          # opens a Tauri dev window with HMR
npm run desktop:build        # produces a distributable .dmg / .msi / .AppImage
npm run tauri -- build --debug   # a debug build (Web Inspector, no update checks)
```

> Requires the [Rust toolchain](https://www.rust-lang.org/tools/install) (≥ 1.92, what Tauri 2.13 needs) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your platform.
>
> You usually **don't need to build locally** — the [`.github/workflows/tauri-release.yml`](../.github/workflows/tauri-release.yml) workflow builds and publishes installers automatically when you push a `v*` git tag. Use the download buttons at the top of the README.

### Reproducible desktop builds

- `src-tauri/Cargo.lock` and `package-lock.json` are both committed: `npm ci` plus `tauri build` uses exactly the versions CI used.
- The Tauri CLI refuses to build when a crate and its npm package differ in major.minor (`Found version mismatched Tauri packages`): `tauri` ↔ `@tauri-apps/api`, `tauri-plugin-<x>` ↔ `@tauri-apps/plugin-<x>`. Both sides pin the minor (`~` in `package.json` and `Cargo.toml`), and `tests/tauri-versions.test.ts` fails when `package.json`, `package-lock.json` and `Cargo.lock` disagree. Bump a crate and its npm package in the same change (`cargo update -p tauri-plugin-x` and `npm install @tauri-apps/plugin-x@~2.N`).
- A local `tauri build` needs no signing key: `bundle.createUpdaterArtifacts` is `false` in `tauri.conf.json`. The release workflow merges [`src-tauri/tauri.updater.conf.json`](../src-tauri/tauri.updater.conf.json) (`--config`), which turns it on, so releases still produce the signed updater bundles. To build them locally: `TAURI_SIGNING_PRIVATE_KEY=… npm run tauri -- build --config src-tauri/tauri.updater.conf.json`.

### Native ONNX Runtime (desktop only)

In the desktop app, models (segmentation, detection, SAM, pathology and foundation encoders; see [COMPUTE.md](COMPUTE.md)) run with ONNX Runtime 1.22 inside the app's own process, on the graphics card where it can (CoreML, DirectML, WebGPU), instead of onnxruntime-web in the WebView ([`src-tauri/src/native_ort.rs`](../src-tauri/src/native_ort.rs), [`src/lib/inference/native-backend.ts`](../src/lib/inference/native-backend.ts)). On Linux, WASM inference of 3-D models grew the WebKitGTK web process until WebKit killed it; natively the model runs on every core with native memory. The WebView keeps the pre- and post-processing and the sliding window, so the masks are the same as in the browser (`tests/native-ort-parity.test.ts`). The worker sends each tile to the main window, which hands it to the `ort_run` command; the session is released after each run, and a worker stopped mid-run has its sessions released by the main window. The PWA and browsers always use onnxruntime-web. SAM, pathology and foundation models run in the WebView in the desktop app too. The status bar says where segmentation models run, and why when not natively.

- *Release builds* (`--no-default-features --features custom-protocol,ort-static`, as in `tauri-release.yml` and `desktop-build-check.yml`) link pyke's prebuilt static ONNX Runtime into the executable. `ort-sys` downloads it when the app is **built**; the installed app downloads nothing and adds no network host. Its licence notices (ONNX Runtime's MIT licence and third-party notices, and the `ort` crate's) ship in the bundle under `licenses/` (`bundle.resources` in `tauri.conf.json`).
- *Dev and source builds* (the default `ort-dynamic` feature) load ONNX Runtime 1.22 or later at run time from `$ORT_DYLIB_PATH`, next to the executable, or the system library path. Without one, segmentation models run in the WebView as in the browser.
- *Fallback.* A GPU provider that cannot start, refuses a model, or fails its first run is left for the CPU provider. If the runtime does not load, or cannot load a given model (an operator it lacks), the model runs in the WebView (WebGPU, WASM as in the browser). A manifest whose `preferredEP` is `wasm` stays in the WebView on the CPU.
- *Refused models.* A model whose tensors point at other files (ONNX external data, anywhere: initializers, sparse initializers, Constant values, subgraphs, local functions, training graphs) is refused before ONNX Runtime loads it, in the page and again in Rust ([`src-tauri/src/onnx_scan.rs`](../src-tauri/src/onnx_scan.rs)): loaded from memory, ONNX Runtime would read those files from disk and the page would get their bytes back. So are models with `ort_config` metadata (session options), ORT-format files, models with a tensor type other than float32, int64, int32, int8, uint8 or bool, and models over 2 GiB; they run in the WebView instead. At most 8 native sessions are open at once, and a new page frees those an earlier page left (`ort_release_all`). Telemetry is off, and no session option names a file (no optimized-model output, no profiling, no custom-operator libraries). Load errors are shown without file paths.

### Desktop app origin (`http://127.0.0.1:26427`)

Release and debug builds serve the frontend from `http://127.0.0.1:26427` (a small server inside the app, [`src-tauri/src/localhost.rs`](../src-tauri/src/localhost.rs)), not from Tauri's default `tauri://localhost`. `tauri dev` keeps the Vite dev server.

**Why.** On macOS, WKWebView does not treat the `tauri://` custom scheme like an http(s) origin. Pages loaded from it were not cross-origin isolated even with COOP/COEP set in `app.security.headers` (so ONNX Runtime ran WASM on one CPU thread), had no `navigator.gpu` (no WebGPU), and OHIF refused the local-study manifest URL (`Only HTTP(S) URLs are allowed for dynamic datasource configuration`), so no local study opened. `http://127.0.0.1` is a potentially trustworthy (secure) origin in WebKit, Chromium and Firefox; served from it with COOP/COEP, the app behaves like the browser build. No Tauri setting makes the custom scheme count as http(s) on macOS (`useHttpsScheme` only affects Windows and Android).

**How.** The app binds the port before it opens its window, then serves the files embedded in the binary: the configured `app.security.headers` (COOP/COEP/CORP) on every response and the configured CSP on HTML documents (the same host list as the web build; `tests/csp.test.ts`). It follows the official `tauri-plugin-localhost` but is TAMIAS's own ~150 lines, because the plugin (2.4) panics on a taken port and on cancelled requests, and serves the TAMIAS page for OHIF routes. The desktop app registers no service worker (its files ship in the app). On macOS, `src-tauri/Info.plist` (merged into the bundle's) sets `NSAppTransportSecurity.NSAllowsLocalNetworking`, so App Transport Security allows the plain-http loopback load explicitly; remote hosts stay HTTPS-only.

**Trade-offs.**

- *Fixed port.* The origin keys localStorage, IndexedDB and OPFS (profiles, settings, crash log). A port chosen at random each launch would lose them, so the port is fixed: 26427, below every OS's ephemeral range.
- *Port taken.* The app retries for about 3 s (an update restart: the old process may still hold it), then falls back to `tauri://localhost` and says so once: one CPU thread, no WebGPU, and profiles saved under the normal origin are not shown in that window. Local studies still open (the manifest URL then uses the placeholder `http://tamias-local.invalid`, answered from memory). The app never loads a page from a port it does not own.
- *Local access.* The server listens on 127.0.0.1 only and answers only requests whose `Host` is `127.0.0.1:26427` or `localhost:26427` (no DNS rebinding from a web page). Any program on the same computer can still read what it serves: the app's own static files, which are public anyway (they are in every release download). Studies, models and results never go through it; they stay in the WebView and, for native inference, in the app's own process (below).
- *IPC.* Tauri treats an http page other than its own `tauri://` / dev URL as remote and refuses its IPC calls. Once the app owns the port it adds, at runtime, a copy of `capabilities/default.json` limited to `http://127.0.0.1:26427` (`remote.urls`), so the updater, process (restart), shell open (GitHub links only) and opener (reveal in folder) permissions keep working; the app's own commands (`take_native_crashes`, the `ort_*` commands below) each have a permission in `src-tauri/permissions/`.
- *Upgrading from 0.16 or earlier.* Earlier desktop versions kept browser storage (profiles, settings, cached models, crash log) under `tauri://localhost`. The new origin starts with empty storage: profiles are recreated and cached models downloaded or loaded again. Files on disk are not affected.

## Option E — systemd service

`/etc/systemd/system/tamias.service`:

```ini
[Unit]
Description=TAMIAS local medical imaging PWA
After=network.target

[Service]
WorkingDirectory=/opt/tamias
Environment=PORT=5180
Environment=HOST=127.0.0.1
ExecStart=/usr/bin/node scripts/serve.mjs
Restart=on-failure
User=tamias

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now tamias
journalctl -u tamias -f          # look for TAMIAS_PORT=…
```

## Configuration (everything overridable)

For Node / Docker / systemd deploys, copy [`.env.example`](../.env.example) → `.env` and edit. The static server reads `process.env` directly, so a `.env` file is optional — every value has a default.

| Knob | Where | Default | Notes |
|---|---|---|---|
| `PORT` | env / `.env` | `5180` | Server walks up to first free port if busy |
| `HOST` | env / `.env` | `0.0.0.0` | Set `127.0.0.1` to bind loopback only |
| `NODE_ENV` | env / `.env` | `production` | Standard Node convention |
| Helm `image.repository` | `values.yaml` | `ghcr.io/ariomoniri/semikap` | Your container registry |
| Helm `image.tag` | `values.yaml` | `latest` | Pin to a release tag in production |
| Helm `replicaCount` | `values.yaml` | `2` | App is stateless; scale freely |
| Helm `ingress.hosts[].host` | `values.yaml` | `tamias.example.com` | Your hostname |
| Helm `autoscaling.enabled` | `values.yaml` | `false` | HPA on CPU |

## Topology

```mermaid
flowchart LR
  Domain[tamias.example.com] -- DNS --> Server[your server IP]
  Server -- :443 --> Proxy[Caddy / Nginx / Ingress]
  Proxy -- :5180 --> TAMIAS[TAMIAS Node server]
  TAMIAS -- serves --> Browser[Clinician browser]
  Browser -. local files .- Disk[(user disk)]
  Browser -. local model .- Disk
```

Every box right of "Browser" is on the user's machine. Bytes never traverse the proxy except for the initial app shell download.

## DICOMweb servers for slide streaming

Pathology streams slides from DICOMweb servers (Open, DICOMweb): only the
frames in view are fetched, from that server only. The public build (GitHub
Pages) offers the IDC public proxy and nothing else. A copy you host yourself
can offer your own servers. They are fixed when the app is built, because the
page's Content-Security-Policy must name every host the page may contact.

Set `TAMIAS_DICOMWEB_SERVERS` to a JSON array before `npm run build`, or put
the array in a file and point `TAMIAS_DICOMWEB_SERVERS_FILE` at it:

```sh
TAMIAS_DICOMWEB_SERVERS='[{"name":"Pathology archive","url":"https://pacs.example.org/dicom-web"}]' npm run build
```

- `url` is the DICOMweb root (the part before `/studies`). It must use
  `https://` (`http://` only for `localhost` or `127.0.0.1`) and hold no user
  name, password, query or fragment. At most 20 servers; `name` is 1 to 60
  characters.
- The build adds each server's origin to `connect-src` of the CSP in
  `index.html`, and changes no other directive. Check it in
  `dist/index.html`. A list that fails the checks stops the build.
- The servers must answer CORS requests from the app's origin
  (`Access-Control-Allow-Origin`) for `GET` on `/studies/.../metadata`,
  `/frames/...` and QIDO-RS `/series`, with the `Accept` header allowed.
  Under the app's cross-origin isolation (COEP `require-corp`), a CORS answer
  is enough.
- Servers that need a sign-in are not supported yet: put them behind a proxy
  on your network that adds the credentials, and list the proxy.
- Docker: `docker build --build-arg TAMIAS_DICOMWEB_SERVERS='[...]' .` (the
  Dockerfile's build stage declares the argument).

The desktop app needs none of this: there, **Add a server** asks the user in a
dialog of the operating system, and the allowed servers are kept per profile
in `dicomweb-servers.json` in the app's config folder. The app's asset server
adds their origins to `connect-src` from the next page load.

