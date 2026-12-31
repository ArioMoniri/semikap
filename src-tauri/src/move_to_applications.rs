// Offer to move the Mac app to Applications on first launch (#312).
//
// Run from the disk image, from Downloads (where macOS runs a downloaded,
// quarantined app from a random read-only copy: App Translocation) or from
// any other folder, TAMIAS cannot install its own updates and is not where
// people look for it. At launch the app then asks once, in a native dialog
// (the web view's `window.confirm` does not show in the macOS app, #234):
// "Move to Applications" or "Not now".
//
//  - Move: the bundle is copied with `ditto` (it keeps the code signature,
//    the extended attributes and the quarantine flag: TAMIAS has never
//    removed quarantine, so this does not either) to a temporary name in
//    /Applications, or in ~/Applications when /Applications is not writable,
//    and renamed into place, so a failed copy never leaves a half-written
//    app. A copy already there of the same or a newer version is opened
//    instead. A small helper waits for this process to quit, opens the new
//    copy and, when the old one ran from a disk image, ejects that image.
//  - Not now: remembered in the app's config folder; never asked again.
//
// Never on Windows or Linux, and never in a development build. The path
// checks and the choice of folder are plain functions, tested below; only
// `offer` (macOS) touches the dialog, the file system and other processes.

// Only the macOS app calls these; elsewhere they are built for the tests.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::path::{Component, Path, PathBuf};

/// Where the running bundle is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// Under /Applications or ~/Applications: nothing to offer.
    Applications,
    /// Under /Volumes/…: a mounted disk image (or another disk).
    Volume,
    /// A quarantined app macOS runs from a random read-only copy under
    /// /private/var/folders/…/AppTranslocation/… (opened from Downloads).
    Translocated,
    /// Under ~/Downloads, not translocated.
    Downloads,
    Other,
}

/// The `.app` bundle that holds the executable (…/Tamias.app/Contents/MacOS/tamias).
pub fn bundle_of(exe: &Path) -> Option<PathBuf> {
    exe.ancestors()
        .skip(1)
        .find(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("app")))
        .map(Path::to_path_buf)
}

fn is_translocated(path: &Path) -> bool {
    (path.starts_with("/private/var/folders") || path.starts_with("/var/folders"))
        && path
            .components()
            .any(|c| c == Component::Normal("AppTranslocation".as_ref()))
}

pub fn classify(bundle: &Path, home: Option<&Path>) -> Source {
    let under_home = |dir: &str| home.is_some_and(|h| bundle.starts_with(h.join(dir)));
    if bundle.starts_with("/Applications") || under_home("Applications") {
        Source::Applications
    } else if is_translocated(bundle) {
        Source::Translocated
    } else if bundle.starts_with("/Volumes") {
        Source::Volume
    } else if under_home("Downloads") {
        Source::Downloads
    } else {
        Source::Other
    }
}

/// Ask only from outside Applications, never after "Not now", never in a development build.
pub fn should_offer(source: Source, declined: bool, dev_build: bool) -> bool {
    !dev_build && !declined && source != Source::Applications
}

/// /Applications when this user may write there, else ~/Applications (made if missing).
pub fn target_dir(system_writable: bool, home: Option<&Path>) -> Option<PathBuf> {
    if system_writable {
        Some(PathBuf::from("/Applications"))
    } else {
        home.map(|h| h.join("Applications"))
    }
}

/// The mounted volume a bundle under /Volumes is on: /Volumes/<name>.
pub fn volume_of(bundle: &Path) -> Option<PathBuf> {
    let mut parts = bundle.components();
    match (parts.next(), parts.next(), parts.next()) {
        (Some(Component::RootDir), Some(Component::Normal(v)), Some(Component::Normal(name))) if v == "Volumes" => {
            Some(Path::new("/Volumes").join(name))
        }
        _ => None,
    }
}

/// Is `volume` the mount point of a disk image, as `hdiutil info` lists them
/// (one line per partition: device, type, mount point, separated by tabs)?
/// Only a disk image is ejected after the move, never another disk.
pub fn is_disk_image_mount(hdiutil_info: &str, volume: &Path) -> bool {
    hdiutil_info
        .lines()
        .filter_map(|line| line.rsplit('\t').next())
        .any(|mount| Path::new(mount.trim()) == volume)
}

/// CFBundleShortVersionString from a bundle's Info.plist (XML).
pub fn bundle_version(info_plist: &str) -> Option<String> {
    let after_key = info_plist.split("<key>CFBundleShortVersionString</key>").nth(1)?;
    let value = after_key.trim_start().strip_prefix("<string>")?;
    Some(value.split("</string>").next()?.trim().to_string())
}

/// Is version `a` the same as or newer than `b` (dotted numbers; anything else compares as 0)?
pub fn same_or_newer(a: &str, b: &str) -> bool {
    let parts = |v: &str| -> Vec<u64> {
        v.split(['.', '-', '+'])
            .take(3)
            .map(|p| p.parse().unwrap_or(0))
            .collect()
    };
    let (mut x, mut y) = (parts(a), parts(b));
    x.resize(3, 0);
    y.resize(3, 0);
    x >= y
}

/// The helper that runs after this process quits: wait for `pid` to end,
/// open the copy at `app`, and eject the disk image at `volume` if there is one.
pub fn relaunch_command(pid: u32, app: &Path, volume: Option<&Path>) -> Vec<String> {
    let script = "while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; \
                  /usr/bin/open -n \"$2\"; \
                  if [ -n \"$3\" ]; then sleep 2; /usr/bin/hdiutil detach -quiet \"$3\"; fi";
    vec![
        "/bin/sh".to_string(),
        "-c".to_string(),
        script.to_string(),
        "sh".to_string(),
        pid.to_string(),
        app.to_string_lossy().into_owned(),
        volume.map(|v| v.to_string_lossy().into_owned()).unwrap_or_default(),
    ]
}

/// The file that says "Not now" was chosen.
pub const DECLINED_FILE: &str = "move-to-applications-declined";

#[cfg(target_os = "macos")]
pub use mac::offer;

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use std::fs;
    use std::process::{Command, Stdio};
    use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};
    use tauri::{AppHandle, Manager};

    const MOVE: &str = "Move to Applications";
    const NOT_NOW: &str = "Not now";

    /// A native alert, shown by the main thread (AppKit's rule) and waited for on this one.
    /// As tauri-plugin-dialog shows its messages.
    fn alert(app: &AppHandle, level: MessageLevel, title: String, text: String, buttons: MessageButtons) -> MessageDialogResult {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let shown = app.run_on_main_thread(move || {
            let pending = AsyncMessageDialog::new()
                .set_level(level)
                .set_title(title)
                .set_description(text)
                .set_buttons(buttons)
                .show();
            std::thread::spawn(move || {
                let _ = tx.send(tauri::async_runtime::block_on(pending));
            });
        });
        if shown.is_err() {
            return MessageDialogResult::Cancel;
        }
        rx.recv().unwrap_or(MessageDialogResult::Cancel)
    }

    fn writable(dir: &Path) -> bool {
        let probe = dir.join(format!(".tamias-write-check-{}", std::process::id()));
        match fs::write(&probe, b"") {
            Ok(()) => {
                let _ = fs::remove_file(&probe);
                true
            }
            Err(_) => false,
        }
    }

    fn run(cmd: &str, args: &[&std::ffi::OsStr]) -> bool {
        Command::new(cmd)
            .args(args)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }

    fn signature_ok(app: &Path) -> bool {
        run("/usr/bin/codesign", &["--verify".as_ref(), "--deep".as_ref(), "--strict".as_ref(), app.as_os_str()])
    }

    fn version_of(app: &Path) -> Option<String> {
        bundle_version(&fs::read_to_string(app.join("Contents/Info.plist")).ok()?)
    }

    /// Copy `bundle` into `dir` under its own name, through a temporary name. Returns the new copy.
    fn copy_into(bundle: &Path, dir: &Path) -> Result<PathBuf, String> {
        let name = bundle.file_name().ok_or("no bundle name")?;
        let dest = dir.join(name);
        if dest.exists() {
            if let (Some(there), Some(here)) = (version_of(&dest), version_of(bundle)) {
                // The same or a newer TAMIAS is already there: open that one.
                if same_or_newer(&there, &here) {
                    return Ok(dest);
                }
            }
        }
        fs::create_dir_all(dir).map_err(|e| format!("could not make {}: {e}", dir.display()))?;
        let pid = std::process::id();
        let tmp = dir.join(format!(".{}.moving-{pid}", name.to_string_lossy()));
        let _ = fs::remove_dir_all(&tmp);
        // ditto keeps the signature, extended attributes and quarantine.
        if !run("/usr/bin/ditto", &[bundle.as_os_str(), tmp.as_os_str()]) || (signature_ok(bundle) && !signature_ok(&tmp)) {
            let _ = fs::remove_dir_all(&tmp);
            return Err("the copy could not be made or checked".to_string());
        }
        let old = dir.join(format!(".{}.old-{pid}", name.to_string_lossy()));
        let replaced = dest.exists();
        if replaced {
            fs::rename(&dest, &old).map_err(|e| {
                let _ = fs::remove_dir_all(&tmp);
                format!("the older copy could not be replaced: {e}")
            })?;
        }
        if let Err(e) = fs::rename(&tmp, &dest) {
            if replaced {
                let _ = fs::rename(&old, &dest);
            }
            let _ = fs::remove_dir_all(&tmp);
            return Err(format!("the copy could not be put in place: {e}"));
        }
        if replaced {
            let _ = fs::remove_dir_all(&old);
        }
        Ok(dest)
    }

    fn hdiutil_info() -> String {
        Command::new("/usr/bin/hdiutil")
            .arg("info")
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default()
    }

    /// At launch (from `setup`): ask once, and move and reopen on yes.
    pub fn offer(app: &AppHandle) {
        if tauri::is_dev() || cfg!(debug_assertions) {
            return;
        }
        let Some(bundle) = std::env::current_exe().ok().as_deref().and_then(bundle_of) else {
            return;
        };
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let source = classify(&bundle, home.as_deref());
        let Ok(config) = app.path().app_config_dir() else {
            return;
        };
        let declined = config.join(DECLINED_FILE);
        if !should_offer(source, declined.exists(), false) {
            return;
        }
        let app = app.clone();
        // The dialog waits for an answer: not on the main thread, which shows it.
        std::thread::spawn(move || {
            let answer = alert(
                &app,
                MessageLevel::Info,
                "Move TAMIAS to Applications?".to_string(),
                "TAMIAS is not in your Applications folder. In Applications it can install its own updates and stays where you expect to find it.".to_string(),
                MessageButtons::OkCancelCustom(MOVE.to_string(), NOT_NOW.to_string()),
            );
            let yes = matches!(&answer, MessageDialogResult::Custom(label) if label == MOVE) || answer == MessageDialogResult::Ok;
            if !yes {
                let _ = fs::create_dir_all(&config);
                let _ = fs::write(&declined, b"Not now\n");
                return;
            }
            let Some(dir) = target_dir(writable(Path::new("/Applications")), home.as_deref()) else {
                return;
            };
            match copy_into(&bundle, &dir) {
                Ok(dest) => {
                    let volume = match source {
                        Source::Volume => volume_of(&bundle).filter(|v| is_disk_image_mount(&hdiutil_info(), v)),
                        _ => None,
                    };
                    let cmd = relaunch_command(std::process::id(), &dest, volume.as_deref());
                    let spawned = {
                        use std::os::unix::process::CommandExt;
                        Command::new(&cmd[0])
                            .args(&cmd[1..])
                            .stdin(Stdio::null())
                            .stdout(Stdio::null())
                            .stderr(Stdio::null())
                            .process_group(0)
                            .spawn()
                    };
                    if spawned.is_ok() {
                        app.exit(0);
                    }
                }
                Err(why) => {
                    alert(
                        &app,
                        MessageLevel::Warning,
                        "TAMIAS was not moved".to_string(),
                        format!("TAMIAS could not be moved: {why}. You can drag it to Applications in Finder."),
                        MessageButtons::Ok,
                    );
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "/Users/ada";
    fn src(p: &str) -> Source {
        classify(Path::new(p), Some(Path::new(HOME)))
    }

    #[test]
    fn finds_the_bundle_of_the_executable() {
        assert_eq!(
            bundle_of(Path::new("/Volumes/Tamias/Tamias.app/Contents/MacOS/tamias")),
            Some(PathBuf::from("/Volumes/Tamias/Tamias.app"))
        );
        assert_eq!(bundle_of(Path::new("/usr/local/bin/tamias")), None);
        // The executable itself is never taken for the bundle.
        assert_eq!(bundle_of(Path::new("/tmp/odd.app")), None);
    }

    #[test]
    fn says_where_the_app_runs_from() {
        assert_eq!(src("/Applications/Tamias.app"), Source::Applications);
        assert_eq!(src("/Applications/Utilities/Tamias.app"), Source::Applications);
        assert_eq!(src("/Users/ada/Applications/Tamias.app"), Source::Applications);
        assert_eq!(src("/Volumes/Tamias/Tamias.app"), Source::Volume);
        assert_eq!(src("/Users/ada/Downloads/Tamias.app"), Source::Downloads);
        assert_eq!(src("/Users/ada/Downloads/tamias_0.22.0/Tamias.app"), Source::Downloads);
        assert_eq!(src("/Users/ada/Desktop/Tamias.app"), Source::Other);
        // Not fooled by a name that only starts the same.
        assert_eq!(src("/ApplicationsOld/Tamias.app"), Source::Other);
        assert_eq!(src("/Users/ada/DownloadsBackup/Tamias.app"), Source::Other);
        // Without a home folder, ~/Applications and ~/Downloads are unknown.
        assert_eq!(classify(Path::new("/Users/ada/Downloads/Tamias.app"), None), Source::Other);
    }

    #[test]
    fn knows_a_translocated_app() {
        let p = "/private/var/folders/xy/abc123/T/AppTranslocation/4F2C-91A0/d/Tamias.app";
        assert_eq!(src(p), Source::Translocated);
        assert_eq!(src("/var/folders/xy/abc123/T/AppTranslocation/4F2C/d/Tamias.app"), Source::Translocated);
        // A folder of that name anywhere else is just a folder.
        assert_eq!(src("/Users/ada/AppTranslocation/Tamias.app"), Source::Other);
        assert_eq!(src("/private/var/folders/xy/abc123/T/Tamias.app"), Source::Other);
    }

    #[test]
    fn asks_once_outside_applications_and_never_in_a_development_build() {
        for s in [Source::Volume, Source::Translocated, Source::Downloads, Source::Other] {
            assert!(should_offer(s, false, false), "{s:?}");
            assert!(!should_offer(s, true, false), "{s:?} after Not now");
            assert!(!should_offer(s, false, true), "{s:?} in a development build");
        }
        assert!(!should_offer(Source::Applications, false, false));
    }

    #[test]
    fn chooses_applications_or_the_users_own() {
        let home = Path::new(HOME);
        assert_eq!(target_dir(true, Some(home)), Some(PathBuf::from("/Applications")));
        assert_eq!(target_dir(false, Some(home)), Some(PathBuf::from("/Users/ada/Applications")));
        assert_eq!(target_dir(true, None), Some(PathBuf::from("/Applications")));
        assert_eq!(target_dir(false, None), None);
    }

    #[test]
    fn ejects_only_the_disk_image_it_ran_from() {
        assert_eq!(volume_of(Path::new("/Volumes/Tamias 0.22.0/Tamias.app")), Some(PathBuf::from("/Volumes/Tamias 0.22.0")));
        assert_eq!(volume_of(Path::new("/Volumes")), None);
        assert_eq!(volume_of(Path::new("/Users/ada/Tamias.app")), None);
        let info = "================================================\n\
                    framework       : 671.100.2\n\
                    image-path      : /Users/ada/Downloads/Tamias_0.22.0_aarch64.dmg\n\
                    /dev/disk4\tGUID_partition_scheme\t\n\
                    /dev/disk4s1\tApple_HFS                      \t/Volumes/Tamias 0.22.0\n";
        assert!(is_disk_image_mount(info, Path::new("/Volumes/Tamias 0.22.0")));
        assert!(!is_disk_image_mount(info, Path::new("/Volumes/Backup")));
        assert!(!is_disk_image_mount("", Path::new("/Volumes/Tamias 0.22.0")));
    }

    #[test]
    fn reads_and_compares_bundle_versions() {
        let plist = "<dict>\n  <key>CFBundleName</key>\n  <string>Tamias</string>\n  <key>CFBundleShortVersionString</key>\n  <string>0.22.0</string>\n</dict>";
        assert_eq!(bundle_version(plist).as_deref(), Some("0.22.0"));
        assert_eq!(bundle_version("<dict></dict>"), None);
        assert!(same_or_newer("0.22.0", "0.22.0"));
        assert!(same_or_newer("0.23.0", "0.22.9"));
        assert!(same_or_newer("1.0", "0.99.99"));
        assert!(!same_or_newer("0.21.1", "0.22.0"));
        assert!(!same_or_newer("0.22.0", "0.22.1"));
    }

    #[test]
    fn reopens_after_this_process_quits_and_passes_paths_as_arguments() {
        let cmd = relaunch_command(4242, Path::new("/Applications/Tamias.app"), Some(Path::new("/Volumes/Tamias 0.22.0")));
        assert_eq!(&cmd[..2], ["/bin/sh", "-c"]);
        assert!(cmd[2].starts_with("while kill -0 \"$1\""));
        // Paths never go into the script text: a name with a quote or a space stays one argument.
        assert_eq!(&cmd[3..], ["sh", "4242", "/Applications/Tamias.app", "/Volumes/Tamias 0.22.0"]);
        let plain = relaunch_command(7, Path::new("/Users/ada/Applications/Tamias.app"), None);
        assert_eq!(plain.last().map(String::as_str), Some(""));
    }
}
