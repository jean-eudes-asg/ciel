// Ciel's GNOME Shell extension (gnome-extension/): what lets Open on a desktop
// app's notification go to the very chat or page, as GNOME's own list does.
// Only the notification server can tell an app its notification was clicked,
// and on GNOME that is the Shell; the extension finds GNOME's notification by
// its id and activates or dismisses it (notify.rs keeps the id).
//
// Installed only from Settings, after the user has seen every place written:
// the extension's two files and its name added to GNOME's enabled extensions.
// GNOME Shell reads new extensions when it starts: on X11 Alt+F2 then r, on
// Wayland the next login.

use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExtStatus {
    /// A GNOME session: the extension can be of use.
    pub available: bool,
    /// This version's files are in place and enabled.
    pub installed: bool,
    /// GNOME Shell has it running: Open goes through it.
    pub active: bool,
    /// The version running tells the dock the apps and windows open.
    pub dock: bool,
    /// What installing writes, or removing takes back.
    pub places: Vec<String>,
}

#[cfg(target_os = "linux")]
mod imp {
    use std::path::PathBuf;
    use std::process::Command;
    use std::time::Duration;

    use dbus::blocking::Connection;

    use super::ExtStatus;

    pub const UUID: &str = "ciel@jeaneudesasg.github.io";
    const PATH: &str = "/io/github/jeaneudesasg/Ciel/Shell";
    const IFACE: &str = "io.github.jeaneudesasg.Ciel.Shell";
    const METADATA: &str = include_str!("../gnome-extension/metadata.json");
    const EXTENSION: &str = include_str!("../gnome-extension/extension.js");
    const ENABLED: [&str; 2] = ["org.gnome.shell", "enabled-extensions"];

    fn dir() -> PathBuf {
        let data = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".local/share"));
        data.join("gnome-shell/extensions").join(UUID)
    }

    pub fn gnome() -> bool {
        std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default().split(':').any(|d| d.eq_ignore_ascii_case("gnome"))
    }

    fn gsettings(args: &[&str]) -> Option<String> {
        let out = Command::new("gsettings").args(args).output().ok()?;
        out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
    }

    /// GNOME's list as gsettings prints it: "['a', 'b']" or "@as []".
    pub fn parse_list(printed: &str) -> Vec<String> {
        printed.split('\'').skip(1).step_by(2).map(String::from).collect()
    }

    pub fn print_list(items: &[String]) -> String {
        let quoted: Vec<String> = items.iter().map(|i| format!("'{i}'")).collect();
        format!("[{}]", quoted.join(", "))
    }

    fn enabled() -> Vec<String> {
        gsettings(&["get", ENABLED[0], ENABLED[1]]).map(|l| parse_list(&l)).unwrap_or_default()
    }

    fn call(method: &str, args: impl dbus::arg::AppendAll) -> Option<bool> {
        let conn = Connection::new_session().ok()?;
        let proxy = conn.with_proxy("org.gnome.Shell", PATH, Duration::from_secs(2));
        let (done,): (bool,) = proxy.method_call(IFACE, method, args).ok()?;
        Some(done)
    }

    /// The running extension's version; None when GNOME isn't running it.
    pub fn version() -> Option<u32> {
        use dbus::blocking::stdintf::org_freedesktop_dbus::Properties;
        let conn = Connection::new_session().ok()?;
        let proxy = conn.with_proxy("org.gnome.Shell", PATH, Duration::from_millis(800));
        proxy.get::<u32>(IFACE, "Version").ok()
    }

    pub fn status() -> ExtStatus {
        let d = dir();
        let installed = std::fs::read_to_string(d.join("extension.js")).is_ok_and(|e| e == EXTENSION)
            && enabled().iter().any(|u| u == UUID);
        let running = if gnome() { version() } else { None };
        ExtStatus {
            available: gnome(),
            installed,
            active: running.is_some(),
            dock: running.is_some_and(|v| v >= super::DOCK_VERSION),
            places: vec![
                d.join("metadata.json").display().to_string(),
                d.join("extension.js").display().to_string(),
                format!("gsettings {} {}: + '{UUID}'", ENABLED[0], ENABLED[1]),
            ],
        }
    }

    pub fn set(on: bool) -> Result<ExtStatus, String> {
        let d = dir();
        let mut list = enabled();
        list.retain(|u| u != UUID);
        if on {
            std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
            std::fs::write(d.join("metadata.json"), METADATA).map_err(|e| e.to_string())?;
            std::fs::write(d.join("extension.js"), EXTENSION).map_err(|e| e.to_string())?;
            list.push(UUID.to_string());
        } else {
            let _ = std::fs::remove_dir_all(&d);
        }
        gsettings(&["set", ENABLED[0], ENABLED[1], &print_list(&list)]).ok_or("gsettings refused the change")?;
        crate::log::line(format!("gnome extension: {}", if on { "installed" } else { "removed" }));
        Ok(status())
    }

    /// The top bar hidden or back, at once; false when the extension isn't running.
    pub fn set_panel(hidden: bool) -> bool {
        call("SetPanelHidden", (hidden,)).unwrap_or(false)
    }

    /// GNOME's screenshot tool, as the Print key opens it; false without the extension.
    pub fn screenshot() -> bool {
        call("Screenshot", ()).unwrap_or(false)
    }

    // The dock (dock/linux.rs): the Shell's apps and windows, and what a click asks.

    /// The Shell tells the dock of each change (DockChanged), or stops.
    pub fn dock_watch(on: bool) -> bool {
        // The extension watches the sender so it can stop if Ciel goes away.
        static OWNER: std::sync::Mutex<Option<Connection>> = std::sync::Mutex::new(None);
        let mut owner = OWNER.lock().unwrap();
        let Some(conn) = owner.take().or_else(|| Connection::new_session().ok()) else { return false };
        let proxy = conn.with_proxy("org.gnome.Shell", PATH, Duration::from_secs(2));
        let done = proxy.method_call::<(bool,), _, _, _>(IFACE, "DockWatch", (on,)).is_ok_and(|(done,)| done);
        if on && done {
            *owner = Some(conn);
        }
        done
    }

    /// The apps open, their windows and the one in front, as JSON.
    pub fn dock_apps() -> Option<String> {
        let conn = Connection::new_session().ok()?;
        let proxy = conn.with_proxy("org.gnome.Shell", PATH, Duration::from_secs(2));
        let (json,): (String,) = proxy.method_call(IFACE, "DockApps", ()).ok()?;
        Some(json)
    }

    /// "front", "minimize" or "close" one window.
    pub fn dock_window(id: u64, action: &str) -> bool {
        call("DockWindow", (id, action)).unwrap_or(false)
    }

    pub fn dock_launch(app: &str, new_window: bool) -> bool {
        call("DockLaunch", (app, new_window)).unwrap_or(false)
    }

    /// "apps", "overview", "desktop".
    pub fn dock_shell(what: &str) -> bool {
        call("DockShell", (what,)).unwrap_or(false)
    }

    /// The app's own menu, as the dash has it, at the pointer.
    pub fn dock_menu(app: &str) -> bool {
        call("DockMenu", (app,)).unwrap_or(false)
    }

    /// Auto-hide: the screens with a bar (JSON corners), "[]" to stop.
    pub fn dock_area(areas: &str) -> bool {
        call("DockArea", (areas,)).unwrap_or(false)
    }

    pub fn dock_animations(on: bool) -> bool {
        call("DockAnimations", (on,)).unwrap_or(false)
    }

    pub fn dock_icons(icons: &str) -> bool {
        call("DockIcons", (icons,)).unwrap_or(false)
    }

    /// The Shell's object and interface, for the dock to hear DockChanged.
    pub const SHELL: (&str, &str) = (PATH, IFACE);

    /// Open or dismiss GNOME's own notification; false when the extension
    /// isn't running or GNOME no longer has it.
    pub fn act(shell: &crate::notify::ShellRef, open: bool) -> bool {
        use crate::notify::ShellRef;
        let done = match shell {
            ShellRef::Fdo(id) => call(if open { "Activate" } else { "Dismiss" }, (*id,)),
            ShellRef::Gtk { app, id } => call(if open { "ActivateGtk" } else { "DismissGtk" }, (app.as_str(), id.as_str())),
        };
        done.unwrap_or(false)
    }
}

#[cfg(target_os = "linux")]
pub use imp::{act, gnome, screenshot, set_panel, version};
#[cfg(target_os = "linux")]
pub use imp::{dock_animations, dock_apps, dock_area, dock_icons, dock_launch, dock_menu, dock_shell, dock_watch, dock_window, parse_list, print_list, SHELL};

/// The first version that draws the lock screen from Ciel's picture.
pub const LOCK_SCREEN_VERSION: u32 = 3;
/// The first version that tells the dock the apps and windows open.
pub const DOCK_VERSION: u32 = 5;
/// The first version that says when the pointer reaches the bottom of a screen (the dock's auto-hide).
pub const AUTO_HIDE_VERSION: u32 = 6;
pub const ICON_GEOMETRY_VERSION: u32 = 8;
/// The pointer watch reports a press of Alt on its own.
#[cfg(target_os = "linux")]
pub const POINTER_ALT_VERSION: u32 = 9;

#[tauri::command]
pub fn gnome_extension_status() -> ExtStatus {
    #[cfg(target_os = "linux")]
    return imp::status();
    #[cfg(not(target_os = "linux"))]
    ExtStatus { available: false, installed: false, active: false, dock: false, places: Vec::new() }
}

#[tauri::command]
pub fn gnome_extension_set(on: bool) -> Result<ExtStatus, String> {
    #[cfg(target_os = "linux")]
    return imp::set(on);
    #[cfg(not(target_os = "linux"))]
    {
        let _ = on;
        Err("GNOME only".into())
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::imp::*;

    #[test]
    fn gnomes_extension_list_reads_and_writes_back() {
        assert_eq!(parse_list("@as []"), Vec::<String>::new());
        let list = parse_list("['a@x', 'ciel@jeaneudesasg.github.io']");
        assert_eq!(list, ["a@x", UUID]);
        assert_eq!(print_list(&list), "['a@x', 'ciel@jeaneudesasg.github.io']");
        assert_eq!(print_list(&[]), "[]");
    }
}
