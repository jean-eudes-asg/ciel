// Relay server for ciel-hook.
//
// Windows: the named pipe `\\.\pipe\ciel-<sid>`, one instance per connection.
// Linux: the Unix socket `$XDG_RUNTIME_DIR/ciel.sock`. Every hook event is
// forwarded to the island as a `hook` event. `PermissionRequest` is the only one
// that keeps its connection open: it waits for the island's decision and writes
// it back on the same connection, which is how approving from the island works.
//
// Claude Code is never blocked by us. Three things guarantee it:
//   * ciel-hook gives the connection 300 ms and exits cleanly if we are closed;
//   * we only wait for a human once the island has *confirmed* the card is on
//     screen, so a paused island or a webview that is not listening costs a few
//     hundred milliseconds, not two minutes;
//   * whatever happens we drop the connection after the decision timeout, and
//     the terminal takes over.
//
// A request that a rule of the user's covers ("Don't ask again", rules.rs) is
// answered `allow` the same way, as soon as the island has passed it on.
//
// What we write back is the bare word `allow` or `deny` — or, when the request
// was Claude Code asking a question, `{"answers":{…}}` with what was picked on
// the island. Turning either into the documented hookSpecificOutput JSON is
// ciel-hook's job, so the wire format Claude Code expects lives in exactly
// one place.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
#[cfg(windows)]
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::sync::mpsc;

use crate::island::WINDOW_LABEL;
use crate::log;
use crate::session_window;

/// Last project heard from each agent offered as a main tool. Never written to disk.
#[derive(Default)]
pub struct AgentActivity(Mutex<HashMap<String, String>>);

#[tauri::command]
pub fn agent_activity(activity: tauri::State<AgentActivity>) -> HashMap<String, String> {
    activity.0.lock().unwrap().clone()
}

fn agent_project<'a>(payload: &'a Value, event: &str) -> Option<(&'static str, &'a str)> {
    if event.is_empty() || event == "StatusLine" { return None; }
    let id = match payload["ciel_agent"].as_str() {
        Some("codex") => "agent_codex",
        Some("antigravity") => "agent_antigravity",
        Some("cursor") => "agent_cursor",
        None | Some("claude") if payload["term_editor"] == "cursor" => "agent_cursor",
        None | Some("claude") => "integration_claude",
        _ => return None,
    };
    let project = payload["cwd"].as_str().unwrap_or("").rsplit(['/', '\\'])
        .find(|part| !part.is_empty()).unwrap_or("");
    Some((id, project))
}

fn note_agent(app: &AppHandle, payload: &Value, event: &str) {
    let Some((id, project)) = agent_project(payload, event) else { return };
    let activity = app.state::<AgentActivity>();
    let mut seen = activity.0.lock().unwrap();
    if seen.get(id).is_some_and(|last| project.is_empty() || last == project) { return; }
    seen.insert(id.to_owned(), project.to_owned());
    let _ = app.emit_to(crate::HUB_LABEL, "agent-seen", json!({ "id": id, "project": project }));
}

/// Slightly under ciel-hook's own 110 s wait, so we always answer first.
const DECISION_TIMEOUT: Duration = Duration::from_secs(108);
/// How long the island gets to say "the card is up". This is the whole of B4:
/// without it, an island that is paused, hidden behind a crashed webview or
/// simply not listening would leave Claude Code staring at a prompt nobody can
/// see for nearly two minutes.
const ACK_TIMEOUT: Duration = Duration::from_millis(800);
const MAX_PAYLOAD: usize = 1 << 20;

/// What the island can say about a permission request.
pub enum Reply {
    /// The card is on screen and a human can act on it.
    Ack,
    /// A human clicked: `allow` or `deny`.
    Decision(String),
    /// Nobody can act on it — paused, or another request already holds the card.
    Decline,
}

/// Permission requests the island has been told about.
#[derive(Default)]
pub struct Pending(pub Mutex<HashMap<String, mpsc::Sender<Reply>>>);

static COUNTER: AtomicU64 = AtomicU64::new(1);

/// `\\.\pipe\ciel-<sid>` — must match ciel-hook's `pipe_path()` exactly.
#[cfg(windows)]
pub fn pipe_name() -> String {
    let key = crate::platform::current_user_sid()
        .unwrap_or_else(|| std::env::var("USERNAME").unwrap_or_else(|_| "user".into()));
    format!(r"\\.\pipe\ciel-{key}")
}

#[cfg(windows)]
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let name = pipe_name();
        // first_pipe_instance also means we refuse to join a pipe somebody else
        // already owns under our name, rather than serving on top of it.
        let mut server = match ServerOptions::new().first_pipe_instance(true).create(&name) {
            Ok(s) => s,
            Err(err) => {
                log::line(format!("cannot open the relay pipe: {err}"));
                return;
            }
        };
        loop {
            if server.connect().await.is_err() {
                tokio::time::sleep(Duration::from_millis(200)).await;
                continue;
            }
            // Hand the connected instance to a task and listen on a fresh one.
            let next = match ServerOptions::new().create(&name) {
                Ok(s) => s,
                Err(err) => {
                    log::line(format!("cannot reopen the relay pipe: {err}"));
                    return;
                }
            };
            let connected = std::mem::replace(&mut server, next);
            let app = app.clone();
            tauri::async_runtime::spawn(async move { handle(app, connected).await });
        }
    });
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub fn start(app: AppHandle) {
    use std::os::unix::fs::PermissionsExt;
    use tokio::net::UnixListener;

    tauri::async_runtime::spawn(async move {
        let Some(path) = crate::platform::relay_socket_path() else {
            log::line(if cfg!(target_os = "macos") {
                "no private temporary folder — Claude Code hooks are inactive"
            } else {
                "no private runtime directory ($XDG_RUNTIME_DIR) — Claude Code hooks are inactive"
            });
            return;
        };
        // A socket file left behind by a crash answers nothing and can go. One
        // that answers belongs to a Ciel that is still running: like
        // first_pipe_instance on Windows, we refuse to serve on top of it.
        if path.exists() {
            if std::os::unix::net::UnixStream::connect(&path).is_ok() {
                log::line("another Ciel already serves the relay socket");
                return;
            }
            let _ = std::fs::remove_file(&path);
        }
        let listener = match UnixListener::bind(&path) {
            Ok(l) => l,
            Err(err) => {
                log::line(format!("cannot open the relay socket: {err}"));
                return;
            }
        };
        // The runtime directory is already 0700; this is belt and braces.
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        let uid = unsafe { libc::getuid() };
        loop {
            let stream = match listener.accept().await {
                Ok((stream, _)) => stream,
                Err(_) => {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    continue;
                }
            };
            // Only the relay run by our own user may drive the island.
            if !same_user(&stream, uid) {
                log::line("refused a relay connection from another user");
                continue;
            }
            let app = app.clone();
            tauri::async_runtime::spawn(async move { handle(app, stream).await });
        }
    });
}

/// One accepted relay connection, whatever carries it.
trait Relay: AsyncRead + AsyncWrite + Unpin {
    /// Ends the conversation once everything has been written.
    fn finish(&mut self) {}
    /// The relay process on the other end, where the OS says.
    fn client_pid(&self) -> Option<u32> {
        None
    }
}

#[cfg(windows)]
impl Relay for NamedPipeServer {
    fn finish(&mut self) {
        let _ = self.disconnect();
    }
    fn client_pid(&self) -> Option<u32> {
        use std::os::windows::io::AsRawHandle;
        crate::platform::pipe_client_pid(self.as_raw_handle())
    }
}

/// Whether the relay on the other end runs as our own user (SO_PEERCRED).
#[cfg(target_os = "linux")]
fn same_user(stream: &tokio::net::UnixStream, uid: libc::uid_t) -> bool {
    matches!(stream.peer_cred(), Ok(c) if c.uid() == uid)
}

/// macOS: getpeereid alone, the user the kernel recorded at connect time.
/// tokio's peer_cred also asks for the peer's pid (LOCAL_PEEREPID), which
/// macOS answers only while the peer is still connected: a relay that sent its
/// event and left before this accept would be refused as a stranger.
#[cfg(target_os = "macos")]
fn same_user(stream: &tokio::net::UnixStream, uid: libc::uid_t) -> bool {
    use std::os::fd::AsRawFd;
    let (mut peer, mut gid): (libc::uid_t, libc::gid_t) = (0, 0);
    let rc = unsafe { libc::getpeereid(stream.as_raw_fd(), &mut peer, &mut gid) };
    rc == 0 && peer == uid
}

/// Dropping the stream closes it; the relay reads up to our newline first.
#[cfg(any(target_os = "linux", target_os = "macos"))]
impl Relay for tokio::net::UnixStream {
    /// The process that connected, as the kernel saw it (SO_PEERCRED on
    /// Linux, LOCAL_PEERPID on macOS).
    fn client_pid(&self) -> Option<u32> {
        let pid = self.peer_cred().ok()?.pid()?;
        u32::try_from(pid).ok().filter(|pid| *pid > 1)
    }
}

async fn handle(app: AppHandle, mut pipe: impl Relay) {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match pipe.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.contains(&b'\n') || buf.len() > MAX_PAYLOAD {
                    break;
                }
            }
            Err(_) => return,
        }
    }
    let line = match buf.iter().position(|b| *b == b'\n') {
        Some(i) => &buf[..i],
        None => &buf[..],
    };
    let Ok(mut payload) = serde_json::from_slice::<Value>(line) else { return };
    if !payload.is_object() {
        return;
    }

    // A browser bridge (notify.rs): a notification, or its connection for Ciel's answers.
    if let Some((n, target)) = crate::notify::from_bridge(&payload) {
        // Never what it says: only that one came.
        log::line("notifications: a notification from a browser");
        crate::notify::show(&app, n, target);
        pipe.finish();
        return;
    }
    // YouTube Music's player, from the same bridge (ytmusic.rs). Not logged:
    // it comes with every track, play and pause.
    if let Some(report) = crate::ytmusic::from_bridge(&payload) {
        crate::ytmusic::update(&app, report);
        pipe.finish();
        return;
    }
    // The relay in a terminal Ciel just opened asks what to start there
    // (agent/launch.rs): told once, to the token Ciel gave that terminal.
    if payload.get("ciel_session").is_some() {
        if let Some(reply) = crate::agent::launch::collect(&payload) {
            let _ = pipe.write_all(format!("{reply}\n").as_bytes()).await;
            let _ = pipe.flush().await;
        }
        pipe.finish();
        return;
    }
    // Ciel's tools, for the brain on the user's Claude Code (agent/mod.rs):
    // they may take a moment (the island answers some), so off the async threads.
    if payload.get("ciel_mcp").is_some() {
        let asker = app.clone();
        let reply = tauri::async_runtime::spawn_blocking(move || crate::agent::mcp_reply(&asker, &payload)).await.ok().flatten();
        if let Some(reply) = reply {
            let _ = pipe.write_all(format!("{reply}\n").as_bytes()).await;
            let _ = pipe.flush().await;
        }
        pipe.finish();
        return;
    }
    if payload.get("ciel_listen").and_then(Value::as_str) == Some("chrome") {
        if let Some(bridge) = payload.get("ciel_bridge").and_then(Value::as_str).filter(|b| !b.is_empty()) {
            bridge_connection(&app, pipe, bridge.to_string()).await;
        }
        return;
    }

    let event = payload
        .get("hook_event_name")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();

    note_agent(&app, &payload, &event);
    note_session_window(&pipe, &payload, &event);
    // Counts for the weekly recap — never the command, path or prompt itself.
    crate::recap::observe(&app, &payload);

    if event != "PermissionRequest" {
        // The status line relay calls in with every Claude Code update: not log-worthy.
        if event != "StatusLine" {
            log::line(format!("hook {event}"));
        }
        // A long turn that ends is said aloud, if the user asked for that (speakup.rs).
        crate::speakup::agent_event(&app, &event, &payload);
        let _ = app.emit_to(WINDOW_LABEL, "hook", payload);
        pipe.finish();
        return;
    }

    let id = format!("{}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::Relaxed));
    let (tx, mut rx) = mpsc::channel::<Reply>(4);
    {
        let pending = app.state::<Pending>();
        pending.0.lock().unwrap().insert(id.clone(), tx);
    }
    crate::recap::note_request(&app, &id, &payload);
    if payload.get("ciel_agent").and_then(Value::as_str) == Some("ciel") {
        crate::voice::waiting_for_ok(&app);
    }
    payload["request_id"] = json!(id);
    // A rule the user made answers this one, or "Don't ask again" could make
    // one: the island is told which (rules.rs). It is still the island that
    // passes the answer on, so a paused island answers nothing.
    crate::rules::note_request(&app, &id, &mut payload);
    // Kept for the journal Ciel learns from, if the user wants it (learn.rs).
    crate::learn::note_request(&app, &id, &payload);
    // Said aloud too, if the user asked for that and is at their desk, or
    // written on Discord while they are away. If they turned on answering
    // that way, Ciel asks, and their spoken yes or their reply with its code
    // answers it (asked.rs); otherwise only that an agent waits.
    crate::speakup::needs(&app, &payload);
    log::line(format!("hook PermissionRequest id={id}"));
    let _ = app.emit_to(WINDOW_LABEL, "hook", payload);

    let decision = wait_for_decision(&id, &mut rx).await;
    app.state::<Pending>().0.lock().unwrap().remove(&id);
    crate::rules::forget(&app, &id);
    crate::asked::closed(&id, decision.is_some());
    crate::learn::forget(&id);

    // No decision: say nothing at all. ciel-hook then writes nothing to stdout
    // and Claude Code asks in the terminal, exactly as if Ciel were closed.
    if let Some(d) = decision {
        let _ = pipe.write_all(format!("{d}\n").as_bytes()).await;
        let _ = pipe.flush().await;
    }
    pipe.finish();
}

/// A browser bridge's own connection: it hears that Ciel is there, then gets
/// Ciel's answers (a click, a close) until it goes away. It says nothing on it.
async fn bridge_connection(app: &AppHandle, mut pipe: impl Relay, bridge: String) {
    let mut rx = crate::notify::listen(&bridge);
    crate::ytmusic::bridges_changed(app, None);
    let mut scratch = [0u8; 256];
    loop {
        tokio::select! {
            line = rx.recv() => {
                let Some(line) = line else { break };
                if pipe.write_all(line.as_bytes()).await.is_err() || pipe.flush().await.is_err() {
                    break;
                }
            }
            read = pipe.read(&mut scratch) => {
                if matches!(read, Ok(0) | Err(_)) {
                    break;
                }
            }
        }
    }
    crate::notify::forget(&bridge);
    crate::ytmusic::bridges_changed(app, Some(&bridge));
    pipe.finish();
}

/// Finds, once per session, the window it runs in — see session_window.rs.
///
/// Only while the session is unknown, so the process snapshot is not taken on
/// every event. The relay must still be running for its parents to be found:
/// a permission request always is (it waits for us), a quick event may already
/// have exited, and then a later event of the session tries again.
fn note_session_window(pipe: &impl Relay, payload: &Value, event: &str) {
    let Some(session) = payload.get("session_id").and_then(Value::as_str) else { return };
    if event == "SessionEnd" {
        session_window::forget(session);
        return;
    }
    if session_window::known(session) {
        return;
    }
    let Some(relay) = pipe.client_pid() else { return };
    let ancestors = crate::platform::process_ancestors(relay);
    // No ancestors: the relay was already gone, so try again next time. Some,
    // but none with a window (a classic console): settled, VS Code it is.
    if !ancestors.is_empty() {
        session_window::remember(session, crate::platform::window_owners(&ancestors));
    }
}

/// Two waits: a short one for "the card is up", then the long one for a human.
async fn wait_for_decision(id: &str, rx: &mut mpsc::Receiver<Reply>) -> Option<String> {
    match tokio::time::timeout(ACK_TIMEOUT, rx.recv()).await {
        Ok(Some(Reply::Ack)) => {}
        // A click that beats the ack is still a click.
        Ok(Some(Reply::Decision(d))) => {
            log::line(format!("hook id={id} answered {}", loggable(&d)));
            return Some(d);
        }
        Ok(Some(Reply::Decline)) => {
            log::line(format!("hook id={id} not shown — terminal takes over"));
            return None;
        }
        Ok(None) => return None,
        Err(_) => {
            log::line(format!("hook id={id} island never acknowledged — terminal takes over"));
            return None;
        }
    }

    match tokio::time::timeout(DECISION_TIMEOUT, rx.recv()).await {
        Ok(Some(Reply::Decision(d))) => {
            log::line(format!("hook id={id} answered {}", loggable(&d)));
            Some(d)
        }
        Ok(Some(Reply::Decline)) => {
            log::line(format!("hook id={id} released without a decision"));
            None
        }
        _ => {
            log::line(format!("hook id={id} timed out — terminal takes over"));
            None
        }
    }
}

/// The log says a question was answered, never with what.
fn loggable(decision: &str) -> &str {
    if decision.starts_with('{') { "a question" } else { decision }
}

fn send(app: &AppHandle, request_id: &str, reply: Reply, keep: bool) {
    let sender = {
        let pending = app.state::<Pending>();
        let mut map = pending.0.lock().unwrap();
        if keep { map.get(request_id).cloned() } else { map.remove(request_id) }
    };
    match sender {
        Some(tx) => {
            let _ = tx.try_send(reply);
        }
        None => log::line(format!("reply for id={request_id} — no pending request")),
    }
}

/// The island has the card on screen; the long wait may begin.
pub fn acknowledge(app: &AppHandle, request_id: &str) {
    send(app, request_id, Reply::Ack, true);
}

/// Nobody can act on this one — paused, or another card already holds the view.
pub fn decline(app: &AppHandle, request_id: &str) {
    log::line(format!("decline id={request_id}"));
    send(app, request_id, Reply::Decline, false);
}

/// Called by the island's Allow / Deny buttons. Only ever a bare word: turning
/// it into Claude Code's JSON is ciel-hook's job.
pub fn answer(app: &AppHandle, request_id: &str, decision: &str) {
    let word = match decision {
        "allow" | "always" => "allow",
        _ => "deny",
    };
    log::line(format!("decision id={request_id} {word}"));
    send(app, request_id, Reply::Decision(word.to_string()), false);
}

/// Called when an option is picked for a question Claude Code asked. `answers`
/// maps each question's text to the chosen label, which is the shape
/// AskUserQuestion takes them in.
pub fn answer_question(app: &AppHandle, request_id: &str, answers: &HashMap<String, serde_json::Value>) {
    log::line(format!("decision id={request_id} answered a question"));
    // One line: the relay reads up to the first newline.
    let line = json!({ "answers": answers }).to_string();
    send(app, request_id, Reply::Decision(line), false);
}

#[cfg(test)]
mod activity_tests {
    use super::*;

    #[test]
    fn connection_proof_identifies_the_main_tool_and_project_from_a_relay_event() {
        let codex = json!({"ciel_agent":"codex", "cwd":r"C:\dev\project", "prompt":"private"});
        assert_eq!(agent_project(&codex, "SessionStart"), Some(("agent_codex", "project")));
        let cursor = json!({"term_editor":"cursor", "cwd":"/dev/ciel/"});
        assert_eq!(agent_project(&cursor, "PreToolUse"), Some(("agent_cursor", "ciel")));
        assert_eq!(agent_project(&json!({}), "StatusLine"), None);
        assert_eq!(agent_project(&json!({"ciel_agent":"ciel"}), "PreToolUse"), None);
    }
}
