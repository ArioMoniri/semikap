# Auto-updates

The TAMIAS desktop app self-updates. On launch (and every 6 hours after) it checks `https://github.com/ArioMoniri/semikap/releases/latest/download/latest.json`. When a newer **signed** bundle is published, a one-line banner above the status bar says "TAMIAS x.y.z is available" with **What's new**, **Install and restart** and **Later**, and the status bar shows "Update available" (nothing is downloaded until you install). "Later" puts off that version only (kept across restarts); a newer version brings the banner back. **What's new** opens **Settings → About → Updates**: this version and the new one, the release notes from the release, the download's progress, and a plain error with **Try again** if it fails. Install downloads, verifies the signature, installs and relaunches. When a study or slide work is open, Install first opens the status bar's dialog, which says what restarting closes.

This is the same pattern Sparkle popularised on macOS, implemented via Tauri's official updater plugin so it works identically on macOS, Windows, and Linux.

## How it works

```mermaid
flowchart LR
  App[installed app<br/>Tauri WebView] -- /releases/latest/<br/>download/latest.json --> Releases[GitHub Releases]
  Releases -- latest.json + Tamias_aarch64.app.tar.gz / Tamias_x64.app.tar.gz /<br/>Tamias_X.Y.Z_amd64.AppImage / Tamias_X.Y.Z_x64-setup.exe<br/>with their .sig files --> App
  App -- verify Ed25519 sig<br/>install + relaunch --> Done[on the new version]

  Push[branch push of<br/>.github/release-tag] --> TagWf[tag-release.yml<br/>creates vX.Y.Z]
  TagWf -- workflow_dispatch --> Action[tauri-release.yml<br/>build, sign, attach]
  Action -- public, not latest --> Releases
  Person[person checks the release] --> Publish[release-publish.yml<br/>confirm: vX.Y.Z]
  Publish -- mark latest --> Releases
```

The updater bundles are the macOS `.app.tar.gz`, the Linux AppImage and the Windows NSIS
`setup.exe`. **`.deb`, `.rpm` and `.msi` installs are never updated automatically**: their users
install each new version by hand.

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

A release needs no local machine. One commit on `claude/modest-meitner-wf8k6h` (and on `main`,
once these workflows are on `main`; GitHub runs the copy on the pushed branch) builds, signs and
attaches the release. It is then public but **not latest**: installed apps are not offered it
until a person checks it and runs **Publish release (mark latest)**. That run is the inspection
point.

### The version rule

The new version must be **above the latest published release**. Installed apps only install a
strictly higher version, so a lower one marked latest would leave every newer install without
updates. The workflows refuse such a release (see [Safety checks](#safety-checks)).

The latest published release is v0.16.2 (built from an earlier line), while this line is at 0.15.0.
So the next release from this line is **0.17.0**: `scripts/release.mjs patch` (0.15.1) and
`scripts/release.mjs minor` (0.16.0) give versions the workflows refuse.

### Steps

1. **The release commit.** In one commit, pushed to (or merged into) `claude/modest-meitner-wf8k6h`:
   - set the version in `package.json`, `package-lock.json` (its top-level `version` and
     `packages[""].version`), `src-tauri/Cargo.toml`, the `tamias` entry in `src-tauri/Cargo.lock`
     and `src-tauri/tauri.conf.json`. All six must equal the tag, or every workflow refuses;
   - in `CHANGELOG.md`, rename `## [Unreleased]` to `## [X.Y.Z] — <short title>` and add a new,
     empty `## [Unreleased]` above it. The release notes are this section, so write it for users,
     and keep it short: GitHub refuses release notes over 125,000 characters, and the workflows
     refuse anything over 120,000 before building. Move the long developer detail elsewhere;
   - set the first line of `.github/release-tag` to `vX.Y.Z`.
2. **The tag.** The push changes `.github/release-tag`, which starts
   [`tag-release.yml`](../.github/workflows/tag-release.yml). It runs the same guard as the
   desktop release (below), creates the annotated tag `vX.Y.Z` at the pushed commit and starts
   the desktop release on that tag. (A tag pushed with the workflow's own token starts no
   workflow by itself; a `workflow_dispatch` sent with it does.)
3. **The desktop release.** [`tauri-release.yml`](../.github/workflows/tauri-release.yml) runs:
   - `guard`: see [Safety checks](#safety-checks);
   - `create-draft`: creates a draft release for the tag, or reuses the release the tag already
     has (a re-run; the guard has made sure it is not a finished one);
   - `build`: installers for macOS arm64, macOS x64, Linux x64 and Windows x64. Each updater
     bundle is signed with the private key from the GitHub secret. `tauri.conf.json` has
     `bundle.createUpdaterArtifacts: false`; the workflow passes
     `--config src-tauri/tauri.updater.conf.json`, which turns it on for the release build only;
   - `alias-assets`: un-drafts the release without marking it latest (the following `gh release`
     commands cannot see drafts), writes the notes from the CHANGELOG section, adds
     version-less copies of the installers (`Tamias_aarch64.dmg` and so on), attaches the
     smoke-test kit, then builds `latest.json` from the `.sig` files fetched by asset id. It
     fails, instead of attaching it, unless `latest.json` has exactly the four platforms, each
     signed and pointing at an asset of this release.

   **From the un-draft on, the release is public.** If anything after it fails, the release
   stays public, unfinished and not latest; a re-run, or a new commit with `retag` (below),
   replaces it. Installed apps are not affected: they keep the current latest release.
4. **Check, then publish.** Look at the release: the assets, the notes, `latest.json`; install a
   bundle if you like. Then run **Actions → Publish release (mark latest) → Run workflow**, with
   "Use workflow from" set to the tag `vX.Y.Z` (not a branch) and `confirm` set to `vX.Y.Z`.
   [`release-publish.yml`](../.github/workflows/release-publish.yml) checks the guard again
   (version files, highest published release, exactly one published release for the tag, with
   `latest.json`), downloads `latest.json` and checks it again, writes the notes plus a download
   table, marks the release latest and deletes stale drafts (only `vX.Y.Z` drafts at or below
   this version, never this tag's and never drafts of other kinds).

   From then on `releases/latest/download/latest.json` serves the new version, and every
   installed app (except `.deb`/`.rpm`/`.msi` installs) offers the update on its next check (at
   launch, then every 6 hours).

If step 2 could not start the desktop release, start it by hand: **Actions → Desktop release →
Run workflow**, and pick the tag (not a branch) under "Use workflow from".

### Before the first publish: the workflows must be on `main` (owner)

GitHub only offers **Run workflow** for workflow files that exist on the default branch, `main`.
Today `main` has only `ci.yml`, `tauri-release.yml` and the two `validate-*` workflows. So
`release-publish.yml` and the notes backfill (`release-notes.yml`) must reach `main` before the
first 0.17.0 publish; bringing them there is an owner step. Until then a cut release stays
public and not latest: it fails safe, and installed apps keep updating from v0.16.2.

### The `release` environment (owner, one-time)

The `build` job and the publish workflow name the environment `release`. Until it exists, GitHub
creates it on first use with no protection, and the only human step is the publish run above.
To make it a real gate, in **Settings → Environments → New environment** create `release` and:

- add a required reviewer (the owner);
- under deployment branches and tags, allow only tags matching `v*`;
- move the secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` from the
  repository secrets into the environment. A workflow on an unreviewed commit then cannot sign,
  and every build and every publish waits for the reviewer.

### From a local machine

`node scripts/release.mjs X.Y.Z` bumps the version files (all six above, not the CHANGELOG),
commits, tags and pushes. A tag pushed with your own credentials starts `tauri-release.yml`
directly; the same guard applies, and the publish step (4) is still needed. It refuses to run
off `main` unless you pass `--any-branch`; the guard refuses a tag that is not on
`claude/modest-meitner-wf8k6h` or `main`.

### Moving a tag

If a release failed before it was finished (no `latest.json`), fix the problem in a new commit
and add a line `retag` to `.github/release-tag` in the same push. `tag-release.yml` then
deletes the unfinished releases for the tag and moves the tag to the new commit. Once the
release has `latest.json` the guard refuses to move or rebuild it; to replace a finished but
unpublished release, delete it by hand in the GitHub UI, or cut the next version.

### Safety checks

- `tag-release.yml` only runs for pushes to `claude/modest-meitner-wf8k6h` and `main` that change
  `.github/release-tag`. If the tag already exists (and there is no `retag` line), it does
  nothing. The file names v0.15.0 until the next release commit, so it does nothing today.
- The guard (`scripts/release/release_guard.py build`, in `tag-release.yml` and as the first job
  of `tauri-release.yml`) refuses unless:
  - the run is for a tag matching `vX.Y.Z` (no leading zeros);
  - the tag's commit is on `claude/modest-meitner-wf8k6h` or `main`;
  - `package.json`, `package-lock.json` (both fields), `src-tauri/tauri.conf.json`,
    `src-tauri/Cargo.toml` and the `tamias` entry in `src-tauri/Cargo.lock` all equal the tag;
  - the release list could be read and holds at least one published `vX.Y.Z` release;
  - the tag has no finished release (published with `latest.json`) and is above the latest
    published release, or equal to it only while that release is unfinished (a re-run);
  - the notes are at most 120,000 characters.
- Nothing in `tauri-release.yml` marks a release latest. Only the hand-run publish workflow
  does, after its own checks and the typed confirmation.
- The repo's Python scripts (`scripts/release/*.py`) run only in steps that hold no token: a
  clean environment (`env -i`), and checkouts without stored git credentials (tag-release
  passes its token to `git push` itself). They get data that an earlier step fetched with
  `gh`, and every id they hand back is checked again against the API in the step that acts
  on it; `latest.json` is attached only if its hash is the one built before the check ran.
  This is not a sandbox: GitHub's runners give every step `sudo`, so a hostile change to these
  scripts on a reviewed branch could still reach a token. Review of that branch and the
  `release` environment are the controls.
- The release run checks that the tag still points at the commit it builds, when it creates
  the release (created with that commit as `target_commitish`) and again before it attaches
  `latest.json`; a retag in between fails the old run instead of mixing two commits.
- All four release workflows run their shell steps with `bash -eo pipefail`: a failed API
  call stops the job instead of reading as "no releases".
- One release run at a time: `tag-release.yml`, `tauri-release.yml`, `release-publish.yml` and
  the notes backfill share the concurrency group `tauri-release`. GitHub keeps at most one run
  waiting in a group: **a newer waiting run cancels an older waiting one**. So a publish that
  is waiting behind a build can be cancelled by a build or backfill queued after it; check
  that the publish ran, and run it again if it was cancelled.
- The notes backfill ([`release-notes.yml`](../.github/workflows/release-notes.yml)) only runs by
  hand, with `confirm` = `rewrite all release notes`. It saves the current notes as an artifact,
  rewrites the notes of every published `vX.Y.Z` release from its CHANGELOG section, and deletes
  `vX.Y.Z` drafts at or below the latest published version. Releases without a section (v0.3.0,
  v0.4.0, v0.5.1) get a pointer to the CHANGELOG instead.
- Pull requests that change `src-tauri/` run
  [`desktop-build-check.yml`](../.github/workflows/desktop-build-check.yml): a release-profile
  build on all four targets plus `cargo test`, nothing published. Run by hand with `bundle`
  ticked, it also bundles with the updater config, signed with a key generated in the job, and
  checks the four updater bundle names.
- `tauri-apps/tauri-action` is pinned to a commit.
- Not covered, two ways around all of this through older workflow files:
  - Running **Desktop release** by hand on an old tag (for example
    `gh workflow run tauri-release.yml --ref v0.16.1`) runs that tag's own workflow file. On
    v0.16.0 to v0.16.2 that file sets `make_latest=true` with no environment and no version
    check, so it could roll "latest" back to an older version.
  - The branch `claude/gifted-einstein-o3jzg1` (the v0.16.2 line) has its own
    `tag-release.yml`, with no branch filter: a push there that changes its
    `.github/release-tag` (with a matching version bump) creates a tag, and running Desktop
    release on that tag runs the v0.16.2 workflow, which publishes and marks latest without a
    human step.

  Both need the signing secrets: the v0.16.x builds fail without the key, and their publish
  job only runs after the builds. Creating the `release` environment and moving
  `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` into it (above) closes
  both, because the old files name no environment and so cannot read the secrets.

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

The in-browser PWA uses the standard service-worker update mechanism (no signing — the source is the host you deployed on). When a new build is detected it is downloaded and waits: a banner says "A new version of the web app is ready" with **Reload** and **Later**, the status bar shows "Update ready", and the page reloads only when you press Reload (or "Reload now" in the status bar's dialog, which says what a reload closes), never by itself (a reload closes the open study or slide). With every tab closed, the next visit starts on the new build. If another tab applied the update, this tab's status bar says "Out of date" and asks for a reload (its old files are gone). If a build throws while it renders, "Reload app" on the error screen first lets a waiting build take over, and with none waiting asks the server once, so a fixed build replaces a broken one. Background update polling: 60 minutes.
