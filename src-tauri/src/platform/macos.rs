// macOS: Library folders, `open` for links and folders, a Unix socket in the
// per-user temporary folder for the relay, and AppKit for the island.
//
// The island works as on Windows: a cursor poll (Core Graphics) decides
// click-through, and the window is a non-activating panel that floats above
// the menu bar and never takes the keyboard unless asked.

use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use objc2::{define_class, ClassType, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSPanel, NSResponder, NSWindow, NSWindowCollectionBehavior, NSWindowStyleMask};
use objc2_core_graphics::{
    CGDirectDisplayID, CGDisplayCopyDisplayMode, CGDisplayMode, CGError, CGEvent, CGEventSource,
    CGEventSourceStateID, CGGetDisplaysWithPoint, CGMouseButton,
};
use objc2_foundation::{NSObject, NSPoint as CGPoint};
use tauri::{AppHandle, Manager, WebviewWindow};

use super::{home_dir, LocalTime};

/// File name of the Claude Code relay.
pub const HOOK_EXE: &str = "ciel-hook";

/// Environment variable holding the home directory.
pub const HOME_VAR: &str = "HOME";

// ── Files ─────────────────────────────────────────────────────────────────────

/// ~/Library/Preferences/ciel — preferences.
pub fn config_dir() -> PathBuf {
    home_dir().join("Library/Preferences/ciel")
}

/// ~/Library/Application Support/ciel — where ciel-hook, the inbox and the log
/// live. A stable path outside the app bundle, which may move or be replaced
/// by an update.
pub fn local_dir() -> PathBuf {
    home_dir().join("Library/Application Support/ciel")
}

/// Where a saved image goes, best first. The caller takes the first one that
/// exists.
pub fn picture_dirs() -> Vec<PathBuf> {
    let home = home_dir();
    vec![home.join("Pictures"), home.join("Downloads"), home]
}

/// Nothing to set before the webview starts.
pub fn prepare_environment() {}

pub fn local_time() -> LocalTime {
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe {
        let now = libc::time(std::ptr::null_mut());
        libc::localtime_r(&now, &mut tm);
    }
    LocalTime {
        year: (tm.tm_year + 1900) as u32,
        month: (tm.tm_mon + 1) as u32,
        day: tm.tm_mday as u32,
        hour: tm.tm_hour as u32,
        minute: tm.tm_min as u32,
        second: tm.tm_sec as u32,
    }
}

/// Creates `dir` and closes it to other users, as on Linux.
pub fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
}

/// True when `dir` is a real directory (not a symlink), owned by us, with no
/// access for group or others.
fn is_private_dir(dir: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    std::fs::symlink_metadata(dir)
        .map(|m| {
            m.file_type().is_dir() && m.uid() == unsafe { libc::getuid() } && m.mode() & 0o077 == 0
        })
        .unwrap_or(false)
}

/// The per-user temporary folder (`/var/folders/…/T`), from
/// `confstr(_CS_DARWIN_USER_TEMP_DIR)` rather than `$TMPDIR`, so the app and
/// a hook started from any environment agree on it.
fn darwin_user_temp_dir() -> Option<PathBuf> {
    let mut buf = vec![0u8; 1024];
    let len = unsafe {
        libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, buf.as_mut_ptr() as *mut libc::c_char, buf.len())
    };
    // 0 is an error; a length past the buffer means it was cut short.
    if len == 0 || len > buf.len() {
        return None;
    }
    buf.truncate(len - 1);
    let dir = PathBuf::from(std::ffi::OsStr::from_bytes(&buf));
    dir.is_absolute().then_some(dir)
}

/// Where ciel-hook finds us: `ciel.sock` in the per-user temporary folder. A
/// folder that is not ours and private means no relay at all. Must match
/// `socket_path()` in hook/src/unix.rs exactly.
pub fn relay_socket_path() -> Option<PathBuf> {
    let dir = darwin_user_temp_dir()?;
    is_private_dir(&dir).then(|| dir.join("ciel.sock"))
}

// ── Who we are ────────────────────────────────────────────────────────────────

/// The account's full name, from the passwd entry (macOS keeps it whole in the
/// GECOS field), or nothing when it is unset.
pub fn user_full_name() -> Option<String> {
    unsafe {
        let mut pwd: libc::passwd = std::mem::zeroed();
        let mut result: *mut libc::passwd = std::ptr::null_mut();
        let mut buf = vec![0 as libc::c_char; 16 * 1024];
        let rc = libc::getpwuid_r(libc::getuid(), &mut pwd, buf.as_mut_ptr(), buf.len(), &mut result);
        if rc != 0 || result.is_null() || pwd.pw_gecos.is_null() {
            return None;
        }
        let gecos = std::ffi::CStr::from_ptr(pwd.pw_gecos).to_string_lossy().into_owned();
        let name = gecos.split(',').next().unwrap_or("").trim().to_string();
        (!name.is_empty()).then_some(name)
    }
}

// ── Processes ─────────────────────────────────────────────────────────────────

/// Nothing to hide: a spawned process only gets a terminal if it asks for one.
pub fn no_console(cmd: &mut Command) -> &mut Command {
    cmd
}

pub fn open_url(url: &str) {
    let _ = Command::new("/usr/bin/open").arg(url).spawn();
}

pub fn reveal_folder(path: &str) {
    let _ = Command::new("/usr/bin/open").arg(path).spawn();
}

/// Our own `which`: the first executable file named `stem` on $PATH.
pub fn find_on_path(stem: &str) -> Option<PathBuf> {
    let dirs = std::env::var_os("PATH")?;
    std::env::split_paths(&dirs).map(|dir| dir.join(stem)).find(|p| is_executable(p))
}

fn is_executable(p: &Path) -> bool {
    std::fs::metadata(p).map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
}

// ── Session windows ("Open terminal") ─────────────────────────────────────────

/// Not yet: opening the Claude desktop app comes with the macOS window work.
pub fn open_claude_desktop() -> bool {
    false
}

/// Where the Codex CLI may be, best first: $PATH, then the usual per-user and
/// Homebrew install folders, which an app launched from Finder doesn't have on
/// its $PATH, and nvm with its newest Node first.
pub fn codex_candidates() -> Vec<PathBuf> {
    let home = home_dir();
    let mut out: Vec<PathBuf> = find_on_path("codex").into_iter().collect();
    for dir in [".local/bin", ".npm-global/bin", ".volta/bin", ".bun/bin", "Library/pnpm"] {
        out.push(home.join(dir).join("codex"));
    }
    out.push(PathBuf::from("/opt/homebrew/bin/codex"));
    out.push(PathBuf::from("/usr/local/bin/codex"));
    let nvm = home.join(".nvm/versions/node");
    if let Ok(entries) = std::fs::read_dir(&nvm) {
        let mut versions: Vec<String> =
            entries.filter_map(|e| e.ok()?.file_name().into_string().ok()).collect();
        versions.sort_by(|a, b| crate::codex_plan::compare_versions(b, a));
        out.extend(versions.iter().map(|v| nvm.join(v).join("bin/codex")));
    }
    out.retain(|p| is_executable(p));
    out
}

/// No process tree walk yet: "Open terminal" finds nothing to raise.
pub fn process_ancestors(_pid: u32) -> Vec<u32> {
    Vec::new()
}

pub fn window_owners(ancestors: &[u32]) -> Vec<u32> {
    ancestors.to_vec()
}

pub fn focus_session_window(_owners: &[u32], _folder: &str) -> bool {
    false
}

/// Not yet: no terminal is opened on macOS, so a session Ciel would start
/// there says so (agent/launch.rs) instead of running out of sight.
pub fn run_in_terminal(_exe: &Path, _args: &[String], _title: &str) -> bool {
    false
}

// ── The moment ────────────────────────────────────────────────────────────────

/// Not watched on macOS yet: unknown reads as unlocked, as on Linux (desk.rs).
pub fn session_locked() -> bool {
    false
}

/// Nothing says so on macOS yet, as on Linux (speakup.rs).
pub fn presenting() -> bool {
    false
}

// ── Cursor ────────────────────────────────────────────────────────────────────

/// The 60 Hz poll reads the cursor and flips click-through from it, as on
/// Windows: Core Graphics answers from any thread and needs no permission.
pub const CURSOR_POLL: bool = true;

/// Cursor position in physical pixels, in the space Tauri reports window
/// positions in: points from the top-left of the main display, times the
/// scale of the display the cursor is on (the island's own scale whenever the
/// cursor is over it).
pub fn cursor_physical() -> Option<(f64, f64)> {
    let event = CGEvent::new(None)?;
    let p = CGEvent::location(Some(&event));
    let scale = display_scale_at(p).unwrap_or(1.0);
    Some((p.x * scale, p.y * scale))
}

/// The last display the cursor was on and its scale: the 60 Hz poll asks for
/// the display mode only when the cursor moves to another display.
static LAST_SCALE: Mutex<Option<(CGDirectDisplayID, f64)>> = Mutex::new(None);

/// Pixels per point of the display under `p`: 2 on a Retina screen.
fn display_scale_at(p: CGPoint) -> Option<f64> {
    let mut id: CGDirectDisplayID = 0;
    let mut count: u32 = 0;
    let rc = unsafe { CGGetDisplaysWithPoint(p, 1, &mut id, &mut count) };
    if rc != CGError::Success || count == 0 {
        return None;
    }
    let mut last = LAST_SCALE.lock().unwrap();
    if let Some((known, scale)) = *last {
        if known == id {
            return Some(scale);
        }
    }
    let scale = scale_of(id)?;
    *last = Some((id, scale));
    Some(scale)
}

fn scale_of(id: CGDirectDisplayID) -> Option<f64> {
    let mode = CGDisplayCopyDisplayMode(id)?;
    let points = CGDisplayMode::width(Some(&mode));
    let pixels = CGDisplayMode::pixel_width(Some(&mode));
    (points > 0 && pixels > 0).then(|| pixels as f64 / points as f64)
}

fn button_down(button: CGMouseButton) -> bool {
    CGEventSource::button_state(CGEventSourceStateID::CombinedSessionState, button)
}

/// True while the left mouse button is held.
pub fn left_button_down() -> bool {
    button_down(CGMouseButton::Left)
}

/// True while any mouse button is held: a press anywhere counts as a click
/// outside the island, whichever button.
pub fn any_button_down() -> bool {
    [CGMouseButton::Left, CGMouseButton::Right, CGMouseButton::Center].into_iter().any(button_down)
}

/// Ciel sees a press anywhere on screen (the cursor poll reads the buttons).
pub fn sees_clicks_outside() -> bool {
    true
}

// ── Island window ─────────────────────────────────────────────────────────────
//
// Tauri's windows are NSWindows, and an NSWindow activates the app on every
// click, taking the keyboard from the terminal the user is typing in. An
// NSPanel with the non-activating style doesn't: the island's window is
// turned into one (an NSPanel subclass with no state of its own, so swapping
// the class is safe), raised above the menu bar, and kept on every Space and
// over full-screen apps. The desktop Ciel and the pill get the same panel.
// Only the island ever takes the keyboard, and only while a text field in it
// asks for it (set_activating).

/// The address of the one panel that may take the keyboard: the island while
/// a text field in it is in use, else 0, and then no panel can.
static KEY_WINDOW: AtomicUsize = AtomicUsize::new(0);

define_class!(
    // SAFETY: NSPanel may be subclassed; nothing is added but two overrides.
    #[unsafe(super(NSPanel, NSWindow, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "CielPanel"]
    struct CielPanel;

    impl CielPanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            KEY_WINDOW.load(Ordering::Relaxed) == self as *const Self as usize
        }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool {
            false
        }
    }
);

/// Above the menu bar (NSMainMenuWindowLevel is 24): kCGStatusWindowLevel.
const ISLAND_LEVEL: isize = 25;

/// Runs `f` with the window's NSWindow on the main thread, now if we are on
/// it, else as soon as the main thread gets to it.
fn with_ns_window(win: &WebviewWindow, f: impl FnOnce(&NSWindow) + Send + 'static) {
    let run = {
        let win = win.clone();
        move || {
            if MainThreadMarker::new().is_none() {
                return;
            }
            let Ok(ptr) = win.ns_window() else { return };
            if ptr.is_null() {
                return;
            }
            // SAFETY: Tauri hands out its live NSWindow, and we are on the
            // main thread, where AppKit objects may be used.
            f(unsafe { &*(ptr as *const NSWindow) });
        }
    };
    if MainThreadMarker::new().is_some() {
        run();
    } else {
        let _ = win.run_on_main_thread(run);
    }
}

/// Turns the window into Ciel's floating, non-activating panel.
fn make_panel(ns: &NSWindow) {
    let current = ns.class();
    if current == CielPanel::class() {
        // Already one (a window set up twice).
    } else if CielPanel::class().instance_size() <= current.instance_size() {
        // SAFETY: the object is at least as large as a CielPanel, and neither
        // CielPanel nor NSPanel adds instance variables to NSWindow (528 bytes
        // all three today), so every field AppKit reads is where it expects
        // it. Tauri's own class (TaoWindow) adds one, `focusable`, which Ciel
        // never changes after this (WebviewWindow::set_focusable would panic).
        unsafe {
            objc2::ffi::object_setClass(
                ns as *const NSWindow as *mut objc2::runtime::AnyObject,
                CielPanel::class() as *const objc2::runtime::AnyClass,
            );
        }
        ns.setStyleMask(ns.styleMask() | NSWindowStyleMask::NonactivatingPanel);
    } else {
        // A future AppKit with a larger NSPanel: stay a window, floating
        // above the menu bar all the same, rather than corrupt memory.
        crate::log::line("macOS: NSPanel outgrew the window, the island stays a window");
    }
    ns.setLevel(ISLAND_LEVEL);
    ns.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    ns.setHidesOnDeactivate(false);
    ns.setCanHide(false);
}

/// Nothing to unblock: AppKit delivers drags to registered destinations
/// whatever ignoresMouseEvents says.
pub fn unblock_webview_drops(_app: &AppHandle) {}

/// No Dock icon and no menu bar of our own, as an island app should be, and
/// the island's window becomes the floating panel.
pub fn make_non_activating(win: &WebviewWindow) {
    let _ = win.app_handle().set_activation_policy(tauri::ActivationPolicy::Accessory);
    with_ns_window(win, make_panel);
}

/// The poll parks itself with the island (island.rs): nothing to do.
pub fn set_pointer_watch(_active: bool) {}

/// The pointer, read once, for the pet to come to (as on Windows).
pub fn pet_pointer_once(app: AppHandle, request: u64) {
    crate::pet::called(&app, request, cursor_physical().map(Into::into));
}

/// Alt (Option) over the pet is not watched on macOS yet.
pub fn watch_pet_alt(_app: AppHandle) {}

/// `set_position` already places the window on the right display.
pub fn pin_to_monitor(_win: &WebviewWindow, _x: i32, _y: i32) {}

/// Lets a text field in the island take the keyboard, or gives it back. The
/// app in front is never deactivated (the panel doesn't activate, and
/// focus_window skips Tauri's set_focus here, which would), so once the
/// island lets go, its key window has the keyboard again.
pub fn set_activating(win: &WebviewWindow, activating: bool) {
    with_ns_window(win, move |ns| {
        let me = ns as *const NSWindow as usize;
        if activating {
            KEY_WINDOW.store(me, Ordering::Relaxed);
            ns.makeKeyWindow();
        } else {
            let _ = KEY_WINDOW.compare_exchange(me, 0, Ordering::Relaxed, Ordering::Relaxed);
            if ns.isKeyWindow() {
                ns.resignKeyWindow();
            }
        }
    });
}

/// The app in front kept its activation all along (see set_activating).
pub fn give_focus_back() -> bool {
    true
}

/// Click-through here is the poll's ignoresMouseEvents toggle, not a region.
pub fn set_input_region(_win: &WebviewWindow, _rect: Option<(f64, f64, f64, f64)>) {}

/// Global shortcuts are Carbon hot keys on macOS: no permission needed.
pub fn global_shortcuts_blocked() -> Option<&'static str> {
    None
}

/// Option, not Ctrl+Alt, types the extra characters on a Mac keyboard, so no
/// Ctrl+Alt combination takes a character away.
pub fn ctrl_alt_types(_vk: u16, _shift: bool) -> Option<String> {
    None
}

// ── Desktop Ciel and the pill ─────────────────────────────────────────────────
// Placed with set_position, with the cursor poll deciding click-through, like
// the island and like Windows.

pub fn desktop_mode() -> super::DesktopMode {
    super::DesktopMode::Poll
}

/// The same floating, non-activating panel as the island.
pub fn prepare_desktop_window(win: &WebviewWindow, _mode: super::DesktopMode) -> bool {
    with_ns_window(win, make_panel);
    true
}

/// The cursor poll toggles click-through from the body hit test instead.
pub fn set_desktop_shape(_win: &WebviewWindow, _shape: super::MouseShape) {}

/// Layer-shell only (Linux).
pub fn set_layer_margins(_win: &WebviewWindow, _x: f64, _y: f64) {}

/// Layer-shell only (Linux).
pub fn set_layer_overlay(_win: &WebviewWindow, _on: bool) {}

/// Layer-shell only (Linux).
pub fn layer_display(_island: &WebviewWindow, _cloud: &WebviewWindow) -> Option<(f64, f64)> {
    None
}

/// Layer-shell only (Linux).
pub fn pet_layer_display(_island: &WebviewWindow, _pet: &WebviewWindow) -> Option<crate::desktop::logic::Display> {
    None
}

pub fn prepare_pill_window(win: &WebviewWindow, _mode: super::DesktopMode) -> bool {
    with_ns_window(win, make_panel);
    true
}

pub fn set_pill_edge(_win: &WebviewWindow, _edge: &str) {}

pub fn set_pill_input(_win: &WebviewWindow, _rects: Vec<(f64, f64, f64, f64)>) {}
