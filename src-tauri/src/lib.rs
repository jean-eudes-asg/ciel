// Ciel for Windows — app wiring and the commands the island calls.

// macOS builds and tests, but most of what the Windows and Linux code calls
// (wallpapers, session windows, the browser bridge…) has no macOS caller yet.
// Each item loses this as the macOS port wires it up; Windows and Linux keep
// every warning.
#![cfg_attr(target_os = "macos", allow(dead_code, unused_imports))]

mod agent_hooks;
mod asked;
#[cfg(feature = "personal")]
mod brief;
mod canvas;
mod agents;
mod alerts;
mod browser_bridge;
mod ai;
mod chat;
mod claude;
mod clipboard;
mod codex_plan;
mod config_file;
mod controls;
mod desktop;
mod dock;
mod files;
mod finance;
mod flow;
mod github;
mod gnome_ext;
mod gmail;
#[cfg(feature = "morning")]
mod morning;
mod calendar;
mod desk;
mod discord;
mod capture;
mod agent;
mod ytmusic;
mod updates;
mod hooks;
mod i18n;
mod identity;
mod integrations;
mod island;
mod local_chat;
mod log;
mod lyrics;
mod net;
mod notes;
mod notify;
mod openai_compat;
mod pet;
mod pipe;
mod platform;
mod play;
mod quick;
#[cfg(target_os = "linux")]
mod portal;
#[cfg(windows)]
mod popups;
mod recap;
mod rules;
mod secrets;
mod session_window;
mod screensaver;
mod settings;
mod shelf;
mod system;
mod learn;
mod schedules;
mod speakup;
mod talks;
mod timers;
mod shortcuts;
mod sounds;
mod speech;
mod spotify;
#[cfg(target_os = "linux")]
mod statusbar;
#[cfg(target_os = "linux")]
mod bluetooth;
mod tray;
mod voice;
mod wallpaper;
#[cfg(windows)]
mod webview_drop;
mod weather;
mod work;

use std::process::Command;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::{ManagerExt, MacosLauncher};

use chat::{Chat, ChatContext, ChatReply, ModelInfo};
use files::DroppedFile;
use hooks::{HookPreview, HookStatus};
use island::{PollGate, ScreenInfo};
use pipe::Pending;
use settings::Settings;

pub struct Shared {
    pub settings: Mutex<Settings>,
    preference_write: Mutex<()>,
    pub gate: Arc<PollGate>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootInfo {
    settings: Settings,
    screen: ScreenInfo,
    version: String,
    hook_path: String,
    /// False where the OS has no global cursor (Wayland): the page then reports
    /// the cursor from its own mouse events.
    cursor_poll: bool,
    /// Ciel sees a press anywhere on screen (Windows, X11), not on Wayland:
    /// there "Close when I click outside" folds the island once the pointer
    /// has left it instead.
    clicks_outside: bool,
    floating_supported: bool,
    pet_visible: bool,
}

#[tauri::command]
fn boot(app: AppHandle, shared: State<Shared>) -> BootInfo {
    let mut settings = shared.settings.lock().unwrap().clone();
    // The real state of ~/.claude/settings.json wins over whatever we stored.
    let hooks_status = hooks::status();
    settings.hooks_installed = hooks_status.installed;
    settings.plan_relay_installed = hooks_status.plan_relay_installed;
    let screen = island::screen_info(&app, &settings.screen);
    BootInfo {
        settings,
        screen,
        version: env!("CARGO_PKG_VERSION").to_string(),
        hook_path: settings::hook_exe_path().to_string_lossy().to_string(),
        cursor_poll: platform::CURSOR_POLL,
        clicks_outside: platform::sees_clicks_outside(),
        floating_supported: island::floating_supported(),
        pet_visible: shared.gate.detached.load(Ordering::Relaxed),
    }
}

#[tauri::command]
fn save_settings(app: AppHandle, shared: State<Shared>, changes: Vec<settings::PreferenceChange>) -> Result<(), String> {
    let _write = shared.preference_write.lock().unwrap();
    let (settings, screen_changed, autostart_changed, shortcuts_changed, desktop_changed, panel_changed, saver_changed) = {
        let mut current = shared.settings.lock().unwrap();
        let on_error = |error| {
            let _ = app.emit("settings-changed", &*current);
            error
        };
        let settings = settings::apply_changes(&current, changes).map_err(on_error)?;
        settings::save(&settings).map_err(|error| on_error(error.to_string()))?;
        let saver_changed = current.screensaver_minutes != settings.screensaver_minutes;
        let screen_changed = current.screen != settings.screen
            || (current.pet_enabled() && !settings.pet_enabled());
        let autostart_changed = current.autostart != settings.autostart;
        let shortcuts_changed = current.shortcuts != settings.shortcuts;
        let desktop_changed = current.desktop_notifications != settings.desktop_notifications;
        let panel_changed = current.hide_gnome_panel != settings.hide_gnome_panel;
        if weather::location_changed(&current.tools, &settings.tools) {
            weather::clear();
        }
        *current = settings.clone();
        (settings, screen_changed, autostart_changed, shortcuts_changed, desktop_changed, panel_changed, saver_changed)
    };
    // A development build never writes the login item: it would start
    // target/debug/ciel at login, with no dev server to load its pages from.
    if autostart_changed && !cfg!(debug_assertions) {
        let manager = app.autolaunch();
        let result = if settings.autostart { manager.enable() } else { manager.disable() };
        if let Err(err) = result {
            eprintln!("[ciel] autostart: {err}");
        }
    }
    if saver_changed {
        screensaver::wake();
    }
    if screen_changed {
        island::apply_geometry(&app, &settings.screen, &shared.gate);
        pet::screens_changed(&app);
    }
    pet::roaming::settings_saved(&app, settings.pet_wander);
    if !settings.pet_enabled() && shared.gate.detached.load(Ordering::Relaxed) {
        pet::pet_toggle(app.clone(), true, Some(true));
    }
    integrations::settings_saved(&app, &settings.active_integrations);
    spotify::meter::settings(&app, &settings);
    spotify::sync(&app, &settings.active_integrations);
    ytmusic::sync(&settings.active_integrations);
    updates::sync(&app, settings.check_updates);
    gmail::sync(&app, &settings.active_integrations, false);
    calendar::settings_saved(&settings.active_integrations);
    speakup::settings_saved();
    discord::settings_saved();
    alerts::sync(&app, &settings);
    system::sync();
    clipboard::sync(&app, settings.tools.clipboard);
    #[cfg(windows)]
    popups::sync(&app, settings.desktop_notifications, &settings.popup_apps);
    #[cfg(target_os = "linux")]
    {
        notify::desktop::sync(&app, settings.desktop_notifications);
        if desktop_changed {
            notify::desktop::quiet_desktop(settings.desktop_notifications);
        }
        if panel_changed {
            // The bar goes or comes back; the island follows the work area (watch_workarea).
            let hidden = settings.hide_gnome_panel;
            std::thread::spawn(move || gnome_ext::set_panel(hidden));
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (desktop_changed, panel_changed);
    capture::sync(&app, settings.hide_from_screen_sharing);
    if shortcuts_changed {
        shortcuts::apply(&app, &settings.shortcuts);
    }
    if i18n::set_picked(&settings.language) {
        language_changed(&app);
    }
    // Ciel's brain may have changed (its setting, a local server): « OK Ciel » follows.
    voice::sync(&app);
    wallpaper::sync(&app, &settings.wallpaper);
    dock::sync(&app, &settings.dock);
    // Keep the other window in step (island ⇄ settings window).
    let _ = app.emit("settings-changed", settings);
    Ok(())
}

/// The island reports the system's languages at launch, for "System" in
/// Settings → Language (WebView2 and WebKitGTK know them best).
#[tauri::command]
fn set_system_languages(app: AppHandle, languages: Vec<String>) {
    if i18n::set_system(languages) {
        language_changed(&app);
    }
}

/// What Rust labels itself follows the new language: the tray menu and the
/// settings window's title. The webviews switch on their own.
fn language_changed(app: &AppHandle) {
    tray::retitle(app);
    if let Some(window) = app.get_webview_window(HUB_LABEL) {
        let _ = window.set_title("Ciel");
    }
}

/// Only hiding the island parks the cursor poll and the Linux pointer watch.
#[tauri::command]
fn set_collapsed(app: AppHandle, shared: State<Shared>, collapsed: bool) {
    spotify::meter::hidden(&app, collapsed);
    let pref = shared.settings.lock().unwrap().screen.clone();
    shared.gate.collapsed.store(collapsed, Ordering::Relaxed);
    island::apply_geometry(&app, &pref, &shared.gate);
    // The wake strip must always take the mouse, and a resize invalidates the flag.
    island::refresh_click_through(&app, &shared.gate);
    shared.gate.set_active(!collapsed);
    platform::set_pointer_watch(!collapsed);
}

/// The window grows for a long notifications list, and back after (island.rs
/// open_height). Collapsed, the next opening uses it.
#[tauri::command]
fn set_panel_height(app: AppHandle, shared: State<Shared>, height: f64) {
    if !island::set_open_height(height) || shared.gate.uses_strip() {
        return;
    }
    let pref = shared.settings.lock().unwrap().screen.clone();
    island::apply_geometry(&app, &pref, &shared.gate);
    island::refresh_click_through(&app, &shared.gate);
}

/// The front end pushes the island shape; Rust decides click-through from it.
#[tauri::command]
fn set_island_rect(
    app: AppHandle, window: tauri::WebviewWindow, shared: State<Shared>, x: f64, y: f64, width: f64, height: f64,
    aside: Option<bool>, origin: Option<[i32; 2]>, scale: Option<f64>, standby: Option<bool>,
) {
    if window.label() != island::WINDOW_LABEL {
        return;
    }
    if let Some(visible) = standby {
        spotify::meter::standby(&app, visible);
    }
    if let Some(origin) = origin {
        if !shared.gate.uses_strip() && !shared.gate.detached.load(Ordering::Relaxed)
            && shared.settings.lock().unwrap().pet_enabled()
        {
            island::move_floating(&window, origin, scale);
        }
    }
    let aside_changed = shared.gate.set_rect(island::IslandRect { x, y, w: width, h: height, aside: aside.unwrap_or(false) });
    // Mutter can keep sending clicks to XWayland after just an input shape
    // change. Resizing makes it pick the surface under the pointer again.
    #[cfg(target_os = "linux")]
    if aside_changed && !shared.gate.collapsed.load(Ordering::Relaxed) {
        let pref = shared.settings.lock().unwrap().screen.clone();
        island::apply_geometry(&app, &pref, &shared.gate);
    }
    // Hand the mouse over even if the pointer is standing still.
    if aside_changed || !platform::CURSOR_POLL {
        island::refresh_click_through(&app, &shared.gate);
    }
}

#[tauri::command]
fn focus_window(app: AppHandle, focused: bool) {
    let Some(win) = island::window(&app) else { return };
    platform::set_activating(&win, focused);
    // On macOS set_activating already made the island's panel key; set_focus
    // would also activate Ciel and take the keyboard from the app in front
    // for good.
    #[cfg(not(target_os = "macos"))]
    if focused {
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn reposition(app: AppHandle, shared: State<Shared>) {
    let pref = shared.settings.lock().unwrap().screen.clone();
    island::apply_geometry(&app, &pref, &shared.gate);
    pet::screens_changed(&app);
}

/// The panel is laid out in CSS px against the window's own scale. If the webview
/// reports a different devicePixelRatio (it ends up bigger than the window and gets
/// cut), correct its zoom so one CSS px is one logical px again.
#[tauri::command]
fn fit_zoom(app: AppHandle, dpr: f64) -> bool {
    let Some(win) = island::window(&app) else { return false };
    let scale = win.scale_factor().unwrap_or(1.0);
    static ZOOM: std::sync::Mutex<f64> = std::sync::Mutex::new(1.0);
    let mut zoom = ZOOM.lock().unwrap();
    if let Some(new_zoom) = island::calculate_zoom_correction(*zoom, scale, dpr) {
        *zoom = new_zoom;
        log::line(format!("webview dpr {dpr} != window scale {scale} — setting zoom {new_zoom:.3}"));
        let _ = win.set_zoom(new_zoom);
        true
    } else {
        false
    }
}


/// The displays the island can be pinned to, for Settings.
#[tauri::command]
fn list_monitors(app: AppHandle) -> Vec<island::MonitorChoice> {
    island::monitor_choices(&app)
}

#[tauri::command]
fn open_url(url: String) {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return;
    }
    platform::open_url(&url);
}

/// "Open terminal" opens the working folder in VS Code when `code` is on PATH,
/// and falls back to the file manager otherwise.
#[tauri::command]
fn open_in_vscode(path: Option<String>) -> bool {
    // No shell anywhere near this. The path is a project folder chosen by
    // whoever is using Claude Code, and a shell would happily read `&`, `^`, `%`
    // or `$` in a folder name as syntax. Finding the launcher ourselves and
    // handing the path over as a separate argument keeps it a path.
    let path = path.filter(|p| !p.is_empty());
    // It arrives in a hook payload: only an existing folder, given by its full
    // path, goes any further. `code` would read `--something` as an option, and
    // xdg-open would launch a file with whatever handles its type.
    if let Some(p) = path.as_deref() {
        let p = std::path::Path::new(p);
        if !(p.is_absolute() && p.is_dir()) {
            return false;
        }
    }
    if let Some(code) = platform::find_on_path("code") {
        let mut cmd = Command::new(code);
        if let Some(p) = path.as_deref() {
            cmd.arg(p);
        }
        if platform::no_console(&mut cmd).spawn().is_ok() {
            return true;
        }
    }
    if let Some(p) = path.as_deref() {
        platform::reveal_folder(p);
    }
    false
}

/// "Open terminal": brings forward the terminal or editor window the session
/// runs in, when it was found (see session_window.rs); otherwise opens the
/// folder in VS Code, as before.
#[tauri::command]
fn open_session(session_id: Option<String>, path: Option<String>) -> bool {
    let Some(owners) = session_id.as_deref().and_then(session_window::lookup) else {
        return open_in_vscode(path);
    };
    let folder = path.as_deref().map(session_window::folder_name).unwrap_or_default().to_string();
    #[cfg(windows)]
    {
        if platform::focus_session_window(&owners, &folder) {
            return true;
        }
        open_in_vscode(path)
    }
    // Linux asks the display server, KWin or the terminal, which can take a
    // moment: never on the UI thread a sync command runs on. VS Code still
    // opens when none of them could bring the window forward. macOS finds no
    // window yet, so VS Code opens.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        std::thread::spawn(move || {
            if !platform::focus_session_window(&owners, &folder) {
                open_in_vscode(path);
            }
        });
        true
    }
}

/// The Claude Desktop pill's target: the Claude app (Windows only — it has no
/// Linux build).
#[tauri::command]
fn open_claude_desktop() -> bool {
    platform::open_claude_desktop()
}

/// The file behind a live diff, if it may be handed to the editor: an existing
/// regular file given by its full path. Anything else — a relative path, a
/// folder, a path `code` could read as an option — goes no further.
fn diff_file(path: &str) -> Option<&std::path::Path> {
    let p = std::path::Path::new(path);
    (p.is_absolute() && p.is_file()).then_some(p)
}

/// The diff card's ↗: opens the edited file in VS Code when `code` is on PATH,
/// otherwise shows its folder. The file itself is never opened by its type —
/// xdg-open or Explorer would run a script that Claude just wrote.
#[tauri::command]
fn open_file_in_vscode(path: String) -> bool {
    let Some(file) = diff_file(&path) else { return false };
    if let Some(code) = platform::find_on_path("code") {
        let mut cmd = Command::new(code);
        cmd.arg(file);
        if platform::no_console(&mut cmd).spawn().is_ok() {
            return true;
        }
    }
    if let Some(folder) = file.parent().filter(|d| d.is_dir()) {
        platform::reveal_folder(&folder.to_string_lossy());
    }
    false
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// Tray → Pause. Paused means paused: the pollers stop talking to the network,
/// not just the island stopping showing things.
#[tauri::command]
fn set_paused(app: AppHandle, shared: State<Shared>, paused: bool) {
    spotify::meter::pause(&app, paused);
    integrations::set_paused(paused);
    #[cfg(windows)]
    popups::pause(paused);
    // Gmail holds a connection and the Alerts pill listens: paused, they let go.
    let settings = shared.settings.lock().unwrap().clone();
    gmail::sync(&app, &settings.active_integrations, false);
    alerts::sync(&app, &settings);
    system::sync();
}

// ── Claude Code hooks ─────────────────────────────────────────────────────────

#[tauri::command]
fn hooks_status() -> HookStatus {
    hooks::status()
}

/// Pill ID → whether that agent's hooks reach Ciel. Read-only.
#[tauri::command]
fn agent_hooks_status() -> std::collections::HashMap<String, bool> {
    agent_hooks::status()
}

/// Returns the diff the user has to look at before anything is written.
#[tauri::command]
fn hooks_preview(install: bool) -> Result<HookPreview, String> {
    hooks::preview(install)
}

/// Only ever called from an explicit click in the settings window.
#[tauri::command]
fn hooks_apply(
    app: AppHandle,
    shared: State<Shared>,
    install: bool,
    fingerprint: String,
) -> Result<String, String> {
    // The fingerprint comes from the preview the user actually looked at, so a
    // settings.json that changed in between is refused rather than overwritten.
    let backup = hooks::write(install, &fingerprint)?;
    let _write = shared.preference_write.lock().unwrap();
    let updated = {
        let mut current = shared.settings.lock().unwrap();
        current.hooks_installed = install;
        if let Err(err) = settings::save(&current) {
            log::line(format!("could not save settings: {err}"));
        }
        current.clone()
    };
    let _ = app.emit("settings-changed", updated);
    Ok(backup)
}

// ── Other agents' hooks and plugins ──────────────────────────────────────────

#[tauri::command]
fn agent_hooks_list() -> Vec<agents::AgentStatus> {
    agents::list()
}

/// The diff the user has to look at before anything is written.
#[tauri::command]
fn agent_hooks_preview(agent: String, install: bool) -> Result<config_file::Plan, String> {
    agents::preview(&agent, install)
}

/// Only ever called from an explicit click in the settings window, with the
/// fingerprint of the preview the user looked at.
#[tauri::command]
fn agent_hooks_apply(agent: String, install: bool, fingerprint: String) -> Result<String, String> {
    let backups = agents::apply(&agent, install, &fingerprint)?;
    let done = if install { "installed" } else { "removed" };
    log::line(format!("agent hooks {done} for {agent}"));
    Ok(backups)
}

// ── Plan usage ────────────────────────────────────────────────────────────────

/// The diff of putting the plan usage relay into (or taking it out of) the
/// status line, before anything is written.
#[tauri::command]
fn status_line_preview(install: bool) -> Result<HookPreview, String> {
    hooks::status_line_preview(install)
}

/// Only ever called from an explicit click in the settings window.
#[tauri::command]
fn status_line_apply(
    app: AppHandle,
    shared: State<Shared>,
    install: bool,
    fingerprint: String,
) -> Result<String, String> {
    let backup = hooks::status_line_write(install, &fingerprint)?;
    let _write = shared.preference_write.lock().unwrap();
    let updated = {
        let mut current = shared.settings.lock().unwrap();
        current.plan_relay_installed = install;
        // As on the Mac: taking the relay out turns the pill off with it.
        if !install {
            current.show_plan_in_notch = false;
        }
        if let Err(err) = settings::save(&current) {
            log::line(format!("could not save settings: {err}"));
        }
        current.clone()
    };
    let _ = app.emit("settings-changed", updated);
    Ok(backup)
}

/// Codex plan usage, asked of the Codex CLI (`codex app-server`) when its pill
/// shows. Off the main thread: it can take a few seconds.
#[tauri::command]
async fn codex_plan_usage() -> Option<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(codex_plan::read).await.ok().flatten()
}

#[tauri::command]
fn approval_decision(app: AppHandle, request_id: String, decision: String) {
    // "Don't ask again": the rule offered for this request is kept first, so
    // it is on the list before the agent carries on.
    if decision == "always" {
        rules::remember(&app, &request_id);
    }
    // In the journal Ciel learns from, if the user wants that (learn.rs).
    learn::answered(&app, &request_id, &decision, "click");
    recap::record_decision(&app, &request_id, &decision);
    pipe::answer(&app, &request_id, &decision);
}

/// A request that came in tagged with a rule of the user's: allowed if that
/// rule still stands, handed to the terminal if not. The island only names the
/// request; which rule covers it was settled in Rust as it arrived (rules.rs).
#[tauri::command]
fn approval_by_rule(app: AppHandle, request_id: String) {
    // No click on a card: nothing for the recap's count of decisions.
    recap::forget_request(&app, &request_id);
    if rules::answers(&app, &request_id) {
        log::line(format!("rule answers id={request_id}"));
        pipe::answer(&app, &request_id, "allow");
    } else {
        pipe::decline(&app, &request_id);
    }
}

/// An option picked on the island for a question Claude Code asked.
#[tauri::command]
fn approval_answer(
    app: AppHandle,
    request_id: String,
    answers: std::collections::HashMap<String, serde_json::Value>,
) {
    // An answered question is not an Allow / Deny: nothing for the recap.
    recap::forget_request(&app, &request_id);
    pipe::answer_question(&app, &request_id, &answers);
}

/// The island has the card on screen, so the long wait for a human may begin.
/// Until this arrives the relay only waits a few hundred milliseconds, which is
/// what stops a paused or unresponsive island from freezing Claude Code.
#[tauri::command]
fn approval_ack(app: AppHandle, request_id: String) {
    pipe::acknowledge(&app, &request_id);
}

/// Nobody can act on this request — the island is paused, or another card is
/// already up. Claude Code falls back to asking in the terminal immediately.
#[tauri::command]
fn approval_decline(app: AppHandle, request_id: String) {
    recap::forget_request(&app, &request_id);
    pipe::decline(&app, &request_id);
}

// ── Chat, files and secrets ───────────────────────────────────────────────────

/// One chat turn with the provider picked in the chat view. API keys and any
/// file bytes stay on the Rust side.
#[tauri::command]
async fn chat_send(
    app: AppHandle,
    shared: State<'_, Shared>,
    chat: State<'_, Chat>,
    query: String,
    context: Option<ChatContext>,
) -> Result<ChatReply, String> {
    let settings = shared.settings.lock().unwrap().clone();
    chat::send(&app, &chat, &settings, query, context).await
}

/// The models a provider offers, for the picker in the chat view. Only asked
/// once the user picked that provider, and only with its key or address.
#[tauri::command]
async fn chat_models(shared: State<'_, Shared>, provider: String) -> Result<Vec<ModelInfo>, String> {
    let settings = shared.settings.lock().unwrap().clone();
    chat::models(&settings, &provider).await
}

/// Settings → Local models → Connect: does the server answer, and with which models?
#[tauri::command]
async fn local_connect(provider: String, url: String) -> Result<local_chat::Connected, String> {
    local_chat::connect(&provider, &url).await
}

/// Stores the custom server's key for the address typed next to it; it is only
/// ever sent to that address.
#[tauri::command]
fn local_set_key(url: String, key: String) -> Result<(), String> {
    local_chat::set_custom_key(&url, &key)
}

#[tauri::command]
fn chat_reset(chat: State<Chat>) {
    chat.reset();
}

/// Copies a dropped file into the inbox and reports its name back.
#[tauri::command]
async fn ingest_file(app: AppHandle, path: String) -> Result<DroppedFile, String> {
    let file = tauri::async_runtime::spawn_blocking(move || files::ingest(&path))
        .await.map_err(|err| err.to_string())??;
    let _ = app.emit("shelf-changed", ());
    Ok(file)
}

/// The island may only ask whether a key exists — never read it.
#[tauri::command]
fn secret_present(key: String) -> bool {
    secrets::present(&key)
}

#[tauri::command]
fn secret_set(app: AppHandle, shared: State<Shared>, key: String, value: String) -> Result<(), String> {
    // Bound to its server's address: only local_set_key may store it.
    if key == local_chat::CUSTOM_KEY {
        return Err("use local_set_key".into());
    }
    let before = (key == "github-token").then(|| secrets::get(&key));
    secrets::set(&key, &value)?;
    if key == claude::KEY {
        voice::sync(&app);
    }
    if let Some(before) = before {
        if secrets::get(&key) != before {
            integrations::github_token_changed(&app);
        }
    }
    gmail_credentials(&app, &shared, &key);
    if calendar::is_link_key(&key) {
        calendar::wake();
    }
    if key == discord::TOKEN_KEY {
        discord::token_changed();
    }
    Ok(())
}

/// The Gmail address or app password changed: its watcher starts again with them.
fn gmail_credentials(app: &AppHandle, shared: &Shared, key: &str) {
    if key == gmail::ADDRESS_KEY || key == gmail::PASSWORD_KEY {
        let active = shared.settings.lock().unwrap().active_integrations.clone();
        gmail::sync(app, &active, true);
    }
}

#[tauri::command]
fn secret_clear(app: AppHandle, shared: State<Shared>, key: String) -> Result<(), String> {
    let had = key == "github-token" && secrets::present(&key);
    secrets::clear(&key)?;
    if key == claude::KEY {
        voice::sync(&app);
    }
    if had {
        integrations::github_token_changed(&app);
    }
    gmail_credentials(&app, &shared, &key);
    if calendar::is_link_key(&key) {
        calendar::wake();
    }
    if key == discord::TOKEN_KEY {
        discord::token_changed();
    }
    Ok(())
}

/// Opens the configured n8n instance — the URL lives in the Credential Manager.
#[tauri::command]
fn open_n8n() {
    if let Some(url) = secrets::get("n8n-url") {
        open_url(url);
    }
}

/// Refresh buttons in the integration cards.
#[tauri::command]
async fn refresh_integration(app: AppHandle, id: String) {
    integrations::poll_once(app, &id).await;
}

/// The GitHub card was opened: refetch its `section` ("pulse" or "activity")
/// if it is stale. The pollers still decline while the pill is off or paused.
#[tauri::command]
fn github_refresh(section: String) {
    integrations::github_refresh_if_stale(&section);
}

/// Lets the island write to the same log as the Rust side.
#[tauri::command]
fn log_line(message: String) {
    log::line(format!("ui  {message}"));
}

// ── Global shortcuts ──────────────────────────────────────────────────────────

/// How each global shortcut went: registered, taken by another app, and so on.
#[tauri::command]
fn shortcuts_status(app: AppHandle) -> shortcuts::Report {
    shortcuts::status(&app)
}

/// Settings is recording a new combination: let go of ours meanwhile, so the
/// keys reach the recorder instead of running an action. `false` takes them back.
#[tauri::command]
fn shortcuts_suspend(app: AppHandle, shared: State<Shared>, suspended: bool) {
    if suspended {
        shortcuts::suspend(&app);
    } else {
        let stored = shared.settings.lock().unwrap().shortcuts.clone();
        shortcuts::apply(&app, &stored);
    }
}

// ── Settings window ───────────────────────────────────────────────────────────

/// WebView2 allows exactly one browser environment per app, and its options are
/// fixed by whichever webview is created first. Every window must therefore ask
/// for the *same* arguments as the island (see `additionalBrowserArgs` in
/// tauri.conf.json) — a mismatch makes the second window come up blank, with no
/// error anywhere.
pub(crate) const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

/// In a dev build the pages are served by Vite, so the second window needs the
/// absolute dev URL; a bundled build resolves it inside the app bundle.
fn settings_page_url(app: &AppHandle) -> WebviewUrl {
    #[cfg(dev)]
    if let Some(mut base) = app.config().build.dev_url.clone() {
        base.set_path("/settings.html");
        return WebviewUrl::External(base);
    }
    let _ = app;
    WebviewUrl::App("settings.html".into())
}

/// The Ciel window (Flow dictation, the Notetaker and every setting of the
/// island), labelled "settings" since it grew out of the settings window.
pub const HUB_LABEL: &str = "settings";

/// The Ciel window is created hidden at launch and only ever shown and
/// hidden afterwards. A WebView2 window created later — on the main thread or
/// not — silently comes up blank in this app, so the window that works is the
/// one that exists before the island's webview does.
fn create_settings_window(app: &AppHandle) {
    let url = settings_page_url(app);
    match WebviewWindowBuilder::new(app, HUB_LABEL, url)
        .additional_browser_args(BROWSER_ARGS)
        .title("Ciel")
        .inner_size(1100.0, 720.0)
        .min_inner_size(820.0, 560.0)
        .resizable(true)
        .visible(false)
        .center()
        .build()
    {
        Ok(win) => {
            // Closing it must only hide it, or it could never be reopened.
            let hidden = win.clone();
            win.on_window_event(move |event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = hidden.emit_to(HUB_LABEL, "settings-hidden", ());
                    let _ = hidden.hide();
                }
            });
        }
        Err(err) => log::line(format!("Ciel window failed: {err}")),
    }
}

pub fn show_settings_window(app: &AppHandle) {
    show_hub(app, Some("general"));
}

/// Shows the Ciel window, on `page` when given ("dictation", "notes",
/// "settings", "general", "shortcuts"…).
pub fn show_hub(app: &AppHandle, page: Option<&str>) {
    let Some(win) = app.get_webview_window(HUB_LABEL) else {
        log::line("Ciel window missing");
        return;
    };
    if let Some(page) = page {
        let _ = win.emit("hub-page", page.to_string());
    }
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
}

/// The argument the login item starts Ciel with.
const AUTOSTART_ARG: &str = "--autostart";

/// Ciel started with the computer, not opened by the user: the window stays hidden.
pub fn launched_at_login() -> bool {
    std::env::args().any(|a| a == AUTOSTART_ARG)
}

#[tauri::command]
fn open_settings_window(app: AppHandle, page: Option<String>) {
    show_hub(&app, Some(page.as_deref().unwrap_or("general")));
}

/// Settings on a page, from Rust (a notification's Open).
pub(crate) fn open_settings(app: &AppHandle, page: &str) {
    show_hub(app, Some(page));
}

/// What Ciel does as it goes: on Quit, and before an update's installer
/// closes it (updates.rs).
pub(crate) fn before_exit(app: &AppHandle) {
    spotify::meter::reset(app);
    notes::shutdown(app);
    agent::shutdown();
    wallpaper::shutdown(app);
    // The Windows taskbar comes back, if the dock had its place.
    dock::shutdown();
    // Nothing shows the desktop's notifications once Ciel is gone:
    // GNOME's banners come back if Ciel turned them off.
    #[cfg(target_os = "linux")]
    notify::desktop::quiet_desktop(false);
    #[cfg(windows)]
    popups::shutdown();
}

/// `ciel --voice-brief …`: the voice brief made by hand, without the app
/// (brief/, the `personal` feature). The exit code when the arguments asked for it.
pub fn cli() -> Option<i32> {
    #[cfg(feature = "personal")]
    {
        let args: Vec<String> = std::env::args().collect();
        brief::cli(&args)
    }
    #[cfg(not(feature = "personal"))]
    {
        None
    }
}

pub fn run() {
    platform::prepare_environment();
    let loaded = settings::load();
    i18n::set_picked(&loaded.language);
    let gate = Arc::new(PollGate::new());

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // `ciel --shortcut <action>`: what a desktop's own keyboard
            // settings run where we can't listen for keys ourselves (Wayland).
            match shortcuts::from_args(&argv) {
                Some(action) => shortcuts::dispatch(app, action),
                // Opening Ciel again (its shortcut, the Start menu) shows its window.
                None => show_hub(app, None),
            }
        }))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![AUTOSTART_ARG])))
        // Ciel's own updates, only when asked (updates.rs).
        .plugin(tauri_plugin_updater::Builder::new().build());
    // Where no global shortcut can work, the plugin isn't even started.
    if platform::global_shortcuts_blocked().is_none() {
        builder = builder.plugin(shortcuts::plugin());
    }

    builder
        .manage(Shared {
            settings: Mutex::new(loaded.clone()),
            preference_write: Mutex::new(()),
            gate: gate.clone(),
        })
        .manage(Mutex::new(spotify::meter::Meter::default()))
        .manage(Pending::default())
        .manage(pipe::AgentActivity::default())
        .manage(Chat::default())
        .manage(shortcuts::Registry::default())
        .manage(recap::load())
        .manage(rules::load())
        // Hide from screen sharing, for the windows made after launch too.
        .on_page_load(|webview, payload| {
            if webview.label() == island::WINDOW_LABEL && payload.event() == tauri::webview::PageLoadEvent::Started {
                spotify::meter::reset(webview.app_handle());
            }
            capture::page_load(webview, payload);
        })
        // What the brain draws, each page sealed off from Ciel (canvas.rs).
        .register_uri_scheme_protocol(canvas::SCHEME, |_ctx, request| canvas::protocol(&request))
        .invoke_handler(tauri::generate_handler![
            boot,
            notify::notification_action,
            notify::popup_taken,
            notify::popup_apps,
            agent::agent_status,
            browser_bridge::browser_bridge_status,
            gnome_ext::gnome_extension_status,
            screensaver::screensaver_dismiss,
            play::game_line,
            play::games_window,
            play::games_window_open,
            play::games_on_top,
            system::system_watch,
            system::system_end,
            clipboard::clipboard_state,
            clipboard::clipboard_use,
            clipboard::clipboard_put,
            clipboard::clipboard_pin,
            clipboard::clipboard_remove,
            clipboard::clipboard_clear,
            timers::timers_list,
            timers::timer_start,
            timers::reminder_add,
            timers::focus_start,
            timers::timer_action,
            controls::controls_state,
            #[cfg(target_os = "linux")]
            bluetooth::bluetooth_devices,
            #[cfg(target_os = "linux")]
            bluetooth::bluetooth_connect,
            #[cfg(target_os = "linux")]
            statusbar::status_items,
            #[cfg(target_os = "linux")]
            statusbar::status_menu,
            #[cfg(target_os = "linux")]
            statusbar::status_click,
            controls::control_set,
            controls::control_choose,
            quick::system_action,
            quick::launcher_apps,
            quick::launcher_open,
            dock::dock_state,
            dock::dock_fit,
            dock::dock_open,
            dock::dock_start,
            dock::dock_taskbar,
            dock::dock_region,
            dock::dock_key,
            dock::dock_volume,
            dock::dock_menu,
            dock::dock_menu_rows,
            dock::dock_menu_choose,
            dock::dock_toasts,
            dock::dock_toast_settle,
            dock::dock_preview,
            dock::dock_pin_move,
            dock::dock_panel_kind,
            dock::dock_panel_fit,
            dock::dock_panel_close,
            dock::dock_hover,
            controls::mic_toggle,
            controls::awake_set,
            weather::weather_search,
            weather::weather_now,
            lyrics::lyrics_get,
            shelf::shelf_list,
            shelf::shelf_preview,
            shelf::shelf_remove,
            shelf::shelf_open,
            shelf::shelf_reveal,
            shelf::shelf_copy,
            shelf::shelf_drag,
            screensaver::screensaver_preview,
            gnome_ext::gnome_extension_set,
            browser_bridge::browser_bridge_set,
            save_settings,
            set_system_languages,
            set_collapsed,
            set_panel_height,
            set_island_rect,
            focus_window,
            reposition,
            fit_zoom,
            list_monitors,
            open_url,
            open_in_vscode,
            open_session,
            open_claude_desktop,
            open_file_in_vscode,
            quit_app,
            hooks_status,
            agent_hooks_status,
            hooks_preview,
            hooks_apply,
            agent_hooks_list,
            pipe::agent_activity,
            agent_hooks_preview,
            agent_hooks_apply,
            status_line_preview,
            status_line_apply,
            codex_plan_usage,
            approval_decision,
            approval_answer,
            approval_ack,
            approval_decline,
            approval_by_rule,
            rules::rules_list,
            rules::rules_remove,
            rules::rules_clear,
            log_line,
            chat_send,
            chat_models,
            local_connect,
            local_set_key,
            chat_reset,
            ingest_file,
            secret_present,
            secret_set,
            secret_clear,
            refresh_integration,
            github_refresh,
            open_n8n,
            open_settings_window,
            set_paused,
            shortcuts_status,
            shortcuts_suspend,
            recap::recap_history,
            recap::recap_prefs,
            recap::recap_set_enabled,
            recap::recap_set_hide_projects,
            recap::recap_mark_shown,
            recap::recap_clear,
            recap::recap_save_png,
            recap::recap_reveal_saved,
            pet::pet_toggle,
            pet::roaming::pet_activity,
            pet::pet_pointer,
            pet::pet_hover,
            pet::pet_panel,
            pet::pet_approval,
            pet::pet_frame,
            desktop::desktop_cloud_info,
            desktop::desktop_cloud_pick_up,
            desktop::desktop_cloud_carry,
            desktop::desktop_cloud_carry_end,
            desktop::desktop_cloud_drag_begin,
            desktop::desktop_cloud_drag_move,
            desktop::desktop_cloud_drag_end,
            desktop::desktop_cloud_fly_out,
            desktop::desktop_cloud_fly_home,
            desktop::desktop_cloud_set_asleep,
            sounds::custom_sounds,
            sounds::custom_sound,
            sounds::reveal_sounds_folder,
            sounds::reload_sounds,
            spotify::spotify_refresh,
            spotify::meter::music_meter_demo,
            ytmusic::ytmusic_state,
            updates::update_status,
            updates::update_check,
            updates::update_install,
            ytmusic::ytmusic_control,
            spotify::spotify_control,
            spotify::spotify_open,
            spotify::spotify_installed,
            finance::finance_poll,
            finance::finance_add_expense,
            finance::finance_folder_info,
            finance::finance_open_folder,
            alerts::alerts_info,
            alerts::alerts_copy_address,
            alerts::alerts_new_address,
            alerts::alerts_copy_zabbix_script,
            alerts::alerts_dismiss,
            flow::flow_status,
            flow::flow_set_prefs,
            flow::flow_history,
            flow::flow_delete,
            flow::flow_clear,
            flow::flow_stats,
            flow::flow_words,
            flow::flow_set_words,
            flow::flow_snippets,
            flow::flow_set_snippets,
            flow::flow_styles,
            flow::flow_set_styles,
            flow::flow_running_apps,
            flow::flow_copy,
            flow::flow_paste_again,
            flow::flow_models_download,
            flow::flow_models_remove,
            flow::pill_state,
            flow::pill_hot,
            flow::pill_hover,
            flow::pill_action,
            notes::notes_state,
            notes::notes_start,
            notes::notes_stop,
            notes::notes_answer,
            notes::notes_folder_info,
            work::work_file,
            discord::discord_test,
            canvas::canvas_list,
            canvas::canvas_get,
            canvas::canvas_remove,
            canvas::canvas_clear,
            work::work_open,
            work::work_folders_exist,
            notes::notes_rename,
            notes::notes_rename_speaker,
            notes::notes_toggle_todo,
            notes::notes_delete,
            notes::notes_summarize,
            notes::notes_retry,
            notes::notes_markdown,
            notes::notes_export,
            voice::voice_done,
            voice::voice_say_native,
            voice::voice_kitten_download,
            voice::voice_kitten_remove,
            voice::voice_kokoro_download,
            voice::voice_kokoro_remove,
            voice::voice_server_voices,
            wallpaper::wallpaper_monitors,
            wallpaper::wallpaper_session_locked,
            wallpaper::wallpaper_set_desktop,
            wallpaper::wallpaper_set_lock_screen,
            wallpaper::wallpaper_restore,
            wallpaper::wallpaper_photos,
            wallpaper::wallpaper_photos_fetch,
            wallpaper::wallpaper_photo_bytes,
            wallpaper::wallpaper_desktop_images,
            wallpaper::wallpaper_import_image,
            wallpaper::wallpaper_roman,
            wallpaper::wallpaper_live,
            wallpaper::wallpaper_status,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            tray::build(&handle)?;
            // Before the island: see create_settings_window.
            create_settings_window(&handle);
            // Same rule for Ciel's desktop window, the dictation pill, the
            // screensaver's clock and the games' window.
            desktop::setup(&handle);
            pet::setup(&handle);
            flow::setup(&handle);
            screensaver::setup(&handle);
            play::setup(&handle);
            notes::setup(&handle);
            dock::setup(&handle);
            // Every window made so far, before the island is placed and drawn.
            capture::sync(&handle, loaded.hide_from_screen_sharing);

            gate.collapsed.store(false, Ordering::Relaxed);
            for win in [island::window(&handle), handle.get_webview_window(pet::LABEL)].into_iter().flatten() {
                // Where Tauri takes the drop itself (Linux), its paths are the
                // ones ingest_file may copy (files.rs).
                let app = handle.clone();
                win.on_window_event(move |event| {
                    if let tauri::WindowEvent::Destroyed = event {
                        spotify::meter::reset(&app);
                    }
                    if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                        files::allow_dropped(paths.iter().map(|p| p.to_string_lossy().to_string()));
                    }
                });
                #[cfg(windows)]
                webview_drop::install(&win);
            }
            if let Some(win) = island::window(&handle) {
                platform::make_non_activating(&win);
                island::apply_geometry(&handle, &loaded.screen, &gate);
                let _ = win.show();
            }
            screensaver::start(&handle);
            system::start(&handle);
            clipboard::sync(&handle, loaded.tools.clipboard);
            timers::start(&handle);
            controls::setup(&handle);
            weather::start(&handle);
            dock::sync(&handle, &loaded.dock);
            // A panel coming or going moves the top of the screen, and at login
            // the screens can settle after Ciel started: the island follows.
            #[cfg(target_os = "linux")]
            if !platform::is_layer_surface() {
                let app = handle.clone();
                let place = move || {
                    let handle = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        let shared = handle.state::<Shared>();
                        let pref = shared.settings.lock().unwrap().screen.clone();
                        island::apply_geometry(&handle, &pref, &shared.gate);
                        pet::screens_changed(&handle);
                        let _ = handle.emit_to(island::WINDOW_LABEL, "work-area-changed", ());
                    });
                };
                platform::watch_monitors(place.clone());
                platform::watch_workarea(place);
            }
            // Nothing drawn yet, so nothing takes the mouse until the page
            // reports the island's shape.
            if !platform::CURSOR_POLL {
                island::refresh_click_through(&handle, &gate);
            }
            gate.set_active(true);
            island::spawn_cursor_poll(handle.clone(), gate.clone());

            log::line(format!("--- Ciel {} started ---", env!("CARGO_PKG_VERSION")));
            hooks::ensure_hook_exe(&handle);
            pipe::start(handle.clone());
            integrations::start(handle.clone());
            calendar::settings_saved(&loaded.active_integrations);
            calendar::start(handle.clone());
            speakup::start(handle.clone());
    learn::start(handle.clone());
            discord::start(handle.clone());
            #[cfg(feature = "personal")]
            brief::start(handle.clone());
            spotify::meter::settings(&handle, &loaded);
            spotify::sync(&handle, &loaded.active_integrations);
            ytmusic::sync(&loaded.active_integrations);
            updates::sync(&handle, loaded.check_updates);
            gmail::sync(&handle, &loaded.active_integrations, false);
            alerts::sync(&handle, &loaded);
            #[cfg(windows)]
            popups::sync(&handle, loaded.desktop_notifications, &loaded.popup_apps);
            #[cfg(target_os = "linux")]
            {
                notify::desktop::sync(&handle, loaded.desktop_notifications);
                // Quitting gave GNOME its banners back: Ciel shows them again.
                if loaded.desktop_notifications {
                    notify::desktop::quiet_desktop(true);
                }
            }
            shortcuts::apply(&handle, &loaded.shortcuts);
            wallpaper::sync(&handle, &loaded.wallpaper);
            if loaded.autostart && !cfg!(debug_assertions) {
                // Login items written before 0.5 start Ciel without --autostart:
                // writing it again adds it, so the window stays hidden at login.
                let _ = handle.autolaunch().enable();
            }
            let open_window = flow::get(&handle).map(|f| f.store.lock().unwrap().prefs.open_at_launch).unwrap_or(true);
            if open_window && !launched_at_login() {
                show_hub(&handle, None);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Ciel")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                before_exit(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::diff_file;

    #[test]
    fn only_an_existing_file_by_its_full_path_reaches_the_editor() {
        let dir = std::env::temp_dir().join(format!("ciel-diff-file-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("edited.ts");
        std::fs::write(&file, "x").unwrap();

        assert!(diff_file(&file.to_string_lossy()).is_some());
        // A folder, a missing file, a relative path or an option never pass.
        assert!(diff_file(&dir.to_string_lossy()).is_none());
        assert!(diff_file(&dir.join("missing.ts").to_string_lossy()).is_none());
        assert!(diff_file("edited.ts").is_none());
        assert!(diff_file("--help").is_none());
        assert!(diff_file("").is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
