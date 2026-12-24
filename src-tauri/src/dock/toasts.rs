// The other apps' notifications, as Windows keeps them for its own list, for
// two switches, each off until the user turns it on:
// - the list in the panel the dock's clock opens (panel.rs, src/dock/panel.ts;
//   Settings → Desktop → Dock, DockPrefs::app_notifications): read when that
//   panel opens and while it is open, for that panel's page alone;
// - cards in the island in place of Windows' pop-ups (popups.rs): read when
//   one comes up.
//
// What they say never goes to the brain, the log or the disk. Windows can refuse
// (its Settings → Privacy & security → Notifications): the panel says so.
//
// The page names a notification by its number. The app it opens is the one
// Windows gave for that number, kept here from the last read.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use base64::Engine;
use serde::Serialize;
use windows::Foundation::Size;
use windows::Storage::Streams::DataReader;
use windows::UI::Notifications::Management::{UserNotificationListener, UserNotificationListenerAccessStatus};
use windows::UI::Notifications::{KnownNotificationBindings, NotificationKinds, UserNotification};
use windows::ApplicationModel::AppInfo;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

/// The newest ones, as many as Windows' own list shows before "see more".
const MOST: usize = 40;
const ICON_PX: f32 = 48.0;
const ICON_LIMIT: u64 = 512 * 1024;

static ON: AtomicBool = AtomicBool::new(false);
/// The app behind each number of the last read, by its id in the Start menu
/// (none: it isn't there, and can't be opened from here).
static APPS: Mutex<Option<HashMap<u32, Option<String>>>> = Mutex::new(None);
/// Read once per app, by the id its notifications have.
static KNOWN: Mutex<Option<HashMap<String, Known>>> = Mutex::new(None);

#[derive(Clone)]
struct Known {
    start: Option<String>,
    icon: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Toast {
    pub id: u32,
    pub app: String,
    pub title: String,
    pub body: String,
    /// A data: URL, or none.
    pub icon: Option<String>,
    /// Unix ms.
    pub at: f64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Toasts {
    /// "off" (the setting), "refused" (by Windows), or "on".
    pub state: &'static str,
    /// The newest first.
    pub list: Vec<Toast>,
}

pub fn set(on: bool) {
    ON.store(on, Ordering::SeqCst);
    if !on {
        *APPS.lock().unwrap() = None;
        *KNOWN.lock().unwrap() = None;
    }
}

/// One of the list, for popups.rs.
pub(crate) struct New {
    pub toast: Toast,
    /// Its app's id in the Start menu.
    pub start: String,
}

/// Whether Windows lets Ciel read its list. Waits on Windows, as all here.
pub(crate) fn allowed() -> bool {
    listener().is_some()
}

/// Those of the list that `wanted` takes by their number and time (Unix ms),
/// the oldest first; one without words, or whose app can't be opened from
/// here, is `None`. No list at all: Windows refuses.
pub(crate) fn pick(mut wanted: impl FnMut(u32, f64) -> bool) -> Option<Vec<Option<New>>> {
    let mut found = all()?;
    found.retain(|(n, at)| n.Id().is_ok_and(|id| wanted(id, *at)));
    found.reverse();
    Some(found.into_iter().map(|(n, at)| one(&n, at).and_then(|(toast, start)| Some(New { toast, start: start? }))).collect())
}

fn listener() -> Option<UserNotificationListener> {
    let listener = UserNotificationListener::Current().ok()?;
    let mut access = listener.GetAccessStatus().ok()?;
    if access == UserNotificationListenerAccessStatus::Unspecified {
        access = listener.RequestAccessAsync().ok()?.get().ok()?;
    }
    (access == UserNotificationListenerAccessStatus::Allowed).then_some(listener)
}

/// Waits on Windows: never on the main thread.
pub fn read() -> Toasts {
    if !ON.load(Ordering::SeqCst) {
        return Toasts { state: "off", list: Vec::new() };
    }
    let Some(found) = all() else { return Toasts { state: "refused", list: Vec::new() } };
    let mut apps = HashMap::new();
    let mut list = Vec::new();
    for (toast, start) in found.into_iter().filter_map(|(n, at)| one(&n, at)) {
        apps.insert(toast.id, start);
        list.push(toast);
    }
    *APPS.lock().unwrap() = Some(apps);
    Toasts { state: "on", list }
}

/// Windows' list and when each was made (Unix ms), the newest first; none: it refuses.
fn all() -> Option<Vec<(UserNotification, f64)>> {
    let all = listener()?.GetNotificationsAsync(NotificationKinds::Toast).ok()?.get().ok()?;
    let mut found: Vec<(UserNotification, f64)> = all
        .into_iter()
        .filter_map(|n| {
            let at = unix_ms(n.CreationTime().ok()?.UniversalTime);
            Some((n, at))
        })
        .collect();
    found.sort_by(|a, b| b.1.total_cmp(&a.1));
    found.truncate(MOST);
    Some(found)
}

/// As it is shown, and its app's id in the Start menu, if it is there.
fn one(n: &UserNotification, at: f64) -> Option<(Toast, Option<String>)> {
    let id = n.Id().ok()?;
    let info = n.AppInfo().ok();
    let app = info.as_ref().and_then(|i| i.DisplayInfo().ok()?.DisplayName().ok()).map(|s| s.to_string()).unwrap_or_default();
    let key = info.as_ref().and_then(|i| i.AppUserModelId().ok()).map(|s| s.to_string()).unwrap_or_default();
    let (title, body) = words(texts(n), &app)?;
    let known = known(info.as_ref(), &key, &app);
    Some((Toast { id, app, title, body, icon: known.icon, at }, known.start))
}

fn texts(n: &UserNotification) -> Vec<String> {
    let read = || -> windows::core::Result<Vec<String>> {
        let binding = n.Notification()?.Visual()?.GetBinding(&KnownNotificationBindings::ToastGeneric()?)?;
        Ok(binding.GetTextElements()?.into_iter().filter_map(|t| t.Text().ok()).map(|t| t.to_string()).collect())
    };
    read().unwrap_or_default()
}

/// A notification's lines as a title and a body; its app stands in for a
/// missing title, and one with nothing to say isn't listed.
fn words(lines: Vec<String>, app: &str) -> Option<(String, String)> {
    let mut lines = lines.into_iter().map(|l| l.trim().to_string()).filter(|l| !l.is_empty());
    let title = lines.next().or_else(|| (!app.is_empty()).then(|| app.to_string()))?;
    Some((title, lines.collect::<Vec<_>>().join("\n")))
}

/// WinRT counts in 100 ns from 1601.
fn unix_ms(universal: i64) -> f64 {
    (universal / 10_000 - 11_644_473_600_000) as f64
}

fn known(info: Option<&AppInfo>, key: &str, name: &str) -> Known {
    let of = if key.is_empty() { name } else { key };
    if let Some(known) = KNOWN.lock().unwrap().get_or_insert_with(HashMap::new).get(of) {
        return known.clone();
    }
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let start = crate::quick::start_app(key, name);
    // Only a Store app has a logo of its own to give.
    let icon = info.and_then(logo).or_else(|| crate::quick::app_icon(start.as_deref()?));
    let known = Known { start, icon };
    KNOWN.lock().unwrap().get_or_insert_with(HashMap::new).insert(of.to_string(), known.clone());
    known
}

fn logo(info: &AppInfo) -> Option<String> {
    let logo = info.DisplayInfo().ok()?.GetLogo(Size { Width: ICON_PX, Height: ICON_PX }).ok()?;
    let stream = logo.OpenReadAsync().ok()?.get().ok()?;
    let size = stream.Size().ok().filter(|s| (1..=ICON_LIMIT).contains(s))?;
    let kind = stream.ContentType().ok().map(|k| k.to_string()).filter(|k| k.starts_with("image/")).unwrap_or_else(|| "image/png".into());
    let reader = DataReader::CreateDataReader(&stream).ok()?;
    let loaded = reader.LoadAsync(size as u32).ok()?.get().ok()?;
    let mut bytes = vec![0u8; loaded as usize];
    reader.ReadBytes(&mut bytes).ok()?;
    Some(format!("data:{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// The user's click: opens the app of one (Windows doesn't say what the
/// notification itself opens), and takes it off Windows' list; `None`: all
/// those last shown go. False: its app couldn't be opened, and it stays.
pub fn settle(id: Option<u32>, open: bool) -> bool {
    if !ON.load(Ordering::SeqCst) {
        return false;
    }
    let known = APPS.lock().unwrap().clone().unwrap_or_default();
    let Some(listener) = listener() else { return false };
    let Some(id) = id else {
        for id in known.keys() {
            let _ = listener.RemoveNotification(*id);
        }
        return true;
    };
    let Some(app) = known.get(&id) else { return false };
    done(&listener, id, app.as_deref(), open)
}

/// The same for a card of the island: opened, or dismissed.
pub(crate) fn act(id: u32, app: &str, open: bool) {
    if let Some(listener) = listener() {
        done(&listener, id, Some(app), open);
    }
}

fn done(listener: &UserNotificationListener, id: u32, app: Option<&str>, open: bool) -> bool {
    let opened = !open || app.is_some_and(|app| super::win::shell_open(&format!("shell:AppsFolder\\{app}")));
    if opened {
        let _ = listener.RemoveNotification(id);
    }
    opened
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(all: &[&str]) -> Vec<String> {
        all.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn the_first_line_is_the_title_and_the_rest_the_body() {
        assert_eq!(words(lines(&["Léa", " On se voit à 18 h ? ", "", "Bises"]), "Messages"), Some(("Léa".into(), "On se voit à 18 h ?\nBises".into())));
        assert_eq!(words(lines(&["Update ready"]), "Store"), Some(("Update ready".into(), String::new())));
    }

    #[test]
    fn without_words_its_app_names_it_or_it_isnt_listed() {
        assert_eq!(words(lines(&["", "  "]), "Camera"), Some(("Camera".into(), String::new())));
        assert_eq!(words(Vec::new(), ""), None);
    }

    #[test]
    fn windows_time_is_told_in_unix_time() {
        assert_eq!(unix_ms(116_444_736_000_000_000), 0.0);
        assert_eq!(unix_ms(116_444_736_000_000_000 + 15_000), 1.0);
    }

    #[test]
    fn nothing_is_read_while_it_is_off() {
        assert_eq!(read(), Toasts { state: "off", list: Vec::new() });
        assert!(!settle(None, false));
    }

    /// `cargo test -- --ignored toasts`: whether Windows lets this program read
    /// its list. Prints how many there are, never what they say.
    #[test]
    #[ignore]
    fn windows_list_can_be_read() {
        ON.store(true, Ordering::SeqCst);
        let read = read();
        ON.store(false, Ordering::SeqCst);
        let named = read.list.iter().filter(|t| !t.app.is_empty()).count();
        let drawn = read.list.iter().filter(|t| t.icon.is_some()).count();
        let opens = APPS.lock().unwrap().clone().unwrap_or_default().values().filter(|app| app.is_some()).count();
        println!("state {} · {} listed · {named} with an app · {drawn} with an icon · {opens} open their app", read.state, read.list.len());
        assert_eq!(read.state, "on");
    }
}
