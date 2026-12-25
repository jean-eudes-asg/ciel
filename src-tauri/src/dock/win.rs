// The dock on Windows: its window, and a hidden window of its own that hears
// what changes the row, on a thread that waits in GetMessage between messages:
//
//   * a shell hook (RegisterShellHookWindow): a window opens, closes, comes to
//     the front or flashes. The row is read again a moment later (EnumWindows,
//     the windows a taskbar would show);
//   * Explorer's app bar notices: the dock is an app bar at the bottom of the
//     main screen, so maximized windows stop above it, and it steps aside while
//     a full-screen app (a game, a video) is in front;
//   * Explorer starting again ("TaskbarCreated"), the screens changing: the
//     app bar is set again, the taskbar hidden again if it was;
//   * the bottom edge of each screen, while the dock hides itself (Settings →
//     Hide the dock): strips that hear the pointer (edge.rs). No room is kept
//     then, and the one bar comes up on the screen whose edge is touched. It
//     needs that edge free: while the taskbar shows there, the dock stays;
//   * the speakers' volume (Core Audio's callback), the network (WinRT's
//     NetworkStatusChanged) and the battery (WM_POWERBROADCAST): the icons in
//     the bar's corner.
//
// The thread and its windows (this one, the previews: preview.rs, and the
// strips) exist only while the dock is on.
//
// The corner, the clock and a right click open Ciel's own panels over the bar
// (panel.rs); Start, Task view, Widgets and Show desktop are still Windows'.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};
use windows::core::{implement, w, Interface, BOOL, HSTRING, PCWSTR, PWSTR};
use windows::Networking::Connectivity::{NetworkInformation, NetworkStatusChangedEventHandler};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Graphics::Gdi::{
    CreateRectRgn, CreateRoundRectRgn, EnumDisplayMonitors, GetMonitorInfoW, SetWindowRgn, HDC, HMONITOR, MONITORINFO,
};
use windows::Win32::Media::Audio::Endpoints::{
    IAudioEndpointVolume, IAudioEndpointVolumeCallback, IAudioEndpointVolumeCallback_Impl,
};
use windows::Win32::Media::Audio::{eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator, AUDIO_VOLUME_NOTIFICATION_DATA};
use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_ALL, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_A, VK_B,
    VK_D, VK_LBUTTON, VK_LWIN, VK_N, VK_RBUTTON, VK_TAB, VK_W,
};
use windows::Win32::UI::Shell::{
    IShellLinkW, SHAppBarMessage, ShellExecuteW, ShellLink, ABE_BOTTOM, ABM_NEW, ABM_QUERYPOS, ABM_REMOVE, ABM_SETPOS,
    ABN_FULLSCREENAPP, ABN_POSCHANGED, APPBARDATA,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DeregisterShellHookWindow, DestroyWindow, DispatchMessageW, EnumChildWindows,
    EnumWindows, GetAncestor, GetClassNameW, GetCursorPos, GetForegroundWindow, GetMessageW, GetWindow,
    GetWindowLongPtrW, GetWindowRect, GetWindowTextLengthW, GetWindowThreadProcessId, IsWindow, IsWindowVisible,
    IsZoomed, KillTimer, PostMessageW, PostQuitMessage, RegisterClassW, RegisterShellHookWindow,
    RegisterWindowMessageW, SetTimer, SetWindowPos, ShowWindow, TranslateMessage, WindowFromPoint, GA_ROOT,
    GWL_EXSTYLE, GWL_STYLE, GW_OWNER, HWND_TOPMOST, MONITORINFOF_PRIMARY, MSG, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE,
    SW_MINIMIZE, SW_SHOWNORMAL, WINDOW_EX_STYLE, WM_APP, WM_CLOSE, WM_DESTROY, WM_DISPLAYCHANGE, WM_POWERBROADCAST,
    WM_SETTINGCHANGE, WM_TIMER, WNDCLASSW, WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
    WS_THICKFRAME,
};

use super::panel::{self, MenuRow};
use super::{
    edge, preview, stays_away, taskbar, toasts, DockState, Entry, Open, Pin, SystemIcons, AWAY_EVENT, BAR_H, GAP, HEAD,
    LABEL, RADIUS, SIDE, STATE_EVENT, SYSTEM_EVENT,
};
use crate::platform::{self, DesktopMode};

/// Off-screen spot while the dock is off or steps aside: the page stays loaded.
pub(super) const PARKED: (i32, i32) = (-32000, -32000);

/// Explorer's app bar notices.
const WM_APPBAR: u32 = WM_APP + 1;
/// Place the dock again (its width, the taskbar, the screens).
const WM_PLACE: u32 = WM_APP + 2;
/// The taskbar was shown for a moment: watch it go.
const WM_REVEALED: u32 = WM_APP + 3;
/// Read the row again (from another thread: a timer is set by its window's own).
const WM_REFRESH: u32 = WM_APP + 4;
/// The speakers, the network or the battery changed.
const WM_SYSTEM: u32 = WM_APP + 5;
/// The page asks for a preview, or for it to go (`PREVIEW_ASK`).
const WM_PREVIEW: u32 = WM_APP + 7;
/// The pointer rests on a screen's bottom edge (its corner: wParam, lParam).
const WM_EDGE: u32 = WM_APP + 8;
/// The pet sat on the bar, or left it.
const WM_HOLD: u32 = WM_APP + 9;
/// The page asks whether its bar is away.
const WM_TELL: u32 = WM_APP + 10;
const REFRESH_TIMER: usize = 1;
const REVEAL_TIMER: usize = 2;
const SYSTEM_TIMER: usize = 3;
/// While an auto-hidden bar is up: is it time for it to go?
const UP_TIMER: usize = 4;
/// The bar has slid out of sight: its window goes too.
const SUNK_TIMER: usize = 5;
/// The taskbar was just hidden: does Explorer show it again?
const SETTLE_TIMER: usize = 6;
/// Windows open and close in bursts: the row is read once they settle.
const REFRESH_MS: u32 = 120;
/// The volume changes many times a second while a slider moves.
const SYSTEM_MS: u32 = 60;
/// Brought up by the edge: this long for the pointer to come up onto the bar.
const REVEAL_MS: u64 = 1500;
/// The pointer has left the bar, or what was open over it closed: this long before it goes.
const LEAVE_MS: u64 = 700;
/// How often an auto-hidden bar that is up looks for the pointer. Away, or
/// under the pet, it doesn't.
const UP_MS: u32 = 150;
/// The window on its way to another place: how often it is looked at, and how
/// many times before the bar comes up all the same.
const LANDING_MS: u32 = 15;
const LANDING_TRIES: u32 = 10;
/// dock.css's slide out of sight (340 ms), and a little more.
const SINK_MS: u32 = 400;
/// Explorer shows the taskbars again a moment after the room or their state
/// changes, or a full-screen window comes or goes, with no word of it: how
/// often they are looked at then, and how many times. After that,
/// `keep_hidden` waits for a window to come or go.
const SETTLE_MS: u32 = 200;
const SETTLE_CHECKS: u32 = 10;
/// WM_POWERBROADCAST: the power source or the battery's charge changed.
const PBT_APMPOWERSTATUSCHANGE: usize = 0x000A;

// The shell hook's codes (winuser.h).
const HSHELL_WINDOWCREATED: u32 = 1;
const HSHELL_WINDOWDESTROYED: u32 = 2;
const HSHELL_WINDOWACTIVATED: u32 = 4;
const HSHELL_WINDOWREPLACED: u32 = 13;
const HSHELL_MONITORCHANGED: u32 = 16;
const HSHELL_RUDEAPPACTIVATED: u32 = 0x8004;
const HSHELL_FLASH: u32 = 0x8006;

static APP: OnceLock<AppHandle> = OnceLock::new();
/// The hidden window while the dock is on, and the dock's own window.
static WATCHER: AtomicIsize = AtomicIsize::new(0);
static DOCK: AtomicIsize = AtomicIsize::new(0);
static STARTING: Mutex<()> = Mutex::new(());
static SHELLHOOK: AtomicU32 = AtomicU32::new(0);
static TASKBAR_CREATED: AtomicU32 = AtomicU32::new(0);
/// The page's bar width, CSS pixels (f64 bits).
static WIDTH: AtomicU64 = AtomicU64::new(0);
/// The user wants the taskbar hidden while the dock shows.
static HIDE_TASKBAR: AtomicBool = AtomicBool::new(false);
/// A full-screen app is in front: the dock is out of its way.
static FULLSCREEN: AtomicBool = AtomicBool::new(false);
static SHOWN: AtomicBool = AtomicBool::new(false);
/// The row as last read, with the windows behind each app.
static ENTRIES: Mutex<Vec<Entry>> = Mutex::new(Vec::new());
static PUBLISHED: Mutex<Option<DockState>> = Mutex::new(None);
static ORDER: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// Windows flashing for attention, until they come to the front.
static FLASHING: Mutex<Vec<isize>> = Mutex::new(Vec::new());
/// Read once per file: icons, names, shortcuts' programs.
static ICONS: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);
static NAMES: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
static TARGETS: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);
/// Ticks of the reveal timer the taskbar has been left alone.
static UNUSED_TICKS: AtomicU32 = AtomicU32::new(0);
/// The room last asked of Explorer: asked again only when it changes, as each
/// change of the work area comes back as a WM_SETTINGCHANGE.
static ROOM: Mutex<Option<(i32, i32, i32, i32)>> = Mutex::new(None);
/// wParam of the WM_SETTINGCHANGE that says the work area changed (winuser.h).
const SPI_SETWORKAREA: usize = 0x002F;
/// The dock's own pins (Settings), none while they are the taskbar's.
static PINS: Mutex<Option<Vec<String>>> = Mutex::new(None);
/// The icons of the corner, as last read.
static SYSTEM: Mutex<Option<SystemIcons>> = Mutex::new(None);
/// The preview asked for: an app's id with its icon's x and the dock's
/// colours, or none for it to go.
#[allow(clippy::type_complexity)]
static PREVIEW_ASK: Mutex<Option<Option<(String, f64, bool)>>> = Mutex::new(None);
/// The bar on screen while it shows (left, top, right, bottom, physical
/// pixels), and the scale it was placed at (f64 bits).
static BAR: Mutex<Option<(i32, i32, i32, i32)>> = Mutex::new(None);
static SCALE: AtomicU64 = AtomicU64::new(0);

// Auto-hide. Only the watch's thread changes these, but for what the page
// (HOVER) and the pet (PET) say.

/// The user wants the dock out of sight until a screen's edge is touched.
static AUTO_HIDE: AtomicBool = AtomicBool::new(false);
/// It is so now: wanted, and the bottom of the main screen is the dock's alone.
static EDGE: AtomicBool = AtomicBool::new(false);
/// The bar is out of sight, or sliding there (SINKING).
static AWAY: AtomicBool = AtomicBool::new(false);
static SINKING: AtomicBool = AtomicBool::new(false);
/// Looks left before the bar comes up in a window that may not be in place yet.
static LANDING: AtomicU32 = AtomicU32::new(0);
/// Looks left at the taskbars just hidden (`SETTLE_TIMER`).
static SETTLING: AtomicU32 = AtomicU32::new(0);
/// The screen the dock is on, by its corner, and the one it goes to next.
static AT: Mutex<(i32, i32)> = Mutex::new((0, 0));
static NEXT: Mutex<Option<(i32, i32)>> = Mutex::new(None);
/// Up until then at least.
static UNTIL: Mutex<Option<Instant>> = Mutex::new(None);
/// The page: the pointer is on the bar. The pet: it sits there.
static HOVER: AtomicBool = AtomicBool::new(false);
static PET: AtomicBool = AtomicBool::new(false);
/// Where the dock's window was last asked to be, none off screen; and what its
/// region was cut for (width, height, scale, HOVER, EDGE).
static WANTED: Mutex<Option<RECT>> = Mutex::new(None);
static SHAPED: Mutex<Option<(i32, i32, u64, bool, bool)>> = Mutex::new(None);

fn cached<V: Clone>(cache: &Mutex<Option<HashMap<String, V>>>, key: &str, make: impl FnOnce() -> V) -> V {
    if let Some(v) = cache.lock().unwrap().get_or_insert_with(HashMap::new).get(key) {
        return v.clone();
    }
    let v = make();
    cache.lock().unwrap().get_or_insert_with(HashMap::new).insert(key.to_string(), v.clone());
    v
}

pub(super) fn page_url(app: &AppHandle, page: &str) -> WebviewUrl {
    #[cfg(dev)]
    if let Some(mut base) = app.config().build.dev_url.clone() {
        base.set_path(&format!("/{page}"));
        return WebviewUrl::External(base);
    }
    let _ = app;
    WebviewUrl::App(page.into())
}

pub fn setup(app: &AppHandle) {
    let _ = APP.set(app.clone());
    // Ciel stopped last time with the taskbar hidden: it comes back first.
    taskbar::restore();
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if taskbar::hidden() {
            taskbar::restore();
        }
        previous(info);
    }));
    let built = WebviewWindowBuilder::new(app, LABEL, page_url(app, "dock.html"))
        .additional_browser_args(crate::BROWSER_ARGS)
        .title("Ciel")
        .inner_size(600.0 + 2.0 * SIDE, BAR_H + HEAD + GAP)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .disable_drag_drop_handler()
        .focusable(false)
        .visible(true)
        .position(PARKED.0 as f64, PARKED.1 as f64)
        .build();
    match built {
        Ok(win) => {
            // Windows doesn't keep the builder's spot: off screen it goes.
            let _ = win.set_position(PhysicalPosition::new(PARKED.0, PARKED.1));
            platform::prepare_pill_window(&win, DesktopMode::Poll);
            platform::keep_title_bar_off(&win);
            if let Ok(hwnd) = win.hwnd() {
                DOCK.store(hwnd.0 as isize, Ordering::SeqCst);
            }
        }
        Err(err) => crate::log::line(format!("dock window failed: {err}")),
    }
    panel::setup(app);
}

pub fn sync(app: &AppHandle, prefs: &crate::settings::DockPrefs) {
    let _ = APP.set(app.clone());
    let on = prefs.on;
    HIDE_TASKBAR.store(prefs.hide_taskbar, Ordering::SeqCst);
    AUTO_HIDE.store(prefs.auto_hide, Ordering::SeqCst);
    toasts::set(on && prefs.app_notifications);
    let pins_changed = {
        let mut pins = PINS.lock().unwrap();
        let changed = *pins != prefs.pins;
        pins.clone_from(&prefs.pins);
        changed
    };
    let _guard = STARTING.lock().unwrap_or_else(|e| e.into_inner());
    let running = WATCHER.load(Ordering::SeqCst);
    if on && running != 0 && pins_changed {
        post(running, WM_REFRESH);
    }
    if on && running == 0 {
        if DOCK.load(Ordering::SeqCst) == 0 {
            return;
        }
        let (tx, rx) = std::sync::mpsc::channel();
        match std::thread::Builder::new().name("ciel-dock".into()).spawn(move || run(tx)) {
            Ok(_) => {
                let _ = rx.recv_timeout(std::time::Duration::from_secs(3));
            }
            Err(err) => crate::log::line(format!("dock: no watch: {err}")),
        }
    } else if on {
        post(running, WM_PLACE);
    } else if running != 0 {
        post(running, WM_CLOSE);
    }
}

pub fn shutdown() {
    taskbar::quit();
    let running = WATCHER.swap(0, Ordering::SeqCst);
    if running != 0 {
        remove_appbar(HWND(running as *mut _));
        post(running, WM_CLOSE);
    }
}

fn post(hwnd: isize, msg: u32) {
    if hwnd == 0 {
        return;
    }
    unsafe {
        let _ = PostMessageW(Some(HWND(hwnd as *mut _)), msg, WPARAM(0), LPARAM(0));
    }
}

pub fn state() -> DockState {
    PUBLISHED.lock().unwrap().clone().unwrap_or_default()
}

pub fn fit(width: f64) {
    if !width.is_finite() || width <= 0.0 {
        return;
    }
    let before = f64::from_bits(WIDTH.swap(width.to_bits(), Ordering::SeqCst));
    let running = WATCHER.load(Ordering::SeqCst);
    if running != 0 && (before - width).abs() >= 0.5 {
        post(running, WM_PLACE);
    }
}

// ── The watch ─────────────────────────────────────────────────────────────────

fn run(ready: std::sync::mpsc::Sender<()>) {
    unsafe {
        // The shortcuts' programs and the system image list are COM.
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let instance = GetModuleHandleW(None).unwrap_or_default();
        let class = w!("CielDock");
        let wc = WNDCLASSW { lpfnWndProc: Some(proc), hInstance: instance.into(), lpszClassName: class, ..Default::default() };
        RegisterClassW(&wc);
        TASKBAR_CREATED.store(RegisterWindowMessageW(w!("TaskbarCreated")), Ordering::SeqCst);
        SHELLHOOK.store(RegisterWindowMessageW(w!("SHELLHOOK")), Ordering::SeqCst);
        // Top-level (not message-only), never shown: broadcasts and the shell hook reach it.
        let hwnd = match CreateWindowExW(
            WINDOW_EX_STYLE(WS_EX_TOOLWINDOW.0),
            class,
            w!("Ciel dock"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance.into()),
            None,
        ) {
            Ok(h) => h,
            Err(err) => {
                crate::log::line(format!("dock: no watch window: {err}"));
                let _ = ready.send(());
                return;
            }
        };
        if !RegisterShellHookWindow(hwnd).as_bool() {
            crate::log::line("dock: no shell hook, the row is read when the dock is clicked");
        }
        WATCHER.store(hwnd.0 as isize, Ordering::SeqCst);
        FULLSCREEN.store(false, Ordering::SeqCst);
        // Whoever started the watch waits no longer: reading the row asks
        // Ciel's own windows their titles, on the thread that may be waiting.
        let _ = ready.send(());
        preview::create(instance.into());
        edge::create(instance.into(), hwnd, WM_EDGE);
        let sound = listen_volume();
        let network = NetworkInformation::NetworkStatusChanged(&NetworkStatusChangedEventHandler::new(|_| {
            post(WATCHER.load(Ordering::SeqCst), WM_SYSTEM);
            Ok(())
        }))
        .ok();
        new_appbar(hwnd);
        apply_taskbar(hwnd);
        read_system();
        place(hwnd);
        refresh();
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        if let Some((volume, callback)) = sound {
            let _ = volume.UnregisterControlChangeNotify(&callback);
        }
        if let Some(token) = network {
            let _ = NetworkInformation::RemoveNetworkStatusChanged(token);
        }
        preview::destroy();
        edge::destroy();
        *SYSTEM.lock().unwrap() = None;
        let _ = WATCHER.compare_exchange(hwnd.0 as isize, 0, Ordering::SeqCst, Ordering::SeqCst);
    }
}

/// Core Audio calls this on a thread of its own when the speakers' volume or
/// mute changes: the watch reads it again.
#[implement(IAudioEndpointVolumeCallback)]
struct SoundHeard;

impl IAudioEndpointVolumeCallback_Impl for SoundHeard_Impl {
    fn OnNotify(&self, _data: *mut AUDIO_VOLUME_NOTIFICATION_DATA) -> windows::core::Result<()> {
        post(WATCHER.load(Ordering::SeqCst), WM_SYSTEM);
        Ok(())
    }
}

/// The default speakers, told to call `SoundHeard`; none without speakers.
fn listen_volume() -> Option<(IAudioEndpointVolume, IAudioEndpointVolumeCallback)> {
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let volume: IAudioEndpointVolume = devices.GetDefaultAudioEndpoint(eRender, eMultimedia).ok()?.Activate(CLSCTX_ALL, None).ok()?;
        let callback: IAudioEndpointVolumeCallback = SoundHeard.into();
        volume.RegisterControlChangeNotify(&callback).ok()?;
        Some((volume, callback))
    }
}

/// The speakers, the network and the battery, with Tools → Controls' readers
/// (the quick ones only).
fn read_system() {
    let (volume, muted) = crate::controls::volume().map_or((None, false), |(v, m)| (Some(v), m));
    let network = crate::controls::network();
    let battery = crate::controls::battery();
    let icons = SystemIcons {
        volume,
        muted,
        network: network.as_ref().map(|n| n.kind.clone()).unwrap_or_default(),
        network_name: network.map(|n| n.name).unwrap_or_default(),
        battery: battery.as_ref().map(|b| b.percent),
        charging: battery.is_some_and(|b| b.charging),
    };
    let changed = SYSTEM.lock().unwrap().replace(icons.clone()).as_ref() != Some(&icons);
    if !changed {
        return;
    }
    // On its own: the row, with every app's icon, isn't sent again for a volume step.
    if let Some(state) = PUBLISHED.lock().unwrap().as_mut() {
        state.system = icons.clone();
    }
    if let Some(app) = APP.get() {
        let _ = app.emit_to(LABEL, SYSTEM_EVENT, icons);
    }
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        m if m != 0 && m == SHELLHOOK.load(Ordering::Relaxed) => {
            let code = wparam.0 as u32;
            let target = lparam.0;
            match code {
                HSHELL_FLASH => {
                    let mut flashing = FLASHING.lock().unwrap();
                    if !flashing.contains(&target) {
                        flashing.push(target);
                    }
                }
                HSHELL_WINDOWACTIVATED | HSHELL_RUDEAPPACTIVATED | HSHELL_WINDOWDESTROYED => {
                    FLASHING.lock().unwrap().retain(|w| *w != target);
                }
                _ => {}
            }
            if matches!(
                code,
                HSHELL_WINDOWCREATED
                    | HSHELL_WINDOWDESTROYED
                    | HSHELL_WINDOWACTIVATED
                    | HSHELL_RUDEAPPACTIVATED
                    | HSHELL_WINDOWREPLACED
                    | HSHELL_MONITORCHANGED
                    | HSHELL_FLASH
            ) {
                taskbar::keep_hidden();
                panel::left();
                unsafe { SetTimer(Some(hwnd), REFRESH_TIMER, REFRESH_MS, None) };
            }
            return LRESULT(0);
        }
        WM_TIMER if wparam.0 == REFRESH_TIMER => {
            let _ = unsafe { KillTimer(Some(hwnd), REFRESH_TIMER) };
            refresh();
            // A full-screen window came or went: its screen's edge with it.
            if EDGE.load(Ordering::SeqCst) {
                set_edges(&screens());
            }
            return LRESULT(0);
        }
        WM_REFRESH => {
            unsafe { SetTimer(Some(hwnd), REFRESH_TIMER, REFRESH_MS, None) };
            return LRESULT(0);
        }
        WM_SYSTEM => {
            unsafe { SetTimer(Some(hwnd), SYSTEM_TIMER, SYSTEM_MS, None) };
            return LRESULT(0);
        }
        WM_POWERBROADCAST => {
            if wparam.0 == PBT_APMPOWERSTATUSCHANGE {
                unsafe { SetTimer(Some(hwnd), SYSTEM_TIMER, SYSTEM_MS, None) };
            }
            return LRESULT(1);
        }
        WM_TIMER if wparam.0 == SYSTEM_TIMER => {
            let _ = unsafe { KillTimer(Some(hwnd), SYSTEM_TIMER) };
            read_system();
            return LRESULT(0);
        }
        WM_PREVIEW => {
            let asked = PREVIEW_ASK.lock().unwrap().take();
            match asked {
                Some(Some((id, x, light))) => show_preview(&id, x, light),
                Some(None) => preview::leave(),
                None => {}
            }
            return LRESULT(0);
        }
        WM_EDGE => {
            touched(hwnd, (wparam.0 as isize as i32, lparam.0 as i32));
            return LRESULT(0);
        }
        WM_HOLD => {
            pet_moved(hwnd);
            return LRESULT(0);
        }
        WM_TELL => {
            tell_away(AWAY.load(Ordering::SeqCst));
            return LRESULT(0);
        }
        WM_TIMER if wparam.0 == UP_TIMER => {
            still_up(hwnd);
            return LRESULT(0);
        }
        WM_TIMER if wparam.0 == SUNK_TIMER => {
            sunk(hwnd);
            return LRESULT(0);
        }
        WM_TIMER if wparam.0 == SETTLE_TIMER => {
            taskbar::keep_hidden();
            let left = SETTLING.load(Ordering::SeqCst).saturating_sub(1);
            SETTLING.store(left, Ordering::SeqCst);
            if left == 0 {
                let _ = unsafe { KillTimer(Some(hwnd), SETTLE_TIMER) };
            }
            return LRESULT(0);
        }
        WM_TIMER if wparam.0 == REVEAL_TIMER => {
            if reveal_over() {
                let _ = unsafe { KillTimer(Some(hwnd), REVEAL_TIMER) };
                taskbar::end_reveal();
                place(hwnd);
            }
            return LRESULT(0);
        }
        WM_REVEALED => {
            UNUSED_TICKS.store(0, Ordering::Relaxed);
            // The taskbar comes up where the dock is: the dock steps aside.
            place(hwnd);
            unsafe { SetTimer(Some(hwnd), REVEAL_TIMER, 700, None) };
            return LRESULT(0);
        }
        WM_APPBAR => {
            match wparam.0 as u32 {
                ABN_FULLSCREENAPP => {
                    FULLSCREEN.store(lparam.0 != 0, Ordering::SeqCst);
                    settle(hwnd);
                    place(hwnd);
                }
                ABN_POSCHANGED => place(hwnd),
                _ => {}
            }
            return LRESULT(0);
        }
        WM_PLACE => {
            apply_taskbar(hwnd);
            place(hwnd);
            return LRESULT(0);
        }
        WM_DISPLAYCHANGE => {
            use tauri::Manager;
            unsafe {
                let _ = PostMessageW(Some(hwnd), WM_PLACE, WPARAM(0), LPARAM(0));
            }
            if let Some(app) = APP.get().filter(|app| app.state::<crate::Shared>().gate.detached.load(Ordering::Relaxed)) {
                let _ = app.run_on_main_thread(move || crate::pet::screens_changed(app));
            }
        }
        WM_SETTINGCHANGE if wparam.0 == SPI_SETWORKAREA => {
            unsafe {
                let _ = PostMessageW(Some(hwnd), WM_PLACE, WPARAM(0), LPARAM(0));
            }
        }
        WM_CLOSE => {
            let _ = unsafe { DestroyWindow(hwnd) };
            return LRESULT(0);
        }
        WM_DESTROY => {
            unsafe {
                let _ = DeregisterShellHookWindow(hwnd);
            }
            remove_appbar(hwnd);
            taskbar::restore();
            preview::hide();
            panel::close();
            edge::set(&[]);
            EDGE.store(false, Ordering::SeqCst);
            show_again(hwnd);
            park();
            *PUBLISHED.lock().unwrap() = None;
            ENTRIES.lock().unwrap().clear();
            FLASHING.lock().unwrap().clear();
            unsafe { PostQuitMessage(0) };
            return LRESULT(0);
        }
        m if m != 0 && m == TASKBAR_CREATED.load(Ordering::Relaxed) => {
            // Explorer started again: a new taskbar, and the app bars forgotten.
            crate::log::line("dock: Explorer started again");
            FULLSCREEN.store(false, Ordering::SeqCst);
            new_appbar(hwnd);
            apply_taskbar(hwnd);
            // Its new taskbar shows: hidden again if it was.
            taskbar::keep_hidden();
            place(hwnd);
            unsafe { SetTimer(Some(hwnd), REFRESH_TIMER, REFRESH_MS, None) };
        }
        _ => {}
    }
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

/// Looks at the hidden taskbars for a moment: Explorer may show them again.
fn settle(hwnd: HWND) {
    if taskbar::hidden() {
        SETTLING.store(SETTLE_CHECKS, Ordering::SeqCst);
        unsafe { SetTimer(Some(hwnd), SETTLE_TIMER, SETTLE_MS, None) };
    }
}

/// The taskbar hidden or shown as the user wants it.
fn apply_taskbar(hwnd: HWND) {
    if HIDE_TASKBAR.load(Ordering::SeqCst) {
        if !taskbar::hidden() {
            taskbar::hide();
        }
        // The dock comes up on every screen then: in their taskbars' place too.
        taskbar::everywhere(AUTO_HIDE.load(Ordering::SeqCst));
        settle(hwnd);
    } else if taskbar::hidden() {
        taskbar::restore();
    }
    // The ⌃ for the hidden taskbar comes or goes.
    publish(None);
}

// ── Where it sits ─────────────────────────────────────────────────────────────

fn appbar(hwnd: HWND) -> APPBARDATA {
    APPBARDATA { cbSize: std::mem::size_of::<APPBARDATA>() as u32, hWnd: hwnd, ..Default::default() }
}

fn new_appbar(hwnd: HWND) {
    *ROOM.lock().unwrap() = None;
    let mut abd = appbar(hwnd);
    abd.uCallbackMessage = WM_APPBAR;
    unsafe {
        // Again after Explorer restarts; a bar already known is refused harmlessly.
        SHAppBarMessage(ABM_NEW, &mut abd);
    }
}

fn remove_appbar(hwnd: HWND) {
    *ROOM.lock().unwrap() = None;
    let mut abd = appbar(hwnd);
    unsafe {
        SHAppBarMessage(ABM_REMOVE, &mut abd);
    }
}

#[derive(Clone, Copy, Debug)]
struct Screen {
    frame: RECT,
    work: RECT,
    /// 1.0 at 96 dpi.
    scale: f64,
    main: bool,
}

impl Screen {
    fn corner(&self) -> (i32, i32) {
        (self.frame.left, self.frame.top)
    }
}

fn screens() -> Vec<Screen> {
    unsafe extern "system" fn each(monitor: HMONITOR, _: HDC, _: *mut RECT, lparam: LPARAM) -> BOOL {
        let list = unsafe { &mut *(lparam.0 as *mut Vec<Screen>) };
        let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
            let (mut dx, mut dy) = (96u32, 96u32);
            let _ = unsafe { GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dx, &mut dy) };
            list.push(Screen {
                frame: info.rcMonitor,
                work: info.rcWork,
                scale: dx.max(96) as f64 / 96.0,
                main: info.dwFlags & MONITORINFOF_PRIMARY != 0,
            });
        }
        true.into()
    }
    let mut list: Vec<Screen> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&mut list as *mut _ as isize));
    }
    list
}

/// The screen the dock is on: the main one, or with auto-hide the last one
/// whose edge was touched, while it is plugged in.
fn dock_screen(all: &[Screen]) -> Option<Screen> {
    let at = *AT.lock().unwrap();
    all.iter()
        .find(|s| EDGE.load(Ordering::SeqCst) && s.corner() == at)
        .or_else(|| all.iter().find(|s| s.main))
        .copied()
}

/// A window that takes a whole screen, over everything. A maximized one can be
/// as large, once nothing keeps room at the bottom: it isn't one.
fn full_screen(hwnd: HWND) -> Option<RECT> {
    let mut bounds = RECT::default();
    if hwnd.is_invalid() || matches!(class_of(hwnd).as_str(), "Progman" | "WorkerW") {
        return None;
    }
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
        if IsZoomed(hwnd).as_bool() && style & WS_THICKFRAME.0 != 0 {
            return None;
        }
        GetWindowRect(hwnd, &mut bounds).ok()?;
    }
    Some(bounds)
}

/// A full-screen window is on this screen: the one in front, or one left there
/// while another screen is used (a video), found at its middle.
fn covered(screen: &RECT) -> bool {
    let middle = POINT { x: (screen.left + screen.right) / 2, y: (screen.top + screen.bottom) / 2 };
    let (front, there) = unsafe { (GetForegroundWindow(), GetAncestor(WindowFromPoint(middle), GA_ROOT)) };
    [front, there].into_iter().filter_map(full_screen).any(|b| {
        b.left <= screen.left && b.top <= screen.top && b.right >= screen.right && b.bottom >= screen.bottom
    })
}

pub fn pet_auto_hide() -> bool {
    EDGE.load(Ordering::SeqCst)
}

pub fn pet_fullscreen(displays: &[crate::desktop::logic::Display]) -> Vec<crate::desktop::logic::Rect> {
    // The app bar only covers the primary screen. Check the foreground
    // window as well, including when the dock is switched off.
    let front = full_screen(unsafe { GetForegroundWindow() });
    displays.iter().map(|d| d.frame).filter(|r| {
        (FULLSCREEN.load(Ordering::SeqCst) && r.contains((0.0, 0.0)))
            || front.is_some_and(|b| f64::from(b.left) <= r.x && f64::from(b.top) <= r.y
                && f64::from(b.right) >= r.x + r.w && f64::from(b.bottom) >= r.y + r.h)
    }).collect()
}

/// None while it is out of sight.
pub fn pet_bars() -> Vec<super::Bar> {
    if AWAY.load(Ordering::SeqCst) {
        return Vec::new();
    }
    BAR.lock().unwrap().iter().map(|&(left, top, right, _)| super::Bar {
        label: super::LABEL.into(), left: left.into(), right: right.into(), top: top.into(),
    }).collect()
}

/// The bar the pet sits on stays up (from the main thread, never waited on).
pub fn pet_hold(label: Option<&str>) {
    PET.store(label.is_some(), Ordering::SeqCst);
    post(WATCHER.load(Ordering::SeqCst), WM_HOLD);
}

pub(super) fn dock_window() -> isize {
    DOCK.load(Ordering::SeqCst)
}

/// The bar on screen now, its screen and its scale: where a panel opens.
pub(super) fn bar_now() -> Option<((i32, i32, i32, i32), RECT, f64)> {
    if AWAY.load(Ordering::SeqCst) {
        return None;
    }
    let bar = (*BAR.lock().unwrap())?;
    Some((bar, dock_screen(&screens())?.frame, scale()))
}

fn publish_bar(bar: Option<(i32, i32, i32, i32)>) {
    let mut kept = BAR.lock().unwrap();
    if *kept == bar { return; }
    *kept = bar;
    drop(kept);
    if let Some(app) = APP.get() {
        let _ = app.run_on_main_thread(move || crate::pet::dock_changed(app));
    }
}

/// Keeps the bottom of the main screen for the dock, above the taskbar when it
/// shows. With auto-hide, and nothing else there, it keeps none: the dock stays
/// an app bar all the same, to hear of full-screen apps. The bar's bottom, and
/// whether auto-hide holds.
fn keep_room(hwnd: HWND, main: &Screen) -> (i32, bool) {
    let screen = main.frame;
    let band = ((BAR_H + 2.0 * GAP) * main.scale).round() as i32;
    let mut abd = appbar(hwnd);
    abd.uEdge = ABE_BOTTOM;
    abd.rc = RECT { left: screen.left, right: screen.right, top: screen.bottom - band, bottom: screen.bottom };
    unsafe {
        SHAppBarMessage(ABM_QUERYPOS, &mut abd);
    }
    // Explorer moved the bottom up past the taskbar, if it shows: same height.
    abd.rc.top = abd.rc.bottom - band;
    let hides = AUTO_HIDE.load(Ordering::SeqCst) && abd.rc.bottom >= screen.bottom;
    let room = (abd.rc.left, abd.rc.top, abd.rc.right, abd.rc.bottom);
    let kept = *ROOM.lock().unwrap();
    if hides {
        if kept.is_some() {
            remove_appbar(hwnd);
            // Told anew from here on: what was last heard may never be taken back.
            FULLSCREEN.store(false, Ordering::SeqCst);
            new_appbar(hwnd);
        }
    } else if kept != Some(room) {
        *ROOM.lock().unwrap() = Some(room);
        unsafe {
            SHAppBarMessage(ABM_SETPOS, &mut abd);
        }
    }
    (abd.rc.bottom, hides)
}

/// Out of the way: a full-screen app is in front on the main screen, or the
/// hidden taskbar is shown there for a moment, in the dock's place.
fn aside(screen: &Screen) -> bool {
    screen.main && (FULLSCREEN.load(Ordering::SeqCst) || taskbar::is_revealed())
}

/// Puts the dock at the bottom of its screen, centred; off screen while it is
/// out of the way (`aside`). An auto-hidden bar that is away stays away.
fn place(hwnd: HWND) {
    let all = screens();
    let Some(main) = all.iter().find(|s| s.main).copied() else { return };
    let (main_bottom, hides) = keep_room(hwnd, &main);
    if EDGE.swap(hides, Ordering::SeqCst) != hides {
        crate::log::line(if hides { "dock: hides itself" } else { "dock: stays in sight" });
        *AT.lock().unwrap() = main.corner();
        show_again(hwnd);
        if hides {
            // Seen a moment first: it goes from where it was.
            stay_up(REVEAL_MS);
            unsafe { SetTimer(Some(hwnd), UP_TIMER, UP_MS, None) };
            // The bar may be where it was: the pet resting on it hears of it here.
            if let Some(app) = APP.get() {
                let _ = app.run_on_main_thread(move || crate::pet::dock_changed(app));
            }
        }
        shape();
    }
    let Some(on) = dock_screen(&all) else { return };
    // Its screen was unplugged: the dock is the main one's again.
    *AT.lock().unwrap() = on.corner();
    if aside(&on) {
        if hides {
            // It is back at the next touch of the edge.
            stop_timers(hwnd);
            AWAY.store(true, Ordering::SeqCst);
            tell_away(true);
        }
        set_edges(&all);
        park();
        return;
    }
    set_edges(&all);
    let (screen, scale) = (on.frame, on.scale);
    let bottom = if on.main { main_bottom } else { screen.bottom };
    let gap = (GAP * scale).round() as i32;
    let width = f64::from_bits(WIDTH.load(Ordering::SeqCst));
    let screen_w = screen.right - screen.left;
    let bar_w = if width > 0.0 { (width * scale).round() as i32 } else { (600.0 * scale) as i32 }.clamp(1, screen_w - 2 * gap);
    let bar_h = (BAR_H * scale).round() as i32;
    let (side, head) = ((SIDE * scale).round() as i32, (HEAD * scale).round() as i32);
    let x = screen.left + (screen_w - bar_w) / 2;
    let y = bottom - gap - bar_h;
    publish_bar(Some((x, y, x + bar_w, y + bar_h)));
    SCALE.store(scale.to_bits(), Ordering::SeqCst);
    if AWAY.load(Ordering::SeqCst) {
        return;
    }
    // The window has room around the bar, for the icons that grow, and goes
    // down to the edge (the page keeps the gap under the bar): an auto-hidden
    // bar sinks past the edge, not into a line above it.
    move_dock(x - side, y - head, bar_w + 2 * side, bar_h + head + gap);
    show(true);
}

fn park() {
    publish_bar(None);
    preview::hide();
    panel::close();
    move_dock(PARKED.0, PARKED.1, 0, 0);
    show(false);
}

// ── Out of sight ──────────────────────────────────────────────────────────────

/// The edges that bring the dock up: each screen's but the one it is up on,
/// those with a taskbar, and those under a full-screen window.
fn set_edges(all: &[Screen]) {
    if !EDGE.load(Ordering::SeqCst) {
        edge::set(&[]);
        return;
    }
    let up = (!AWAY.load(Ordering::SeqCst)).then(|| *AT.lock().unwrap());
    let frames: Vec<RECT> = all.iter().map(|s| s.frame).collect();
    let edges: Vec<edge::Edge> = all
        .iter()
        .filter(|s| Some(s.corner()) != up)
        // The main one's is free, or auto-hide wouldn't hold. Another's is once
        // its taskbar is hidden, whatever room Explorer still says it keeps.
        .filter(|s| s.main || taskbar::is_everywhere() || s.work.bottom >= s.frame.bottom)
        .filter(|s| !aside(s) && !covered(&s.frame))
        .map(|s| edge::Edge { screen: s.frame, soft: edge::is_soft(&s.frame, &frames) })
        .collect();
    edge::set(&edges);
}

/// The pointer rests on the edge of the screen at that corner: the bar comes
/// up there. Up on another screen, it goes from there first.
fn touched(hwnd: HWND, corner: (i32, i32)) {
    if !EDGE.load(Ordering::SeqCst) || panel::open() {
        return;
    }
    let all = screens();
    let Some(screen) = all.iter().find(|s| s.corner() == corner) else { return };
    if aside(screen) || covered(&screen.frame) {
        return;
    }
    let here = *AT.lock().unwrap() == corner;
    if !AWAY.load(Ordering::SeqCst) {
        // Under the pet, it stays: it would be taken along to the other screen.
        if !here && !PET.load(Ordering::SeqCst) {
            *NEXT.lock().unwrap() = Some(corner);
            sink(hwnd);
        }
    } else if SINKING.load(Ordering::SeqCst) && !here {
        *NEXT.lock().unwrap() = Some(corner);
    } else {
        raise(hwnd, corner);
    }
}

fn stop_timers(hwnd: HWND) {
    unsafe {
        let _ = KillTimer(Some(hwnd), UP_TIMER);
        let _ = KillTimer(Some(hwnd), SUNK_TIMER);
    }
    SINKING.store(false, Ordering::SeqCst);
    LANDING.store(0, Ordering::SeqCst);
    *NEXT.lock().unwrap() = None;
}

/// In sight, and nothing on its way.
fn show_again(hwnd: HWND) {
    stop_timers(hwnd);
    *UNTIL.lock().unwrap() = None;
    AWAY.store(false, Ordering::SeqCst);
    tell_away(false);
}

fn stay_up(ms: u64) {
    let at = Instant::now() + Duration::from_millis(ms);
    let mut until = UNTIL.lock().unwrap();
    *until = Some(until.map_or(at, |t| t.max(at)));
}

/// The window goes to that screen, the bar still out of sight in it, and the
/// bar comes up once it is there (`still_up`).
fn raise(hwnd: HWND, corner: (i32, i32)) {
    stop_timers(hwnd);
    *AT.lock().unwrap() = corner;
    AWAY.store(false, Ordering::SeqCst);
    LANDING.store(LANDING_TRIES, Ordering::SeqCst);
    stay_up(REVEAL_MS);
    place(hwnd);
    // Unless it had to stay out of the way.
    if !AWAY.load(Ordering::SeqCst) {
        unsafe { SetTimer(Some(hwnd), UP_TIMER, LANDING_MS, None) };
    }
}

/// The bar slides out of sight, and its window goes once it has.
fn sink(hwnd: HWND) {
    AWAY.store(true, Ordering::SeqCst);
    SINKING.store(true, Ordering::SeqCst);
    preview::hide();
    tell_away(true);
    unsafe {
        let _ = KillTimer(Some(hwnd), UP_TIMER);
        SetTimer(Some(hwnd), SUNK_TIMER, SINK_MS, None);
    }
    set_edges(&screens());
}

fn sunk(hwnd: HWND) {
    let next = NEXT.lock().unwrap().take();
    stop_timers(hwnd);
    if !AWAY.load(Ordering::SeqCst) {
        return;
    }
    // Where the bar was is kept (BAR): the pet's outings go on.
    move_dock(PARKED.0, PARKED.1, 0, 0);
    show(false);
    if let Some(corner) = next {
        raise(hwnd, corner);
    }
}

/// While an auto-hidden bar is up: it comes up once its window is in place,
/// and goes once nothing holds it.
fn still_up(hwnd: HWND) {
    if !EDGE.load(Ordering::SeqCst) || AWAY.load(Ordering::SeqCst) {
        let _ = unsafe { KillTimer(Some(hwnd), UP_TIMER) };
        return;
    }
    let tries = LANDING.load(Ordering::SeqCst);
    if tries > 0 {
        if tries > 1 && !landed() {
            LANDING.store(tries - 1, Ordering::SeqCst);
            return;
        }
        LANDING.store(0, Ordering::SeqCst);
        tell_away(false);
        unsafe { SetTimer(Some(hwnd), UP_TIMER, UP_MS, None) };
        return;
    }
    if PET.load(Ordering::SeqCst) {
        // Until the pet goes (`pet_moved`).
        let _ = unsafe { KillTimer(Some(hwnd), UP_TIMER) };
        return;
    }
    let pointer_on = pointer_on_bar();
    let held = panel::open() || preview::showing() || dragging();
    if pointer_on || held {
        stay_up(LEAVE_MS);
    }
    let revealed = UNTIL.lock().unwrap().is_some_and(|t| Instant::now() < t);
    if stays_away(true, revealed, pointer_on, held) {
        sink(hwnd);
    }
}

/// The window is where it was asked to be, and takes clicks as it should. On a
/// screen of another scale it is made larger or smaller on its way there:
/// asked again until it is right.
fn landed() -> bool {
    let Some(want) = *WANTED.lock().unwrap() else { return true };
    let mut is = RECT::default();
    if unsafe { GetWindowRect(HWND(DOCK.load(Ordering::SeqCst) as *mut _), &mut is) }.is_err() {
        return true;
    }
    let near = |a: i32, b: i32| (a - b).abs() <= 1;
    if !(near(is.left, want.left) && near(is.top, want.top) && near(is.right, want.right) && near(is.bottom, want.bottom)) {
        move_dock(want.left, want.top, want.right - want.left, want.bottom - want.top);
        return false;
    }
    if *SHAPED.lock().unwrap() != Some(shape_for(is.right - is.left, is.bottom - is.top)) {
        shape();
        return false;
    }
    true
}

fn pointer_on_bar() -> bool {
    let Some(bar) = *BAR.lock().unwrap() else { return false };
    let Some(screen) = dock_screen(&screens()) else { return false };
    let mut p = POINT::default();
    if unsafe { GetCursorPos(&mut p) }.is_err() {
        return false;
    }
    let px = |v: f64| (v * scale()).round() as i32;
    let room = if HOVER.load(Ordering::SeqCst) { (px(SIDE), px(HEAD)) } else { (0, 0) };
    edge::keeps_up(bar, room, &screen.frame, (p.x, p.y))
}

/// An app being moved along the bar, the pointer maybe off it.
fn dragging() -> bool {
    let down = |key: VIRTUAL_KEY| unsafe { GetAsyncKeyState(i32::from(key.0)) } < 0;
    HOVER.load(Ordering::SeqCst) && (down(VK_LBUTTON) || down(VK_RBUTTON))
}

/// The pet sat on the bar: it stays up. It left: the bar goes in its time.
fn pet_moved(hwnd: HWND) {
    if !EDGE.load(Ordering::SeqCst) {
        return;
    }
    let away = AWAY.load(Ordering::SeqCst);
    if PET.load(Ordering::SeqCst) {
        if away {
            let at = *AT.lock().unwrap();
            raise(hwnd, at);
        }
    } else if !away && LANDING.load(Ordering::SeqCst) == 0 {
        stay_up(LEAVE_MS);
        unsafe { SetTimer(Some(hwnd), UP_TIMER, UP_MS, None) };
    }
}

/// To the page: its bar slides out of sight, or back.
fn tell_away(away: bool) {
    if let Some(app) = APP.get() {
        let _ = app.emit_to(LABEL, AWAY_EVENT, away);
    }
}

fn scale() -> f64 {
    let s = f64::from_bits(SCALE.load(Ordering::SeqCst));
    if s > 0.0 { s } else { 1.0 }
}

/// What takes clicks in the dock's window: all of it while the pointer is on
/// the bar (the icons grown into the room above), else the bar alone, the
/// room around it letting clicks through to what is behind. From the page, on
/// the main thread, which owns the window: each time the pointer comes or
/// goes, and each time the window changes size. It cuts what is drawn as well.
pub fn region(hover: bool) {
    HOVER.store(hover, Ordering::SeqCst);
    cut();
    // A page that loads after it was sent away asks for this first: it hears it
    // again, from the thread that knows.
    if AWAY.load(Ordering::SeqCst) {
        post(WATCHER.load(Ordering::SeqCst), WM_TELL);
    }
}

/// The region again, from the watch's thread.
fn shape() {
    if let Some(app) = APP.get() {
        let _ = app.run_on_main_thread(cut);
    }
}

fn shape_for(w: i32, h: i32) -> (i32, i32, u64, bool, bool) {
    (w, h, SCALE.load(Ordering::SeqCst), HOVER.load(Ordering::SeqCst), EDGE.load(Ordering::SeqCst))
}

fn cut() {
    let dock = DOCK.load(Ordering::SeqCst);
    if dock == 0 {
        return;
    }
    let hwnd = HWND(dock as *mut _);
    let mut rc = RECT::default();
    if unsafe { GetWindowRect(hwnd, &mut rc) }.is_err() {
        return;
    }
    let (w, h) = (rc.right - rc.left, rc.bottom - rc.top);
    let s = scale();
    let (side, head) = ((SIDE * s).round() as i32, (HEAD * s).round() as i32);
    let round = (2.0 * RADIUS * s).round() as i32;
    let shape = shape_for(w, h);
    let (.., hover, hides) = shape;
    // Auto-hidden, down to the edge under it: the pointer that brought it up
    // from there is on it, and the bar slides past the edge.
    let bottom = if hides { h + round } else { h - (GAP * s).round() as i32 + 1 };
    unsafe {
        let rgn = if hover { CreateRectRgn(0, 0, w, h) } else { CreateRoundRectRgn(side, head, w - side + 1, bottom, round, round) };
        // The window owns the region from here on.
        let _ = SetWindowRgn(hwnd, Some(rgn), true);
    }
    *SHAPED.lock().unwrap() = Some(shape);
}

fn move_dock(x: i32, y: i32, w: i32, h: i32) {
    let dock = DOCK.load(Ordering::SeqCst);
    if dock == 0 {
        return;
    }
    *WANTED.lock().unwrap() = (w != 0).then_some(RECT { left: x, top: y, right: x + w, bottom: y + h });
    let mut flags = SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS;
    if w == 0 {
        flags |= windows::Win32::UI::WindowsAndMessaging::SWP_NOSIZE;
    }
    unsafe {
        // Async: the window's thread is the app's main one, never waited on from here.
        let _ = SetWindowPos(HWND(dock as *mut _), Some(HWND_TOPMOST), x, y, w, h, flags);
    }
}

fn show(visible: bool) {
    if SHOWN.swap(visible, Ordering::SeqCst) != visible {
        publish(None);
    }
}

// ── The row ───────────────────────────────────────────────────────────────────

/// Reads the pins and the open windows again, and tells the page if the row changed.
fn refresh() {
    let pins = pins();
    let open = open_apps();
    let entries = super::merge(&pins, &open, &mut ORDER.lock().unwrap());
    publish(Some(entries));
}

fn publish(entries: Option<Vec<Entry>>) {
    let apps = {
        let mut kept = ENTRIES.lock().unwrap();
        if let Some(entries) = entries {
            *kept = entries;
        }
        kept.iter().map(|e| e.app.clone()).collect()
    };
    let state = DockState {
        apps,
        taskbar_hidden: taskbar::hidden(),
        shown: SHOWN.load(Ordering::SeqCst),
        system: SYSTEM.lock().unwrap().clone().unwrap_or_default(),
    };
    let changed = {
        let mut last = PUBLISHED.lock().unwrap();
        let changed = last.as_ref() != Some(&state);
        *last = Some(state.clone());
        changed
    };
    if changed {
        if let Some(app) = APP.get() {
            let _ = app.emit_to(LABEL, STATE_EVENT, state);
        }
    }
}

/// The dock's own pins when the user made them, else the taskbar's; those
/// whose file is gone are left out.
fn pin_paths() -> Vec<PathBuf> {
    match PINS.lock().unwrap().clone() {
        Some(list) => list.into_iter().map(PathBuf::from).filter(|p| p.exists()).collect(),
        None => crate::quick::pinned(),
    }
}

fn pins() -> Vec<Pin> {
    pin_paths()
        .into_iter()
        .map(|path| {
            let id = path.display().to_string();
            let shortcut = path.extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk"));
            let (name, target) = if shortcut {
                let name = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                (name, cached(&TARGETS, &id, || link_target(&path)))
            } else {
                // A program pinned from the dock: named and matched as when it is open.
                let key = id.to_lowercase();
                (cached(&NAMES, &key, || program_name(&id)), Some(key))
            };
            Pin { name, icon: cached(&ICONS, &id, || crate::quick::dock_icon(&path)), target, id }
        })
        .collect()
}

/// The pins as the row has them now, in their order: what a change starts from.
fn current_pins() -> Vec<String> {
    ENTRIES.lock().unwrap().iter().filter(|e| e.app.pinned).map(|e| e.launch.clone()).collect()
}

/// A store app's program can't be started by its path: it isn't offered as a pin.
fn pinnable(entry: &Entry) -> bool {
    entry.app.pinned || !entry.launch.to_ascii_lowercase().contains("\\windowsapps\\")
}

/// The pins once the app `id` of the row is moved, or pinned, to `to`.
pub fn pin_moved(id: &str, to: usize) -> Option<Vec<String>> {
    let entry = ENTRIES.lock().unwrap().iter().find(|e| e.app.id == id).cloned()?;
    pinnable(&entry).then(|| super::pin_at(&current_pins(), &entry.launch, to))
}

/// The program a shortcut starts, its path in lowercase; none for a store app's.
fn link_target(path: &Path) -> Option<String> {
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let file: IPersistFile = link.cast().ok()?;
        file.Load(&HSTRING::from(path.as_os_str()), STGM_READ).ok()?;
        let mut buf = [0u16; 1024];
        link.GetPath(&mut buf, std::ptr::null_mut(), 0).ok()?;
        let len = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
        let target = String::from_utf16_lossy(&buf[..len]);
        (!target.is_empty()).then(|| target.to_lowercase())
    }
}

fn class_of(hwnd: HWND) -> String {
    let mut name = [0u16; 128];
    let len = unsafe { GetClassNameW(hwnd, &mut name) };
    String::from_utf16_lossy(&name[..len.max(0) as usize])
}

/// A window the taskbar would show: visible, on this virtual desktop, titled,
/// nobody's dialog (unless it asks for a button), no tool window.
fn on_taskbar(hwnd: HWND) -> bool {
    unsafe {
        // Styles first: they ask nothing of the window. Its title is a message
        // to its thread, Ciel's main one for Ciel's own windows.
        if !IsWindowVisible(hwnd).as_bool() {
            return false;
        }
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        let app_window = ex & WS_EX_APPWINDOW.0 != 0;
        if !app_window && (ex & WS_EX_TOOLWINDOW.0 != 0 || ex & WS_EX_NOACTIVATE.0 != 0 || GetWindow(hwnd, GW_OWNER).is_ok()) {
            return false;
        }
        if GetWindowTextLengthW(hwnd) == 0 {
            return false;
        }
        let mut cloaked = 0u32;
        let attr = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &mut cloaked as *mut u32 as *mut _, std::mem::size_of::<u32>() as u32);
        if attr.is_ok() && cloaked != 0 {
            return false;
        }
    }
    !matches!(class_of(hwnd).as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd")
}

pub(crate) fn process_path(pid: u32) -> Option<String> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(process);
        ok.then(|| String::from_utf16_lossy(&buf[..len as usize]))
    }
}

fn pid_of(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

/// A window's program; for a store app, the one inside its frame rather than the frame's.
fn program_of(hwnd: HWND) -> Option<String> {
    let pid = pid_of(hwnd);
    let path = process_path(pid)?;
    if !path.to_ascii_lowercase().ends_with("\\applicationframehost.exe") {
        return Some(path);
    }
    unsafe extern "system" fn inner(child: HWND, lparam: LPARAM) -> BOOL {
        let found = unsafe { &mut *(lparam.0 as *mut (u32, u32)) };
        let pid = pid_of(child);
        if pid != found.0 {
            found.1 = pid;
            return false.into();
        }
        true.into()
    }
    let mut found = (pid, 0u32);
    unsafe {
        let _ = EnumChildWindows(Some(hwnd), Some(inner), LPARAM(&mut found as *mut _ as isize));
    }
    if found.1 != 0 {
        process_path(found.1).or(Some(path))
    } else {
        Some(path)
    }
}

/// The name a program gives itself (its file description), else its file's name.
fn program_name(path: &str) -> String {
    let stem = Path::new(path).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    file_description(path).unwrap_or_else(|| crate::flow::display_name(&stem))
}

fn file_description(path: &str) -> Option<String> {
    unsafe {
        let wide = HSTRING::from(path);
        let size = GetFileVersionInfoSizeW(PCWSTR(wide.as_ptr()), None);
        if size == 0 {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        GetFileVersionInfoW(PCWSTR(wide.as_ptr()), None, size, data.as_mut_ptr() as *mut _).ok()?;
        let mut ptr: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut len = 0u32;
        if !VerQueryValueW(data.as_ptr() as *const _, w!("\\VarFileInfo\\Translation"), &mut ptr, &mut len).as_bool() || len < 4 {
            return None;
        }
        let lang = *(ptr as *const u16);
        let page = *(ptr as *const u16).add(1);
        let key = HSTRING::from(format!("\\StringFileInfo\\{lang:04x}{page:04x}\\FileDescription"));
        if !VerQueryValueW(data.as_ptr() as *const _, PCWSTR(key.as_ptr()), &mut ptr, &mut len).as_bool() || len == 0 {
            return None;
        }
        let text = std::slice::from_raw_parts(ptr as *const u16, len as usize);
        let end = text.iter().position(|c| *c == 0).unwrap_or(text.len());
        let name = String::from_utf16_lossy(&text[..end]).trim().to_string();
        (!name.is_empty()).then_some(name)
    }
}

/// The programs with a window on the taskbar, the one nearest the front first.
fn open_apps() -> Vec<Open> {
    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let list = unsafe { &mut *(lparam.0 as *mut Vec<HWND>) };
        if on_taskbar(hwnd) {
            list.push(hwnd);
        }
        true.into()
    }
    let mut windows: Vec<HWND> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut windows as *mut _ as isize));
    }
    // Ciel's own windows: the ones Windows keeps off its taskbar (the island,
    // the dock, the cloud, the pill...) look like any other from outside, so
    // only those that have a button there count.
    let me = std::process::id();
    let mine = own_on_taskbar();
    windows.retain(|hwnd| pid_of(*hwnd) != me || mine.contains(&(hwnd.0 as isize)));
    let front = unsafe { GetForegroundWindow() };
    let flashing = FLASHING.lock().unwrap().clone();
    let mut out: Vec<Open> = Vec::new();
    for hwnd in windows {
        let Some(path) = program_of(hwnd) else { continue };
        let key = path.to_lowercase();
        let raw = hwnd.0 as isize;
        let at = match out.iter().position(|o| o.key == key) {
            Some(at) => at,
            None => {
                out.push(Open {
                    name: cached(&NAMES, &key, || program_name(&path)),
                    icon: cached(&ICONS, &key, || crate::quick::dock_icon(Path::new(&path))),
                    key,
                    path,
                    windows: Vec::new(),
                    active: false,
                    attention: false,
                });
                out.len() - 1
            }
        };
        let o = &mut out[at];
        o.windows.push(raw);
        o.active |= hwnd == front;
        o.attention |= flashing.contains(&raw);
    }
    out
}

/// Ciel's windows that have a button on the Windows taskbar: Settings and the
/// games. Every other one is built with `skip_taskbar`.
fn own_on_taskbar() -> Vec<isize> {
    use tauri::Manager;
    let Some(app) = APP.get() else { return Vec::new() };
    [crate::HUB_LABEL, crate::play::LABEL]
        .iter()
        .filter_map(|label| app.get_webview_window(label))
        .filter_map(|w| w.hwnd().ok())
        .map(|h| h.0 as isize)
        .collect()
}

// ── What the page asks ───────────────────────────────────────────────────────

pub(super) fn shell_open(target: &str) -> bool {
    let file = HSTRING::from(target);
    let done = unsafe { ShellExecuteW(None, w!("open"), PCWSTR(file.as_ptr()), None, None, SW_SHOWNORMAL) };
    // Above 32: it opened.
    done.0 as isize > 32
}

pub fn open(id: &str, new_window: bool) -> bool {
    panel::close();
    let Some(entry) = ENTRIES.lock().unwrap().iter().find(|e| e.app.id == id).cloned() else { return false };
    let windows: Vec<isize> =
        entry.windows.iter().copied().filter(|w| unsafe { IsWindow(Some(HWND(*w as *mut _))) }.as_bool()).collect();
    if new_window {
        return shell_open(&entry.launch);
    }
    let front = unsafe { GetForegroundWindow() }.0 as isize;
    let done = match super::click(&windows, front) {
        super::Click::Launch => shell_open(&entry.launch),
        super::Click::Front(w) => platform::bring_forward(w),
        super::Click::Minimize(w) => {
            let _ = unsafe { ShowWindow(HWND(w as *mut _), SW_MINIMIZE) };
            true
        }
    };
    post(WATCHER.load(Ordering::SeqCst), WM_REFRESH);
    done
}

/// Ciel's own panels for the corner and the clock; the rest, and those two
/// should the panel's window be missing, are Windows', as their keys open them.
pub fn panel(what: &str) -> bool {
    let ciels = match what {
        "quickSettings" => "controls",
        "notifications" => "clock",
        _ => "",
    };
    if !ciels.is_empty() && panel::toggle(ciels) {
        return true;
    }
    panel::close();
    let letter = match what {
        "taskView" => VK_TAB,
        "widgets" => VK_W,
        "quickSettings" => VK_A,
        "notifications" => VK_N,
        "desktop" => VK_D,
        _ => return false,
    };
    send(&[key(VK_LWIN, false), key(letter, false), key(letter, true), key(VK_LWIN, true)])
}

pub fn turn_volume(notches: f64) -> bool {
    if !notches.is_finite() {
        return false;
    }
    let Some((level, _)) = crate::controls::volume() else { return false };
    let done = crate::controls::set_volume(super::volume_after(level, notches.clamp(-10.0, 10.0)));
    post(WATCHER.load(Ordering::SeqCst), WM_SYSTEM);
    done
}

/// A right click: the menu of an app of the row, or the bar's.
pub fn menu(id: Option<String>) {
    panel::menu(id.and_then(|id| ENTRIES.lock().unwrap().iter().find(|e| e.app.id == id).cloned()));
}

/// What a right click offers: an app's (start another, pin or unpin, close its
/// windows), or the bar's (Task Manager, the dock's settings).
pub(super) fn menu_rows(entry: Option<&Entry>) -> Vec<MenuRow> {
    use crate::i18n::t;
    let row = |id: &'static str, label: String| MenuRow { id, label };
    let Some(e) = entry else {
        return vec![row("taskManager", t("Task Manager")), row("settings", t("Dock settings"))];
    };
    let mut rows = vec![row("open", e.app.name.clone())];
    if e.app.pinned {
        rows.push(row("unpin", t("Unpin from the dock")));
    } else if pinnable(e) {
        rows.push(row("pin", t("Pin to the dock")));
    }
    match e.windows.len() {
        0 => {}
        1 => rows.push(row("close", t("Close window"))),
        _ => rows.push(row("close", t("Close all windows"))),
    }
    rows
}

/// The user's choice in that menu.
pub(super) fn menu_chosen(id: &str, entry: Option<Entry>) {
    let Some(app) = APP.get() else { return };
    match (id, entry) {
        ("open", Some(e)) => {
            shell_open(&e.launch);
        }
        ("pin", Some(e)) => {
            let pins = current_pins();
            let at = pins.len();
            super::save_pins(app, super::pin_at(&pins, &e.launch, at));
        }
        ("unpin", Some(e)) => super::save_pins(app, super::unpin(&current_pins(), &e.launch)),
        ("close", Some(e)) => {
            for w in e.windows {
                unsafe {
                    let _ = PostMessageW(Some(HWND(w as *mut _)), WM_CLOSE, WPARAM(0), LPARAM(0));
                }
            }
        }
        ("taskManager", None) => {
            shell_open("taskmgr.exe");
        }
        ("settings", None) => {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || crate::open_settings(&handle, "dock"));
        }
        _ => {}
    }
}

pub fn preview(id: Option<String>, x: f64, light: bool) {
    *PREVIEW_ASK.lock().unwrap() = Some(id.map(|id| (id, x, light)));
    post(WATCHER.load(Ordering::SeqCst), WM_PREVIEW);
}

/// The app's windows above its icon (`x`: CSS pixels across the dock's window).
fn show_preview(id: &str, x: f64, light: bool) {
    // A panel is over the bar: the windows would come up under it.
    if panel::open() {
        return;
    }
    let Some(bar) = *BAR.lock().unwrap() else { return };
    let Some(windows) = ENTRIES.lock().unwrap().iter().find(|e| e.app.id == id).map(|e| e.windows.clone()) else {
        preview::hide();
        return;
    };
    let Some(screen) = dock_screen(&screens()) else { return };
    let s = scale();
    let left = bar.0 - (SIDE * s).round() as i32;
    let center = left + (x.clamp(0.0, 10_000.0) * s).round() as i32;
    // Above the room where the icons grow.
    let bottom = bar.1 - (HEAD * s).round() as i32 + (4.0 * s).round() as i32;
    preview::show(id, &windows, center, bottom, screen.frame, s, light);
}

fn key(vk: VIRTUAL_KEY, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn send(keys: &[INPUT]) -> bool {
    unsafe { SendInput(keys, std::mem::size_of::<INPUT>() as i32) as usize == keys.len() }
}

pub fn start_menu() -> bool {
    panel::close();
    send(&[key(VK_LWIN, false), key(VK_LWIN, true)])
}

/// The hidden taskbar comes up with the keyboard on its notification area
/// (Windows+B), and hides again once the pointer and the keyboard leave it.
pub fn reveal_taskbar() -> bool {
    if !taskbar::reveal() {
        return false;
    }
    panel::close();
    send(&[key(VK_LWIN, false), key(VK_B, false), key(VK_B, true), key(VK_LWIN, true)]);
    let running = WATCHER.load(Ordering::SeqCst);
    if running != 0 {
        post(running, WM_REVEALED);
    }
    true
}

/// The taskbar has been left alone a moment: the pointer is off it and Explorer
/// (the taskbar, its menus, the hidden icons) isn't in front.
fn reveal_over() -> bool {
    let Some((rect, pid)) = taskbar::revealed() else { return true };
    let mut p = POINT::default();
    let over = unsafe { GetCursorPos(&mut p) }.is_ok()
        && p.x >= rect.left
        && p.x < rect.right
        && p.y >= rect.top
        && p.y < rect.bottom;
    let front = unsafe { GetForegroundWindow() };
    let explorer_ui = !front.is_invalid()
        && pid_of(front) == pid
        && !matches!(class_of(front).as_str(), "CabinetWClass" | "Progman" | "WorkerW");
    if over || explorer_ui {
        UNUSED_TICKS.store(0, Ordering::Relaxed);
        return false;
    }
    UNUSED_TICKS.fetch_add(1, Ordering::Relaxed) >= 2
}
