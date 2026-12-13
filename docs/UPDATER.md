# Auto-updates

The TAMIAS desktop app self-updates. On launch (and every 6 hours after) it checks `https://github.com/ArioMoniri/semikap/releases/latest/download/latest.json`. When a newer **signed** bundle is published, the in-app toast offers a one-click "Install update" that downloads, verifies, and relaunches.

This is the same pattern Sparkle popularised on macOS, implemented via Tauri's official updater plugin so it works identically on macOS, Windows, and Linux.

## How it works

```mermaid
flowchart LR
  App[installed app<br/>Tauri WebView] -- /releases/latest/<br/>download/latest.json --> Releases[GitHub Releases]
  Releases -- TAMIAS_x64.dmg.sig<br/>TAMIAS_x64.msi.sig<br/>tamias_amd64.AppImage.sig<br/>latest.json (signed) --> App
  App -- verify Ed25519 sig<br/>install + relaunch --> Done[on the new version]

  Push[branch push of<br/>.github/release-tag] --> TagWf[tag-release.yml<br/>creates vX.Y.Z]
  TagWf -- workflow_dispatch --> Action[tauri-release.yml]
  Action -- build + sign + publish --> Releases
```

## From zero on a brand-new machine

If you've only ever interacted with the repo through the GitHub web UI and have nothing on disk yet, this is the full sequence. **Run every command in your local terminal**, not in the browser.

### Prerequisites (install once)

| Tool | Why | macOS install | Windows install | Linux install |
|---|---|---|---|---|
| **Git** | clone the repo | `brew install git` | [git-scm.com](https://git-scm.com/download/win) | `sudo apt install git` |
| **Node 22.13+** | run scripts, build app | `brew install node@22` | [nodejs.org LTS](https://nodejs.org/) | `nvm install 22` |
| **gh** (optional) | CLI for adding GitHub secrets | `brew install gh` | `winget install GitHub.cli` | `sudo apt install gh` |

Verify:

```sh
git --version    # 2.x
node --version   # v22.13 or newer
npm --version    # 10.x
```

### Step 1 — Clone the repo locally

Pick a directory you want the code to live in (e.g. `~/code`):

```sh
mkdir -p ~/code && cd ~/code
git clone https://github.com/ArioMoniri/semikap.git
cd semikap
```

You should now see the project files (`package.json`, `src/`, `docs/`, etc.) when you run `ls`.

### Step 2 — Install dependencies

```sh
npm ci
```

(Takes a minute or two on first run.)

### Step 3 — Generate the updater signing keypair

```sh
node scripts/init-updater.mjs
```

The script will:
1. Prompt you for a password (use a strong one, store it in a password manager).
2. Write `tauri-signing.key` to the current directory (this is `.gitignore`-d — it must NEVER be committed).
3. Patch `src-tauri/tauri.conf.json` with the matching public key.
4. Print the two GitHub secret names you'll add in the next step.

### Step 4 — Add the GitHub Actions secrets

You need to add the secrets the workflow uses to sign each release. Two options:

**Option A — via the web UI** (no extra CLI needed):
1. Open `https://github.com/ArioMoniri/semikap/settings/secrets/actions` in your browser.
2. Click **New repository secret**.
3. Name: `TAURI_SIGNING_PRIVATE_KEY`. Value: paste the **entire contents** of `tauri-signing.key` (open it in a text editor, copy everything).
4. Click **Add secret**.
5. Click **New repository secret** again. Name: `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Value: the password you set in Step 3.
6. Click **Add secret**.

**Option B — via `gh` CLI** (faster):

```sh
gh auth login                                                  # if not already
gh secret set TAURI_SIGNING_PRIVATE_KEY < tauri-signing.key
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD               # paste password when prompted
```

### Step 5 — Commit the public-key change

The public key was written into `src-tauri/tauri.conf.json` in Step 3 — that's safe to commit.

```sh
git add src-tauri/tauri.conf.json
git commit -m "chore: embed updater public key"
git push
```

### Step 6 — (Optional but recommended) Move the private key out of the repo dir

```sh
mv tauri-signing.key ~/.tamias-signing.key   # or anywhere outside the repo
```

You don't need it on disk anymore for normal releases — CI uses the GitHub secret. Keep a backup in a password manager / vault in case you ever need to re-publish a release manually.

### Step 7 — Cut your first release

Follow [Cutting a release](#cutting-a-release) below. Every later release works the same way.

---

## One-time maintainer setup (~2 minutes)

```sh
node scripts/init-updater.mjs
```

This generates an Ed25519 keypair via Tauri's official `signer generate`, writes the **public** key into `src-tauri/tauri.conf.json` (commit it — public keys are safe to publish), and leaves the **private** key in `tauri-signing.key` (which is `.gitignore`-d).

Then add two GitHub Actions secrets to the repo:

| Secret | Value |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | Contents of `tauri-signing.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | The password you set during generation |

Commit the public-key change and push. Done.

## Cutting a release

A release needs no local machine: one commit on `claude/modest-meitner-wf8k6h` or `main` starts
everything, and the release is published and marked latest at the end without anyone clicking
Publish.

### The version rule

The new version must be **above the latest published release**. Installed apps only install a
strictly higher version, so a lower one marked latest would leave every newer install without
updates. The workflows refuse such a release (see [Safety checks](#safety-checks)).

The latest published release is v0.16.2 (built from an earlier line), while this line is at 0.15.0.
So the next release from this line is **0.17.0**: `scripts/release.mjs patch` (0.15.1) and
`scripts/release.mjs minor` (0.16.0) give versions the workflows refuse.

### Steps

1. **The release commit.** In one commit, pushed to (or merged into) `claude/modest-meitner-wf8k6h`
   or `main`:
   - set the version in `package.json`, `package-lock.json` (its top-level `version` and
     `packages[""].version`), `src-tauri/Cargo.toml`, the `tamias` entry in `src-tauri/Cargo.lock`
     and `src-tauri/tauri.conf.json`;
   - in `CHANGELOG.md`, rename `## [Unreleased]` to `## [X.Y.Z] — <short title>` and add a new,
     empty `## [Unreleased]` above it. The release notes are this section, so write it for users;
   - set the first line of `.github/release-tag` to `vX.Y.Z`.
2. **The tag.** The push changes `.github/release-tag`, which starts
   [`tag-release.yml`](../.github/workflows/tag-release.yml). It checks the tag against
   `package.json` and the latest published release, creates the annotated tag `vX.Y.Z` at the
   pushed commit and starts the desktop release on that tag. (A tag pushed with the workflow's
   own token starts no workflow by itself; a `workflow_dispatch` sent with it does.)
3. **The desktop release.** [`tauri-release.yml`](../.github/workflows/tauri-release.yml) runs:
   - `guard`: refuses anything but a `vX.Y.Z` tag that matches `package.json` and is above the
     latest published release;
   - `create-draft`: one draft release for the tag;
   - `build`: installers for macOS arm64, macOS x64, Linux x64 and Windows x64. Each updater
     bundle is signed with the private key from the GitHub secret. `tauri.conf.json` has
     `bundle.createUpdaterArtifacts: false`; the workflow passes
     `--config src-tauri/tauri.updater.conf.json`, which turns it on for the release build only;
   - `alias-assets`: un-drafts the release without marking it latest (the following `gh release`
     commands cannot see drafts), writes the notes from the CHANGELOG section, adds
     version-less copies of the installers (`Tamias_aarch64.dmg` and so on), builds `latest.json`
     from the `.sig` files fetched by asset id, and attaches the smoke-test kit;
   - `publish`: checks the guard again, requires `latest.json` on the release, writes the notes
     plus a download table, marks the release latest and deletes any other draft release.

   From then on `releases/latest/download/latest.json` serves the new version, and every
   installed app offers the update on its next check (at launch, then every 6 hours).

If step 2 could not start the desktop release, start it by hand: **Actions → Desktop release →
Run workflow**, and pick the tag (not a branch) under "Use workflow from".

### From a local machine

`node scripts/release.mjs X.Y.Z` still works: it bumps the version files (not
`package-lock.json` or the CHANGELOG), commits, tags and pushes. A tag pushed with your own
credentials starts `tauri-release.yml` directly, and the same guard and publish job apply. It
refuses to run off `main` unless you pass `--any-branch`.

### Moving a tag

If a release failed before it was finished, fix the problem in a new commit and add a line
`retag` to `.github/release-tag` in the same push. `tag-release.yml` then deletes the unfinished
release and moves the tag to the new commit. It refuses once the release has `latest.json`: a
finished release is never rewritten; cut the next version instead.

### Safety checks

- `tag-release.yml` only runs for pushes to `claude/modest-meitner-wf8k6h` and `main` that change
  `.github/release-tag`. If the tag already exists (and there is no `retag` line), it does
  nothing. The file names v0.15.0 until the next release commit, so it does nothing today.
- `tauri-release.yml` runs nothing past `guard` unless it runs for a `vX.Y.Z` tag that equals
  `package.json`'s version and is above the latest published release (or is that release, for a
  re-run). `publish` checks again right before marking latest.
- The notes backfill ([`release-notes.yml`](../.github/workflows/release-notes.yml)) only runs by
  hand. It rewrites the notes of every published `vX.Y.Z` release from its CHANGELOG section and
  deletes draft releases. Releases without a section (v0.3.0, v0.4.0, v0.5.1) get a pointer to
  the CHANGELOG instead.
- Pull requests that change `src-tauri/` run
  [`desktop-build-check.yml`](../.github/workflows/desktop-build-check.yml): a release-profile
  build on all four targets plus `cargo test`, nothing published.

## Local builds and debug builds

- **No key needed locally.** With `createUpdaterArtifacts` off in `tauri.conf.json`, `npm run desktop:build` (or `npm run tauri -- build --debug`) produces the `.app` / installers and exits 0 without `TAURI_SIGNING_PRIVATE_KEY`. Earlier, a local build made the bundle and then failed with `A public key has been found, but no private key`.
- **Signed updater bundles locally** (to test an update end to end): `TAURI_SIGNING_PRIVATE_KEY="$(cat tauri-signing.key)" TAURI_SIGNING_PRIVATE_KEY_PASSWORD=… npm run tauri -- build --config src-tauri/tauri.updater.conf.json`.
- **Debug builds never check for updates.** The shell tells the page it is a debug build (`window.__TAMIAS_DESKTOP__.debugBuild`); the 6-hourly check and **Settings → About → Check for updates** then make no request (About says so). A debug build is never the published version, so every check would otherwise offer the latest release, and installing it would replace the build under test.
- **Versions.** The Tauri CLI stops with `Found version mismatched Tauri packages` when an npm `@tauri-apps/*` package and its crate differ in major.minor. Both lock files are committed and `tests/tauri-versions.test.ts` checks them; see [DEPLOY.md → Reproducible desktop builds](DEPLOY.md#reproducible-desktop-builds).

## Rotating the signing key

Re-run `node scripts/init-updater.mjs` after deleting `tauri-signing.key`. **Existing installs trust only the old public key**, so rotating means existing users must do a manual re-install once. Avoid rotating unless the private key has been compromised.

## Security notes

- The private key never leaves CI; it's mounted into the action only at sign time.
- Each installer includes a sidecar `*.sig` file; the in-app updater rejects any download whose signature doesn't verify against the embedded public key.
- The updater itself only follows the GitHub Releases URL configured in `src-tauri/tauri.conf.json`. Change the endpoint there if you want to host the manifest somewhere else (your own server, S3, etc.).
- Update checks are HTTPS-only.

## Browser PWA updates

The in-browser PWA uses the standard service-worker update mechanism (no signing — the source is the host you deployed on). When a new build is detected, the same toast offers a one-click reload. Background update polling: 60 minutes.
