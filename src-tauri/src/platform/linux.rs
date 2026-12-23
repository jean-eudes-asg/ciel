// Linux: XDG directories for files, xdg-open for links and folders, and
// gtk-layer-shell for the island window.
//
// Wayland gives an app no global cursor position and no say over where its
// window goes, so the island works differently from Windows:
//   * it is a layer-shell surface anchored to the top edge, above everything,
//     on compositors that support it (COSMIC, KDE, wlroots — not GNOME);
//   * click-through is the window's input region, set to the island shape, so
//     the compositor itself sends every other click to whatever is underneath;
//   * the cursor comes from the page's own mouse events, which only fire over
//     the island, so on Wayland Ciel's eyes follow the pointer there only. On
//     X11 the pointer watch adds its position everywhere else.

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use gtk::glib::translate::ToGlibPtr;
use gtk::prelude::*;
use tauri::{AppHandle, WebviewWindow};

use super::{home_dir, LocalTime};

/// File name of the Claude Code relay.
pub const HOOK_EXE: &str = "ciel-hook";

/// Environment variable holding the home directory.
pub const HOME_VAR: &str = "HOME";

// ── Files ─────────────────────────────────────────────────────────────────────

/// An XDG base directory (`$XDG_CONFIG_HOME` …), or its fallback under the home
/// directory when it is unset or not absolute.
fn xdg(var: &str, fallback: &str) -> PathBuf {
    std::env::var_os(var)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home_dir().join(fallback))
}

/// ~/.config/ciel — preferences.
pub fn config_dir() -> PathBuf {
    xdg("XDG_CONFIG_HOME", ".config").join("ciel")
}

/// ~/.local/share/ciel — where ciel-hook, the inbox and the log live. The
/// relay has to sit at a stable path: an AppImage is mounted somewhere new on
/// every launch.
pub fn local_dir() -> PathBuf {
    xdg("XDG_DATA_HOME", ".local/share").join("ciel")
}

/// Where a saved image goes, best first: the XDG pictures folder named in
/// ~/.config/user-dirs.dirs, then ~/Pictures, ~/Downloads and the home folder.
/// The caller takes the first one that exists.
pub fn picture_dirs() -> Vec<PathBuf> {
    let home = home_dir();
    let mut dirs = Vec::new();
    let user_dirs = xdg("XDG_CONFIG_HOME", ".config").join("user-dirs.dirs");
    if let Ok(text) = std::fs::read_to_string(user_dirs) {
        if let Some(dir) = xdg_user_dir(&text, "XDG_PICTURES_DIR", &home) {
            dirs.push(dir);
        }
    }
    dirs.push(home.join("Pictures"));
    dirs.push(home.join("Downloads"));
    dirs.push(home);
    dirs
}

/// `XDG_PICTURES_DIR="$HOME/Pictures"` → /home/me/Pictures. Only the two forms
/// xdg-user-dirs writes are understood: "$HOME/…" and an absolute path.
fn xdg_user_dir(text: &str, key: &str, home: &Path) -> Option<PathBuf> {
    let line = text.lines().map(str::trim).find(|l| l.starts_with(key))?;
    let value = line.strip_prefix(key)?.trim_start().strip_prefix('=')?.trim();
    let value = value.strip_prefix('"')?.strip_suffix('"')?;
    let path = match value.strip_prefix("$HOME") {
        Some(rest) => home.join(rest.trim_start_matches('/')),
        None => PathBuf::from(value),
    };
    // "$HOME/" alone means "no pictures folder", by the spec.
    (path.is_absolute() && path != home).then_some(path)
}

/// Environment the webview must inherit, set before any thread or process
/// starts.
///
/// Inside an AppImage, WebKit uses the GStreamer bundled with it, and GStreamer
/// keeps its plugin registry in ~/.cache/gstreamer-1.0 by default — the same
/// file the system's GStreamer uses. The AppImage is mounted somewhere new on
/// every launch, so each launch would rewrite the system's registry with
/// plugin paths that vanish once Ciel quits. Give ours its own file.
pub fn prepare_environment() {
    prefer_x11_on_gnome();
    no_webkit_compositing_on_x11();
    follow_gnome_text_scaling();
    if std::env::var_os("APPIMAGE").is_none() || std::env::var_os("GST_REGISTRY").is_some() {
        return;
    }
    let cache = xdg("XDG_CACHE_HOME", ".cache").join("ciel");
    if std::fs::create_dir_all(&cache).is_ok() {
        std::env::set_var("GST_REGISTRY", cache.join("gstreamer-registry.bin"));
    }
}

/// GNOME on Wayland has no layer-shell and ignores where a regular window asks
/// to go, so the island lands in the middle of the screen. Through XWayland it
/// can be placed, and a Dock window survives "show desktop" (Super+D).
/// An inherited GDK_BACKEND=wayland is overridden too: editors and terminals
/// pass theirs down to every child. CIEL_X11=0 keeps the Wayland window.
fn prefer_x11_on_gnome() {
    let env = |k: &str| std::env::var(k).unwrap_or_default();
    if should_prefer_x11(
        &env("XDG_SESSION_TYPE"),
        &env("XDG_CURRENT_DESKTOP"),
        &env("CIEL_X11"),
        &env("DISPLAY"),
    ) {
        std::env::set_var("GDK_BACKEND", "x11");
    }
}

/// Only with XWayland actually there (`DISPLAY` set): forcing x11 without it
/// would leave GTK with no display at all.
fn should_prefer_x11(session: &str, desktop: &str, opt: &str, display: &str) -> bool {
    session.eq_ignore_ascii_case("wayland")
        && desktop.split(':').any(|d| d.eq_ignore_ascii_case("gnome"))
        && opt != "0"
        && !display.trim().is_empty()
}

/// On X11, WebKitGTK's compositing mode leaves a frozen copy of Ciel behind in
/// the transparent island once it folds. Without it the island repaints
/// properly, and it is small enough not to miss the GPU. An explicit value wins.
fn no_webkit_compositing_on_x11() {
    let x11 = std::env::var("GDK_BACKEND").is_ok_and(|b| b == "x11")
        || std::env::var("XDG_SESSION_TYPE").is_ok_and(|s| s.eq_ignore_ascii_case("x11"));
    if x11 && std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_none() {
        std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
    }
}

fn is_gnome(desktop: &str) -> bool {
    desktop.split(':').any(|d| d.eq_ignore_ascii_case("gnome"))
}

/// GNOME's "Large text" (text-scaling-factor > 1) makes WebKitGTK draw every
/// font larger inside a window sized in fixed pixels, so the island's content
/// was cut off (#122). The island's layout is its own, so it asks GDK to undo
/// that factor for this process only. An explicit GDK_DPI_SCALE always wins.
fn follow_gnome_text_scaling() {
    if std::env::var_os("GDK_DPI_SCALE").is_some()
        || !is_gnome(&std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default())
    {
        return;
    }
    let Ok(out) = Command::new("gsettings")
        .args(["get", "org.gnome.desktop.interface", "text-scaling-factor"])
        .output()
    else {
        return;
    };
    if let Some(scale) = dpi_scale_for(&String::from_utf8_lossy(&out.stdout)) {
        std::env::set_var("GDK_DPI_SCALE", scale);
    }
}

/// `"1.25\n"` → `Some("0.8")`; `None` for 1.0 or anything unreadable.
fn dpi_scale_for(gsettings_output: &str) -> Option<String> {
    let factor: f64 = gsettings_output.trim().parse().ok()?;
    if !(0.5..=3.0).contains(&factor) || (factor - 1.0).abs() < 0.01 {
        return None;
    }
    Some(format!("{:.4}", 1.0 / factor).trim_end_matches('0').trim_end_matches('.').to_string())
}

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

/// Creates `dir` and closes it to other users. The log, the inbox of dropped
/// files and the relay binary live under these directories; with the default
/// umask they would come out 0755 and readable by anyone on the machine.
pub fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
}

/// True when `dir` is a real directory (not a symlink), owned by us, with no
/// access for group or others: what `$XDG_RUNTIME_DIR` promises, checked
/// rather than assumed, since the socket in it decides who can answer a
/// permission request.
fn is_private_dir(dir: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    std::fs::symlink_metadata(dir)
        .map(|m| {
            m.file_type().is_dir() && m.uid() == unsafe { libc::getuid() } && m.mode() & 0o077 == 0
        })
        .unwrap_or(false)
}

/// Where ciel-hook finds us: `$XDG_RUNTIME_DIR/ciel.sock`, or
/// `/run/user/<uid>/ciel.sock` when the variable is missing. A directory
/// that is not ours and private means no relay at all — never a fallback to a
/// shared place like /tmp. Must match `socket_path()` in hook/src/unix.rs
/// exactly.
pub fn relay_socket_path() -> Option<PathBuf> {
    let dir = std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| PathBuf::from(format!("/run/user/{}", unsafe { libc::getuid() })));
    is_private_dir(&dir).then(|| dir.join("ciel.sock"))
}

// ── Who we are ────────────────────────────────────────────────────────────────

/// The account's full name: the first field of the passwd GECOS entry
/// ("Alex Martin,,,"), or nothing when it is unset.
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
    let _ = Command::new("xdg-open").arg(url).spawn();
}

pub fn reveal_folder(path: &str) {
    let _ = Command::new("xdg-open").arg(path).spawn();
}

/// The terminals tried, and what each wants before the command to run.
const TERMINALS: [(&str, &[&str]); 11] = [
    ("x-terminal-emulator", &["-e"]),
    ("gnome-terminal", &["--"]),
    ("ptyxis", &["--"]),
    ("kgx", &["-e"]),
    ("konsole", &["-e"]),
    ("xfce4-terminal", &["-x"]),
    ("kitty", &[]),
    ("alacritty", &["-e"]),
    ("foot", &[]),
    ("wezterm", &["start", "--"]),
    ("xterm", &["-e"]),
];

/// The session is locked, as logind knows it (GNOME and KDE tell it): asked
/// at that moment, nothing is watched (desk.rs). Unknown reads as unlocked.
pub fn session_locked() -> bool {
    use dbus::blocking::stdintf::org_freedesktop_dbus::Properties;
    let Ok(bus) = dbus::blocking::Connection::new_system() else { return false };
    let session = bus.with_proxy("org.freedesktop.login1", "/org/freedesktop/login1/session/auto", std::time::Duration::from_secs(2));
    session.get::<bool>("org.freedesktop.login1.Session", "LockedHint").unwrap_or(false)
}

/// Nothing says so on Linux yet.
pub fn presenting() -> bool {
    false
}

/// Runs `exe` in a terminal the user sees: theirs ($TERMINAL), the desktop's,
/// or the first one installed. True once one opened.
pub fn run_in_terminal(exe: &Path, args: &[String], _title: &str) -> bool {
    let run = |terminal: &str, before: &[&str]| {
        Command::new(terminal)
            .args(before)
            .arg(exe)
            .args(args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .is_ok()
    };
    let own = std::env::var("TERMINAL").ok().filter(|t| !t.trim().is_empty());
    own.is_some_and(|t| run(t.trim(), &["-e"])) || TERMINALS.iter().any(|(terminal, before)| run(terminal, before))
}

/// Our own `which`: the first executable file named `stem` on $PATH.
pub fn find_on_path(stem: &str) -> Option<PathBuf> {
    let dirs = std::env::var_os("PATH")?;
    std::env::split_paths(&dirs)
        .map(|dir| dir.join(stem))
        .find(|p| {
            std::fs::metadata(p)
                .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
                .unwrap_or(false)
        })
}

// ── Session windows ("Open terminal") ─────────────────────────────────────────
//
// Finding and raising a session's window lives in linux_focus.rs. There is no
// Claude desktop app for Linux.

pub fn open_claude_desktop() -> bool {
    false
}

/// Where the Codex CLI may be, best first: $PATH, then the usual per-user
/// install folders, which a desktop launch often leaves out of $PATH (npm's
/// global prefix, Volta, Bun, pnpm, and nvm with its newest Node first).
pub fn codex_candidates() -> Vec<PathBuf> {
    let home = home_dir();
    let mut out: Vec<PathBuf> = find_on_path("codex").into_iter().collect();
    for dir in [".local/bin", ".npm-global/bin", ".volta/bin", ".bun/bin", ".local/share/pnpm"] {
        out.push(home.join(dir).join("codex"));
    }
    out.push(PathBuf::from("/usr/local/bin/codex"));
    out.push(PathBuf::from("/usr/bin/codex"));
    let nvm = home.join(".nvm/versions/node");
    if let Ok(entries) = std::fs::read_dir(&nvm) {
        let mut versions: Vec<String> =
            entries.filter_map(|e| e.ok()?.file_name().into_string().ok()).collect();
        versions.sort_by(|a, b| crate::codex_plan::compare_versions(b, a));
        out.extend(versions.iter().map(|v| nvm.join(v).join("bin/codex")));
    }
    out.retain(|p| {
        std::fs::metadata(p)
            .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    });
    out
}

// ── Cursor ────────────────────────────────────────────────────────────────────

/// Nothing polls the cursor here: the page reports it over the island, and the
/// input region decides click-through (see the top of this file).
pub const CURSOR_POLL: bool = false;

pub fn cursor_physical() -> Option<(f64, f64)> {
    None
}

pub fn left_button_down() -> bool {
    false
}

pub fn any_button_down() -> bool {
    false
}

/// X11 tells any client the pointer's buttons, so the pointer watch sees a
/// press anywhere; Wayland shows no app the clicks in other windows. Main
/// thread only (GDK).
pub fn sees_clicks_outside() -> bool {
    sees_whole_screen()
}

/// An X11 session, not XWayland: there the X server only follows the pointer
/// over X11 windows, and elsewhere keeps saying where it last saw it (on the
/// island it just left, which then stayed open). Main thread only (GDK).
fn sees_whole_screen() -> bool {
    global_shortcuts_blocked() != Some("wayland")
        && gtk::gdk::Display::default().is_some_and(|d| d.type_().name() == "GdkX11Display")
}

// ── Island window ─────────────────────────────────────────────────────────────

/// The few gtk-layer-shell calls we need, straight from the C library.
mod layer {
    use gtk::ffi::GtkWindow;
    use std::os::raw::{c_char, c_int};

    pub const LAYER_TOP: c_int = 2;
    pub const LAYER_OVERLAY: c_int = 3;
    pub const EDGE_LEFT: c_int = 0;
    pub const EDGE_RIGHT: c_int = 1;
    pub const EDGE_TOP: c_int = 2;
    pub const EDGE_BOTTOM: c_int = 3;
    pub const KEYBOARD_NONE: c_int = 0;
    pub const KEYBOARD_ON_DEMAND: c_int = 2;

    #[link(name = "gtk-layer-shell")]
    extern "C" {
        pub fn gtk_layer_is_supported() -> c_int;
        pub fn gtk_layer_init_for_window(window: *mut GtkWindow);
        pub fn gtk_layer_set_namespace(window: *mut GtkWindow, name_space: *const c_char);
        pub fn gtk_layer_set_layer(window: *mut GtkWindow, layer: c_int);
        pub fn gtk_layer_set_anchor(window: *mut GtkWindow, edge: c_int, anchor: c_int);
        pub fn gtk_layer_set_margin(window: *mut GtkWindow, edge: c_int, margin: c_int);
        pub fn gtk_layer_set_monitor(window: *mut GtkWindow, monitor: *mut gtk::gdk::ffi::GdkMonitor);
        pub fn gtk_layer_set_exclusive_zone(window: *mut GtkWindow, zone: c_int);
        pub fn gtk_layer_set_keyboard_mode(window: *mut GtkWindow, mode: c_int);
    }
}

/// CIEL_LAYER_SHELL=0 is the way out on a compositor where it misbehaves.
fn layer_shell_wanted() -> bool {
    std::env::var("CIEL_LAYER_SHELL").map(|v| v != "0").unwrap_or(true)
}

/// True once the island window is a layer-shell surface.
static LAYER_SURFACE: AtomicBool = AtomicBool::new(false);

/// X11: the work area moves when a panel comes or goes (GNOME's top bar hidden
/// by Ciel's extension, or back while the screen is locked), and the island
/// sits at its top: `on_change` places it again. Waits on the X server, so it
/// costs nothing between changes. Nothing to do on Wayland's layer shell.
pub fn watch_workarea(on_change: impl Fn() + Send + 'static) {
    use tauri::Manager;
    use x11rb::connection::Connection;
    use x11rb::protocol::xproto::{AtomEnum, ChangeWindowAttributesAux, ConnectionExt, EventMask};
    use x11rb::protocol::Event;

    let x11 = sees_whole_screen();
    let watch = move || -> Result<(), Box<dyn std::error::Error>> {
        let (conn, screen) = x11rb::connect(None)?;
        let root = conn.setup().roots.get(screen).ok_or("no screen")?.root;
        let atom = |name: &str| conn.intern_atom(false, name.as_bytes()).ok()?.reply().ok().map(|r| r.atom);
        let watched: Vec<u32> = ["_NET_WORKAREA", "_GTK_WORKAREAS_D0"].iter().filter_map(|n| atom(n)).collect();
        let stacking = atom("_NET_CLIENT_LIST_STACKING");
        let mut last_top = None;
        conn.change_window_attributes(root, &ChangeWindowAttributesAux::new().event_mask(EventMask::PROPERTY_CHANGE))?;
        conn.flush()?;
        loop {
            if let Event::PropertyNotify(e) = conn.wait_for_event()? {
                if watched.contains(&e.atom) {
                    // The window manager writes several at once: place once, after them.
                    std::thread::sleep(std::time::Duration::from_millis(250));
                    while conn.poll_for_event()?.is_some() {}
                    on_change();
                } else if x11 && Some(e.atom) == stacking {
                    // Another above-window (e.g. video PiP) can overtake a dock.
                    // Raise without activating, once per change at the top.
                    let Some(win) = POINTER_WIN.get() else { continue };
                    let shared = win.state::<crate::Shared>();
                    if shared.gate.collapsed.load(Ordering::Relaxed)
                        || shared.gate.detached.load(Ordering::Relaxed)
                        || !shared.settings.lock().unwrap().pet_enabled() {
                        continue;
                    }
                    let reply = conn.get_property(false, root, e.atom, AtomEnum::WINDOW, 0, u32::MAX)?.reply()?;
                    let top = reply.value32().and_then(|ids| ids.last());
                    if top == last_top { continue; }
                    last_top = top;
                    let Some(top) = top else { continue };
                    let _ = win.run_on_main_thread(move || ISLAND_GTK.with(|cell| {
                        let Some(ours) = cell.borrow().as_ref().and_then(|gw| gw.window()) else { return };
                        let xid = unsafe { gdk_x11_window_get_xid(ours.to_glib_none().0) } as u32;
                        if xid != top && ours.is_viewable() {
                            ours.set_keep_above(true);
                            ours.raise();
                        }
                    }));
                }
            }
        }
    };
    let spawned = std::thread::Builder::new().name("ciel-workarea".into()).spawn(move || {
        if let Err(err) = watch() {
            crate::log::line(format!("work area: not watched: {err}"));
        }
    });
    if let Err(err) = spawned {
        crate::log::line(format!("work area: no thread: {err}"));
    }
}

/// The screens changed, or which one is the primary: started with the session
/// through XWayland, Ciel can be up before the primary screen is named, and
/// the island went to another one. Main thread only (GDK).
pub fn watch_monitors(on_change: impl Fn() + 'static) {
    if let Some(screen) = gtk::gdk::Screen::default() {
        screen.connect_monitors_changed(move |_| on_change());
    }
}

pub fn is_layer_surface() -> bool {
    LAYER_SURFACE.load(Ordering::Relaxed)
}

/// The input region last asked for, re-applied whenever the window is mapped:
/// GTK resets it to the whole window on map. Until the page reports the island
/// shape it is empty, so nothing takes the mouse.
type Region = Option<(f64, f64, f64, f64)>;
static PET_REGION: Mutex<([f64; 4], Option<[f64; 4]>)> = Mutex::new(([0.0; 4], None));
static INPUT_REGION: Mutex<Region> = Mutex::new(Some((0.0, 0.0, 0.0, 0.0)));

fn gtk_window_ptr(win: &gtk::ApplicationWindow) -> *mut gtk::ffi::GtkWindow {
    let w: &gtk::Window = win.upcast_ref();
    w.to_glib_none().0
}

/// WebKitGTK has no competing drop target to remove.
pub fn unblock_webview_drops(_app: &AppHandle) {}

/// Turns the island into an overlay surface on the top edge that never takes
/// the keyboard. Must run before the window is first shown: a layer surface
/// cannot be made out of a window the compositor already knows.
///
/// Without layer-shell (GNOME, X11, or CIEL_LAYER_SHELL=0) the window stays
/// an ordinary always-on-top window that refuses focus; where it lands is then
/// up to the window manager.
pub fn make_non_activating(win: &WebviewWindow) {
    let Ok(gw) = win.gtk_window() else { return };
    // The pointer watch reports the pointer leaving on every kind of window:
    // a regular one (GNOME, X11) misses `mouseout` just as a layer surface does.
    ISLAND_GTK.with(|cell| *cell.borrow_mut() = Some(gw.clone()));
    watch_pointer_leave(win);
    let wanted = layer_shell_wanted();
    let supported = unsafe { layer::gtk_layer_is_supported() } != 0;
    if !wanted || !supported || gw.is_realized() {
        let why = if !wanted {
            "CIEL_LAYER_SHELL=0"
        } else if supported {
            "window already shown"
        } else {
            "compositor has no layer-shell"
        };
        crate::log::line(format!("island is a regular window ({why})"));
        gw.set_accept_focus(false);
        if !gw.is_realized() {
            // On X11 a Dock is kept above everything and is the only kind of
            // window, besides the desktop, that "show desktop" leaves alone.
            // CIEL_DOCK=0 falls back to a utility window.
            let dock = std::env::var("CIEL_DOCK").map(|v| v != "0").unwrap_or(true);
            gw.set_type_hint(if dock {
                gtk::gdk::WindowTypeHint::Dock
            } else {
                gtk::gdk::WindowTypeHint::Utility
            });
        }
        gw.set_keep_above(true);
        return;
    }
    // tao gives undecorated Wayland windows an empty titlebar to force
    // client-side decorations. A layer surface has none, and a client-decorated
    // GtkWindow recomputes its own input region (shadow margins included) on
    // every map, over ours.
    gw.set_titlebar(None::<&gtk::Widget>);
    let ptr = gtk_window_ptr(&gw);
    unsafe {
        layer::gtk_layer_init_for_window(ptr);
        layer::gtk_layer_set_namespace(ptr, c"ciel".as_ptr());
        layer::gtk_layer_set_layer(ptr, layer::LAYER_OVERLAY);
        // Top edge only: the compositor centres the surface horizontally.
        layer::gtk_layer_set_anchor(ptr, layer::EDGE_TOP, 1);
        // -1: sit right against the screen edge, over any top panel, the way
        // the Mac island sits in the notch.
        layer::gtk_layer_set_exclusive_zone(ptr, -1);
        layer::gtk_layer_set_keyboard_mode(ptr, layer::KEYBOARD_NONE);
    }
    // WebKitGTK in a freshly mapped layer surface never paints its first frame
    // (seen on COSMIC, and reproduced with a bare GTK window + WebKitGTK, no
    // Tauri involved): the surface stays empty. Unmapping and mapping it once,
    // right after the first map, gets it drawing for good.
    let remapped = std::cell::Cell::new(false);
    gw.connect_map_event(move |w, _| {
        apply_input_region(w, *INPUT_REGION.lock().unwrap());
        if !remapped.replace(true) {
            let w = w.clone();
            gtk::glib::idle_add_local_once(move || {
                w.hide();
                w.show_all();
                apply_input_region(&w, *INPUT_REGION.lock().unwrap());
            });
        }
        gtk::glib::Propagation::Proceed
    });
    LAYER_SURFACE.store(true, Ordering::Relaxed);
    crate::log::line("island is a layer-shell overlay");
}

thread_local! {
    /// The island's GTK window, for the pointer watch (GTK main thread only).
    static ISLAND_GTK: std::cell::RefCell<Option<gtk::ApplicationWindow>> =
        const { std::cell::RefCell::new(None) };
}

/// GDK knows when the compositor takes the pointer away from our input region.
/// Only X11 and the GNOME extension can also tell us where it went.
static POINTER_WIN: std::sync::OnceLock<WebviewWindow> = std::sync::OnceLock::new();
static WATCH_WANTED: AtomicBool = AtomicBool::new(true);
thread_local! {
    static POINTER_TIMER: std::cell::RefCell<Option<gtk::glib::SourceId>> = const { std::cell::RefCell::new(None) };
}

fn watch_pointer_leave(win: &WebviewWindow) {
    let _ = POINTER_WIN.set(win.clone());
    start_pointer_watch();
}

pub fn set_pointer_watch(active: bool) {
    WATCH_WANTED.store(active, Ordering::Relaxed);
    gtk::glib::MainContext::default().invoke(|| {
        if WATCH_WANTED.load(Ordering::Relaxed) {
            start_pointer_watch();
        } else if let Some(timer) = POINTER_TIMER.with(|t| t.borrow_mut().take()) {
            // Dropping the source also ends the Shell watch on its own connection.
            timer.remove();
        }
    });
}

/// Main thread only.
fn start_pointer_watch() {
    if !WATCH_WANTED.load(Ordering::Relaxed) || POINTER_TIMER.with(|t| t.borrow().is_some()) {
        return;
    }
    use gtk::gdk::ModifierType as M;
    use tauri::Emitter;
    let Some(win) = POINTER_WIN.get().cloned() else { return };
    let x11 = sees_whole_screen();
    let shell = !x11 && crate::gnome_ext::gnome();
    let shell_pointer = if shell { listen_shell_pointer(&win) } else { None };
    let mut inside = false;
    let mut held_before = false;
    let mut alt_was_down = true;
    let mut last_position = None;
    let period = if x11 || shell { 33 } else { 100 };
    let timer = gtk::glib::timeout_add_local(std::time::Duration::from_millis(period), move || {
        if !WATCH_WANTED.load(Ordering::Relaxed) {
            return gtk::glib::ControlFlow::Continue;
        }
        if let Some(shell) = &shell_pointer {
            shell.refresh();
        }
        let sample = ISLAND_GTK.with(|cell| {
            let ours = cell.borrow().as_ref()?.window()?;
            let pointer = ours.display().default_seat()?.pointer()?;
            let (under, _, _) = pointer.window_at_position();
            let now_inside = under.is_some_and(|u| u.toplevel() == ours.toplevel());
            let (pos, mask) = if x11 || now_inside {
                let (_, x, y, mask) = ours.device_position(&pointer);
                (Some((x, y)), mask)
            } else {
                (None, M::empty())
            };
            Some((now_inside, pos, mask, ours.width()))
        });
        let Some((now_inside, local, mask, width)) = sample else { return gtk::glib::ControlFlow::Continue };
        let held = x11 && mask.intersects(M::BUTTON1_MASK | M::BUTTON2_MASK | M::BUTTON3_MASK);
        if held && !held_before && !now_inside {
            let _ = win.emit("pressed-outside", ());
        }
        held_before = held;
        let alt = x11 && mask.contains(M::MOD1_MASK);
        let alt_pressed = alt && !alt_was_down && now_inside && !mask.intersects(
            M::SHIFT_MASK | M::CONTROL_MASK | M::MOD3_MASK | M::MOD4_MASK | M::MOD5_MASK |
            M::SUPER_MASK | M::HYPER_MASK | M::META_MASK);
        alt_was_down = alt;
        let entered = now_inside && !inside;
        if now_inside != inside {
            inside = now_inside;
            let _ = win.emit("pointer-inside", inside);
        }
        let pos = local.or_else(|| shell_pointer.as_ref()?.local_position());
        // WebKit drives motion inside the panel. On the strip, keep using
        // native samples even after entry so the page never needs strip coordinates.
        let track = !inside || width == crate::island::STRIP_W as i32;
        if let Some(pos) = pos {
            if entered || alt_pressed || (track && last_position != Some((pos, width))) {
                emit_pointer(&win, pos, alt_pressed);
            }
        }
        last_position = pos.map(|p| (p, width));
        gtk::glib::ControlFlow::Continue
    });
    POINTER_TIMER.with(|t| *t.borrow_mut() = Some(timer));
}

// GDK and ShellPointer both give us window-local logical pixels. The strip
// and panel share a top edge and centre. Use the actual width because GTK
// can still be applying a resize in either direction.
fn panel_pointer((x, y): (i32, i32), width: i32) -> (i32, i32) {
    (x + (crate::island::PANEL_W as i32 - width) / 2, y)
}

fn emit_pointer(win: &WebviewWindow, (x, y): (i32, i32), alt_pressed: bool) {
    use tauri::Emitter;
    if alt_pressed && !INPUT_REGION.lock().unwrap().is_some_and(|(left, top, w, h)| {
        (left..left + w).contains(&f64::from(x)) && (top..top + h).contains(&f64::from(y))
    }) {
        return;
    }
    let Some(ours) = ISLAND_GTK.with(|cell| cell.borrow().as_ref()?.window()) else { return };
    let (x, y) = panel_pointer((x, y), ours.width());
    let screen_top = if y < 0 {
        ours.display().monitor_at_window(&ours).map_or(0, |m| m.geometry().y() - ours.origin().2)
    } else { 0 };
    let _ = win.emit("cursor", crate::island::CursorPayload {
        x: f64::from(x), y: f64::from(y), alt_pressed, screen_top: f64::from(screen_top),
    });
}

struct ShellPointer {
    bus: gtk::gio::DBusConnection,
    subscriptions: Vec<gtk::gio::SignalSubscriptionId>,
    position: std::rc::Rc<std::cell::Cell<Option<(i32, i32)>>>,
    supports_alt: std::rc::Rc<std::cell::Cell<bool>>,
    alt_down: std::rc::Rc<std::cell::Cell<bool>>,
    asked: std::cell::Cell<Option<std::time::Instant>>,
}

fn shell_to_island((x, y): (i32, i32)) -> Option<(i32, i32)> {
    let (_, ox, oy) = ISLAND_GTK.with(|cell| cell.borrow().as_ref()?.window())?.origin();
    Some((x - ox, y - oy))
}

impl ShellPointer {
    fn local_position(&self) -> Option<(i32, i32)> {
        self.position.get().and_then(shell_to_island)
    }

    fn watch(&self, on: bool) {
        use gtk::gio::{Cancellable, DBusCallFlags};
        let (path, iface) = crate::gnome_ext::SHELL;
        let position = self.position.clone();
        self.bus.call(Some("org.gnome.Shell"), path, iface, "PointerWatch", Some(&(on,).to_variant()),
            None, DBusCallFlags::NONE, 2000, Cancellable::NONE, move |reply| {
                if reply.is_err() { position.set(None); }
            });
    }

    // The Shell can reload the extension while the island stays open.
    fn refresh(&self) {
        use gtk::gio::{Cancellable, DBusCallFlags};
        use std::time::{Duration, Instant};
        if self.asked.get().is_some_and(|at| at.elapsed() < Duration::from_secs(5)) { return; }
        self.asked.set(Some(Instant::now()));
        let (path, iface) = crate::gnome_ext::SHELL;
        let supported = self.supports_alt.clone();
        self.bus.call(Some("org.gnome.Shell"), path, "org.freedesktop.DBus.Properties", "Get",
            Some(&(iface, "Version").to_variant()), None, DBusCallFlags::NONE, 800, Cancellable::NONE, move |reply| {
                let version = reply.ok().and_then(|v| v.child_value(0).as_variant()?.get::<u32>());
                supported.set(version.is_some_and(|v| v >= crate::gnome_ext::POINTER_ALT_VERSION));
            });
        self.watch(true);
    }
}

impl Drop for ShellPointer {
    fn drop(&mut self) {
        for id in self.subscriptions.drain(..) { self.bus.signal_unsubscribe(id); }
        self.watch(false);
    }
}

// The extension has a single PointerWatch per sender and emits only changes.
// Share its last signal and subscription. Only the last user sends "off".
thread_local! {
    static SHELL_POINTER: std::cell::RefCell<std::rc::Weak<ShellPointer>> = std::cell::RefCell::default();
    static PET_SHELL: std::cell::RefCell<Option<std::rc::Rc<ShellPointer>>> = const { std::cell::RefCell::new(None) };
    static PET_TIMER: std::cell::RefCell<Option<gtk::glib::SourceId>> = const { std::cell::RefCell::new(None) };
    static PET_RELEASE: std::cell::RefCell<Option<(gtk::gdk::Keymap, gtk::glib::SignalHandlerId)>> = const { std::cell::RefCell::new(None) };
}

fn listen_shell_pointer(win: &WebviewWindow) -> Option<std::rc::Rc<ShellPointer>> {
    if let Some(active) = SHELL_POINTER.with(|s| s.borrow().upgrade()) { return Some(active); }
    use gtk::gio::{self, BusType, Cancellable, DBusSignalFlags};
    use std::{cell::Cell, rc::Rc};
    let bus = gio::bus_get_sync(BusType::Session, Cancellable::NONE).ok()?;
    let (path, iface) = crate::gnome_ext::SHELL;
    let position = Rc::new(Cell::new(None));
    let supports_alt = Rc::new(Cell::new(false));
    let point = position.clone();
    let pointer = bus.signal_subscribe(Some("org.gnome.Shell"), Some(iface), Some("Pointer"), Some(path), None,
        DBusSignalFlags::NONE, move |_, _, _, _, _, args| point.set(args.get::<(i32, i32)>()));
    let point = position.clone();
    let supported = supports_alt.clone();
    let alt_down = Rc::new(Cell::new(false));
    let down = alt_down.clone();
    let win = win.clone();
    let alt = bus.signal_subscribe(Some("org.gnome.Shell"), Some(iface), Some("Alt"), Some(path), None,
        DBusSignalFlags::NONE, move |_, _, _, _, _, args| {
            down.set(args.get() == Some((true,)));
            if supported.get() && PET_SHELL.with(|s| s.borrow().is_some()) {
                use tauri::Manager;
                crate::pet::alt_sample(win.app_handle(), down.get());
            }
            if WATCH_WANTED.load(Ordering::Relaxed) && supported.get() && down.get() {
                if let Some(pos) = point.get().and_then(shell_to_island) {
                    emit_pointer(&win, pos, true);
                }
            }
        });
    let shell = Rc::new(ShellPointer {
        bus, subscriptions: vec![pointer, alt], position, supports_alt, alt_down, asked: Cell::new(None),
    });
    SHELL_POINTER.with(|s| *s.borrow_mut() = Rc::downgrade(&shell));
    shell.refresh();
    Some(shell)
}

fn pet_shell() -> Option<std::rc::Rc<ShellPointer>> {
    if !crate::gnome_ext::gnome() { return None; }
    listen_shell_pointer(POINTER_WIN.get()?)
}

// XWayland and GDK put the island's origin in Shell coordinates. Tauri's
// monitor work areas and the pet centre are in physical pixels.
fn pet_pixels((x, y): (i32, i32)) -> [f64; 2] {
    let scale = ISLAND_GTK.with(|g| g.borrow().as_ref().map_or(1, |w| w.scale_factor()));
    [f64::from(x * scale), f64::from(y * scale)]
}

pub fn pet_pointer_once(app: AppHandle, request: u64) {
    if sees_whole_screen() {
        let point = gtk::gdk::Display::default().and_then(|d| d.default_seat()?.pointer()).map(|p| {
            let (_, x, y) = p.position();
            pet_pixels((x, y))
        });
        return crate::pet::called(&app, request, point);
    }
    let Some(shell) = pet_shell() else { return crate::pet::called(&app, request, None) };
    if let Some(point) = shell.position.get() {
        return crate::pet::called(&app, request, Some(pet_pixels(point)));
    }
    // A newly started watch emits on its first unlocked 33 ms tick. Bound
    // the wait if the extension is absent, reloading or the screen locked.
    let start = std::time::Instant::now();
    gtk::glib::timeout_add_local(std::time::Duration::from_millis(16), move || {
        let point = shell.position.get();
        if point.is_none() && start.elapsed().as_millis() < 500 { return gtk::glib::ControlFlow::Continue; }
        crate::pet::called(&app, request, point.map(pet_pixels));
        gtk::glib::ControlFlow::Break
    });
}

pub fn stop_pet_alt(waiting: bool) {
    if let Some(timer) = PET_TIMER.take() { timer.remove(); }
    if !waiting {
        PET_SHELL.take();
        if let Some((keys, id)) = PET_RELEASE.take() { keys.disconnect(id); }
    }
}

pub fn watch_pet_alt(app: AppHandle) {
    use gtk::gdk::ModifierType as M;
    if !sees_whole_screen() {
        let Some(shell) = pet_shell() else { return crate::pet::no_alt(&app) };
        let held = shell.supports_alt.get() && shell.alt_down.get();
        PET_SHELL.set(Some(shell));
        if held { crate::pet::alt_sample(&app, true); }
        return;
    }
    stop_pet_alt(false);
    // A sidestep moves the pet out from under the pointer. Hear Alt up
    // even after leaving has stopped the X11 pointer samples.
    if let Some(keys) = gtk::gdk::Display::default().and_then(|d| gtk::gdk::Keymap::for_display(&d)) {
        let handle = app.clone();
        let id = keys.connect_state_changed(move |keys| {
            if keys.modifier_state() & M::MOD1_MASK.bits() == 0 { crate::pet::alt_sample(&handle, false); }
        });
        PET_RELEASE.set(Some((keys, id)));
    }
    let timer = gtk::glib::timeout_add_local(std::time::Duration::from_millis(33), move || {
        let down = ISLAND_GTK.with(|g| {
            let window = g.borrow().as_ref()?.window()?;
            let pointer = window.display().default_seat()?.pointer()?;
            let (_, _, _, mask) = window.device_position(&pointer);
            Some(mask.contains(M::MOD1_MASK) && !mask.intersects(M::SHIFT_MASK | M::CONTROL_MASK |
                M::MOD3_MASK | M::MOD4_MASK | M::MOD5_MASK | M::SUPER_MASK | M::HYPER_MASK | M::META_MASK))
        }).unwrap_or(false);
        crate::pet::alt_sample(&app, down);
        gtk::glib::ControlFlow::Continue
    });
    PET_TIMER.set(Some(timer));
}


/// Puts the layer surface on the display whose logical origin is (`x`, `y`).
///
/// A layer surface ignores `set_position`: without an explicit output the
/// compositor maps it on whichever display has focus at that moment, so on a
/// multi-monitor Hyprland or Sway desktop the island wandered from one screen
/// to the other every time it was remapped. A no-op for a regular window, which
/// `set_position` already places.
pub fn pin_to_monitor(win: &WebviewWindow, x: i32, y: i32) {
    if !LAYER_SURFACE.load(Ordering::Relaxed) {
        return;
    }
    let Ok(gw) = win.gtk_window() else { return };
    let display = gw.display();
    let monitor = (0..display.n_monitors())
        .filter_map(|i| display.monitor(i))
        .find(|m| {
            let g = m.geometry();
            g.x() == x && g.y() == y
        });
    let Some(monitor) = monitor else { return };
    let mon_ptr: *mut gtk::gdk::ffi::GdkMonitor = monitor.to_glib_none().0;
    unsafe { layer::gtk_layer_set_monitor(gtk_window_ptr(&gw), mon_ptr) };
}

/// Temporarily allow keyboard focus so a text field inside the island can be
/// typed in.
pub fn set_activating(win: &WebviewWindow, activating: bool) {
    let Ok(gw) = win.gtk_window() else { return };
    // The island is created `focusable: false` (tauri.linux.conf.json), so GTK
    // refuses focus until we say otherwise — on a layer surface too.
    gw.set_accept_focus(activating);
    if LAYER_SURFACE.load(Ordering::Relaxed) {
        let mode = if activating { layer::KEYBOARD_ON_DEMAND } else { layer::KEYBOARD_NONE };
        unsafe { layer::gtk_layer_set_keyboard_mode(gtk_window_ptr(&gw), mode) };
    }
}

/// Windows gives the keyboard back to the app that had it before a search in
/// the island; here the desktop does that itself when the island lets go.
pub fn give_focus_back() -> bool {
    false
}

/// Only this rectangle (window-logical pixels) takes the mouse; `None` means
/// the whole window does. Everything outside goes to the window underneath.
pub fn set_input_region(win: &WebviewWindow, rect: Region) {
    *INPUT_REGION.lock().unwrap() = rect;
    let Ok(gw) = win.gtk_window() else { return };
    apply_input_region(&gw, rect);
}

pub fn set_pet_input_region(win: &WebviewWindow, body: [f64; 4], card: Option<[f64; 4]>) {
    *PET_REGION.lock().unwrap() = (body, card);
    let Ok(gw) = win.gtk_window() else { return };
    apply_pet_region(&gw, (body, card));
}

fn apply_pet_region(gw: &gtk::ApplicationWindow, (body, card): ([f64; 4], Option<[f64; 4]>)) {
    let Some(window) = gw.window() else { return };
    let region = gtk::cairo::Region::create();
    for [x, y, w, h] in std::iter::once(body).chain(card) {
        let _ = region.union_rectangle(&gtk::cairo::RectangleInt::new(
            x.round() as i32, y.round() as i32, w.round() as i32, h.round() as i32,
        ));
    }
    window.input_shape_combine_region(&region, 0, 0);
}

fn apply_input_region(gw: &impl IsA<gtk::Widget>, rect: Region) {
    match rect {
        None => gw.input_shape_combine_region(None),
        Some((x, y, w, h)) => {
            let Some(gdk_window) = gw.window() else { return };
            let region = gtk::cairo::Region::create_rectangle(&gtk::cairo::RectangleInt::new(
                x.floor() as i32,
                y.floor() as i32,
                w.ceil().max(0.0) as i32,
                h.ceil().max(0.0) as i32,
            ));
            gdk_window.input_shape_combine_region(&region, 0, 0);
        }
    }
}

// ── Global shortcuts ──────────────────────────────────────────────────────────

/// Global shortcuts are X11 key grabs. A Wayland session has no such thing: a
/// grab made through XWayland only sees keys typed into other X11 windows, so
/// it would look registered and never fire. On Wayland the shortcuts go to the
/// desktop through the XDG GlobalShortcuts portal instead (portal.rs), and
/// where there is none Settings explains how to bind `ciel --shortcut <id>`
/// in the desktop's own keyboard settings.
pub fn global_shortcuts_blocked() -> Option<&'static str> {
    let set = |var: &str| std::env::var_os(var).is_some_and(|v| !v.is_empty());
    let wayland = set("WAYLAND_DISPLAY")
        || std::env::var("XDG_SESSION_TYPE").is_ok_and(|v| v.eq_ignore_ascii_case("wayland"));
    if wayland {
        Some("wayland")
    } else if !set("DISPLAY") {
        Some("no-display")
    } else {
        None
    }
}

/// On X11, AltGr is a modifier of its own (ISO_Level3_Shift): Ctrl+Alt+key
/// never stands for it, so no combination takes a character away.
pub fn ctrl_alt_types(_vk: u16, _shift: bool) -> Option<String> {
    None
}

// ── Desktop Ciel window ──────────────────────────────────────────────────────
//
// Where the window may go decides everything here:
//   * X11 places any window where it is asked: an ordinary always-on-top
//     window, moved with set_position;
//   * a layer-shell compositor won't move a toplevel, but anchors a layer
//     surface wherever its margins say, on the island's display;
//   * GNOME on Wayland has neither, so the feature is off there.
// In every case the input region is Ciel's body, so clicks anywhere else go
// to the desktop underneath without any cursor polling.

/// Which of the three applies. Must run on the GTK main thread.
pub fn desktop_mode() -> super::DesktopMode {
    use gtk::glib::prelude::ObjectExt;
    let wayland = gtk::gdk::Display::default()
        .map(|d| d.type_().name().contains("Wayland"))
        .unwrap_or(false);
    let layer = layer_shell_wanted() && unsafe { layer::gtk_layer_is_supported() } != 0;
    if layer {
        super::DesktopMode::Layer
    } else if !wayland {
        super::DesktopMode::Window
    } else {
        super::DesktopMode::Off
    }
}

/// The input shape last asked for the desktop Ciel, re-applied on every map.
static CLOUD_SHAPE: Mutex<super::MouseShape> = Mutex::new(super::MouseShape::Empty);

/// Sets the window up for `mode` before it is ever shown. False means it can't
/// be used (a layer surface can't be made from a window already shown).
pub fn prepare_desktop_window(win: &WebviewWindow, mode: super::DesktopMode) -> bool {
    let Ok(gw) = win.gtk_window() else { return false };
    gw.set_accept_focus(false);
    let pet = win.label() == crate::pet::LABEL;
    let reapply = move |w: &gtk::ApplicationWindow| {
        if pet {
            apply_pet_region(w, *PET_REGION.lock().unwrap());
        } else {
            apply_mouse_shape(w, *CLOUD_SHAPE.lock().unwrap());
        }
    };
    if pet {
        // On XWayland the compositor can clip the input shape to the old
        // window size. Restore the latest body and card after GTK resizes.
        gw.connect_size_allocate(move |w, _| reapply(w));
    }
    match mode {
        super::DesktopMode::Layer => {
            if gw.is_realized() {
                crate::log::line("desktop Ciel: window already shown, no layer surface");
                return false;
            }
            gw.set_titlebar(None::<&gtk::Widget>);
            let ptr = gtk_window_ptr(&gw);
            unsafe {
                layer::gtk_layer_init_for_window(ptr);
                let namespace = if pet { c"ciel-pet" } else { c"ciel-cloud" };
                layer::gtk_layer_set_namespace(ptr, namespace.as_ptr());
                // The cloud sits below fullscreen video. The pet stays on top.
                layer::gtk_layer_set_layer(ptr, if pet { layer::LAYER_OVERLAY } else { layer::LAYER_TOP });
                layer::gtk_layer_set_anchor(ptr, layer::EDGE_TOP, 1);
                layer::gtk_layer_set_anchor(ptr, layer::EDGE_LEFT, 1);
                // -1: margins count from the display's corner, panels or not,
                // the same origin the island uses.
                layer::gtk_layer_set_exclusive_zone(ptr, -1);
                layer::gtk_layer_set_keyboard_mode(ptr, layer::KEYBOARD_NONE);
            }
            // Same first-frame problem as the island (see make_non_activating).
            let remapped = std::cell::Cell::new(false);
            gw.connect_map_event(move |w, _| {
                reapply(w);
                if !remapped.replace(true) {
                    let w = w.clone();
                    gtk::glib::idle_add_local_once(move || {
                        w.hide();
                        w.show_all();
                        reapply(&w);
                    });
                }
                gtk::glib::Propagation::Proceed
            });
            true
        }
        super::DesktopMode::Window => {
            if pet && !gw.is_realized() {
                gw.set_type_hint(gtk::gdk::WindowTypeHint::Dock);
                gw.set_keep_above(true);
            }
            gw.connect_map_event(move |w, _| {
                reapply(w);
                gtk::glib::Propagation::Proceed
            });
            true
        }
        _ => false,
    }
}

/// Which part of the desktop Ciel takes the mouse. Main thread.
pub fn set_desktop_shape(win: &WebviewWindow, shape: super::MouseShape) {
    *CLOUD_SHAPE.lock().unwrap() = shape;
    let Ok(gw) = win.gtk_window() else { return };
    apply_mouse_shape(&gw, shape);
}

fn apply_mouse_shape(gw: &impl IsA<gtk::Widget>, shape: super::MouseShape) {
    use gtk::cairo::{RectangleInt, Region};
    if shape == super::MouseShape::Whole {
        gw.input_shape_combine_region(None);
        return;
    }
    let Some(gdk_window) = gw.window() else { return };
    match shape {
        super::MouseShape::Whole => {}
        super::MouseShape::Empty => {
            let region = Region::create_rectangle(&RectangleInt::new(0, 0, 0, 0));
            gdk_window.input_shape_combine_region(&region, 0, 0);
        }
        super::MouseShape::Disc { cx, cy, r } => {
            // A region is made of rectangles: stack 2 px rows into a disc.
            let region = Region::create_rectangle(&RectangleInt::new(0, 0, 0, 0));
            let mut y = (cy - r).floor();
            while y < cy + r {
                let mid = y + 1.0 - cy;
                let half = (r * r - mid * mid).max(0.0).sqrt();
                let row = RectangleInt::new(
                    (cx - half).floor() as i32,
                    y as i32,
                    (2.0 * half).ceil() as i32,
                    2,
                );
                let _ = region.union_rectangle(&row);
                y += 2.0;
            }
            gdk_window.input_shape_combine_region(&region, 0, 0);
        }
    }
}

/// Layer surface only: puts the top-left corner at (x, y), logical pixels from
/// the display's corner. Main thread.
pub fn set_layer_margins(win: &WebviewWindow, x: f64, y: f64) {
    let Ok(gw) = win.gtk_window() else { return };
    let ptr = gtk_window_ptr(&gw);
    unsafe {
        layer::gtk_layer_set_margin(ptr, layer::EDGE_LEFT, x.round() as i32);
        layer::gtk_layer_set_margin(ptr, layer::EDGE_TOP, y.round() as i32);
    }
}

/// Layer surface only: `on` stretches it over the whole display — how a drag
/// gets exact pointer positions on Wayland, where a surface that moves under
/// the pointer can't tell where it is — and `off` folds it back to Ciel's
/// size in the corner. Main thread.
pub fn set_layer_overlay(win: &WebviewWindow, on: bool) {
    let Ok(gw) = win.gtk_window() else { return };
    let ptr = gtk_window_ptr(&gw);
    unsafe {
        layer::gtk_layer_set_anchor(ptr, layer::EDGE_RIGHT, on as i32);
        layer::gtk_layer_set_anchor(ptr, layer::EDGE_BOTTOM, on as i32);
        if on {
            layer::gtk_layer_set_margin(ptr, layer::EDGE_LEFT, 0);
            layer::gtk_layer_set_margin(ptr, layer::EDGE_TOP, 0);
        }
    }
}

/// Layer surface only: puts the desktop Ciel on the island's display and
/// returns that display's logical size. Main thread.
pub fn layer_display(island: &WebviewWindow, cloud: &WebviewWindow) -> Option<(f64, f64)> {
    let g = layer_monitor(island, cloud)?.geometry();
    Some((g.width() as f64, g.height() as f64))
}

/// Margins are relative to this monitor, even when its desktop origin is negative.
pub fn pet_layer_display(island: &WebviewWindow, pet: &WebviewWindow) -> Option<crate::desktop::logic::Display> {
    use crate::desktop::logic::{Display, Rect};
    let monitor = layer_monitor(island, pet)?;
    let (g, area) = (monitor.geometry(), monitor.workarea());
    let frame = Rect { x: 0.0, y: 0.0, w: g.width() as f64, h: g.height() as f64 };
    let work = Rect {
        x: (area.x() - g.x()) as f64,
        y: (area.y() - g.y()) as f64,
        w: area.width() as f64,
        h: area.height() as f64,
    };
    Some(Display { frame, work, scale: 1.0 })
}

fn layer_monitor(island: &WebviewWindow, companion: &WebviewWindow) -> Option<gtk::gdk::Monitor> {
    let island_gw = island.gtk_window().ok()?;
    let display = gtk::gdk::Display::default()?;
    let monitor = island_gw
        .window()
        .and_then(|w| display.monitor_at_window(&w))
        .or_else(|| display.primary_monitor())
        .or_else(|| display.monitor(0))?;
    if let Ok(gw) = companion.gtk_window() {
        unsafe { layer::gtk_layer_set_monitor(gtk_window_ptr(&gw), monitor.to_glib_none().0) };
    }
    Some(monitor)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pointer_stays_in_panel_coordinates_when_the_window_shrinks() {
        let panel = crate::island::PANEL_W as i32;
        let strip = crate::island::STRIP_W as i32;
        for (x, y) in [(360, 0), (240, 1), (215, 32), (505, 57), (360, -28)] {
            assert_eq!(panel_pointer((x, y), panel), (x, y));
            assert_eq!(panel_pointer((x - 240, y), strip), (x, y));
        }
    }

    #[test]
    fn only_a_private_directory_of_ours_can_hold_the_relay_socket() {
        let base = std::env::temp_dir().join(format!("ciel-rt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let dir = base.join("runtime");
        std::fs::create_dir_all(&dir).unwrap();
        let set = |mode| std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(mode)).unwrap();

        set(0o700);
        assert!(is_private_dir(&dir));

        // Readable or reachable by group or others: no.
        for open in [0o750, 0o705, 0o755, 0o777, 0o1777] {
            set(open);
            assert!(!is_private_dir(&dir), "{open:o} must be refused");
        }

        // A symlink to a private directory: no, the link itself is what we got.
        set(0o700);
        let link = base.join("link");
        std::os::unix::fs::symlink(&dir, &link).unwrap();
        assert!(!is_private_dir(&link));

        // Missing: no.
        assert!(!is_private_dir(&base.join("missing")));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn x11_is_only_preferred_on_gnome_wayland_unless_opted_out() {
        assert!(should_prefer_x11("wayland", "ubuntu:GNOME", "", ":0"));
        assert!(!should_prefer_x11("x11", "ubuntu:GNOME", "", ":0"));
        assert!(!should_prefer_x11("wayland", "KDE", "", ":0"));
        assert!(!should_prefer_x11("wayland", "GNOME", "0", ":0"));
        // No XWayland: keep the Wayland window rather than no display at all.
        assert!(!should_prefer_x11("wayland", "GNOME", "", ""));
    }

    #[test]
    fn text_scaling_is_undone_for_the_island() {
        assert_eq!(dpi_scale_for("1.25\n").as_deref(), Some("0.8"));
        assert_eq!(dpi_scale_for("1.5").as_deref(), Some("0.6667"));
        assert_eq!(dpi_scale_for("1.0").as_deref(), None);
        assert_eq!(dpi_scale_for("").as_deref(), None);
        assert_eq!(dpi_scale_for("nonsense").as_deref(), None);
        assert_eq!(dpi_scale_for("40").as_deref(), None);
    }

    #[test]
    fn private_dirs_are_closed_to_everyone_else() {
        use std::os::unix::fs::MetadataExt;
        let dir = std::env::temp_dir().join(format!("ciel-priv-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        ensure_private_dir(&dir).unwrap();
        assert_eq!(std::fs::metadata(&dir).unwrap().mode() & 0o777, 0o700);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_pictures_folder_comes_from_user_dirs() {
        let home = Path::new("/home/me");
        let text = "# written by xdg-user-dirs-update\nXDG_DESKTOP_DIR=\"$HOME/Desktop\"\nXDG_PICTURES_DIR=\"$HOME/Images\"\n";
        assert_eq!(xdg_user_dir(text, "XDG_PICTURES_DIR", home), Some(PathBuf::from("/home/me/Images")));
        let absolute = "XDG_PICTURES_DIR=\"/data/pics\"";
        assert_eq!(xdg_user_dir(absolute, "XDG_PICTURES_DIR", home), Some(PathBuf::from("/data/pics")));
        // "$HOME/" means the folder is disabled; relative paths are not paths.
        assert_eq!(xdg_user_dir("XDG_PICTURES_DIR=\"$HOME/\"", "XDG_PICTURES_DIR", home), None);
        assert_eq!(xdg_user_dir("XDG_PICTURES_DIR=\"pics\"", "XDG_PICTURES_DIR", home), None);
        assert_eq!(xdg_user_dir("", "XDG_PICTURES_DIR", home), None);
    }
}

// ── Flow dictation's pill ─────────────────────────────────────────────────────
//
// The pill rests at the bottom (or on the left or right edge) of the screen.
// On X11 it is an ordinary always-on-top window placed with set_position; on a
// layer-shell compositor a layer surface anchored to that edge. Either way the
// input region is the pill and its bubble, so clicks anywhere else go through.

/// The pill's input rectangles, re-applied on every map.
static PILL_SHAPE: Mutex<Vec<(f64, f64, f64, f64)>> = Mutex::new(Vec::new());

/// Sets the pill's window up before it is ever shown. Main thread.
pub fn prepare_pill_window(win: &WebviewWindow, mode: super::DesktopMode) -> bool {
    let Ok(gw) = win.gtk_window() else { return false };
    gw.set_accept_focus(false);
    let reapply = |w: &gtk::ApplicationWindow| apply_rects(w, &PILL_SHAPE.lock().unwrap());
    match mode {
        super::DesktopMode::Layer => {
            if gw.is_realized() {
                return false;
            }
            gw.set_titlebar(None::<&gtk::Widget>);
            let ptr = gtk_window_ptr(&gw);
            unsafe {
                layer::gtk_layer_init_for_window(ptr);
                layer::gtk_layer_set_namespace(ptr, c"ciel-pill".as_ptr());
                layer::gtk_layer_set_layer(ptr, layer::LAYER_OVERLAY);
                layer::gtk_layer_set_anchor(ptr, layer::EDGE_BOTTOM, 1);
                layer::gtk_layer_set_exclusive_zone(ptr, 0);
                layer::gtk_layer_set_keyboard_mode(ptr, layer::KEYBOARD_NONE);
            }
            let remapped = std::cell::Cell::new(false);
            gw.connect_map_event(move |w, _| {
                reapply(w);
                if !remapped.replace(true) {
                    let w = w.clone();
                    gtk::glib::idle_add_local_once(move || {
                        w.hide();
                        w.show_all();
                        apply_rects(&w, &PILL_SHAPE.lock().unwrap());
                    });
                }
                gtk::glib::Propagation::Proceed
            });
            true
        }
        super::DesktopMode::Window => {
            if !gw.is_realized() {
                gw.set_type_hint(gtk::gdk::WindowTypeHint::Dock);
            }
            gw.set_keep_above(true);
            gw.connect_map_event(move |w, _| {
                reapply(w);
                gtk::glib::Propagation::Proceed
            });
            true
        }
        _ => false,
    }
}

/// Layer surface only: anchors the pill to its edge, centred along it. Main thread.
pub fn set_pill_edge(win: &WebviewWindow, edge: &str) {
    let Ok(gw) = win.gtk_window() else { return };
    let ptr = gtk_window_ptr(&gw);
    unsafe {
        layer::gtk_layer_set_anchor(ptr, layer::EDGE_BOTTOM, (edge == "bottom") as i32);
        layer::gtk_layer_set_anchor(ptr, layer::EDGE_LEFT, (edge == "left") as i32);
        layer::gtk_layer_set_anchor(ptr, layer::EDGE_RIGHT, (edge == "right") as i32);
        layer::gtk_layer_set_anchor(ptr, layer::EDGE_TOP, 0);
    }
}

/// The parts of the pill's window that take the mouse. Main thread.
pub fn set_pill_input(win: &WebviewWindow, rects: Vec<(f64, f64, f64, f64)>) {
    *PILL_SHAPE.lock().unwrap() = rects.clone();
    let Ok(gw) = win.gtk_window() else { return };
    apply_rects(&gw, &rects);
}

// ── The dock's window (dock/linux.rs) ─────────────────────────────────────────
// A Dock window on X11 (XWayland on GNOME's Wayland): above the others, never
// focused, its input shape the bar, and its strut the bottom of one screen.

/// Each dock window's input shape, by label, for when it is mapped again.
static DOCK_SHAPE: Mutex<Option<std::collections::HashMap<String, Vec<(f64, f64, f64, f64)>>>> = Mutex::new(None);

extern "C" {
    fn gdk_x11_window_get_xid(window: *mut gtk::gdk::ffi::GdkWindow) -> std::os::raw::c_ulong;
}

/// Before it is first shown. Main thread.
pub fn prepare_dock_window(win: &WebviewWindow) {
    let Ok(gw) = win.gtk_window() else { return };
    gw.set_accept_focus(false);
    if !gw.is_realized() {
        gw.set_type_hint(gtk::gdk::WindowTypeHint::Dock);
    }
    gw.set_keep_above(true);
    let label = win.label().to_string();
    gw.connect_map_event(move |w, _| {
        if let Some(rects) = DOCK_SHAPE.lock().unwrap().as_ref().and_then(|s| s.get(&label)) {
            apply_rects(w, rects);
        }
        gtk::glib::Propagation::Proceed
    });
}

/// Moves and resizes a window in one go (physical pixels), as one request to
/// the window manager: no frame where it has its new size at its old place.
/// Main thread.
pub fn move_resize(win: &WebviewWindow, x: i32, y: i32, width: i32, height: i32) {
    let Ok(gw) = win.gtk_window() else { return };
    let scale = win.scale_factor().unwrap_or(1.0);
    let at = |v: i32| (v as f64 / scale).round() as i32;
    gw.resize(at(width).max(1), at(height).max(1));
    gw.move_(at(x), at(y));
}

/// A window over the others that never takes the keyboard, even when shown
/// or clicked (the dock's hover window): what was typed in stays where it was.
pub fn prepare_popup_window(win: &WebviewWindow) {
    let Ok(gw) = win.gtk_window() else { return };
    gw.set_accept_focus(false);
    gw.set_focus_on_map(false);
    gw.set_keep_above(true);
}

/// The parts of the dock's window that take the mouse. Main thread.
pub fn set_dock_input(win: &WebviewWindow, rects: Vec<(f64, f64, f64, f64)>) {
    DOCK_SHAPE.lock().unwrap().get_or_insert_with(Default::default).insert(win.label().to_string(), rects.clone());
    let Ok(gw) = win.gtk_window() else { return };
    apply_rects(&gw, &rects);
}

/// Keeps `height` physical pixels at the bottom of the screen at `x`…`x + width`
/// for the dock: maximized windows stop above it (_NET_WM_STRUT_PARTIAL, which
/// counts from the bottom of the whole X screen); none for a height of 0. Main thread.
pub fn set_dock_strut(win: &WebviewWindow, x: i32, width: i32, bottom: i32, height: i32) {
    use x11rb::connection::Connection;
    use x11rb::protocol::xproto::{AtomEnum, ConnectionExt as _, PropMode};
    use x11rb::wrapper::ConnectionExt as _;
    let Ok(gw) = win.gtk_window() else { return };
    let Some(gdk_window) = gw.window() else { return };
    if !gdk_window.display().type_().name().contains("X11") {
        return;
    }
    let xid = unsafe { gdk_x11_window_get_xid(gdk_window.to_glib_none().0) } as u32;
    let Ok((conn, screen)) = x11rb::connect(None) else { return };
    let Some(root_h) = conn.setup().roots.get(screen).map(|s| s.height_in_pixels as i32) else { return };
    let from_bottom = (root_h - bottom + height).max(0) as u32;
    let (start, end) = (x.max(0) as u32, (x + width - 1).max(0) as u32);
    // left, right, top, bottom, then the start and end of each along its edge;
    // no room at all for a height of 0 (the dock hides itself).
    let strut = if height > 0 { [0, 0, 0, from_bottom, 0, 0, 0, 0, 0, 0, start, end] } else { [0; 12] };
    let Ok(atom) = conn.intern_atom(false, b"_NET_WM_STRUT_PARTIAL").map(|c| c.reply()) else { return };
    let Ok(atom) = atom else { return };
    let _ = conn.change_property32(PropMode::REPLACE, xid, atom.atom, AtomEnum::CARDINAL, &strut);
    let _ = conn.flush();
}

fn apply_rects(gw: &impl IsA<gtk::Widget>, rects: &[(f64, f64, f64, f64)]) {
    use gtk::cairo::{RectangleInt, Region};
    let Some(gdk_window) = gw.window() else { return };
    let region = Region::create_rectangle(&RectangleInt::new(0, 0, 0, 0));
    for &(x, y, w, h) in rects {
        let _ = region.union_rectangle(&RectangleInt::new(
            x.floor() as i32,
            y.floor() as i32,
            w.ceil().max(0.0) as i32,
            h.ceil().max(0.0) as i32,
        ));
    }
    gdk_window.input_shape_combine_region(&region, 0, 0);
}
