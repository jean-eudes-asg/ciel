// Ciel Link from a terminal: pair two machines, say which may drive this one,
// and run the link. For trying the engine before the app has a page for it.
//
//   ciel-link id                         this machine's fingerprint
//   ciel-link pair listen [port]         wait for another machine to call
//   ciel-link pair call <host:port>      call a machine that is waiting
//   ciel-link peers                      the paired machines, numbered
//   ciel-link allow <n> | deny <n>       may machine n drive this one?
//   ciel-link unpair <n>
//   ciel-link run [--port P] [--connect <n>@<host:port>:<left|right|top|bottom>]...
//                 [--place <n>:<left|right|top|bottom>]... [--seconds S] [--public] [--dry]
//
// --connect dials machine n and puts it on that side of this one. --place only
// puts it there, for a machine that dials this one instead.
//
// The key lives in the system keychain, where the app will look for it. The
// list of paired machines is public fingerprints, in a file in the user's
// configuration folder.

use std::collections::HashSet;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use ciel_link::identity::{Identity, Permissions, TrustList};
use ciel_link::layout::{Layout, Machine, Rect};
use ciel_link::node::{Backend, Clipboard, Config, Known, Node, Notice};
use ciel_link::pairing;
use ciel_link::proto::{ClipLimits, Edge};
use ciel_link::session::{Inject, State};

#[cfg(target_os = "macos")]
use ciel_link::os::macos as system;
#[cfg(windows)]
use ciel_link::os::windows as system;

/// The app's keychain service (src-tauri/src/secrets.rs) and the entry the
/// design gives Link.
const SERVICE: &str = "io.github.jeaneudesasg.ciel";
const ENTRY: &str = "link-identity";
const LINK_PORT: u16 = 47800;
const PAIR_PORT: u16 = 47801;
/// How long `run` lasts by default on a machine that can withhold its own
/// input: a first try that goes wrong ends by itself.
const DEFAULT_LIMIT: u64 = 120;

type Failure = String;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    let text = text.as_bytes();
    if !text.len().is_multiple_of(2) {
        return None;
    }
    text.chunks(2).map(|pair| u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()).collect()
}

/// This machine's key from the keychain, made and stored on first use.
fn identity() -> Result<Identity, Failure> {
    let entry = keyring::Entry::new(SERVICE, ENTRY).map_err(|e| format!("the keychain is not available: {e}"))?;
    match entry.get_password() {
        Ok(stored) => {
            let (certificate, key) = stored.split_once(':').ok_or("the key in the keychain is not in the expected form")?;
            match (unhex(certificate), unhex(key)) {
                (Some(certificate), Some(key)) => Ok(Identity::from_der(certificate, key)),
                _ => Err("the key in the keychain is not in the expected form".into()),
            }
        }
        Err(keyring::Error::NoEntry) => {
            let made = Identity::generate();
            entry
                .set_password(&format!("{}:{}", hex(made.certificate_der()), hex(made.private_key_der())))
                .map_err(|e| format!("could not store the new key in the keychain: {e}"))?;
            Ok(made)
        }
        Err(e) => Err(format!("could not read the keychain: {e}")),
    }
}

fn peers_file() -> PathBuf {
    if let Some(path) = std::env::var_os("CIEL_LINK_PEERS") {
        return path.into();
    }
    let base = if cfg!(windows) { std::env::var_os("APPDATA").map(PathBuf::from) } else { std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")) };
    base.unwrap_or_else(|| PathBuf::from(".")).join("ciel-link").join("peers.txt")
}

fn load_peers() -> TrustList {
    TrustList::from_text(&std::fs::read_to_string(peers_file()).unwrap_or_default())
}

fn save_peers(list: &TrustList) -> Result<(), Failure> {
    let path = peers_file();
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder).map_err(|e| format!("{}: {e}", folder.display()))?;
    }
    std::fs::write(&path, list.to_text()).map_err(|e| format!("{}: {e}", path.display()))
}

fn my_name() -> String {
    let from_system = std::process::Command::new("hostname").output().ok().and_then(|o| String::from_utf8(o.stdout).ok());
    let name = from_system.unwrap_or_default().trim().trim_end_matches(".local").to_string();
    if name.is_empty() {
        "a machine".into()
    } else {
        name
    }
}

async fn resolve(target: &str) -> Result<SocketAddr, Failure> {
    tokio::net::lookup_host(target).await.ok().and_then(|mut found| found.next()).ok_or(format!("no address for {target} (expected host:port)"))
}

fn print_peers(list: &TrustList) {
    if list.peers().is_empty() {
        println!("No paired machine. Pair one with: ciel-link pair listen   (and on the other: ciel-link pair call <address>:{PAIR_PORT})");
    }
    for (i, peer) in list.peers().iter().enumerate() {
        let may = if peer.permissions.has(Permissions::CONTROL) { "may drive this machine" } else { "may not drive this machine" };
        let clip = if peer.permissions.has(Permissions::CLIPBOARD) { ", shares the clipboard" } else { "" };
        let fingerprint = peer.fingerprint.to_string();
        println!("{}  {}  {}…  {may}{clip}", i + 1, peer.name, &fingerprint[..16]);
    }
}

/// The machine with number `n` in `peers`, counted from 1.
fn numbered(list: &TrustList, n: Option<&String>) -> Result<ciel_link::identity::Peer, Failure> {
    let n: usize = n.and_then(|n| n.parse().ok()).ok_or("give the machine's number, as `ciel-link peers` shows it")?;
    list.peers().get(n.wrapping_sub(1)).cloned().ok_or(format!("there is no machine {n}"))
}

/// Shows the digits, asks, answers, and adds the machine if both said yes.
async fn confirm(offer: pairing::Offer) -> Result<(), Failure> {
    println!("\nThe other machine calls itself \"{}\".", offer.peer_name);
    println!("Both screens must show the same number:\n\n    {}\n", offer.code_text());
    println!("Is it the same on the other machine? [y/N]");
    let answer = tokio::task::spawn_blocking(|| {
        let mut line = String::new();
        let _ = std::io::stdin().read_line(&mut line);
        matches!(line.trim(), "y" | "Y" | "yes")
    })
    .await
    .unwrap_or(false);
    match offer.answer(answer).await {
        Ok(peer) => {
            let mut list = load_peers();
            list.pair(peer.fingerprint, &peer.name);
            save_peers(&list)?;
            let n = list.peers().iter().position(|p| p.fingerprint == peer.fingerprint).map_or(0, |i| i + 1);
            println!("Paired with \"{}\" as machine {n}. It may not drive this machine until you say so: ciel-link allow {n}", peer.name);
            Ok(())
        }
        Err(ciel_link::Error::Rejected) => Err("Not paired: one side said no.".into()),
        Err(e) => Err(format!("Not paired: {e}")),
    }
}

/// A back end that only says what it was asked to do: for a machine with no
/// back end of its own yet, and for `--dry`.
struct Console {
    moves: u32,
}

impl Backend for Console {
    fn capture(&mut self, on: bool, pointer: Option<(Edge, u16)>) {
        println!("  [would {} this machine's input{}]", if on { "withhold" } else { "give back" }, pointer.map(|(e, a)| format!(", pointer back at {e:?} {a}")).unwrap_or_default());
    }

    fn inject(&mut self, what: Inject) {
        match what {
            Inject::Motion { .. } => {
                self.moves += 1;
                if self.moves % 50 == 1 {
                    println!("  [would move the pointer: {} movements so far]", self.moves);
                }
            }
            other => println!("  [would do: {other:?}]"),
        }
    }
}

struct Target {
    machine: Machine,
    /// None for a machine that is only placed: it dials this one.
    addr: Option<SocketAddr>,
    side: Edge,
}

fn side(text: &str) -> Option<Edge> {
    Some(match text {
        "left" => Edge::Left,
        "right" => Edge::Right,
        "top" => Edge::Top,
        "bottom" => Edge::Bottom,
        _ => return None,
    })
}

fn machine_number(text: &str, list: &TrustList) -> Result<Machine, Failure> {
    match text.parse::<usize>() {
        Ok(n) if n >= 1 && n <= list.peers().len() => Ok(n as Machine),
        _ => Err(format!("there is no machine {text}: see `ciel-link peers`")),
    }
}

fn parse_place(text: &str, list: &TrustList) -> Result<Target, Failure> {
    let form = "--place takes <n>:<left|right|top|bottom>";
    let (n, where_) = text.split_once(':').ok_or(form)?;
    Ok(Target { machine: machine_number(n, list)?, addr: None, side: side(where_).ok_or(form)? })
}

async fn parse_target(text: &str, list: &TrustList) -> Result<Target, Failure> {
    let form = "--connect takes <n>@<host:port>:<left|right|top|bottom>";
    let (n, rest) = text.split_once('@').ok_or(form)?;
    let (address, where_) = rest.rsplit_once(':').ok_or(form)?;
    let side = side(where_).ok_or(form)?;
    Ok(Target { machine: machine_number(n, list)?, addr: Some(resolve(address).await?), side })
}

fn value<'a>(args: &'a [String], name: &str) -> Option<&'a String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1))
}

async fn run(args: &[String]) -> Result<(), Failure> {
    let list = load_peers();
    let identity = identity()?;
    let fingerprint = identity.fingerprint();
    let port: u16 = value(args, "--port").map(|p| p.parse().map_err(|_| "--port takes a number")).transpose()?.unwrap_or(LINK_PORT);
    let dry = args.iter().any(|a| a == "--dry");

    let mut targets = Vec::new();
    for (i, arg) in args.iter().enumerate() {
        if arg == "--connect" {
            targets.push(parse_target(args.get(i + 1).ok_or("--connect needs a value")?, &list).await?);
        }
        if arg == "--place" {
            targets.push(parse_place(args.get(i + 1).ok_or("--place needs a value")?, &list)?);
        }
    }

    // This machine in the middle; each machine it connects to on the side given.
    const SIZE: u32 = 1000;
    let mut layout = Layout::default();
    layout.place(0, Rect { x: 0, y: 0, width: SIZE, height: SIZE });
    for target in &targets {
        let (x, y) = match target.side {
            Edge::Left => (-(SIZE as i32), 0),
            Edge::Right => (SIZE as i32, 0),
            Edge::Top => (0, -(SIZE as i32)),
            Edge::Bottom => (0, SIZE as i32),
        };
        layout.place(target.machine, Rect { x, y, width: SIZE, height: SIZE });
    }
    let known: Vec<Known> = list
        .peers()
        .iter()
        .enumerate()
        .map(|(i, p)| Known { machine: (i + 1) as Machine, fingerprint: p.fingerprint, may_drive: p.permissions.has(Permissions::CONTROL), may_clip: p.permissions.has(Permissions::CLIPBOARD) })
        .collect();
    let real = cfg!(any(target_os = "macos", windows)) && !dry;
    // The clipboard follows the pointer to the machines given the permission
    // (`allow <n> clipboard`); a dry run leaves this machine's alone.
    let clipboard = if real { system_clipboard() } else { None };
    let config = Config { identity, name: my_name(), me: 0, listen: SocketAddr::from(([0, 0, 0, 0], port)), allow_public: args.iter().any(|a| a == "--public"), clipboard };

    let (node, mut notices) = start(config, known, layout, real).map_err(|e| format!("could not start: {e}"))?;
    println!("This machine: {fingerprint}");
    println!("Listening on UDP {port}. {} paired machine(s).", list.peers().len());

    #[cfg_attr(not(any(target_os = "macos", windows)), allow(unused_mut))]
    let mut can_withhold = false;
    #[cfg(any(target_os = "macos", windows))]
    if real {
        let (watching, injecting) = system::permissions();
        match system::watch(node.input_sender()) {
            Ok(()) => {
                can_withhold = true;
                println!("Watching this machine's keyboard and pointer. {} brings them back here at any time.", system::RETURN_SHORTCUT);
            }
            Err(e) => println!("This machine's own input is not watched ({e}). It can still be driven by another machine."),
        }
        if !injecting {
            println!("The system says this program may not inject input (permission to watch: {}): another machine's keys and pointer will not act here.", if watching { "granted" } else { "not granted" });
        }
    }
    if !real {
        println!("No system back end here{}: what would be done is only printed.", if dry { " (--dry)" } else { " yet" });
    }

    let limit = match value(args, "--seconds").map(|s| s.parse::<u64>().map_err(|_| "--seconds takes a number")).transpose()? {
        Some(0) => None,
        Some(seconds) => Some(seconds),
        None if can_withhold && !targets.is_empty() => Some(DEFAULT_LIMIT),
        None => None,
    };
    match limit {
        Some(seconds) => println!("Stops by itself after {seconds} seconds (--seconds 0 for no limit). Ctrl+C stops it too."),
        None => println!("Ctrl+C stops it."),
    }
    let deadline = limit.map(|s| tokio::time::Instant::now() + Duration::from_secs(s));

    let mut up: HashSet<Machine> = HashSet::new();
    // When each machine was last dialed: a call takes up to five seconds to give
    // up, and dialing again before that would replace a call still going through.
    let mut dialed: std::collections::HashMap<Machine, Instant> = std::collections::HashMap::new();
    let mut retry = tokio::time::interval(Duration::from_secs(3));
    let started = Instant::now();
    // CIEL_LINK_TRACE=1 prints the back end's counts whenever they change.
    let tracing = std::env::var_os("CIEL_LINK_TRACE").is_some();
    let mut traced = String::new();
    loop {
        tokio::select! {
            Some(notice) = notices.recv() => match notice {
                Notice::PeerUp { machine, name } => {
                    up.insert(machine);
                    println!("[{:>4}s] connected: machine {machine}, \"{name}\"", started.elapsed().as_secs());
                }
                Notice::PeerDown(machine) => {
                    up.remove(&machine);
                    // A link that just dropped is dialed again at the next try.
                    dialed.remove(&machine);
                    println!("[{:>4}s] disconnected: machine {machine}", started.elapsed().as_secs());
                }
                Notice::State(State::Local) => println!("[{:>4}s] the keyboard and pointer are on this machine", started.elapsed().as_secs()),
                Notice::State(State::Driving(machine)) => println!("[{:>4}s] this machine's keyboard and pointer now drive machine {machine}", started.elapsed().as_secs()),
                Notice::State(State::Driven(machine)) => println!("[{:>4}s] machine {machine} now drives this machine", started.elapsed().as_secs()),
            },
            _ = retry.tick() => {
                #[cfg(any(target_os = "macos", windows))]
                if tracing && real {
                    let now = system::trace();
                    if now != traced {
                        println!("[{:>4}s] trace: {now}", started.elapsed().as_secs());
                        traced = now;
                    }
                }
                for target in targets.iter().filter(|t| !up.contains(&t.machine)) {
                    let in_flight = dialed.get(&target.machine).is_some_and(|at| at.elapsed() < Duration::from_secs(6));
                    if let (Some(addr), false) = (target.addr, in_flight) {
                        dialed.insert(target.machine, Instant::now());
                        node.connect(target.machine, addr);
                    }
                }
            }
            _ = tokio::signal::ctrl_c() => break,
            _ = async { tokio::time::sleep_until(deadline.unwrap()).await }, if deadline.is_some() => {
                println!("Time limit reached.");
                break;
            }
        }
    }
    let _ = (tracing, &traced);
    node.stop();
    // Long enough for the loop to give this machine its input back.
    tokio::time::sleep(Duration::from_millis(300)).await;
    Ok(())
}

fn start(config: Config, known: Vec<Known>, layout: Layout, real: bool) -> Result<(Node, tokio::sync::mpsc::UnboundedReceiver<Notice>), ciel_link::Error> {
    #[cfg(target_os = "macos")]
    if real {
        return Node::start(config, known, layout, system::MacBackend::new());
    }
    #[cfg(windows)]
    if real {
        return Node::start(config, known, layout, system::WindowsBackend::new());
    }
    let _ = real;
    Node::start(config, known, layout, Console { moves: 0 })
}

/// The most this machine takes from another's clipboard: the design's defaults.
const CLIP_LIMITS: ClipLimits = ClipLimits { text: 1 << 20, image: 32 << 20 };

fn system_clipboard() -> Option<Clipboard> {
    #[cfg(any(target_os = "macos", windows))]
    return Some(Clipboard { board: std::sync::Arc::new(ciel_link::os::board::SystemBoard), limits: CLIP_LIMITS });
    #[cfg(not(any(target_os = "macos", windows)))]
    None
}

/// What this machine would hand over right now: its kind and size, never its
/// content.
fn print_clipboard() -> Result<(), Failure> {
    let clipboard = system_clipboard().ok_or("no clipboard on this system yet")?;
    println!("sequence {}", clipboard.board.sequence());
    match clipboard.board.read(CLIP_LIMITS) {
        Some(clip) => {
            for part in &clip.parts {
                println!("{:?}, {} bytes", part.kind, part.data.len());
            }
        }
        None => println!("nothing to hand over: empty, files, marked private, or over the limits"),
    }
    Ok(())
}

const USAGE: &str = "usage:
  ciel-link id
  ciel-link pair listen [port]
  ciel-link pair call <host:port>
  ciel-link peers
  ciel-link allow <n> [clipboard] | deny <n> [clipboard] | unpair <n>
      allow <n> lets machine n drive this one; allow <n> clipboard shares the clipboard with it.
  ciel-link clipboard
      what this machine would hand over now: its kind and size, not its content.
  ciel-link run [--port P] [--connect <n>@<host:port>:<side>]... [--place <n>:<side>]... [--seconds S] [--public] [--dry]
      <side> is left, right, top or bottom: where machine n sits beside this one.
      --connect dials it; --place only puts it there, for a machine that dials this one.";

async fn command(args: Vec<String>) -> Result<(), Failure> {
    let words: Vec<&str> = args.iter().map(String::as_str).collect();
    match words.as_slice() {
        ["id"] => println!("{}", identity()?.fingerprint()),
        ["pair", "listen", rest @ ..] => {
            let port: u16 = rest.first().map(|p| p.parse().map_err(|_| "the port is a number")).transpose()?.unwrap_or(PAIR_PORT);
            let identity = identity()?;
            let endpoint = pairing::listener(&identity, SocketAddr::from(([0, 0, 0, 0], port))).map_err(|e| format!("could not listen on UDP {port}: {e}"))?;
            println!("Waiting two minutes for the other machine. On it, run:\n\n    ciel-link pair call <this machine's address>:{port}\n");
            let offer = tokio::time::timeout(pairing::ANSWER_TIMEOUT, pairing::receive(&endpoint, &identity, &my_name())).await.map_err(|_| "Nobody called.")?.map_err(|e| format!("The call failed: {e}"))?;
            confirm(offer).await?;
        }
        ["pair", "call", target] => {
            let identity = identity()?;
            let offer = pairing::call(&identity, resolve(target).await?, &my_name()).await.map_err(|e| format!("Could not reach it: {e}"))?;
            confirm(offer).await?;
        }
        ["peers"] => print_peers(&load_peers()),
        ["clipboard"] => print_clipboard()?,
        [verb @ ("allow" | "deny"), ..] => {
            let mut list = load_peers();
            let peer = numbered(&list, args.get(1))?;
            let which = match args.get(2).map(String::as_str) {
                None => Permissions::CONTROL,
                Some("clipboard") => Permissions::CLIPBOARD,
                Some(_) => return Err(USAGE.into()),
            };
            let permissions = if *verb == "allow" { peer.permissions.with(which) } else { peer.permissions.without(which) };
            list.set_permissions(&peer.fingerprint, permissions);
            save_peers(&list)?;
            print_peers(&list);
        }
        ["unpair", ..] => {
            let mut list = load_peers();
            let peer = numbered(&list, args.get(1))?;
            list.unpair(&peer.fingerprint);
            save_peers(&list)?;
            print_peers(&list);
        }
        ["run", ..] => run(&args[1..]).await?,
        _ => return Err(USAGE.into()),
    }
    Ok(())
}

fn main() {
    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("a Tokio runtime");
    let result = runtime.block_on(command(std::env::args().skip(1).collect()));
    // Tasks still waiting on the network do not hold the exit up.
    runtime.shutdown_timeout(Duration::from_millis(200));
    if let Err(message) = result {
        eprintln!("{message}");
        std::process::exit(1);
    }
}
