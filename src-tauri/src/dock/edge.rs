// The bottom edge of each screen while the dock hides itself (win.rs): an
// invisible window along it, a pixel high. The pointer resting there brings
// the dock up on that screen. Windows tells the strip of the pointer, so
// nothing runs while the dock is away: no timer, no hook on the mouse.
//
// Pushed against the edge the pointer stops on the last row, and a short rest
// tells it from one that only passes. Where another screen sits right below,
// it doesn't stop: the strip is a little higher there, and passing is enough.
//
// The strips live on the dock's watch thread, and never take the keyboard.

use std::cell::RefCell;

use windows::core::w;
use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::UI::Controls::WM_MOUSELEAVE;
use windows::Win32::UI::Input::KeyboardAndMouse::{TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, GetCursorPos, GetWindowRect, KillTimer, LoadCursorW, PostMessageW,
    RegisterClassW, SetLayeredWindowAttributes, SetTimer, SetWindowPos, ShowWindow, HWND_TOPMOST, IDC_ARROW, LWA_ALPHA,
    MA_NOACTIVATE, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, WM_MOUSEACTIVATE, WM_MOUSEMOVE, WM_TIMER, WNDCLASSW,
    WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};

const REST_TIMER: usize = 1;
/// The pointer stays on the edge this long before the dock comes up.
const REST_MS: u32 = 120;
/// The strip's height, physical pixels: against an edge, and above another screen.
const HARD: i32 = 1;
const SOFT: i32 = 3;

/// A screen whose bottom edge brings the dock up.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Edge {
    pub screen: RECT,
    /// Another screen is right below: the pointer goes through this edge.
    pub soft: bool,
}

struct Strip {
    hwnd: HWND,
    edge: Option<Edge>,
    tracking: bool,
}

struct Strips {
    instance: HINSTANCE,
    /// Who is told, and how: the screen's corner in the message.
    watch: HWND,
    message: u32,
    list: Vec<Strip>,
}

thread_local! {
    static STRIPS: RefCell<Option<Strips>> = const { RefCell::new(None) };
}

/// Ready, with no strip yet: `message` is posted to `watch` with the left and
/// the top of the screen whose edge the pointer rests on.
pub fn create(instance: HINSTANCE, watch: HWND, message: u32) {
    unsafe {
        let wc = WNDCLASSW {
            lpfnWndProc: Some(proc),
            hInstance: instance,
            lpszClassName: w!("CielDockEdge"),
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            ..Default::default()
        };
        RegisterClassW(&wc);
    }
    STRIPS.with(|s| *s.borrow_mut() = Some(Strips { instance, watch, message, list: Vec::new() }));
}

pub fn destroy() {
    let gone = STRIPS.with(|s| s.borrow_mut().take());
    for strip in gone.map(|s| s.list).unwrap_or_default() {
        unsafe {
            let _ = DestroyWindow(strip.hwnd);
        }
    }
}

fn strip_window(instance: HINSTANCE) -> Option<HWND> {
    unsafe {
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_LAYERED,
            w!("CielDockEdge"),
            w!("Ciel"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance),
            None,
        )
        .ok()?;
        // Not 0: Windows sends the pointer through a window it doesn't draw at all.
        let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 1, LWA_ALPHA);
        Some(hwnd)
    }
}

/// The edges that bring the dock up now, and no other.
pub fn set(edges: &[Edge]) {
    let Some((instance, have)) = STRIPS.with(|s| s.borrow().as_ref().map(|s| (s.instance, s.list.len()))) else { return };
    let more: Vec<HWND> = (have..edges.len()).filter_map(|_| strip_window(instance)).collect();
    // Laid out once the list is let go: SetWindowPos calls the windows' own procedure.
    let laid: Vec<(HWND, Option<Edge>, bool)> = STRIPS.with(|s| {
        let mut s = s.borrow_mut();
        let Some(s) = s.as_mut() else { return Vec::new() };
        s.list.extend(more.into_iter().map(|hwnd| Strip { hwnd, edge: None, tracking: false }));
        s.list
            .iter_mut()
            .enumerate()
            .map(|(i, strip)| {
                let edge = edges.get(i).copied();
                let changed = strip.edge != edge;
                if changed {
                    strip.edge = edge;
                    strip.tracking = false;
                }
                (strip.hwnd, edge, changed)
            })
            .collect()
    });
    for (hwnd, edge, changed) in laid {
        unsafe {
            if changed {
                let _ = KillTimer(Some(hwnd), REST_TIMER);
            }
            match edge.map(|e| strip_rect(&e)) {
                // Each time: above what came to the top since.
                Some(r) => {
                    let _ = SetWindowPos(
                        hwnd,
                        Some(HWND_TOPMOST),
                        r.left,
                        r.top,
                        r.right - r.left,
                        r.bottom - r.top,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    );
                }
                None if changed => {
                    let _ = ShowWindow(hwnd, SW_HIDE);
                }
                None => {}
            }
        }
    }
}

fn strip_rect(edge: &Edge) -> RECT {
    let height = if edge.soft { SOFT } else { HARD };
    RECT { top: edge.screen.bottom - height, ..edge.screen }
}

/// Whether another of the screens is right below this one, somewhere along its edge.
pub fn is_soft(screen: &RECT, all: &[RECT]) -> bool {
    all.iter().any(|o| o.top == screen.bottom && o.left < screen.right && o.right > screen.left)
}

/// Whether the pointer keeps the dock up: on the bar, down to the edge under
/// it (and in the room its icons grow into, `room`: each side and above), or
/// still anywhere on the edge that brought it up.
pub fn keeps_up(bar: (i32, i32, i32, i32), room: (i32, i32), screen: &RECT, (x, y): (i32, i32)) -> bool {
    if x < screen.left || x >= screen.right || y >= screen.bottom {
        return false;
    }
    let (left, top, right, _) = bar;
    let (side, head) = room;
    y == screen.bottom - 1 || (x >= left - side && x < right + side && y >= top - head)
}

/// Tells the watch that the pointer rests on this strip's edge.
fn tell(hwnd: HWND) {
    let told = STRIPS.with(|s| {
        let s = s.try_borrow().ok()?;
        let s = s.as_ref()?;
        let edge = s.list.iter().find(|strip| strip.hwnd == hwnd)?.edge?;
        Some((s.watch, s.message, edge.screen))
    });
    if let Some((watch, message, screen)) = told {
        unsafe {
            let _ = PostMessageW(Some(watch), message, WPARAM(screen.left as isize as usize), LPARAM(screen.top as isize));
        }
    }
}

/// The pointer comes onto the strip (`true`: it wasn't there) or leaves it.
fn track(hwnd: HWND, on: bool) -> Option<Edge> {
    STRIPS.with(|s| {
        let mut s = s.try_borrow_mut().ok()?;
        let strip = s.as_mut()?.list.iter_mut().find(|strip| strip.hwnd == hwnd)?;
        if strip.tracking == on {
            return None;
        }
        strip.tracking = on;
        strip.edge
    })
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
        WM_MOUSEMOVE => {
            if let Some(edge) = track(hwnd, true) {
                let mut leave = TRACKMOUSEEVENT {
                    cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE,
                    hwndTrack: hwnd,
                    dwHoverTime: 0,
                };
                unsafe {
                    let _ = TrackMouseEvent(&mut leave);
                    if edge.soft {
                        tell(hwnd);
                    } else {
                        SetTimer(Some(hwnd), REST_TIMER, REST_MS, None);
                    }
                }
            }
            return LRESULT(0);
        }
        WM_MOUSELEAVE => {
            track(hwnd, false);
            unsafe {
                let _ = KillTimer(Some(hwnd), REST_TIMER);
            }
            return LRESULT(0);
        }
        WM_TIMER if wparam.0 == REST_TIMER => {
            let mut p = POINT::default();
            let mut r = RECT::default();
            let there = unsafe {
                let _ = KillTimer(Some(hwnd), REST_TIMER);
                GetCursorPos(&mut p).is_ok() && GetWindowRect(hwnd, &mut r).is_ok()
            };
            if there && p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom {
                tell(hwnd);
            }
            return LRESULT(0);
        }
        _ => {}
    }
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIDE: RECT = RECT { left: 0, top: 0, right: 3440, bottom: 1440 };
    /// A laptop's, to the right and lower down.
    const LAPTOP: RECT = RECT { left: 3440, top: 596, right: 5360, bottom: 1796 };

    #[test]
    fn a_strip_is_the_last_row_and_higher_above_another_screen() {
        let r = strip_rect(&Edge { screen: LAPTOP, soft: false });
        assert_eq!((r.left, r.top, r.right, r.bottom), (3440, 1795, 5360, 1796));
        assert_eq!(strip_rect(&Edge { screen: LAPTOP, soft: true }).top, 1793);
    }

    #[test]
    fn only_a_screen_right_below_makes_an_edge_soft() {
        assert!(!is_soft(&WIDE, &[WIDE, LAPTOP]));
        assert!(!is_soft(&LAPTOP, &[WIDE, LAPTOP]));
        let below = RECT { left: 800, top: 1440, right: 2720, bottom: 2640 };
        assert!(is_soft(&WIDE, &[WIDE, below]));
        assert!(!is_soft(&below, &[WIDE, below]));
        // Below, but past its side: the corners touch, the edges don't.
        let aside = RECT { left: 3440, top: 1440, right: 5360, bottom: 2640 };
        assert!(!is_soft(&WIDE, &[WIDE, aside]));
    }

    #[test]
    fn the_pointer_keeps_the_dock_up_on_the_bar_and_along_the_edge() {
        let bar = (4000, 1736, 4800, 1788);
        let on = |p| keeps_up(bar, (0, 0), &LAPTOP, p);
        assert!(on((4400, 1760)));
        // The gap under the bar, down to the edge.
        assert!(on((4400, 1792)));
        // Along the edge, far from the bar: it was just brought up from there.
        assert!(on((3450, 1795)));
        assert!(!on((3450, 1780)));
        assert!(!on((4400, 1700)));
        // Another screen's pointer never does.
        assert!(!on((1000, 1439)));
        assert!(!on((4400, 1796)));
    }

    #[test]
    fn grown_icons_widen_what_keeps_it_up() {
        let bar = (4000, 1736, 4800, 1788);
        assert!(!keeps_up(bar, (0, 0), &LAPTOP, (3950, 1700)));
        assert!(keeps_up(bar, (110, 60), &LAPTOP, (3950, 1700)));
        assert!(!keeps_up(bar, (110, 60), &LAPTOP, (3880, 1700)));
    }
}
