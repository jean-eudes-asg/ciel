// The dock on macOS: not yet. No window is made and nothing is watched; the
// page hears an empty dock that never shows, and every action answers that
// nothing was done.

use tauri::AppHandle;

use super::DockState;

pub fn setup(_app: &AppHandle) {}

pub fn sync(_app: &AppHandle, _prefs: &crate::settings::DockPrefs) {}

pub fn shutdown() {}

pub fn state() -> DockState {
    DockState::default()
}

pub fn fit(_width: f64) {}

pub fn open(_id: &str, _new_window: bool) -> bool {
    false
}

pub fn start_menu() -> bool {
    false
}

pub fn panel(_what: &str) -> bool {
    false
}

pub fn turn_volume(_notches: f64) -> bool {
    false
}

pub fn menu(_id: Option<String>) {}

pub fn reveal_taskbar() -> bool {
    false
}

/// No dock for the pet to sit on, hide behind or make room for.
pub fn pet_auto_hide() -> bool {
    false
}

pub fn pet_fullscreen(_displays: &[crate::desktop::logic::Display]) -> Vec<crate::desktop::logic::Rect> {
    Vec::new()
}

pub fn pet_bars() -> Vec<super::Bar> {
    Vec::new()
}

pub fn pet_hold(_label: Option<&str>) {}
