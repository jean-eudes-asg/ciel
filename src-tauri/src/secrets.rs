// API keys live in the Windows Credential Manager or, on Linux, the Secret
// Service (GNOME Keyring, KWallet) — never on disk and never in the front end — the island can only ask whether a key is present.

use keyring::Entry;

const SERVICE: &str = "io.github.jeaneudesasg.ciel";

/// Every key Ciel may store. Anything outside this list is refused.
pub const KNOWN_KEYS: &[&str] = &[
    "anthropic-api-key",
    "openai-api-key",
    "google-api-key",
    "openrouter-api-key",
    "openai-compatible-key",
    "n8n-url",
    "n8n-api-key",
    "vercel-token",
    "github-token",
    "stripe-api-key",
    "resend-api-key",
    "notion-api-key",
    "calcom-api-key",
    // « OK Ciel »'s answers in an ElevenLabs voice.
    "elevenlabs-api-key",
    // The Gmail pill (gmail.rs): the address, and an app password.
    "gmail-address",
    "gmail-app-password",
    // The Calendar pill (calendar/mod.rs): up to three secret iCal links.
    "calendar-ics-1",
    "calendar-ics-2",
    "calendar-ics-3",
    // The Alerts pill (alerts.rs): the token monitoring tools send with each alert.
    "alerts-token",
    // The Link pill (link.rs): this computer's own key, which the computers it
    // is paired with know it by.
    "link-identity",
];

fn entry(key: &str) -> Option<Entry> {
    if !KNOWN_KEYS.contains(&key) {
        return None;
    }
    Entry::new(SERVICE, key).ok()
}

pub fn get(key: &str) -> Option<String> {
    entry(key)?.get_password().ok().filter(|v| !v.is_empty())
}

/// Like `get`, but tells a key that is not there (Ok(None)) from a keychain
/// that could not be read (Err): for a key that must never be replaced by a
/// new one just because the keychain said no once.
pub fn read(key: &str) -> Result<Option<String>, String> {
    let entry = entry(key).ok_or_else(|| format!("unknown key {key}"))?;
    match entry.get_password() {
        Ok(value) if value.is_empty() => Ok(None),
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn set(key: &str, value: &str) -> Result<(), String> {
    let entry = entry(key).ok_or_else(|| format!("unknown key {key}"))?;
    if value.is_empty() {
        let _ = entry.delete_credential();
        return Ok(());
    }
    entry.set_password(value).map_err(|e| e.to_string())
}

pub fn clear(key: &str) -> Result<(), String> {
    let entry = entry(key).ok_or_else(|| format!("unknown key {key}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

pub fn present(key: &str) -> bool {
    get(key).is_some()
}
