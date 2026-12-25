// Ciel's own panels over the dock on Windows, in place of Windows' (win.rs
// opens them): the corner's quick settings (Tools → Controls), the clock's
// month with the notifications under it, and the menu of a right click. One
// window and one page for the three, the page GNOME's dock has too
// (dock-panel.html, src/dock/panel.ts): it draws what it is told, says its
// size, and the window shows at that size over the bar.
//
// The window is made at launch and only ever shown and hidden: a WebView2
// window made later comes up blank (create_settings_window in lib.rs). Its page
// reads the controls once, a little after launch with the dock on, then nothing
// until it opens. It takes the keyboard, for Escape and
// the calendar's search, and goes when another window has it. An auto-hidden
// bar stays up under it (`open`).
//
// Main thread, but for `open`, `close`, `left` and `choose`.

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetForegroundWindow, GetWindowRect, IsIconic, IsWindowVisible, SetForegroundWindow, SetWindowPos,
    HWND_TOPMOST, SWP_NOACTIVATE,
};

use super::{win, Entry, GAP};

pub const LABEL: &str = "dock-panel";
const SHOW_EVENT: &str = "dock-panel";
/// To the page as its window goes: it fades (140 ms, panel.css) before it is
/// hidden after FADE_MS. Never cut short: the last picture is the first one
/// seen at the next opening.
const OUT_EVENT: &str = "dock-panel-out";
const FADE_MS: u64 = 190;
/// The keyboard went to another window: looked at again this long after, once
/// Windows has settled which.
const LEFT_MS: u64 = 40;
/// Asked for and still not drawn after this long: given up, or an auto-hidden
/// bar would stay up for a panel that never shows.
const DRAWN_MS: u64 = 3000;
/// A panel younger than this may not have the keyboard yet.
const YOUNG_MS: u64 = 400;

static APP: OnceLock<AppHandle> = OnceLock::new();
/// What it shows: "controls", "clock" or "menu"; "" while closed.
static KIND: Mutex<&'static str> = Mutex::new("");
/// Which opening this is: what was asked for an older one is dropped.
static SERIAL: AtomicU64 = AtomicU64::new(0);
static OPENED: Mutex<Option<Instant>> = Mutex::new(None);
/// The pointer's x at the click (physical pixels): the panel is centred on it.
static AT: Mutex<i32> = Mutex::new(0);
/// Asked for, not on screen yet: the page's next size shows it.
static FRESH: AtomicBool = AtomicBool::new(false);
/// When it last went because another window took the keyboard, and what it
/// showed: the click on its own button that did it doesn't bring it back.
static GONE: Mutex<Option<(Instant, &'static str)>> = Mutex::new(None);
/// The window that had the keyboard before a panel took it: it has it back
/// after (0: none).
static BEFORE: AtomicIsize = AtomicIsize::new(0);
/// The right click's menu: an app of the row, or none for the bar's.
static MENU: Mutex<Option<Entry>> = Mutex::new(None);

/// A menu, as the page draws it. It sends back `serial` and a row's id, and
/// nothing else: what the row acts on is kept here.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Menu {
    pub serial: u64,
    /// The app's icon, for its first row.
    pub icon: Option<String>,
    pub rows: Vec<MenuRow>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct MenuRow {
    pub id: &'static str,
    pub label: String,
}

pub fn setup(app: &AppHandle) {
    let _ = APP.set(app.clone());
    let built = WebviewWindowBuilder::new(app, LABEL, win::page_url(app, "dock-panel.html"))
        .additional_browser_args(crate::BROWSER_ARGS)
        .title("Ciel")
        .inner_size(380.0, 400.0)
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
        .visible(false)
        .build();
    let win = match built {
        Ok(win) => win,
        Err(err) => {
            crate::log::line(format!("dock panel failed: {err}"));
            return;
        }
    };
    let _ = win.set_position(PhysicalPosition::new(win::PARKED.0, win::PARKED.1));
    crate::platform::make_tool_window(&win);
    win.on_window_event(|event| match event {
        tauri::WindowEvent::Focused(false) => left(),
        // Alt+F4: put away, never destroyed (one made again comes up blank).
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            close();
        }
        _ => {}
    });
}

fn hwnd(win: &WebviewWindow) -> Option<HWND> {
    win.hwnd().ok().map(|h| HWND(h.0))
}

fn window() -> Option<WebviewWindow> {
    APP.get()?.get_webview_window(LABEL)
}

fn on_main(f: impl FnOnce(&AppHandle) + Send + 'static) {
    if let Some(app) = APP.get() {
        let _ = app.run_on_main_thread(move || f(app));
    }
}

fn after(ms: u64, f: impl FnOnce(&AppHandle) + Send + 'static) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(ms));
        on_main(f);
    });
}

/// One is open: the bar stays where it is, and up.
pub fn open() -> bool {
    !KIND.lock().unwrap().is_empty()
}

pub fn kind() -> String {
    KIND.lock().unwrap().to_string()
}

/// The corner ("controls") or the clock ("clock"): its panel, or away if it
/// was showing. False without its window: Windows' own opens then.
pub fn toggle(kind: &'static str) -> bool {
    if window().is_none() {
        return false;
    }
    on_main(move |app| {
        let just_gone = GONE.lock().unwrap().take().is_some_and(|(at, k)| k == kind && at.elapsed() < Duration::from_millis(400));
        if just_gone || *KIND.lock().unwrap() == kind {
            close_now(app);
        } else {
            show(app, kind);
        }
    });
    true
}

/// A right click: the menu of that app, or the bar's.
pub fn menu(entry: Option<Entry>) {
    on_main(move |app| {
        *MENU.lock().unwrap() = entry;
        show(app, "menu");
    });
}

fn show(app: &AppHandle, kind: &'static str) {
    let mut p = POINT::default();
    if unsafe { GetCursorPos(&mut p) }.is_err() {
        return;
    }
    *AT.lock().unwrap() = p.x;
    let front = unsafe { GetForegroundWindow() };
    if !ours(front) {
        BEFORE.store(front.0 as isize, Ordering::SeqCst);
    }
    let serial = SERIAL.fetch_add(1, Ordering::SeqCst) + 1;
    *OPENED.lock().unwrap() = Some(Instant::now());
    FRESH.store(true, Ordering::SeqCst);
    *KIND.lock().unwrap() = kind;
    // An app's windows, if they were showing over the bar.
    win::preview(None, 0.0, false);
    let _ = app.emit_to(LABEL, SHOW_EVENT, kind);
    after(DRAWN_MS, move |app| {
        if SERIAL.load(Ordering::SeqCst) == serial && FRESH.load(Ordering::SeqCst) {
            crate::log::line(format!("dock panel: {kind} was never drawn"));
            close_now(app);
        }
    });
}

/// The page drew it this size (CSS pixels): over the bar where the click was,
/// kept on the bar's screen, then shown with the keyboard.
pub fn fit(width: f64, height: f64) {
    if !open() || !width.is_finite() || !height.is_finite() {
        return;
    }
    let Some(win) = window() else { return };
    let Some(hwnd) = hwnd(&win) else { return };
    // The bar went meanwhile (a full-screen app, the dock turned off).
    let Some((bar, screen, scale)) = win::bar_now() else { return close() };
    let (x, y, w, h) = spot(bar, &screen, scale, *AT.lock().unwrap(), (width, height));
    unsafe {
        // On its way to a screen of another scale, tao makes it larger or
        // smaller again: asked until it is right.
        for _ in 0..3 {
            let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), x, y, w, h, SWP_NOACTIVATE);
            let mut is = RECT::default();
            if GetWindowRect(hwnd, &mut is).is_err() || (is.left, is.top, is.right - is.left, is.bottom - is.top) == (x, y, w, h) {
                break;
            }
        }
    }
    if FRESH.swap(false, Ordering::SeqCst) {
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// Where it goes (x, y, width, height): centred on the click, a little above
/// the bar, and never past the screen's sides or its top.
fn spot(bar: (i32, i32, i32, i32), screen: &RECT, scale: f64, at: i32, size: (f64, f64)) -> (i32, i32, i32, i32) {
    let px = |v: f64| (v * scale).round() as i32;
    let gap = px(GAP);
    let bottom = bar.1 - 2 * gap;
    let w = px(size.0).clamp(1, (screen.right - screen.left - 2 * gap).max(1));
    let h = px(size.1).clamp(1, (bottom - screen.top - gap).max(1));
    let x = (at - w / 2).clamp(screen.left + gap, (screen.right - gap - w).max(screen.left + gap));
    (x, bottom - h, w, h)
}

/// The keyboard may have gone to another window: away if so. Also from the
/// dock's watch, when a window comes to the front, should the panel never have
/// had the keyboard.
pub fn left() {
    if !open() {
        return;
    }
    let serial = SERIAL.load(Ordering::SeqCst);
    let age = OPENED.lock().unwrap().map_or(YOUNG_MS, |at| at.elapsed().as_millis() as u64);
    after(LEFT_MS.max(YOUNG_MS.saturating_sub(age)), move |app| {
        let kind = *KIND.lock().unwrap();
        if kind.is_empty() || SERIAL.load(Ordering::SeqCst) != serial {
            return;
        }
        let mine = window().and_then(|w| hwnd(&w)).is_some_and(|h| h == unsafe { GetForegroundWindow() });
        if !mine {
            *GONE.lock().unwrap() = Some((Instant::now(), kind));
            close_now(app);
        }
    });
}

/// Away: Escape, its button again, a choice made, or the bar goes.
pub fn close() {
    if open() {
        on_main(close_now);
    }
}

/// The panel, or the bar: a click there has the keyboard too, once the panel had it.
fn ours(front: HWND) -> bool {
    front.0 as isize == win::dock_window() || window().and_then(|w| hwnd(&w)) == Some(front)
}

/// The keyboard goes back where it was, unless another window has it by now.
fn give_back() {
    let before = HWND(BEFORE.swap(0, Ordering::SeqCst) as *mut _);
    unsafe {
        if !before.0.is_null() && ours(GetForegroundWindow()) && IsWindowVisible(before).as_bool() && !IsIconic(before).as_bool() {
            let _ = SetForegroundWindow(before);
        }
    }
}

fn close_now(app: &AppHandle) {
    if std::mem::take(&mut *KIND.lock().unwrap()).is_empty() {
        return;
    }
    FRESH.store(false, Ordering::SeqCst);
    give_back();
    let _ = app.emit_to(LABEL, OUT_EVENT, ());
    after(FADE_MS, |_| {
        // Unless it was asked back meanwhile.
        if !open() {
            if let Some(win) = window() {
                let _ = win.hide();
            }
        }
    });
}

/// What the page draws for the right click it was opened for.
pub fn menu_now() -> Option<Menu> {
    if *KIND.lock().unwrap() != "menu" {
        return None;
    }
    let entry = MENU.lock().unwrap().clone();
    Some(Menu {
        serial: SERIAL.load(Ordering::SeqCst),
        icon: entry.as_ref().and_then(|e| e.app.icon.clone()),
        rows: win::menu_rows(entry.as_ref()),
    })
}

/// A row of the menu was clicked. `serial`: the menu it was drawn for, so a
/// click never acts on an app right-clicked since.
pub fn choose(serial: u64, id: &str) {
    if SERIAL.load(Ordering::SeqCst) != serial || *KIND.lock().unwrap() != "menu" {
        return;
    }
    let entry = MENU.lock().unwrap().clone();
    close();
    if win::menu_rows(entry.as_ref()).iter().any(|row| row.id == id) {
        win::menu_chosen(id, entry);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: RECT = RECT { left: 0, top: 0, right: 3440, bottom: 1440 };
    /// 1285 px wide, centred, 8 px above the edge.
    const BAR: (i32, i32, i32, i32) = (1077, 1380, 2362, 1432);

    #[test]
    fn a_panel_opens_over_the_click_a_little_above_the_bar() {
        assert_eq!(spot(BAR, &SCREEN, 1.0, 2000, (380.0, 300.0)), (1810, 1064, 380, 300));
    }

    #[test]
    fn it_stays_on_the_bars_screen() {
        let second = RECT { left: 3440, top: 596, right: 5360, bottom: 1796 };
        let bar = (3757, 1736, 5042, 1788);
        // Clicked near the right end, then the left.
        assert_eq!(spot(bar, &second, 1.0, 5340, (560.0, 400.0)).0, 5360 - 8 - 560);
        assert_eq!(spot(bar, &second, 1.0, 3450, (560.0, 400.0)).0, 3448);
        // Taller than the room above the bar: as tall as the room.
        let (_, y, _, h) = spot(bar, &second, 1.0, 4400, (560.0, 5000.0));
        assert_eq!((y, y + h), (604, 1720));
    }

    #[test]
    fn its_size_follows_the_screens_scale() {
        let bar = (1000, 1350, 2440, 1428);
        assert_eq!(spot(bar, &SCREEN, 1.5, 2000, (380.0, 300.0)), (1715, 876, 570, 450));
    }
}
