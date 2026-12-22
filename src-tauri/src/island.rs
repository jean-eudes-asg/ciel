// Island window: placement on the chosen display, the two window sizes
// (full panel / invisible wake strip), click-through and the cursor poll.
//
// There is no notch on a PC, so the island is a black shape drawn at the top
// centre of the main display inside a borderless, transparent, always-on-top
// window that never takes focus.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::platform::{self, cursor_physical, left_button_down};

/// Logical size of the full window — the largest island view, like the macOS panel.
pub const PANEL_W: f64 = 720.0;
pub const PANEL_H: f64 = 320.0;
/// Logical size of the invisible strip that wakes the island when it is hidden.
pub const STRIP_W: f64 = 240.0;
pub const STRIP_H: f64 = 6.0;

pub const WINDOW_LABEL: &str = "island";

/// The window's height while the island is open (logical px): the panel's, or
/// more while the notifications list holds more than fits in it (the page asks,
/// island.ts syncPanel). Stored as f64 bits.
static OPEN_HEIGHT: AtomicU64 = AtomicU64::new(PANEL_H.to_bits());

pub fn open_height() -> f64 {
    f64::from_bits(OPEN_HEIGHT.load(Ordering::Relaxed))
}

/// The page's ask, kept within sense: never under the panel, never past what
/// any display has. True when it changed.
pub fn set_open_height(height: f64) -> bool {
    let h = if height.is_finite() { height.clamp(PANEL_H, 4000.0).round() } else { PANEL_H };
    OPEN_HEIGHT.swap(h.to_bits(), Ordering::Relaxed) != h.to_bits()
}

/// Margin around the island that still counts as "on the island", in logical px.
/// Wider than the macOS 6 pt because a click must never be swallowed.
const HIT_MARGIN: f64 = 14.0;
const EDGE_BAND: f64 = 2.0;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CursorPayload {
    pub x: f64,
    pub y: f64,
    pub alt_pressed: bool,
    pub screen_top: f64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ScreenInfo {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
}

/// The island shape in window-logical coordinates, pushed by the front end.
/// The poll thread owns the click-through decision so it lands in the same 16 ms
/// tick as the cursor read — an IPC round trip here loses clicks.
#[derive(Clone, Copy, Default)]
pub struct IslandRect {
    pub aside: bool,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Wakes / parks the cursor poll thread so a hidden island costs literally nothing.
pub struct PollGate {
    active: Mutex<bool>,
    cv: Condvar,
    pub collapsed: AtomicBool,
    pub detached: AtomicBool,
    pub rect: Mutex<IslandRect>,
    /// Mirrors the window flag so we only call into the OS when it changes.
    ignoring: AtomicBool,
}

impl PollGate {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(false),
            cv: Condvar::new(),
            collapsed: AtomicBool::new(true),
            detached: AtomicBool::new(false),
            rect: Mutex::new(IslandRect::default()),
            ignoring: AtomicBool::new(false),
        }
    }

    pub fn set_rect(&self, rect: IslandRect) -> bool {
        let previous = std::mem::replace(&mut *self.rect.lock().unwrap(), rect);
        previous.aside != rect.aside
    }

    /// Stepping aside on Linux needs the strip's geometry but keeps the pointer watch running.
    pub fn uses_strip(&self) -> bool {
        self.collapsed.load(Ordering::Relaxed)
            || (cfg!(target_os = "linux") && self.rect.lock().unwrap().aside)
    }

    pub fn set_active(&self, on: bool) {
        let mut guard = self.active.lock().unwrap();
        *guard = on;
        self.cv.notify_all();
    }

    pub(crate) fn wait_until_active(&self) {
        let mut guard = self.active.lock().unwrap();
        while !*guard {
            guard = self.cv.wait(guard).unwrap();
        }
    }

    pub(crate) fn is_active(&self) -> bool {
        *self.active.lock().unwrap()
    }
}

pub fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(WINDOW_LABEL)
}

fn monitor_contains(m: &Monitor, x: f64, y: f64) -> bool {
    let p = m.position();
    let s = m.size();
    x >= p.x as f64
        && x < (p.x + s.width as i32) as f64
        && y >= p.y as f64
        && y < (p.y + s.height as i32) as f64
}

/// A display's logical origin, the key `at:<x>,<y>` preferences are matched on.
/// Names are no good for that: two monitors of the same model share one.
fn logical_origin(m: &Monitor) -> (i32, i32) {
    let scale = m.scale_factor();
    let p = m.position();
    ((p.x as f64 / scale).round() as i32, (p.y as f64 / scale).round() as i32)
}

/// One entry of the "Island lives on" list in Settings.
#[derive(Serialize, Clone)]
pub struct MonitorChoice {
    pub key: String,
    pub label: String,
    pub current: bool,
    pub work: ScreenInfo,
    pub bounds: ScreenInfo,
}

// Keep logical origins for saved display keys. Across displays, only the
// physical rectangles share the same coordinate system.
fn physical_area(p: PhysicalPosition<i32>, s: PhysicalSize<u32>, scale: f64) -> ScreenInfo {
    ScreenInfo { x: p.x as f64, y: p.y as f64, width: s.width as f64, height: s.height as f64, scale }
}

fn bounds(m: &Monitor) -> ScreenInfo {
    physical_area(*m.position(), *m.size(), m.scale_factor())
}

fn work(m: &Monitor) -> ScreenInfo {
    let area = m.work_area();
    physical_area(area.position, area.size, m.scale_factor())
}

pub fn monitor_choices(app: &AppHandle) -> Vec<MonitorChoice> {
    let Ok(monitors) = app.available_monitors() else { return Vec::new() };
    let pref = app.state::<crate::Shared>().settings.lock().unwrap().screen.clone();
    let current = select_monitor(app, &pref, &monitors).map(|m| *m.position());
    monitors
        .iter()
        .map(|m| {
            let d = describe(m);
            MonitorChoice {
                current: current == Some(*m.position()),
                bounds: bounds(m),
                work: work(m),
                key: d.key(),
                label: crate::i18n::tf(
                    "{name} — {width}×{height} at {x},{y}",
                    &[
                        ("name", &d.name),
                        ("width", &d.w.to_string()),
                        ("height", &d.h.to_string()),
                        ("x", &d.x.to_string()),
                        ("y", &d.y.to_string()),
                    ],
                ),
            }
        })
        .collect()
}

/// What a display is remembered by: its logical origin, plus its name and
/// logical size, so it is still found after the layout is rearranged or the
/// resolution changes (the Mac keeps the display's UUID for the same reason;
/// Tauri has no stable ID).
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct DisplayId {
    name: String,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

impl DisplayId {
    /// `at:<x>,<y>` stays first, so a preference saved before still matches.
    pub(crate) fn key(&self) -> String {
        format!("at:{},{}|{}|{}x{}", self.x, self.y, self.name.replace('|', " "), self.w, self.h)
    }
}

pub(crate) fn describe(m: &Monitor) -> DisplayId {
    let (x, y) = logical_origin(m);
    let scale = m.scale_factor();
    let s = m.size();
    DisplayId {
        name: m.name().cloned().unwrap_or_else(|| "Display".into()),
        x,
        y,
        w: (s.width as f64 / scale).round() as i32,
        h: (s.height as f64 / scale).round() as i32,
    }
}

/// Which display a saved `at:` preference points at, best match first: same
/// place and name; the same name and size elsewhere (layout rearranged); the
/// same name alone when unique (resolution changed); the same place. None
/// means unplugged, and the caller falls back to the primary display.
pub(crate) fn pick_display(pref: &str, displays: &[DisplayId]) -> Option<usize> {
    let rest = pref.strip_prefix("at:")?;
    let mut parts = rest.split('|');
    let (x, y) = parts.next()?.split_once(',')?;
    let (x, y) = (x.trim().parse::<i32>().ok()?, y.trim().parse::<i32>().ok()?);
    let name = parts.next();
    let size = parts.next().and_then(|s| {
        let (w, h) = s.split_once('x')?;
        Some((w.parse::<i32>().ok()?, h.parse::<i32>().ok()?))
    });
    let at = |d: &DisplayId| d.x == x && d.y == y;
    if let Some(name) = name {
        if let Some(i) = displays.iter().position(|d| at(d) && d.name == name) {
            return Some(i);
        }
        if let Some((w, h)) = size {
            if let Some(i) = displays.iter().position(|d| d.name == name && d.w == w && d.h == h) {
                return Some(i);
            }
        }
        let mut same_name = displays.iter().enumerate().filter(|(_, d)| d.name == name);
        if let (Some((i, _)), None) = (same_name.next(), same_name.next()) {
            return Some(i);
        }
    }
    displays.iter().position(at)
}

/// The display the island lives on: a chosen one, the primary one, or the one
/// under the cursor.
fn target_monitor(app: &AppHandle, pref: &str) -> Option<Monitor> {
    let monitors = app.available_monitors().ok()?;
    select_monitor(app, pref, &monitors)
}

fn select_monitor(app: &AppHandle, pref: &str, monitors: &[Monitor]) -> Option<Monitor> {
    let ids: Vec<DisplayId> = monitors.iter().map(describe).collect();
    if let Some(i) = pick_display(pref, &ids) {
        return Some(monitors[i].clone());
    }
    if pref == "cursor" {
        if let Some((cx, cy)) = cursor_physical() {
            if let Some(m) = monitors.iter().find(|m| monitor_contains(m, cx, cy)) {
                return Some(m.clone());
            }
        }
    }
    app.primary_monitor()
        .ok()
        .flatten()
        .or_else(|| monitors.first().cloned())
}

#[cfg(test)]
pub(crate) mod display_tests {
    use super::*;

    #[test]
    fn physical_displays_share_a_seam_and_removing_a_secondary_changes_the_layout() {
        let selected = PhysicalPosition::new(0, 0);
        let a = physical_area(selected, PhysicalSize::new(1920, 1080), 1.0);
        let b = physical_area(PhysicalPosition::new(1920, 0), PhysicalSize::new(3840, 2160), 2.0);
        assert_eq!(a.x + a.width, b.x);
        assert_eq!(b.width / b.scale, a.width);
        let mut layout = ScreenLayout { selected, displays: vec![(a.clone(), a.clone()), (b.clone(), b)] };
        let single = ScreenLayout { selected, displays: vec![(a.clone(), a)] };
        assert!(layout != single);
        layout.displays.pop();
        assert!(layout == single);
    }

    #[test]
    fn floating_origins_can_cross_seams_but_not_leave_the_work_areas() {
        let areas = [
            physical_area(PhysicalPosition::new(-1920, 30), PhysicalSize::new(1920, 1050), 1.0),
            physical_area(PhysicalPosition::new(0, 0), PhysicalSize::new(3840, 2160), 2.0),
        ];
        let place = |origin| clamp_origin(origin, &areas, None, PANEL_H).map(|(pos, _)| pos);
        assert_eq!(place([-200, 250]), Some(PhysicalPosition::new(-200, 250)));
        assert_eq!(place([-3000, -100]), Some(PhysicalPosition::new(-1920, 30)));
        assert_eq!(place([5000, 0]), Some(PhysicalPosition::new(2400, 0)));
        assert_eq!(place([-1800, 1800]), Some(PhysicalPosition::new(-1800, 760)));
        assert_eq!(clamp_origin([0, 0], &[], None, PANEL_H), None);

        // The top left still lies on the 200% screen, but the cloud has crossed to 100%.
        let reversed = [
            physical_area(PhysicalPosition::new(0, 0), PhysicalSize::new(3840, 2160), 2.0),
            physical_area(PhysicalPosition::new(3840, 0), PhysicalSize::new(1920, 1080), 1.0),
        ];
        assert_eq!(clamp_origin([3752, 760], &reversed, Some(1.0), PANEL_H),
            Some((PhysicalPosition::new(3752, 760), 1.0)));
    }

    #[test]
    fn page_origins_at_offset_seams_and_taskbars_are_checked_at_the_destination_scale() {
        let mut pair = [
            physical_area(PhysicalPosition::new(0, 0), PhysicalSize::new(1920, 1040), 1.25),
            physical_area(PhysicalPosition::new(1920, 160), PhysicalSize::new(3840, 2160), 2.0),
        ];
        // The same placements as floating.test.mjs, from both sides of the seam.
        for (x, y, scale, height) in [(1469, 160, 1.25, 321.0), (1201, 400, 2.0, 320.0)] {
            assert_eq!(clamp_origin([x, y], &pair, Some(scale), height),
                Some((PhysicalPosition::new(x, y), scale)));
        }
        // A scale from another monitor must not let the panel overhang the far edge.
        assert_eq!(clamp_origin([4800, 300], &pair, Some(1.25), PANEL_H),
            Some((PhysicalPosition::new(4320, 300), 2.0)));
        // Neither the corners nor the centre touch this taskbar.
        pair[0].width -= 56.0;
        assert_eq!(clamp_origin([1700, 300], &pair, Some(2.0), PANEL_H),
            Some((PhysicalPosition::new(1920, 300), 2.0)));
    }

    pub(crate) fn d(name: &str, x: i32, y: i32, w: i32, h: i32) -> DisplayId {
        DisplayId { name: name.into(), x, y, w, h }
    }

    #[test]
    fn a_display_is_found_again_after_changes() {
        let dell = d("DELL U2720Q", 1920, 0, 2560, 1440);
        let lap = d("eDP-1", 0, 0, 1920, 1200);
        let key = dell.key();
        assert_eq!(pick_display(&key, &[lap.clone(), dell.clone()]), Some(1));
        // Rearranged: the Dell moved to the left of the laptop.
        let moved = [d("eDP-1", 2560, 0, 1920, 1200), d("DELL U2720Q", 0, 0, 2560, 1440)];
        assert_eq!(pick_display(&key, &moved), Some(1));
        // Resolution changed, still the only Dell.
        let rescaled = [lap.clone(), d("DELL U2720Q", 1920, 0, 1920, 1080)];
        assert_eq!(pick_display(&key, &rescaled), Some(1));
        // Unplugged: nothing, so the caller falls back to the primary display.
        assert_eq!(pick_display(&key, &[lap.clone()]), None);
    }

    #[test]
    fn two_identical_monitors_are_told_apart_by_place() {
        let a = d("LG 27UL500", 0, 0, 1920, 1080);
        let b = d("LG 27UL500", 1920, 0, 1920, 1080);
        assert_eq!(pick_display(&b.key(), &[a.clone(), b.clone()]), Some(1));
        assert_eq!(pick_display(&a.key(), &[a, b]), Some(0));
    }

    #[test]
    fn preferences_saved_before_still_match() {
        let lap = d("eDP-1", 0, 0, 1920, 1200);
        let ext = d("HDMI-1", 1920, 0, 1920, 1080);
        assert_eq!(pick_display("at:1920,0", &[lap.clone(), ext.clone()]), Some(1));
        assert_eq!(pick_display("primary", &[lap, ext]), None);
        assert_eq!(pick_display("at:nonsense", &[]), None);
    }
}

/// Calculates the zoom correction factor so that 1 CSS pixel equals 1 window logical pixel.
/// If WebView2's devicePixelRatio differs from the window's scale factor (e.g. system text
/// scaling or multi-monitor DPI mismatch), adjusting the webview zoom ensures the island
/// canvas (PANEL_W / EXPANDED_W) fits within the window without clipping.
pub fn calculate_zoom_correction(current_zoom: f64, scale: f64, dpr: f64) -> Option<f64> {
    if dpr <= 0.0 || !dpr.is_finite() || scale <= 0.0 || !scale.is_finite() {
        return None;
    }
    if (dpr - scale).abs() / scale < 0.02 {
        return None;
    }
    let new_zoom = (current_zoom * (scale / dpr)).clamp(0.25, 4.0);
    Some(new_zoom)
}

#[cfg(test)]
mod click_tests {
    use super::*;

    #[test]
    fn the_open_window_grows_for_a_long_list_within_sense() {
        assert!(set_open_height(700.0));
        assert_eq!(open_height(), 700.0);
        assert!(!set_open_height(700.0), "the same height is no change");
        set_open_height(100.0);
        assert_eq!(open_height(), PANEL_H, "never under the panel");
        set_open_height(f64::NAN);
        assert_eq!(open_height(), PANEL_H);
        set_open_height(1e9);
        assert_eq!(open_height(), 4000.0);
        set_open_height(PANEL_H);
    }

    #[test]
    fn stepping_aside_keeps_polling_and_only_resizes_on_linux() {
        let gate = PollGate::new();
        gate.collapsed.store(false, Ordering::Relaxed);
        gate.set_active(true);
        assert!(!gate.uses_strip());
        let aside = IslandRect { aside: true, ..Default::default() };
        assert!(gate.set_rect(aside));
        assert!(!gate.set_rect(aside));
        assert_eq!(gate.uses_strip(), cfg!(target_os = "linux"));
        assert!(gate.is_active());
        assert!(gate.set_rect(IslandRect::default()));
        assert!(!gate.uses_strip());

        // A late rect from the page cannot reopen a hidden island.
        gate.collapsed.store(true, Ordering::Relaxed);
        gate.set_active(false);
        gate.set_rect(aside);
        gate.set_rect(IslandRect::default());
        assert!(gate.uses_strip());
        assert!(!gate.is_active());
    }

    #[test]
    fn only_the_top_band_takes_the_mouse_while_aside() {
        let r = IslandRect { aside: true, x: 40.0, y: 0.0, w: 240.0, h: 32.0 };
        assert!(over_island(r, 40.0, 0.0));
        assert!(over_island(r, 279.9, 1.9));
        assert!(!over_island(r, 280.0, 1.0));
        assert!(!over_island(r, 39.9, 1.0));
        assert!(!over_island(r, 45.0, 2.0));
    }

    #[test]
    fn a_press_on_the_island_or_its_margin_is_no_click_outside() {
        let r = IslandRect { aside: false, x: 40.0, y: 0.0, w: 640.0, h: 160.0 };
        assert!(over_island(r, 50.0, 10.0));
        assert!(over_island(r, 40.0 - HIT_MARGIN, 0.0));
        assert!(!over_island(r, 40.0 - HIT_MARGIN - 1.0, 10.0));
        assert!(!over_island(r, 300.0, 160.0 + HIT_MARGIN + 1.0));
        assert!(!over_island(IslandRect::default(), 0.0, 0.0), "nothing drawn yet: all is outside");
    }
}

#[cfg(test)]
mod zoom_tests {
    use super::*;

    #[test]
    fn zoom_correction_is_none_when_dpr_matches_window_scale() {
        assert_eq!(calculate_zoom_correction(1.0, 1.0, 1.0), None);
        assert_eq!(calculate_zoom_correction(1.0, 1.25, 1.25), None);
        // Within 2% threshold
        assert_eq!(calculate_zoom_correction(1.0, 1.0, 1.01), None);
    }

    #[test]
    fn zoom_correction_adjusts_for_dpi_mismatch() {
        // Issue #346: 100% scale display (scale 1.0) but WebView2 dpr = 1.25
        let zoom = calculate_zoom_correction(1.0, 1.0, 1.25);
        assert_eq!(zoom, Some(0.8));

        // 125% display with 125% text scale (dpr 1.5625 vs scale 1.25)
        let zoom = calculate_zoom_correction(1.0, 1.25, 1.5625);
        assert_eq!(zoom, Some(0.8));

        // 150% display with 100% webview dpr
        let zoom = calculate_zoom_correction(1.0, 1.5, 1.0);
        assert_eq!(zoom, Some(1.5));
    }

    #[test]
    fn zoom_correction_handles_invalid_inputs() {
        assert_eq!(calculate_zoom_correction(1.0, 0.0, 1.0), None);
        assert_eq!(calculate_zoom_correction(1.0, 1.0, -1.0), None);
        assert_eq!(calculate_zoom_correction(1.0, f64::NAN, 1.0), None);
        assert_eq!(calculate_zoom_correction(1.0, 1.0, f64::INFINITY), None);
    }
}


pub fn screen_info(app: &AppHandle, pref: &str) -> ScreenInfo {
    match target_monitor(app, pref) {
        Some(m) => {
            let scale = m.scale_factor();
            let p = m.position();
            let s = m.size();
            ScreenInfo {
                x: p.x as f64 / scale,
                y: p.y as f64 / scale,
                width: s.width as f64 / scale,
                height: s.height as f64 / scale,
                scale,
            }
        }
        None => ScreenInfo { x: 0.0, y: 0.0, width: 1920.0, height: 1080.0, scale: 1.0 },
    }
}

pub fn floating_supported() -> bool {
    #[cfg(target_os = "linux")]
    return !platform::is_layer_surface();
    #[cfg(not(target_os = "linux"))]
    true
}

// The page can span two adjoining work areas. Checking only the corners
// would also accept a panel over a taskbar or a gap between monitors.
fn clamp_origin(
    [x, y]: [i32; 2], areas: &[ScreenInfo], scale: Option<f64>, height: f64,
) -> Option<(PhysicalPosition<i32>, f64)> {
    let (x, y) = (x as f64, y as f64);
    let mut nearest = None;
    let mut distance = f64::INFINITY;
    for a in areas {
        let w = (PANEL_W * a.scale).round();
        let h = (height * a.scale).round();
        let left = x.clamp(a.x, a.x + (a.width - w).max(0.0));
        let top = y.clamp(a.y, a.y + (a.height - h).max(0.0));
        let d = (left - x).hypot(top - y);
        if d < distance {
            distance = d;
            nearest = Some((PhysicalPosition::new(left as i32, top as i32), a.scale));
        }

        // The scale hint only disambiguates a seam. Size against the
        // display that actually contains the proposed window's centre.
        let (cx, cy) = (x + w / 2.0, y + h / 2.0);
        if scale.is_some_and(|s| s != a.scale) || cx < a.x || cx >= a.x + a.width
            || cy < a.y || cy >= a.y + a.height {
            continue;
        }
        let covered = |r: &ScreenInfo| {
            let width = (x + w).min(r.x + r.width) - x.max(r.x);
            let height = (y + h).min(r.y + r.height) - y.max(r.y);
            width.max(0.0) * height.max(0.0)
        };
        let remaining = w * h - covered(a);
        if remaining == 0.0 || areas.iter().any(|b| {
            let adjacent = a.x + a.width == b.x || b.x + b.width == a.x
                || a.y + a.height == b.y || b.y + b.height == a.y;
            adjacent && covered(b) == remaining
        }) {
            return Some((PhysicalPosition::new(x as i32, y as i32), a.scale));
        }
    }
    nearest
}

// Where the pet's window was last put. GTK's own position on XWayland lags a
// move and reads 0,0 while the window is unmapped: it is asked only before
// the first move.
static FLOATING_AT: Mutex<Option<PhysicalPosition<i32>>> = Mutex::new(None);

pub fn move_floating(win: &WebviewWindow, origin: [i32; 2], scale: Option<f64>) {
    let Ok(monitors) = win.available_monitors() else { return };
    let areas: Vec<_> = monitors.iter().map(work).collect();
    let height = open_height();
    let Some((pos, scale)) = clamp_origin(origin, &areas, scale, height) else { return };
    *FLOATING_AT.lock().unwrap() = Some(pos);
    // Resize before crossing the seam so Windows picks the destination DPI.
    if win.scale_factor().ok() != Some(scale) {
        let size = PhysicalSize::new((PANEL_W * scale).round() as u32, (height * scale).round() as u32);
        let _ = win.set_size(size);
        let _ = win.set_position(pos);
        let _ = win.set_size(size);
    } else {
        let _ = win.set_position(pos);
    }
}

/// Keep the current window shape across display and work area changes.
pub fn apply_geometry(app: &AppHandle, pref: &str, gate: &PollGate) {
    let Some(win) = window(app) else { return };
    let Some(m) = target_monitor(app, pref) else { return };

    let floating = !gate.uses_strip() && !gate.detached.load(Ordering::Relaxed)
        && app.state::<crate::Shared>().settings.lock().unwrap().pet_enabled();
    let scale = if floating { win.scale_factor().unwrap_or(m.scale_factor()) } else { m.scale_factor() };
    let mp = *m.position();
    let ms = *m.size();

    let (lw, lh) = if gate.uses_strip() { (STRIP_W, STRIP_H) } else { (PANEL_W, open_height()) };
    let pw = (lw * scale).round().max(1.0) as u32;
    let ph = (lh * scale).round().max(1.0) as u32;
    let x = mp.x + (ms.width as i32 - pw as i32) / 2;
    let y = mp.y;
    // A layer surface sits over the top panel. A regular window (GNOME, X11)
    // sits under it, hidden: start below the panel instead.
    #[cfg(target_os = "linux")]
    let y = if platform::is_layer_surface() { y } else { m.work_area().position.y.max(y) };

    // Preserve the floating window's origin across panel height changes.
    let (x, y) = if floating {
        FLOATING_AT.lock().unwrap().map(|p| (p.x, p.y))
            .or_else(|| win.outer_position().ok().map(|p| (p.x, p.y)))
            .unwrap_or((x, y))
    } else {
        (x, y)
    };

    // GTK never sizes a non-resizable window below its natural size (200 px
    // here), so on Linux the 6 px wake strip would stay a 200 px block. tao
    // re-applies the config's `resizable: false` after the first configure, so
    // this is asked every time, just before the resize. Undecorated, the window
    // still offers the user nothing to resize it by. (Found by @YossiYad, #44.)
    #[cfg(target_os = "linux")]
    let _ = win.set_resizable(true);
    let _ = win.set_size(PhysicalSize::new(pw, ph));
    let _ = win.set_position(PhysicalPosition::new(x, y));
    let (lx, ly) = logical_origin(&m);
    platform::pin_to_monitor(&win, lx, ly);
    // Moving across displays can rescale the window: re-assert the physical size.
    let _ = win.set_size(PhysicalSize::new(pw, ph));
    // On macOS, always-on-top is AppKit's floating level, which sits under the
    // menu bar and would push the island down below it; the island's panel
    // keeps its own level above the menu bar (platform/macos.rs).
    #[cfg(not(target_os = "macos"))]
    let _ = win.set_always_on_top(true);

    // On Windows, moving across displays or waking from the strip can clamp or lag
    // the resize. If the physical inner size differs from what was requested, retry once.
    if let Ok(got) = win.inner_size() {
        if got.width != pw || got.height != ph {
            crate::log::line(format!(
                "window size mismatch: wanted {pw}x{ph}, got {}x{} (scale {scale}, monitor {}x{})",
                got.width, got.height, ms.width, ms.height
            ));
            let _ = win.set_size(PhysicalSize::new(pw, ph));
            let _ = win.set_position(PhysicalPosition::new(x, y));
        }
    }
}

// The pet may be on a different monitor from the one picked in Settings.
#[derive(PartialEq)]
struct ScreenLayout {
    selected: PhysicalPosition<i32>,
    displays: Vec<(ScreenInfo, ScreenInfo)>,
}

fn current_screen_key(app: &AppHandle) -> Option<ScreenLayout> {
    let pref = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock().unwrap().screen.clone())
        .unwrap_or_else(|| "primary".into());
    let monitors = app.available_monitors().ok()?;
    let m = select_monitor(app, &pref, &monitors)?;
    Some(ScreenLayout {
        selected: *m.position(),
        displays: monitors.iter().map(|m| (bounds(m), work(m))).collect(),
    })
}

/// Click-through: the window only takes the mouse over the island shape. A
/// small entry margin means the flag is already off by the time a moving
/// cursor reaches a button, and a press in it is no click outside.
fn over_island(r: IslandRect, x: f64, y: f64) -> bool {
    if r.aside {
        return x >= r.x && x < r.x + r.w && (0.0..EDGE_BAND).contains(&y);
    }
    r.w > 0.0 && x >= r.x - HIT_MARGIN && x <= r.x + r.w + HIT_MARGIN && y >= r.y - HIT_MARGIN && y <= r.y + r.h + HIT_MARGIN
}

fn cursor_in_window(win: &WebviewWindow) -> Option<(f64, f64)> {
    let origin = win.outer_position().ok()?;
    let scale = win.scale_factor().unwrap_or(1.0);
    let (x, y) = cursor_physical()?;
    Some(((x - f64::from(origin.x)) / scale, (y - f64::from(origin.y)) / scale))
}

fn takes_cursor(win: &WebviewWindow, r: IslandRect, x: f64, y: f64, down: bool) -> bool {
    if over_island(r, x, y) { return true; }
    if r.aside || !down { return false; }
    // Take file drops anywhere on the panel while it is showing.
    let scale = win.scale_factor().unwrap_or(1.0);
    let (w, h) = win.inner_size().map(|s| (f64::from(s.width) / scale, f64::from(s.height) / scale))
        .unwrap_or((PANEL_W, open_height()));
    (0.0..=w).contains(&x) && (0.0..=h).contains(&y)
}

/// Emits `cursor` (window-logical coordinates) at ~60 Hz while the island is
/// visible. Parked on a condvar the rest of the time.
pub fn spawn_cursor_poll(app: AppHandle, gate: Arc<PollGate>) {
    std::thread::spawn(move || {
        let mut was_down = false;
        // Remembered across wakes so a display change while hidden is noticed the
        // moment the island comes back.
        let mut last_screen = current_screen_key(&app);
        // Without a cursor to read (Linux) the loop only watches the display
        // layout, and twice a second is plenty for that: waking at 60 Hz just to
        // find no cursor costs CPU for nothing.
        let (period, screen_every) = if platform::CURSOR_POLL { (16, 30) } else { (500, 1) };
        loop {
            gate.wait_until_active();
            let mut last = (f64::MIN, f64::MIN);
            let mut ticks: u32 = 0;
            // A button already held as the poll wakes is no new press: it must
            // be let go first.
            let mut held_before = true;
            #[cfg(windows)]
            let mut alt_was_down = true;
            while gate.is_active() {
                std::thread::sleep(Duration::from_millis(period));
                if !gate.is_active() { break; }

                // Monitors get plugged in, unplugged, rearranged and rescaled, and
                // an island pinned to coordinates that no longer exist is an island
                // nobody can reach. Checked about twice a second — the cursor poll
                // is already running, so this costs one monitor query.
                ticks = ticks.wrapping_add(1);
                if ticks % screen_every == 0 {
                    let now = current_screen_key(&app);
                    if now.is_some() && now != last_screen {
                        last_screen = now;
                        crate::log::line("display layout changed, repositioning".to_string());
                        let _ = app.emit_to(WINDOW_LABEL, "screen-changed", ());
                    }
                }

                let Some(win) = window(&app) else { continue };
                let Some((x, y)) = cursor_in_window(&win) else { continue };
                let r = *gate.rect.lock().unwrap();
                let on_island = over_island(r, x, y);

                // A press anywhere else, with any button: the page folds the
                // open island if the user wants that (Settings → General →
                // Close when I click outside). A click without moving is a click all the same.
                let held = platform::any_button_down();
                if held && !held_before && !on_island {
                    let _ = win.emit("pressed-outside", ());
                }
                held_before = held;

                // A file being dragged has to be able to find us. WS_EX_TRANSPARENT
                // — what click-through is on Windows — hides the window from
                // WindowFromPoint, so OLE finds no drop target and shows the "no
                // drop" cursor. macOS has no such problem: AppKit delivers drags to
                // registered destinations whatever ignoresMouseEvents says. So while
                // a button is held anywhere over the panel, the whole panel takes
                // the mouse, which also makes the drop zone as forgiving as the Mac's.
                // A press may be the start of a drag: make sure the drop target is
                // ours before the file arrives.
                let down = left_button_down();
                if down && !was_down {
                    let handle = app.clone();
                    let _ = app.run_on_main_thread(move || platform::unblock_webview_drops(&handle));
                }
                was_down = down;

                let accept = takes_cursor(&win, r, x, y, down);
                if gate.ignoring.load(Ordering::Relaxed) == accept {
                    gate.ignoring.store(!accept, Ordering::Relaxed);
                    let _ = win.set_ignore_cursor_events(!accept);
                }

                #[cfg(windows)]
                let alt_pressed = platform::alt_pressed(&mut alt_was_down) && on_island && !r.aside;
                #[cfg(not(windows))]
                let alt_pressed = false;
                if (x, y) != last || alt_pressed {
                    last = (x, y);
                    let _ = win.emit("cursor", CursorPayload { x, y, alt_pressed, screen_top: 0.0 });
                }
            }
            // Folded to the wake strip while a tick was under way: that tick saw
            // the cursor off the island and made the window click-through after
            // set_collapsed had made the strip take the mouse, and a strip the
            // pointer goes through never wakes the island. This thread's calls
            // land in order, so this one has the last word.
            if platform::CURSOR_POLL && gate.collapsed.load(Ordering::Relaxed) {
                if let Some(win) = window(&app) {
                    gate.ignoring.store(false, Ordering::Relaxed);
                    let _ = win.set_ignore_cursor_events(false);
                }
            }
        }
    });
}

/// Re-applies click-through after the window or the island changed shape.
///
/// Windows samples the cursor just as the poll does. Linux sets an input region.
pub fn refresh_click_through(app: &AppHandle, gate: &PollGate) {
    let Some(win) = window(app) else { return };
    let collapsed = gate.collapsed.load(Ordering::Relaxed);
    let r = *gate.rect.lock().unwrap();
    if platform::CURSOR_POLL {
        let ignore = !collapsed && cursor_in_window(&win)
            .map_or(r.aside, |(x, y)| !takes_cursor(&win, r, x, y, left_button_down()));
        gate.ignoring.store(ignore, Ordering::Relaxed);
        let _ = win.set_ignore_cursor_events(ignore);
        return;
    }
    let region = if collapsed {
        // The wake strip itself, never "the whole window": if the window ever
        // fails to shrink to the strip, the rest of it must not swallow clicks
        // meant for whatever sits under the top of the screen.
        Some((0.0, 0.0, STRIP_W, STRIP_H))
    } else {
        if r.aside {
            // The input region is local to the strip. The page still uses panel coordinates.
            Some((0.0, 0.0, STRIP_W, EDGE_BAND))
        } else if r.w <= 0.0 {
            // Nothing drawn yet: nothing takes the mouse.
            Some((0.0, 0.0, 0.0, 0.0))
        } else {
            let x0 = (r.x - HIT_MARGIN).max(0.0);
            let y0 = (r.y - HIT_MARGIN).max(0.0);
            let x1 = r.x + r.w + HIT_MARGIN;
            let y1 = r.y + r.h + HIT_MARGIN;
            Some((x0, y0, x1 - x0, y1 - y0))
        }
    };
    platform::set_input_region(&win, region);
}
