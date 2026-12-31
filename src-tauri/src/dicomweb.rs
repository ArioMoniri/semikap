//! DICOMweb servers the user allowed, per profile (A3).
//!
//! The page may stream slides from the IDC (an allowed host of every build).
//! Another server is added only through `dicomweb_add_server`, which shows a
//! dialog of the operating system naming the server (rfd, called from Rust;
//! not tauri-plugin-dialog, whose init script would replace the page's
//! window.alert and window.confirm, #234); the page cannot answer it. Allowed servers are kept in `dicomweb-servers.json` in the app's config
//! folder, per profile. The asset server (localhost.rs) adds the origins
//! allowed for any profile to `connect-src` of the page's Content-Security-
//! Policy, so they apply from the next page load; the page offers only the
//! active profile's. Nothing else about the request is stored: no slide, no
//! credential.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{OnceLock, RwLock};
use tauri::{AppHandle, Manager, Runtime};
use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Server {
    pub name: String,
    pub url: String,
}

#[derive(Default, Serialize, Deserialize)]
struct Store {
    profiles: BTreeMap<String, Vec<Server>>,
}

static STORE: OnceLock<RwLock<Store>> = OnceLock::new();
static PATH: OnceLock<PathBuf> = OnceLock::new();

fn store() -> &'static RwLock<Store> {
    STORE.get_or_init(|| RwLock::new(Store::default()))
}

/// Read the stored servers once the app's config folder is known.
pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    let path = dir.join("dicomweb-servers.json");
    if let Ok(text) = std::fs::read_to_string(&path) {
        if let Ok(s) = serde_json::from_str::<Store>(&text) {
            let clean = Store {
                profiles: s
                    .profiles
                    .into_iter()
                    .map(|(p, list)| (p, list.into_iter().filter_map(|x| checked(&x.name, &x.url).ok()).collect()))
                    .collect(),
            };
            *store().write().unwrap() = clean;
        }
    }
    let _ = PATH.set(path);
}

fn save() -> Result<(), String> {
    let Some(path) = PATH.get() else {
        return Err("The app's settings folder is not known.".into());
    };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Could not save the server list: {e}"))?;
    }
    let text = serde_json::to_string_pretty(&*store().read().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| format!("Could not save the server list: {e}"))
}

/// A server's DICOMweb root, checked: https (http only on this computer), a
/// host, no user name, password, query or fragment, and a short plain name.
pub fn checked(name: &str, url: &str) -> Result<Server, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 60 || name.chars().any(|c| c.is_control() || "<>\"".contains(c)) {
        return Err("Give the server a name of 1 to 60 characters.".into());
    }
    let url = url.trim().trim_end_matches('/');
    let (scheme, rest) = url.split_once("://").ok_or("Enter the full address, starting with https://.")?;
    let authority = rest.split('/').next().unwrap_or("");
    let host = authority.rsplit_once(':').map(|(h, p)| if p.chars().all(|c| c.is_ascii_digit()) { h } else { authority }).unwrap_or(authority);
    let local = host == "127.0.0.1" || host == "localhost";
    if !(scheme == "https" || (scheme == "http" && local)) {
        return Err("The address must start with https:// (http:// only for a server on this computer).".into());
    }
    if host.is_empty() || authority.contains('@') {
        return Err("Leave the user name and password out of the address.".into());
    }
    if url.contains('?') || url.contains('#') || url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"' || c == ';' || c == ',') {
        return Err("The address has characters a DICOMweb address does not have.".into());
    }
    if !host.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
        return Err("The address has characters a host name does not have.".into());
    }
    Ok(Server { name: name.to_string(), url: url.to_string() })
}

/// `https://host[:port]` of a checked URL.
pub fn origin_of(url: &str) -> String {
    let (scheme, rest) = url.split_once("://").unwrap_or(("https", url));
    format!("{scheme}://{}", rest.split('/').next().unwrap_or("").to_ascii_lowercase())
}

/// Origins allowed for any profile, sorted, without repeats.
pub fn allowed_origins() -> Vec<String> {
    let mut v: Vec<String> = store().read().unwrap().profiles.values().flatten().map(|s| origin_of(&s.url)).collect();
    v.sort();
    v.dedup();
    v
}

/// `connect-src` of a policy with `origins` added after its keyword.
pub fn with_connect_sources(policy: &str, origins: &[String]) -> String {
    if origins.is_empty() {
        return policy.to_string();
    }
    let mut out = Vec::new();
    for d in policy.split(';') {
        let t = d.trim_start();
        if let Some(rest) = t.strip_prefix("connect-src") {
            let lead = &d[..d.len() - t.len()];
            out.push(format!("{lead}connect-src {}{rest}", origins.join(" ")));
        } else {
            out.push(d.to_string());
        }
    }
    out.join(";")
}

/// The same for the CSP meta tag of an HTML page (the page enforces both).
pub fn html_with_connect_sources(html: &[u8], origins: &[String]) -> Vec<u8> {
    if origins.is_empty() {
        return html.to_vec();
    }
    let Ok(text) = std::str::from_utf8(html) else {
        return html.to_vec();
    };
    let marker = "http-equiv=\"Content-Security-Policy\"";
    let Some(at) = text.find(marker) else {
        return html.to_vec();
    };
    let Some(c) = text[at..].find("content=\"").map(|i| at + i + 9) else {
        return html.to_vec();
    };
    let Some(end) = text[c..].find('"').map(|i| c + i) else {
        return html.to_vec();
    };
    format!("{}{}{}", &text[..c], with_connect_sources(&text[c..end], origins), &text[end..]).into_bytes()
}

#[tauri::command]
pub fn dicomweb_servers(profile: String) -> Vec<Server> {
    store().read().unwrap().profiles.get(&profile).cloned().unwrap_or_default()
}

#[tauri::command]
pub async fn dicomweb_add_server<R: Runtime>(app: AppHandle<R>, profile: String, name: String, url: String) -> Result<Vec<Server>, String> {
    let server = checked(&name, &url)?;
    if profile.is_empty() || profile.len() > 200 {
        return Err("Choose a profile first.".into());
    }
    let text = format!(
        "Allow TAMIAS to open slides from this DICOMweb server for the current profile?\n\n{}\n{}\n\nOnly slides you open from it are read from it. Remove it in Pathology, DICOMweb, at any time.",
        server.name, server.url
    );
    // Waiting for the answer blocks: off the async runtime's threads.
    let asker = app.clone();
    let answer = tauri::async_runtime::spawn_blocking(move || ask(&asker, text))
        .await
        .unwrap_or(MessageDialogResult::Cancel);
    if !allowed(&answer) {
        return Err("The server was not allowed.".into());
    }
    {
        let mut s = store().write().unwrap();
        let list = s.profiles.entry(profile.clone()).or_default();
        list.retain(|x| x.url != server.url);
        list.push(server);
    }
    save()?;
    Ok(dicomweb_servers(profile))
}

const ALLOW: &str = "Allow";

/// The user's answer: only the Allow button counts.
fn allowed(answer: &MessageDialogResult) -> bool {
    matches!(answer, MessageDialogResult::Custom(b) if b == ALLOW)
}

/// The native dialog, shown by the main thread (AppKit's and GTK's rule) and
/// waited for on this one, as the move-to-Applications alert does.
fn ask<R: Runtime>(app: &AppHandle<R>, text: String) -> MessageDialogResult {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let shown = app.run_on_main_thread(move || {
        let pending = AsyncMessageDialog::new()
            .set_level(MessageLevel::Warning)
            .set_title("Allow a DICOMweb server")
            .set_description(text)
            .set_buttons(MessageButtons::OkCancelCustom(ALLOW.into(), "Cancel".into()))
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

#[tauri::command]
pub fn dicomweb_remove_server(profile: String, url: String) -> Result<Vec<Server>, String> {
    {
        let mut s = store().write().unwrap();
        if let Some(list) = s.profiles.get_mut(&profile) {
            list.retain(|x| x.url != url.trim_end_matches('/'));
        }
    }
    save()?;
    Ok(dicomweb_servers(profile))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_allow_allows() {
        assert!(allowed(&MessageDialogResult::Custom("Allow".into())));
        for other in [MessageDialogResult::Cancel, MessageDialogResult::Ok, MessageDialogResult::Yes, MessageDialogResult::Custom("Cancel".into())] {
            assert!(!allowed(&other));
        }
    }

    #[test]
    fn checks_addresses() {
        assert_eq!(checked(" Lab ", "https://pacs.example.org/dicom-web/").unwrap(), Server { name: "Lab".into(), url: "https://pacs.example.org/dicom-web".into() });
        assert!(checked("Local", "http://localhost:8042/dicom-web").is_ok());
        assert!(checked("Local", "http://127.0.0.1:8042/dicom-web").is_ok());
        assert!(checked("x", "http://pacs.example.org/dicom-web").is_err());
        assert!(checked("x", "https://user:pw@pacs.example.org/").is_err());
        assert!(checked("x", "https://pacs.example.org/?t=1").is_err());
        assert!(checked("x", "https://pacs.example.org/a; script-src *").is_err());
        assert!(checked("x", "https://pacs example.org/").is_err());
        assert!(checked("", "https://pacs.example.org/").is_err());
        assert!(checked("x", "ftp://pacs.example.org/").is_err());
    }

    #[test]
    fn adds_origins_to_connect_src_only() {
        let policy = "default-src 'self'; connect-src 'self' https://a.example; img-src 'self'";
        let o = vec!["https://pacs.example.org".to_string()];
        assert_eq!(
            with_connect_sources(policy, &o),
            "default-src 'self'; connect-src https://pacs.example.org 'self' https://a.example; img-src 'self'"
        );
        assert_eq!(with_connect_sources(policy, &[]), policy);
        let html = br#"<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self'" /><p>connect-src</p>"#;
        let out = String::from_utf8(html_with_connect_sources(html, &o)).unwrap();
        assert_eq!(out, r#"<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src https://pacs.example.org 'self'" /><p>connect-src</p>"#);
        assert_eq!(origin_of("https://PACS.example.org:8443/dicom-web"), "https://pacs.example.org:8443");
    }
}
