//! The user's Hugging Face access token, kept in the operating system's
//! keychain (macOS Keychain, Windows Credential Manager, the Secret Service
//! on Linux), one entry per TAMIAS profile (issue #372).
//!
//! The page sends the token here only when the user ticks "Keep in this
//! computer's keychain"; it is never written to a file, a log line or an error
//! message by this module. Errors say what failed, never what was stored.

const SERVICE: &str = "TAMIAS";

/// The keychain account name for a profile: `hf-token:<profile id>`.
/// Profile ids are the app's own (letters, digits, `-` and `_`, at most 64).
pub fn account(profile: &str) -> Result<String, String> {
    let ok = !profile.is_empty()
        && profile.len() <= 64
        && profile
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if ok {
        Ok(format!("hf-token:{profile}"))
    } else {
        Err("Not a profile id.".into())
    }
}

/// A Hugging Face token: printable ASCII without spaces, 8 to 256 characters.
pub fn plausible_token(token: &str) -> bool {
    (8..=256).contains(&token.len()) && token.chars().all(|c| c.is_ascii_graphic())
}

fn entry(profile: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, &account(profile)?)
        .map_err(|_| "The keychain is not available.".to_string())
}

/// The stored token of a profile, or None.
#[tauri::command]
pub fn hf_token_get(profile: String) -> Result<Option<String>, String> {
    match entry(&profile)?.get_password() {
        Ok(t) => Ok(Some(t)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("The keychain could not be read.".into()),
    }
}

/// Store (or replace) the token of a profile.
#[tauri::command]
pub fn hf_token_set(profile: String, token: String) -> Result<(), String> {
    if !plausible_token(&token) {
        return Err("That does not look like an access token.".into());
    }
    entry(&profile)?
        .set_password(&token)
        .map_err(|_| "The keychain refused the token.".to_string())
}

/// Remove the token of a profile; removing one that is not there is fine.
#[tauri::command]
pub fn hf_token_delete(profile: String) -> Result<(), String> {
    match entry(&profile)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("The keychain could not remove the token.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_is_per_profile() {
        assert_eq!(account("default").unwrap(), "hf-token:default");
        assert_eq!(account("p_1-a").unwrap(), "hf-token:p_1-a");
    }

    #[test]
    fn account_refuses_odd_profile_ids() {
        for bad in ["", "a b", "a/b", "a:b", "ä", &"x".repeat(65)] {
            assert!(account(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn token_shape() {
        assert!(plausible_token("hf_abcdefghijklmnopqrstuvwxyz0123456789"));
        assert!(!plausible_token("short"));
        assert!(!plausible_token("has space inside it"));
        assert!(!plausible_token(&"x".repeat(257)));
    }

    #[test]
    fn errors_never_carry_the_token() {
        let secret = "hf_this_is_not_a_real_token_value";
        let err = hf_token_set("bad id".into(), secret.into()).unwrap_err();
        assert!(!err.contains(secret));
    }
}
