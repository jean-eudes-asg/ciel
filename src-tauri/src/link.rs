// Link, the pill `integration_link`: one keyboard and mouse for the computers
// the user paired. Pushing the pointer against the edge of the screen hands
// both to the computer beside it.
//
// The engine is the crate in ../link, which knows nothing of the app. This file
// is the app's side of it:
// - this computer's key lives in the keychain (`link-identity`), made the first
//   time the pill is turned on and never replaced because the keychain could
//   not be read once: the computers it is paired with know it by that key;
// - the paired computers are in link-peers.txt, in Ciel's configuration folder:
//   public fingerprints, a name, and what each may do. No webview writes it:
//   every change goes through a command here, one click each;
// - the engine runs while the pill is on and Ciel isn't paused, and what it
//   says (who is connected, which computer has the keyboard) goes to the
//   island.
//
// Pairing adds a computer and grants it nothing. Letting its keyboard and mouse
// control this computer is a separate switch in Settings, off until the user
// turns it on, and it takes effect at once.
//
// Nothing here runs on a timer while every paired computer is connected or
// none has an address: the engine waits on the network, and the system's input
// is watched only while the pill is on.

use std::collections::HashSet;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use ciel_link::identity::{Fingerprint, Identity};
use ciel_link::layout::{Layout, Machine, Rect};
use ciel_link::node::{Clipboard, Config, Known, Node, Notice};
use ciel_link::pairing;
use ciel_link::proto::{clean_name, ClipLimits, Edge};
use ciel_link::session::State as Holder;
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::sync::Notify;

use crate::i18n::{t, tf};
use crate::integrations::{IntegrationUpdate, PAUSED};
use crate::settings::Settings;
use crate::{log, secrets};

#[cfg(target_os = "macos")]
use ciel_link::os::macos as system;
#[cfg(windows)]
use ciel_link::os::windows as system;

pub const PILL_ID: &str = "integration_link";
pub const IDENTITY_KEY: &str = "link-identity";
/// Linked computers talk on this UDP port; pairing uses the next one, open only
/// while a pairing is under way.
pub const LINK_PORT: u16 = 47800;
pub const PAIR_PORT: u16 = 47801;

/// Whether this system has a back end: macOS and Windows for now.
const AVAILABLE: bool = cfg!(any(target_os = "macos", windows));

// ── The paired computers ──────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct Peer {
    pub fingerprint: Fingerprint,
    pub name: String,
    /// Its keyboard and mouse may control this computer.
    pub control: bool,
    /// The clipboard is shared with it: what is copied here goes there with
    /// the pointer, and what is copied there comes here with it.
    pub clipboard: bool,
    /// Which side of this computer it sits on, if the user said.
    pub side: Option<Edge>,
    /// Where to find it on the network, or empty: it then has to call this one.
    pub address: String,
}

fn side_name(side: Option<Edge>) -> &'static str {
    match side {
        None => "none",
        Some(Edge::Left) => "left",
        Some(Edge::Right) => "right",
        Some(Edge::Top) => "top",
        Some(Edge::Bottom) => "bottom",
    }
}

/// None for a word that names no side.
fn side_of(text: &str) -> Option<Option<Edge>> {
    Some(match text {
        "none" => None,
        "left" => Some(Edge::Left),
        "right" => Some(Edge::Right),
        "top" => Some(Edge::Top),
        "bottom" => Some(Edge::Bottom),
        _ => return None,
    })
}

/// An address as it may be stored: a host name or an IP address, with or
/// without a port. Empty stays empty; None for anything else.
pub fn clean_address(text: &str) -> Option<String> {
    let text = text.trim();
    let allowed = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '_' | '[' | ']');
    (text.len() <= 255 && text.chars().all(allowed)).then(|| text.to_string())
}

/// One computer per line: fingerprint, what it may do (1 for control plus 2
/// for the clipboard, so 0 to 3), side, address (- for none), name. A line that
/// does not parse pairs nobody, and a second line for the same computer is
/// ignored.
pub fn parse_peers(text: &str) -> Vec<Peer> {
    let mut peers: Vec<Peer> = Vec::new();
    for line in text.lines() {
        let mut parts = line.splitn(5, ' ');
        let (Some(fingerprint), Some(may), Some(side), Some(address)) = (parts.next(), parts.next(), parts.next(), parts.next()) else { continue };
        let Ok(fingerprint) = fingerprint.parse::<Fingerprint>() else { continue };
        let (control, clipboard) = match may {
            "0" => (false, false),
            "1" => (true, false),
            "2" => (false, true),
            "3" => (true, true),
            _ => continue,
        };
        let Some(side) = side_of(side) else { continue };
        let Some(address) = clean_address(if address == "-" { "" } else { address }) else { continue };
        if peers.iter().any(|p| p.fingerprint == fingerprint) {
            continue;
        }
        peers.push(Peer { fingerprint, name: clean_name(parts.next().unwrap_or("")), control, clipboard, side, address });
    }
    peers
}

pub fn peers_text(peers: &[Peer]) -> String {
    peers
        .iter()
        .map(|p| format!("{} {} {} {} {}\n", p.fingerprint, p.control as u8 | (p.clipboard as u8) << 1, side_name(p.side), if p.address.is_empty() { "-" } else { &p.address }, clean_name(&p.name)))
        .collect()
}

fn peers_path() -> PathBuf {
    crate::platform::config_dir().join("link-peers.txt")
}

fn load_peers() -> Vec<Peer> {
    parse_peers(&std::fs::read_to_string(peers_path()).unwrap_or_default())
}

fn save_peers(peers: &[Peer]) -> Result<(), String> {
    let path = peers_path();
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, peers_text(peers)).map_err(|e| e.to_string())
}

/// The engine's view of the paired computers: this one is machine 0 in the
/// middle, each paired computer is its line number, placed on its side.
fn machines(peers: &[Peer]) -> (Vec<Known>, Layout) {
    const SIZE: u32 = 1000;
    let mut layout = Layout::default();
    layout.place(0, Rect { x: 0, y: 0, width: SIZE, height: SIZE });
    let mut known = Vec::new();
    for (i, peer) in peers.iter().enumerate() {
        let machine = (i + 1) as Machine;
        known.push(Known { machine, fingerprint: peer.fingerprint, may_drive: peer.control, may_clip: peer.clipboard });
        let at = match peer.side {
            None => continue,
            Some(Edge::Left) => (-(SIZE as i32), 0),
            Some(Edge::Right) => (SIZE as i32, 0),
            Some(Edge::Top) => (0, -(SIZE as i32)),
            Some(Edge::Bottom) => (0, SIZE as i32),
        };
        layout.place(machine, Rect { x: at.0, y: at.1, width: SIZE, height: SIZE });
    }
    (known, layout)
}

/// The address with a port: the given one if it has none. An IPv6 address
/// has its port after its brackets, and gets brackets if it has none.
fn with_port(address: &str, port: u16) -> String {
    if address.starts_with('[') {
        return if address.contains("]:") { address.to_string() } else { format!("{address}:{port}") };
    }
    match address.matches(':').count() {
        0 => format!("{address}:{port}"),
        1 => address.to_string(),
        _ => format!("[{address}]:{port}"),
    }
}

/// The host of an address the user typed to pair, without the pairing port:
/// what the link will call later.
fn host_of(address: &str) -> String {
    address.strip_suffix(&format!(":{PAIR_PORT}")).unwrap_or(address).to_string()
}

// ── This computer's key ───────────────────────────────────────────────────────

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.is_ascii() {
        return None;
    }
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok()).collect()
}

/// The key as the keychain holds it: the certificate and the private key, in
/// hexadecimal, with a colon between. The same form as the ciel-link tool's.
fn identity_from(stored: &str) -> Option<Identity> {
    let (certificate, key) = stored.split_once(':')?;
    Some(Identity::from_der(unhex(certificate)?, unhex(key)?))
}

/// The key as the keychain gave it, kept for as long as Link is declared.
/// macOS asks for the password each time a program it does not know reads the
/// keychain, and pairing needs the key three times: read once, the question
/// comes once. The engine holds the same key in memory while it runs.
static STORED: Mutex<Option<String>> = Mutex::new(None);

/// This computer's key, made and stored on first use. A keychain that cannot
/// be read is an error, never a reason to make a new key: the paired computers
/// would no longer know this one.
fn identity(app: &AppHandle) -> Result<Identity, String> {
    let unreadable = || t("This computer's key could not be read from the keychain.");
    let mut stored = STORED.lock().unwrap();
    if let Some(known) = stored.as_deref().and_then(identity_from) {
        return Ok(known);
    }
    let read = secrets::read(IDENTITY_KEY);
    back_to_front(app);
    match read {
        Ok(Some(text)) => {
            let known = identity_from(&text).ok_or_else(unreadable)?;
            *stored = Some(text);
            Ok(known)
        }
        Ok(None) => {
            let made = Identity::generate();
            let text = format!("{}:{}", hex(made.certificate_der()), hex(made.private_key_der()));
            secrets::set(IDENTITY_KEY, &text).map_err(|e| {
                log::line(format!("link: the key could not be stored ({e})"));
                unreadable()
            })?;
            *stored = Some(text);
            Ok(made)
        }
        Err(e) => {
            log::line(format!("link: the keychain could not be read ({e})"));
            Err(unreadable())
        }
    }
}

/// The keychain's question takes the keyboard, and macOS hands it back to the
/// app that had it before Ciel, whose windows then cover Ciel's: Ciel has no
/// Dock icon to be found by. The window comes back in front if it was open.
#[cfg(target_os = "macos")]
fn back_to_front(app: &AppHandle) {
    use tauri::Manager;
    if let Some(win) = app.get_webview_window(crate::HUB_LABEL) {
        if win.is_visible().unwrap_or(false) {
            let _ = win.set_focus();
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn back_to_front(_app: &AppHandle) {}

fn machine_name() -> String {
    let name = sysinfo::System::host_name().unwrap_or_default();
    let name = clean_name(name.trim_end_matches(".local"));
    if name.is_empty() {
        "Ciel".into()
    } else {
        name
    }
}

/// This computer's address on the local network, to show while it waits for a
/// pairing call. Sends nothing: connecting a UDP socket only picks the route.
fn local_ip() -> Option<std::net::IpAddr> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    socket.local_addr().ok().map(|a| a.ip()).filter(|ip| !ip.is_unspecified())
}

// ── The running engine ────────────────────────────────────────────────────────

#[derive(Default)]
struct Live {
    node: Option<Node>,
    generation: u64,
    fingerprint: String,
    peers: Vec<Peer>,
    /// Why Link is not running, or what it cannot do.
    error: Option<String>,
    up: HashSet<Machine>,
    /// Which computer has the keyboard; None for this one.
    holder: Option<Holder>,
}

static LIVE: LazyLock<Mutex<Live>> = LazyLock::new(|| Mutex::new(Live::default()));
static GENERATION: AtomicU64 = AtomicU64::new(0);
/// Wakes the task that calls the paired computers: one went away, or Link stopped.
static REDIAL: LazyLock<Arc<Notify>> = LazyLock::new(|| Arc::new(Notify::new()));

/// Waits for something the async runtime has yet to do, such as an engine
/// just stopped letting go of its port. On one of the runtime's own threads a
/// plain sleep would hold up the very task waited for: a task woken from a
/// runtime thread is next in line on that thread, and no other thread takes
/// it. So the thread first hands its work to another one.
fn pause(time: Duration) {
    use tokio::runtime::{Handle, RuntimeFlavor};
    match Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == RuntimeFlavor::MultiThread => tokio::task::block_in_place(|| std::thread::sleep(time)),
        _ => std::thread::sleep(time),
    }
}

/// Runs `f` where the engine can open its sockets: inside the async runtime.
fn in_runtime<T>(f: impl FnOnce() -> T) -> T {
    if tokio::runtime::Handle::try_current().is_ok() {
        f()
    } else {
        tauri::async_runtime::block_on(async { f() })
    }
}

/// The most this computer takes from another's clipboard: the design's
/// defaults, to become settings.
const CLIP_LIMITS: ClipLimits = ClipLimits { text: 1 << 20, image: 32 << 20 };

/// This computer's clipboard, for the engine. It is read only when the pointer
/// goes to a computer the clipboard is shared with, and what the app that
/// copied it marked private is never handed over (ciel_link::os::board).
fn system_clipboard() -> Option<Clipboard> {
    #[cfg(any(target_os = "macos", windows))]
    return Some(Clipboard { board: Arc::new(ciel_link::os::board::SystemBoard), limits: CLIP_LIMITS });
    #[cfg(not(any(target_os = "macos", windows)))]
    None
}

#[cfg(any(target_os = "macos", windows))]
fn start_node(config: Config, known: Vec<Known>, layout: Layout) -> Result<(Node, UnboundedReceiver<Notice>), ciel_link::Error> {
    #[cfg(target_os = "macos")]
    let backend = system::MacBackend::new();
    #[cfg(windows)]
    let backend = system::WindowsBackend::new();
    Node::start(config, known, layout, backend)
}

#[cfg(not(any(target_os = "macos", windows)))]
fn start_node(_config: Config, _known: Vec<Known>, _layout: Layout) -> Result<(Node, UnboundedReceiver<Notice>), ciel_link::Error> {
    Err(ciel_link::Error::Protocol("no back end on this system"))
}

/// Starts watching this computer's own keyboard and pointer. False when the
/// system refuses (no Accessibility permission on macOS).
fn system_watch(node: &Node) -> bool {
    #[cfg(any(target_os = "macos", windows))]
    return match system::watch(node.input_sender()) {
        Ok(()) => true,
        Err(e) => {
            log::line(format!("link: this computer's input is not watched ({e})"));
            false
        }
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = node;
        false
    }
}

fn system_stop() {
    #[cfg(any(target_os = "macos", windows))]
    system::stop();
}

fn return_shortcut() -> &'static str {
    #[cfg(any(target_os = "macos", windows))]
    return system::RETURN_SHORTCUT;
    #[cfg(not(any(target_os = "macos", windows)))]
    ""
}

/// Starts or stops the engine to match the settings: on while the pill is
/// declared and Ciel isn't paused.
pub fn sync(app: &AppHandle, settings: &Settings) {
    let declared = settings.active_integrations.iter().any(|id| id == PILL_ID);
    let want = declared && AVAILABLE && !PAUSED.load(Ordering::Relaxed);
    {
        let mut live = LIVE.lock().unwrap();
        if want && live.node.is_some() {
            return;
        }
        if !want {
            let was_running = live.node.is_some();
            if was_running {
                stop(&mut live);
            }
            if !declared {
                *STORED.lock().unwrap() = None;
            }
            live.error = (declared && !AVAILABLE).then(|| t("Link does not work on Linux yet."));
            if !was_running && !declared {
                return;
            }
        }
    }
    if want {
        start(app);
    }
    report(app);
}

fn stop(live: &mut Live) {
    if let Some(node) = live.node.take() {
        node.stop();
    }
    system_stop();
    GENERATION.fetch_add(1, Ordering::SeqCst);
    *live = Live::default();
    REDIAL.notify_waiters();
}

/// Stops the engine and starts it again with the paired computers as they are
/// now on disk: their numbers in the engine are their lines in the file.
fn restart(app: &AppHandle, settings: &Settings) {
    stop(&mut LIVE.lock().unwrap());
    sync(app, settings);
}

fn start(app: &AppHandle) {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let peers = load_peers();
    // An engine just stopped lets go of the port a few milliseconds later
    // (measured in the engine's tests): a port still taken is tried again for
    // a second before it counts as another program's. The wait is `pause`:
    // after a pairing this runs on one of the runtime's threads.
    let mut tries = 0;
    let started = loop {
        let tried = identity(app).map_err(Ok).and_then(|identity| {
            let fingerprint = identity.fingerprint().to_string();
            let (known, layout) = machines(&peers);
            let config = Config { identity, name: machine_name(), me: 0, listen: SocketAddr::from(([0, 0, 0, 0], LINK_PORT)), allow_public: false, clipboard: system_clipboard() };
            in_runtime(|| start_node(config, known, layout)).map(|(node, notices)| (node, notices, fingerprint)).map_err(Err)
        });
        match tried {
            Ok(started) => break Ok(started),
            Err(Ok(said)) => break Err(said),
            Err(Err(e)) if port_taken(&e) && tries < 40 => {
                tries += 1;
                pause(Duration::from_millis(25));
            }
            Err(Err(e)) => break Err(describe(&e, LINK_PORT)),
        }
    };
    let mut live = LIVE.lock().unwrap();
    live.generation = generation;
    live.peers = peers.clone();
    let (node, mut notices, fingerprint) = match started {
        Ok(started) => started,
        Err(e) => {
            live.error = Some(e);
            return;
        }
    };
    if !system_watch(&node) {
        live.error = Some(t("Ciel needs the Accessibility permission to share this keyboard and mouse."));
    }
    live.node = Some(node);
    live.fingerprint = fingerprint;
    drop(live);

    // What the engine says: who is connected, and which computer has the keyboard.
    let listener = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(notice) = notices.recv().await {
            {
                let mut live = LIVE.lock().unwrap();
                if live.generation != generation {
                    break;
                }
                match notice {
                    Notice::PeerUp { machine, .. } => {
                        live.up.insert(machine);
                    }
                    Notice::PeerDown(machine) => {
                        live.up.remove(&machine);
                        REDIAL.notify_one();
                    }
                    Notice::State(Holder::Local) => live.holder = None,
                    Notice::State(holder) => live.holder = Some(holder),
                }
            }
            report(&listener);
        }
    });

    // Calls the paired computers that have an address, and again when one goes
    // away. Sleeps only while one of them is unreachable.
    let targets: Vec<(Machine, String)> = peers.iter().enumerate().filter(|(_, p)| !p.address.is_empty()).map(|(i, p)| ((i + 1) as Machine, with_port(&p.address, LINK_PORT))).collect();
    if targets.is_empty() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            let waiting = REDIAL.notified();
            let away: Vec<(Machine, String)> = {
                let live = LIVE.lock().unwrap();
                if live.generation != generation {
                    return;
                }
                targets.iter().filter(|(machine, _)| !live.up.contains(machine)).cloned().collect()
            };
            if away.is_empty() {
                waiting.await;
                continue;
            }
            for (machine, address) in away {
                let Some(addr) = tokio::net::lookup_host(&address).await.ok().and_then(|mut found| found.next()) else { continue };
                let live = LIVE.lock().unwrap();
                if live.generation != generation {
                    return;
                }
                if let Some(node) = &live.node {
                    node.connect(machine, addr);
                }
            }
            // A call takes up to five seconds to give up: no second one before that.
            tokio::time::sleep(Duration::from_secs(6)).await;
        }
    });
}

/// Why the engine or a pairing could not start, in words for the user.
fn port_taken(error: &ciel_link::Error) -> bool {
    matches!(error, ciel_link::Error::Io(e) if e.kind() == std::io::ErrorKind::AddrInUse)
}

fn describe(error: &ciel_link::Error, port: u16) -> String {
    log::line(format!("link: {error}"));
    match error {
        _ if port_taken(error) => tf("Port {port} is already in use", &[("port", &port.to_string())]),
        _ => t("Link could not start."),
    }
}

fn holder_words(live: &Live) -> (&'static str, Option<String>) {
    let name = |machine: Machine| live.peers.get((machine as usize).wrapping_sub(1)).map(|p| p.name.clone());
    match live.holder {
        None | Some(Holder::Local) => ("local", None),
        Some(Holder::Driving(machine)) => ("driving", name(machine)),
        Some(Holder::Driven(machine)) => ("driven", name(machine)),
    }
}

/// Sends the pill's state to the island.
fn report(app: &AppHandle) {
    let (data, error) = {
        let live = LIVE.lock().unwrap();
        let (state, with) = holder_words(&live);
        let peers: Vec<_> = live.peers.iter().enumerate().map(|(i, p)| json!({ "name": p.name, "up": live.up.contains(&((i + 1) as Machine)) })).collect();
        (json!({ "listening": live.node.is_some(), "state": state, "with": with, "peers": peers, "shortcut": return_shortcut() }), live.error.clone())
    };
    crate::integrations::emit(app, IntegrationUpdate { id: PILL_ID, data, error, event: None });
}

// ── What Settings shows and does ──────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkPeer {
    /// The computer's fingerprint: what the commands name it by.
    id: String,
    name: String,
    control: bool,
    clipboard: bool,
    side: &'static str,
    address: String,
    connected: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkInfo {
    /// False where Link has no back end yet (Linux).
    available: bool,
    listening: bool,
    port: u16,
    error: Option<String>,
    /// This computer's fingerprint, once Link has run; empty before.
    fingerprint: String,
    /// What brings the keyboard and pointer back to this computer.
    shortcut: &'static str,
    peers: Vec<LinkPeer>,
}

#[tauri::command]
pub fn link_info() -> LinkInfo {
    let live = LIVE.lock().unwrap();
    // The file, not the engine's copy: Settings shows the paired computers
    // while the pill is off too.
    let peers = load_peers();
    let running = live.node.is_some();
    LinkInfo {
        available: AVAILABLE,
        listening: running,
        port: LINK_PORT,
        error: live.error.clone(),
        fingerprint: live.fingerprint.clone(),
        shortcut: return_shortcut(),
        peers: peers
            .iter()
            .enumerate()
            .map(|(i, p)| LinkPeer { id: p.fingerprint.to_string(), name: p.name.clone(), control: p.control, clipboard: p.clipboard, side: side_name(p.side), address: p.address.clone(), connected: running && live.up.contains(&((i + 1) as Machine)) })
            .collect(),
    }
}

/// Changes one paired computer: whether its keyboard and mouse may control
/// this computer, whether the clipboard is shared with it, which side it sits
/// on, where to find it. Each is one click in Settings. A side given to one
/// computer is taken from another that had it.
#[tauri::command]
pub fn link_peer_update(app: AppHandle, shared: tauri::State<crate::Shared>, id: String, control: Option<bool>, clipboard: Option<bool>, side: Option<String>, address: Option<String>) -> bool {
    let Ok(fingerprint) = id.parse::<Fingerprint>() else { return false };
    let mut peers = load_peers();
    let Some(at) = peers.iter().position(|p| p.fingerprint == fingerprint) else { return false };
    if let Some(control) = control {
        peers[at].control = control;
    }
    if let Some(clipboard) = clipboard {
        peers[at].clipboard = clipboard;
    }
    if let Some(side) = side {
        let Some(side) = side_of(&side) else { return false };
        if side.is_some() {
            peers.iter_mut().filter(|p| p.side == side).for_each(|p| p.side = None);
        }
        peers[at].side = side;
    }
    if let Some(address) = address {
        let Some(address) = clean_address(&address) else { return false };
        peers[at].address = address;
    }
    if let Err(e) = save_peers(&peers) {
        log::line(format!("link: the paired computers could not be saved ({e})"));
        return false;
    }
    let settings = shared.settings.lock().unwrap().clone();
    restart(&app, &settings);
    true
}

/// Forgets a paired computer: it is refused from the next moment on.
#[tauri::command]
pub fn link_unpair(app: AppHandle, shared: tauri::State<crate::Shared>, id: String) -> bool {
    let Ok(fingerprint) = id.parse::<Fingerprint>() else { return false };
    let mut peers = load_peers();
    let before = peers.len();
    peers.retain(|p| p.fingerprint != fingerprint);
    if peers.len() == before || save_peers(&peers).is_err() {
        return false;
    }
    let settings = shared.settings.lock().unwrap().clone();
    restart(&app, &settings);
    true
}

// ── Pairing ───────────────────────────────────────────────────────────────────

/// A pairing that has reached the digits and waits for the user's answer, with
/// where the other computer is.
static OFFER: LazyLock<Mutex<Option<(pairing::Offer, String)>>> = LazyLock::new(|| Mutex::new(None));
/// Ends the pairing under way, if any: a new one started, or the user cancelled.
static PAIRING: LazyLock<Mutex<Arc<Notify>>> = LazyLock::new(|| Mutex::new(Arc::new(Notify::new())));

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PairingStep {
    /// "code": compare the digits; "paired": done; "failed": not paired.
    stage: &'static str,
    code: Option<String>,
    name: Option<String>,
    error: Option<String>,
}

fn pairing_step(app: &AppHandle, stage: &'static str, code: Option<String>, name: Option<String>, error: Option<String>) {
    let _ = app.emit("link-pairing", PairingStep { stage, code, name, error });
}

/// `doing` is for the log alone: which half of a pairing went wrong.
fn pairing_failed(app: &AppHandle, doing: &str, error: &ciel_link::Error) {
    log::line(format!("link: pairing failed while {doing} ({error})"));
    let words = match error {
        _ if port_taken(error) => tf("Port {port} is already in use", &[("port", &PAIR_PORT.to_string())]),
        ciel_link::Error::Rejected => t("One of the two computers said no."),
        ciel_link::Error::Timeout | ciel_link::Error::Connect(_) => t("The other computer did not answer."),
        _ => t("The pairing did not go through."),
    };
    pairing_step(app, "failed", None, None, Some(words));
}

/// Ends any pairing under way and returns what ends the new one. The offer
/// goes while PAIRING is held, as `offered` stores one: an offer that arrives
/// as its pairing ends is either dropped here or never stored.
fn new_pairing() -> Arc<Notify> {
    let mut current = PAIRING.lock().unwrap();
    *OFFER.lock().unwrap() = None;
    current.notify_waiters();
    *current = Arc::new(Notify::new());
    current.clone()
}

/// Returns once the pairing `mine` belongs to is no longer the one under way:
/// another began, or the user cancelled. Every wait of a pairing races this,
/// so that none outlives it holding the pairing socket.
async fn over(mine: Arc<Notify>) {
    // Asked for before the look: a pairing ended in between is not missed.
    let told = mine.notified();
    if !Arc::ptr_eq(&mine, &PAIRING.lock().unwrap()) {
        return;
    }
    told.await
}

/// The digits are on the screen. They stay there for as long as an answer is
/// waited for anywhere else, no longer: an offer nobody answers would keep
/// the pairing socket open.
fn offered(app: &AppHandle, offer: pairing::Offer, address: String, mine: Arc<Notify>) {
    let (code, name) = (offer.code_text(), offer.peer_name.clone());
    {
        // Cancelled, or another pairing begun, while the exchange finished:
        // the offer is dropped, and no digits come up.
        let current = PAIRING.lock().unwrap();
        if !Arc::ptr_eq(&mine, &current) {
            return;
        }
        *OFFER.lock().unwrap() = Some((offer, address));
    }
    pairing_step(app, "code", Some(code), Some(name), None);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::select! {
            _ = tokio::time::sleep(pairing::ANSWER_TIMEOUT) => {
                let unanswered = Arc::ptr_eq(&mine, &PAIRING.lock().unwrap()) && OFFER.lock().unwrap().take().is_some();
                if unanswered {
                    pairing_failed(&app, "showing the digits", &ciel_link::Error::Timeout);
                }
            }
            _ = over(mine.clone()) => {}
        }
    });
}

/// Opens the pairing socket. The socket of a pairing just ended lets go once
/// its connection has closed, which takes a few seconds when the other
/// computer went silent: a port still taken is tried again for that long.
async fn pairing_socket(identity: &Identity) -> Result<pairing::Socket, ciel_link::Error> {
    let mut tries = 0;
    loop {
        match pairing::listener(identity, SocketAddr::from(([0, 0, 0, 0], PAIR_PORT))) {
            Ok(opened) => return Ok(opened),
            Err(e) if port_taken(&e) && tries < 80 => {
                tries += 1;
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            Err(e) => return Err(e),
        }
    }
}

/// Waits two minutes for another computer to call. Returns this computer's
/// address, to type on the other one.
#[tauri::command]
pub fn link_pair_listen(app: AppHandle) -> Result<String, String> {
    if !AVAILABLE {
        return Err(t("Link does not work on Linux yet."));
    }
    let identity = identity(&app)?;
    let mine = new_pairing();
    let name = machine_name();
    tauri::async_runtime::spawn(async move {
        let waiting = async {
            let socket = pairing_socket(&identity).await?;
            // Given up after two minutes, the wait closes its socket.
            tokio::time::timeout(pairing::ANSWER_TIMEOUT, pairing::receive(&socket, &identity, &name)).await.unwrap_or(Err(ciel_link::Error::Timeout))
        };
        tokio::select! {
            got = waiting => match got {
                Ok(offer) => {
                    let address = offer.remote_address().ip().to_string();
                    offered(&app, offer, address, mine.clone());
                }
                Err(e) => pairing_failed(&app, "waiting for a call", &e),
            },
            _ = over(mine.clone()) => {}
        }
    });
    Ok(match local_ip() {
        Some(ip) => ip.to_string(),
        None => machine_name(),
    })
}

/// Calls a computer that is waiting for a pairing.
#[tauri::command]
pub fn link_pair_call(app: AppHandle, address: String) -> Result<(), String> {
    if !AVAILABLE {
        return Err(t("Link does not work on Linux yet."));
    }
    let address = clean_address(&address).filter(|a| !a.is_empty()).ok_or_else(|| t("Enter the other computer's address."))?;
    let identity = identity(&app)?;
    let mine = new_pairing();
    let name = machine_name();
    tauri::async_runtime::spawn(async move {
        let call = async {
            let addr = tokio::net::lookup_host(with_port(&address, PAIR_PORT)).await.ok().and_then(|mut found| found.next()).ok_or(ciel_link::Error::Connect("no such address".into()))?;
            pairing::call(&identity, addr, &name).await
        };
        tokio::select! {
            got = call => match got {
                Ok(offer) => offered(&app, offer, host_of(&address), mine.clone()),
                Err(e) => pairing_failed(&app, "calling", &e),
            },
            _ = over(mine.clone()) => {}
        }
    });
    Ok(())
}

/// The user's answer, raced against the end of its pairing. None when the
/// pairing ended first: the offer goes with the wait, which the other computer
/// sees as a no. A yes waits up to two minutes for the other computer's own.
async fn answered(offer: pairing::Offer, accept: bool, mine: Arc<Notify>) -> Option<Result<ciel_link::identity::Peer, ciel_link::Error>> {
    tokio::select! {
        got = offer.answer(accept) => Some(got),
        _ = over(mine) => None,
    }
}

/// The user's answer to the digits. Only a yes here and a yes on the other
/// computer pair them, and the new computer starts with no permission.
#[tauri::command]
pub fn link_pair_answer(app: AppHandle, shared: tauri::State<crate::Shared>, accept: bool) {
    // The offer and the pairing it belongs to, taken together.
    let (offer, address, mine) = {
        let current = PAIRING.lock().unwrap();
        let Some((offer, address)) = OFFER.lock().unwrap().take() else { return };
        (offer, address, current.clone())
    };
    let settings = shared.settings.lock().unwrap().clone();
    tauri::async_runtime::spawn(async move {
        match answered(offer, accept, mine).await {
            None => {}
            Some(Ok(paired)) => {
                let mut peers = load_peers();
                let name = clean_name(&paired.name);
                match peers.iter_mut().find(|p| p.fingerprint == paired.fingerprint) {
                    // Paired again: its name and address are refreshed, what it may do is kept.
                    Some(known) => {
                        known.name = name.clone();
                        known.address = address;
                    }
                    None => peers.push(Peer { fingerprint: paired.fingerprint, name: name.clone(), control: false, clipboard: false, side: None, address }),
                }
                if let Err(e) = save_peers(&peers) {
                    log::line(format!("link: the paired computers could not be saved ({e})"));
                    pairing_step(&app, "failed", None, None, Some(t("The pairing did not go through.")));
                    return;
                }
                pairing_step(&app, "paired", None, Some(name), None);
                restart(&app, &settings);
            }
            Some(Err(e)) => pairing_failed(&app, "answering", &e),
        }
    });
}

/// Ends the pairing under way: the socket closes, and an offer on the screen
/// or an answer still waited for is dropped, which the other computer sees as
/// a no.
#[tauri::command]
pub fn link_pair_cancel() {
    new_pairing();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn peer(name: &str) -> Peer {
        Peer { fingerprint: Identity::generate().fingerprint(), name: name.into(), control: false, clipboard: false, side: None, address: String::new() }
    }

    /// What happened on Windows after the first pairing from Settings: the
    /// engine was stopped and started again from a task of the runtime, the
    /// wait for its port slept on that thread, and the engine, which stops on
    /// a message, never ran: "port in use" after forty tries.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_wait_on_a_runtime_thread_lets_what_it_woke_run() {
        use std::sync::atomic::AtomicBool;
        let waits = tokio::spawn(async {
            let (stop, mut stopped) = tokio::sync::mpsc::unbounded_channel::<()>();
            let gone = Arc::new(AtomicBool::new(false));
            let flag = gone.clone();
            tokio::spawn(async move {
                stopped.recv().await;
                flag.store(true, Ordering::SeqCst);
            });
            // The task is waiting for its message, as a running engine is.
            tokio::time::sleep(Duration::from_millis(20)).await;
            stop.send(()).unwrap();
            let mut waits = 0;
            while !gone.load(Ordering::SeqCst) && waits < 40 {
                waits += 1;
                pause(Duration::from_millis(5));
            }
            waits
        })
        .await
        .unwrap();
        assert!(waits < 40, "the stopped task never ran while its stopper waited");
    }

    /// What made pairing fail several times in a row between a Mac and a PC:
    /// a yes on one computer waited two minutes for the other's, nothing could
    /// end that wait, and it held the pairing socket, so the next "wait for the
    /// other computer" found the port taken and the other's calls went unanswered.
    #[tokio::test]
    async fn a_yes_that_waits_for_the_other_computer_ends_with_its_pairing() {
        let (a, b) = (Identity::generate(), Identity::generate());
        let socket = pairing::listener(&a, "127.0.0.1:0".parse().unwrap()).unwrap();
        let addr = socket.local_addr().unwrap();
        let (here, there) = tokio::join!(pairing::receive(&socket, &a, "Bureau"), pairing::call(&b, addr, "Portable"));
        // The other computer's digits stay on its screen, unanswered.
        let (here, _there) = (here.unwrap(), there.unwrap());
        drop(socket);

        let waiting = tokio::spawn(answered(here, true, new_pairing()));
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert!(!waiting.is_finished(), "a yes waits for the other computer's");

        // Cancel, or another pairing begun.
        new_pairing();
        let got = tokio::time::timeout(Duration::from_secs(2), waiting).await.expect("the wait outlived its pairing").unwrap();
        assert!(got.is_none());
        let since = std::time::Instant::now();
        while std::net::UdpSocket::bind(addr).is_err() {
            assert!(since.elapsed() < Duration::from_secs(4), "the pairing port stayed taken");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    #[test]
    fn the_paired_computers_read_back_from_their_file() {
        let mut a = peer("PC du salon");
        a.control = true;
        a.side = Some(Edge::Right);
        a.address = "192.168.1.20".into();
        let mut b = peer("");
        b.clipboard = true;
        b.side = Some(Edge::Top);
        b.address = "[fd00::2]:47800".into();
        let mut c = peer("Portable de Théo");
        c.control = true;
        c.clipboard = true;
        let peers = vec![a, b, c];
        assert_eq!(parse_peers(&peers_text(&peers)), peers);
        // A file written before the clipboard existed: 1 was control alone.
        let old = format!("{} 1 right 192.168.1.20 PC du salon\n", peers[0].fingerprint);
        assert_eq!(parse_peers(&old), vec![peers[0].clone()]);
    }

    #[test]
    fn a_line_that_does_not_parse_pairs_nobody() {
        let good = peer("Bureau");
        let fp = good.fingerprint;
        let text = format!(
            "{fp} 0 none - Bureau\nnot a line\n{fp} 1 left 10.0.0.2 the same computer, a second time\nabcd 1 none - short fingerprint\n{} 4 none - what it may do is not a number this version knows\n{} 1 sideways - no such side\n{} 1 left bad/address name\n",
            peer("x").fingerprint,
            peer("y").fingerprint,
            peer("z").fingerprint
        );
        // Only the first line: and it grants nothing, whatever the second says.
        assert_eq!(parse_peers(&text), vec![good]);
    }

    #[test]
    fn pairing_alone_lets_a_computer_do_nothing() {
        let peers = vec![peer("a"), peer("b")];
        let (known, layout) = machines(&peers);
        assert_eq!(known.len(), 2);
        assert!(known.iter().all(|k| !k.may_drive && !k.may_clip));
        // Neither has a side: no edge of this computer leads anywhere.
        assert_eq!(layout.exits(0), 0);
    }

    #[test]
    fn each_computer_is_its_line_number_on_the_side_the_user_gave() {
        let mut right = peer("right");
        right.side = Some(Edge::Right);
        right.control = true;
        let nowhere = peer("nowhere");
        let mut above = peer("above");
        above.side = Some(Edge::Top);
        let (known, layout) = machines(&[right.clone(), nowhere, above]);
        assert_eq!(known.iter().map(|k| (k.machine, k.may_drive)).collect::<Vec<_>>(), [(1, true), (2, false), (3, false)]);
        assert_eq!(known[0].fingerprint, right.fingerprint);
        assert_eq!(layout.cross(0, Edge::Right, 100).map(|c| (c.to, c.edge)), Some((1, Edge::Left)));
        assert_eq!(layout.cross(0, Edge::Top, 100).map(|c| (c.to, c.edge)), Some((3, Edge::Bottom)));
        assert_eq!(layout.cross(0, Edge::Left, 100), None);
        assert_eq!(layout.exits(0), Edge::Right.bit() | Edge::Top.bit());
    }

    #[test]
    fn an_address_gets_the_port_it_lacks() {
        assert_eq!(with_port("192.168.1.20", 47800), "192.168.1.20:47800");
        assert_eq!(with_port("192.168.1.20:5000", 47800), "192.168.1.20:5000");
        assert_eq!(with_port("bureau.local", 47800), "bureau.local:47800");
        assert_eq!(with_port("[fd00::2]", 47800), "[fd00::2]:47800");
        assert_eq!(with_port("[fd00::2]:5000", 47800), "[fd00::2]:5000");
        assert_eq!(with_port("fd00::2", 47800), "[fd00::2]:47800");
        assert_eq!(host_of("192.168.1.20:47801"), "192.168.1.20");
        assert_eq!(host_of("192.168.1.20"), "192.168.1.20");
        assert_eq!(host_of("192.168.1.20:5000"), "192.168.1.20:5000");
    }

    #[test]
    fn an_address_is_a_host_and_nothing_else() {
        assert_eq!(clean_address("  192.168.1.20 "), Some("192.168.1.20".into()));
        assert_eq!(clean_address(""), Some(String::new()));
        assert_eq!(clean_address("bureau.local:47800"), Some("bureau.local:47800".into()));
        for bad in ["a b", "http://x/", "x;rm", "é.local", &"a".repeat(256)] {
            assert_eq!(clean_address(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_key_reads_back_from_what_the_keychain_holds() {
        let made = Identity::generate();
        let stored = format!("{}:{}", hex(made.certificate_der()), hex(made.private_key_der()));
        assert_eq!(identity_from(&stored).map(|i| i.fingerprint()), Some(made.fingerprint()));
        for bad in ["", "abc", "zz:zz", "ab", &stored[1..], "é:é"] {
            assert!(identity_from(bad).is_none(), "{bad}");
        }
        assert_eq!(unhex("00ff10"), Some(vec![0, 255, 16]));
    }

    #[test]
    fn the_words_for_a_side_go_both_ways() {
        for side in [None, Some(Edge::Left), Some(Edge::Right), Some(Edge::Top), Some(Edge::Bottom)] {
            assert_eq!(side_of(side_name(side)), Some(side));
        }
        assert_eq!(side_of("up"), None);
    }
}
