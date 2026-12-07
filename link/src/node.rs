// One machine's end of Ciel Link, running: the listener, the connections to
// paired machines, and a single loop that hands every event to the session and
// carries out what it decides.
//
// The session (session.rs) holds the rules; this file holds the plumbing. The
// loop owns the session and the system back end, so nothing is shared and
// nothing is locked while input moves.
//
// What keeps one machine from holding up the rest:
// - a handshake and the first Hello run on a task of their own, with a time
//   limit, before the loop hears of the connection;
// - what a peer sends reaches the loop through a bounded queue: a peer that
//   floods is slowed by its own connection's flow control;
// - what goes to a peer leaves through a bounded outbox: a peer that stops
//   reading is disconnected, the loop never waits on it;
// - nothing runs on a timer unless this machine is driving or being driven;
// - the clipboard is read, sent and written on tasks of their own (clips, at
//   the end of this file): the loop only says when to ask for it.

use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use bytes::Bytes;
use tokio::sync::mpsc;

use crate::identity::{Fingerprint, Identity};
use crate::layout::{Layout, Machine};
use crate::proto::{clip_part_head, clip_parts, Caps, ClipAnswer, ClipKind, ClipLimits, ClipRequest, Datagram, Edge, Message, CLIP_PART_HEAD, MAX_CLIP_PARTS, VERSION_MAJOR, VERSION_MINOR};
use crate::session::{Action, Inject, Input, Session, State};
use crate::transport;
use crate::Error;

/// How long a machine has to say Hello once connected.
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
/// Events waiting for the loop, from this machine's input and from every peer.
const QUEUE: usize = 1024;
/// Messages waiting to leave for one peer.
const OUTBOX: usize = 256;
/// How often the session's clock runs while it wants one.
const TICK: Duration = Duration::from_millis(250);
/// How long one clipboard may take to cross, a big picture included.
const CLIP_TIMEOUT: Duration = Duration::from_secs(30);
/// How long after the pointer went back to the machine driving this one that
/// machine may still be handed the clipboard: it asks as the pointer arrives.
const CLIP_RETURN: Duration = Duration::from_secs(10);

/// The system side of one machine: what withholds its own input and what acts
/// on a peer's. Called from the loop, so each call must return at once: a back
/// end that needs time hands the work to a thread of its own.
pub trait Backend: Send + 'static {
    /// Start or stop withholding this machine's input and hiding its cursor.
    /// When stopping, `pointer` is where the cursor reappears.
    fn capture(&mut self, on: bool, pointer: Option<(Edge, u16)>);
    /// Act on the input of the machine driving this one.
    fn inject(&mut self, what: Inject);
}

/// One form of what was copied.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClipPart {
    pub kind: ClipKind,
    pub data: Vec<u8>,
}

/// What is on a clipboard, as it travels: one copy in one or more forms.
/// Either text, with its formatted form beside it when the app that copied it
/// gave one, or a picture.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Clip {
    pub parts: Vec<ClipPart>,
}

impl Clip {
    pub fn of(kind: ClipKind, data: Vec<u8>) -> Clip {
        Clip { parts: vec![ClipPart { kind, data }] }
    }

    /// Adds a form, the builder's way.
    pub fn with(mut self, kind: ClipKind, data: Vec<u8>) -> Clip {
        self.parts.push(ClipPart { kind, data });
        self
    }

    pub fn part(&self, kind: ClipKind) -> Option<&[u8]> {
        self.parts.iter().find(|p| p.kind == kind).map(|p| p.data.as_slice())
    }

    /// What may travel of it under these limits: one form of each kind, none
    /// empty or over its limit, and the formatted form only beside its text.
    /// None when neither the text nor a picture is left.
    fn within(self, limits: ClipLimits) -> Option<Clip> {
        let mut kept: Vec<ClipPart> = Vec::new();
        for part in self.parts {
            let fits = !part.data.is_empty() && part.data.len() as u64 <= limits.of(part.kind) as u64;
            if fits && kept.len() < MAX_CLIP_PARTS && !kept.iter().any(|k| k.kind == part.kind) {
                kept.push(part);
            }
        }
        let has = |kept: &[ClipPart], kind: ClipKind| kept.iter().any(|p| p.kind == kind);
        if !has(&kept, ClipKind::Text) {
            kept.retain(|p| p.kind != ClipKind::Html);
        }
        (has(&kept, ClipKind::Text) || has(&kept, ClipKind::Png)).then_some(Clip { parts: kept })
    }

    /// The bytes it takes in an answer, each form behind its head.
    fn wire_len(&self) -> u64 {
        self.parts.iter().map(|p| (CLIP_PART_HEAD + p.data.len()) as u64).sum()
    }
}

/// This machine's clipboard. `read` and `write` may take time (a picture is
/// encoded and decoded): they are called on threads of their own, never from
/// the loop.
pub trait Board: Send + Sync + 'static {
    /// A number that changes each time the clipboard does. Costs nothing.
    fn sequence(&self) -> u64;
    /// What the clipboard holds, within the limits, in every form that
    /// travels. None when it is empty, marked private by the app that copied
    /// it, too big, or of a kind that does not travel.
    fn read(&self, limits: ClipLimits) -> Option<Clip>;
    /// Puts another machine's content on the clipboard. False if it could not.
    fn write(&self, clip: Clip) -> bool;
}

/// The clipboard a node shares, and the most it takes from another machine.
#[derive(Clone)]
pub struct Clipboard {
    pub board: Arc<dyn Board>,
    pub limits: ClipLimits,
}

/// A paired machine as the loop knows it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Known {
    pub machine: Machine,
    pub fingerprint: Fingerprint,
    /// The user gave it the Control permission here.
    pub may_drive: bool,
    /// The user gave it the Clipboard permission here: it is handed what is
    /// copied here when the pointer goes there, and what is copied there is
    /// put on this clipboard when the pointer comes from there.
    pub may_clip: bool,
}

/// What the app shows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Notice {
    PeerUp { machine: Machine, name: String },
    PeerDown(Machine),
    State(State),
}

pub struct Config {
    pub identity: Identity,
    /// What this machine calls itself to the others.
    pub name: String,
    /// This machine's own place in the layout.
    pub me: Machine,
    pub listen: SocketAddr,
    /// Answer addresses outside the local network too (a VPN's, for one).
    pub allow_public: bool,
    /// None: this machine's clipboard stays out of it.
    pub clipboard: Option<Clipboard>,
}

enum Event {
    Input(Input),
    Up { machine: Machine, name: String, caps: Caps, dialed: bool, conn: quinn::Connection, send: quinn::SendStream, recv: quinn::RecvStream, rest: Vec<u8> },
    /// Another machine's clipboard was put on this one's.
    ClipArrived { from: Machine },
    Message { machine: Machine, link: usize, message: Message },
    Datagram { machine: Machine, link: usize, datagram: Datagram },
    Down { machine: Machine, link: usize },
    Connect { machine: Machine, addr: SocketAddr },
    SetKnown(Vec<Known>),
    SetLayout(Layout),
    Stop,
}

/// The handle to a running node. Dropping it stops the node.
pub struct Node {
    commands: mpsc::UnboundedSender<Event>,
    inputs: mpsc::Sender<Event>,
    local_addr: SocketAddr,
}

impl Node {
    /// Opens the listener and starts the loop. Must be called inside a Tokio
    /// runtime. The receiver gets what the app shows: who is connected and
    /// which machine has the keyboard.
    pub fn start(config: Config, known: Vec<Known>, layout: Layout, backend: impl Backend) -> Result<(Node, mpsc::UnboundedReceiver<Notice>), Error> {
        let known: Shared = Arc::new(RwLock::new(known.into_iter().map(|k| (k.fingerprint, k)).collect()));
        let trusted = known.clone();
        let endpoint = transport::listener(&config.identity, config.listen, Arc::new(move |fp| trusted.read().is_ok_and(|k| k.contains_key(fp))))?;
        let local_addr = endpoint.local_addr()?;

        let (net_tx, net_rx) = mpsc::channel(QUEUE);
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (notices_tx, notices_rx) = mpsc::unbounded_channel();
        let mut session = Session::new(config.me);
        session.set_layout(layout);

        let clips = config.clipboard.map(|c| Arc::new(Clips { board: c.board, limits: c.limits, known: known.clone(), open_to: Mutex::new(None), level: Mutex::new(HashMap::new()) }));
        let caps = if clips.is_some() { Caps::CONTROL.with(Caps::CLIPBOARD) } else { Caps::CONTROL };
        tokio::spawn(accept_loop(endpoint.clone(), config.allow_public, known.clone(), config.name.clone(), caps, net_tx.clone()));
        let running = Running {
            identity: Arc::new(config.identity),
            name: config.name,
            caps,
            clips,
            known,
            endpoint,
            session,
            backend: Box::new(backend),
            peers: HashMap::new(),
            net_tx: net_tx.clone(),
            notices: notices_tx,
            shown: State::Local,
        };
        tokio::spawn(running.run(net_rx, cmd_rx));
        Ok((Node { commands: cmd_tx, inputs: net_tx, local_addr }, notices_rx))
    }

    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    /// What this machine's own keyboard or pointer did, from the capture back
    /// end. Never waits: if the loop is that far behind, the event is dropped,
    /// and false comes back.
    pub fn input(&self, input: Input) -> bool {
        self.inputs.try_send(Event::Input(input)).is_ok()
    }

    /// A clone of the way in for input, for a capture thread to keep.
    pub fn input_sender(&self) -> InputSender {
        InputSender(self.inputs.clone())
    }

    /// Connects to a paired machine at an address. The machine with the
    /// keyboard does this for each machine beside it; trying again after a
    /// failure is the caller's business.
    pub fn connect(&self, machine: Machine, addr: SocketAddr) {
        let _ = self.commands.send(Event::Connect { machine, addr });
    }

    /// The trust list changed: a machine no longer in it is disconnected at
    /// once, and a changed Control permission applies at once.
    pub fn set_known(&self, known: Vec<Known>) {
        let _ = self.commands.send(Event::SetKnown(known));
    }

    pub fn set_layout(&self, layout: Layout) {
        let _ = self.commands.send(Event::SetLayout(layout));
    }

    /// Closes every connection and the listener, and gives this machine its
    /// own input back.
    pub fn stop(&self) {
        let _ = self.commands.send(Event::Stop);
    }
}

impl Drop for Node {
    fn drop(&mut self) {
        self.stop();
    }
}

/// The way in for this machine's own input, to hand to a capture thread.
#[derive(Clone)]
pub struct InputSender(mpsc::Sender<Event>);

impl InputSender {
    /// Never waits. False if the event was dropped.
    pub fn send(&self, input: Input) -> bool {
        self.0.try_send(Event::Input(input)).is_ok()
    }
}

type Shared = Arc<RwLock<HashMap<Fingerprint, Known>>>;

struct Peer {
    link: usize,
    /// What it said it can do.
    caps: Caps,
    /// This machine made the connection, rather than answered it.
    dialed: bool,
    conn: quinn::Connection,
    outbox: mpsc::Sender<Message>,
}

struct Running {
    identity: Arc<Identity>,
    name: String,
    /// What this machine says it can do.
    caps: Caps,
    clips: Option<Arc<Clips>>,
    known: Shared,
    endpoint: quinn::Endpoint,
    session: Session,
    backend: Box<dyn Backend>,
    peers: HashMap<Machine, Peer>,
    net_tx: mpsc::Sender<Event>,
    notices: mpsc::UnboundedSender<Notice>,
    shown: State,
}

impl Running {
    async fn run(mut self, mut net: mpsc::Receiver<Event>, mut commands: mpsc::UnboundedReceiver<Event>) {
        let mut clock = tokio::time::interval(TICK);
        clock.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            let wants_clock = self.session.wants_ticks();
            tokio::select! {
                Some(event) = net.recv() => self.handle(event),
                command = commands.recv() => match command {
                    Some(Event::Stop) | None => break,
                    Some(event) => self.handle(event),
                },
                // Not even polled in the Local state: nothing wakes this task.
                _ = clock.tick(), if wants_clock => {
                    let actions = self.session.tick(Instant::now());
                    self.act(actions);
                }
            }
            if self.session.state() != self.shown {
                let before = self.shown;
                self.shown = self.session.state();
                self.pointer_moved(before, self.shown);
                let _ = self.notices.send(Notice::State(self.shown));
            }
        }
        for (_, peer) in self.peers.drain() {
            peer.conn.close(0u32.into(), b"stopped");
        }
        self.endpoint.close(0u32.into(), b"stopped");
        self.backend.capture(false, None);
        self.backend.inject(Inject::ReleaseAll);
    }

    fn handle(&mut self, event: Event) {
        let now = Instant::now();
        match event {
            Event::Input(input) => {
                let actions = self.session.local(input, now);
                self.act(actions);
            }
            Event::Up { machine, name, caps, dialed, conn, send, recv, rest } => self.peer_up(machine, name, caps, dialed, conn, send, recv, rest),
            Event::Message { machine, link, message } => {
                if self.peers.get(&machine).is_some_and(|p| p.link == link) {
                    if message == Message::ClipChanged {
                        // Only the machine driving this one says so usefully.
                        if self.session.state() == State::Driven(machine) {
                            self.ask_clipboard(machine);
                        }
                        return;
                    }
                    let actions = self.session.message(machine, message, now);
                    self.act(actions);
                }
            }
            Event::ClipArrived { from } => {
                // The pointer went on to a third machine before the clipboard
                // of the one it left got here: that machine asks again.
                if let State::Driving(on) = self.session.state() {
                    if on != from {
                        self.act(vec![Action::Send(on, Message::ClipChanged)]);
                    }
                }
            }
            Event::Datagram { machine, link, datagram } => {
                if self.peers.get(&machine).is_some_and(|p| p.link == link) {
                    let actions = self.session.datagram(machine, datagram, now);
                    self.act(actions);
                }
            }
            Event::Down { machine, link } => {
                if self.peers.get(&machine).is_some_and(|p| p.link == link) {
                    let actions = self.drop_peer(machine, "gone");
                    self.act(actions);
                }
            }
            Event::Connect { machine, addr } => {
                let expected = self.known.read().ok().and_then(|k| k.values().find(|k| k.machine == machine).map(|k| k.fingerprint));
                if let Some(expected) = expected {
                    tokio::spawn(connect(self.identity.clone(), self.name.clone(), self.caps, machine, addr, expected, self.net_tx.clone()));
                }
            }
            Event::SetKnown(list) => {
                if let Ok(mut known) = self.known.write() {
                    *known = list.iter().map(|k| (k.fingerprint, *k)).collect();
                }
                for machine in self.peers.keys().copied().collect::<Vec<_>>() {
                    let actions = match list.iter().find(|k| k.machine == machine) {
                        Some(k) => self.session.set_may_drive(machine, k.may_drive, now),
                        None => self.drop_peer(machine, "unpaired"),
                    };
                    self.act(actions);
                }
            }
            Event::SetLayout(layout) => self.session.set_layout(layout),
            Event::Stop => {}
        }
    }

    /// The pointer went from one machine to another: the clipboard follows it.
    fn pointer_moved(&mut self, before: State, now: State) {
        let Some(clips) = &self.clips else { return };
        // Who may be handed this machine's clipboard: the machine the pointer
        // is on, the one driving this machine, and for a moment the one the
        // pointer just went back to.
        let open = match (before, now) {
            (_, State::Driving(m)) | (_, State::Driven(m)) => Some((m, None)),
            (State::Driven(m), State::Local) => Some((m, Some(Instant::now() + CLIP_RETURN))),
            (_, State::Local) => None,
        };
        if let Ok(mut open_to) = clips.open_to.lock() {
            *open_to = open;
        }
        // The pointer came here from a machine, or left one this machine was
        // driving: what was copied there is asked for.
        let from = match (before, now) {
            (_, State::Driven(m)) => Some(m),
            (State::Driving(m), _) => Some(m),
            _ => None,
        };
        if let Some(machine) = from {
            self.ask_clipboard(machine);
        }
    }

    fn ask_clipboard(&self, machine: Machine) {
        let (Some(clips), Some(peer)) = (&self.clips, self.peers.get(&machine)) else { return };
        if peer.caps.has(Caps::CLIPBOARD) && clips.may(machine) {
            tokio::spawn(fetch_clipboard(clips.clone(), machine, peer.conn.clone(), self.net_tx.clone()));
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn peer_up(&mut self, machine: Machine, name: String, caps: Caps, dialed: bool, conn: quinn::Connection, send: quinn::SendStream, recv: quinn::RecvStream, rest: Vec<u8>) {
        // Unpaired between its handshake and now: no.
        let Some(known) = self.known.read().ok().and_then(|k| k.values().find(|k| k.machine == machine).copied()) else {
            conn.close(1u32.into(), b"not paired");
            return;
        };
        let may_drive = known.may_drive;
        // Already connected to that machine: one of the two connections goes,
        // and both machines must pick the same one.
        if let Some(current) = self.peers.get(&machine) {
            if !keeps_new(&self.identity.fingerprint(), &known.fingerprint, current.dialed, dialed) {
                conn.close(0u32.into(), b"duplicate");
                return;
            }
        }
        let actions = self.drop_peer(machine, "replaced");
        self.act(actions);

        let link = conn.stable_id();
        let (outbox, waiting) = mpsc::channel(OUTBOX);
        tokio::spawn(write_messages(send, waiting));
        tokio::spawn(read_messages(machine, link, conn.clone(), recv, rest, self.net_tx.clone()));
        tokio::spawn(read_datagrams(machine, link, conn.clone(), self.net_tx.clone()));
        if let Some(clips) = &self.clips {
            // A new connection starts from nothing shared.
            if let Ok(mut level) = clips.level.lock() {
                level.remove(&machine);
            }
            tokio::spawn(serve_clipboard(clips.clone(), machine, conn.clone()));
        }
        self.peers.insert(machine, Peer { link, caps, dialed, conn, outbox });
        self.session.peer_connected(machine, may_drive);
        let _ = self.notices.send(Notice::PeerUp { machine, name });
    }

    /// Closes a machine's connection and tells the session. Returns what the
    /// session wants done about it.
    fn drop_peer(&mut self, machine: Machine, why: &str) -> Vec<Action> {
        let Some(peer) = self.peers.remove(&machine) else { return Vec::new() };
        peer.conn.close(0u32.into(), why.as_bytes());
        let _ = self.notices.send(Notice::PeerDown(machine));
        self.session.peer_disconnected(machine, Instant::now())
    }

    fn act(&mut self, actions: Vec<Action>) {
        let mut queue: VecDeque<Action> = actions.into();
        while let Some(action) = queue.pop_front() {
            match action {
                Action::Send(machine, message) => {
                    // An outbox that is full belongs to a machine that stopped reading.
                    if self.peers.get(&machine).is_some_and(|p| p.outbox.try_send(message).is_err()) {
                        queue.extend(self.drop_peer(machine, "not reading"));
                    }
                }
                Action::SendDatagram(machine, datagram) => {
                    if let Some(peer) = self.peers.get(&machine) {
                        let _ = peer.conn.send_datagram(Bytes::copy_from_slice(&datagram.encode()));
                    }
                }
                Action::Capture { on, pointer } => self.backend.capture(on, pointer),
                Action::Inject(what) => self.backend.inject(what),
            }
        }
    }
}

/// Two connections between the same two machines: does the newer one stay?
///
/// When the same side called twice, yes: it is calling again because the first
/// went bad. When each side called the other at the same moment, both must
/// keep the same connection or each closes the one the other kept: the one
/// made by the machine with the smaller fingerprint stays.
fn keeps_new(mine: &Fingerprint, theirs: &Fingerprint, current_dialed: bool, new_dialed: bool) -> bool {
    if current_dialed == new_dialed {
        return true;
    }
    let mine_stays = mine.as_bytes() < theirs.as_bytes();
    new_dialed == mine_stays
}

// ── Tasks, one set per connection ─────────────────────────────────────────────

async fn accept_loop(endpoint: quinn::Endpoint, allow_public: bool, known: Shared, name: String, caps: Caps, net: mpsc::Sender<Event>) {
    while let Some(incoming) = transport::accept(&endpoint, allow_public).await {
        let (known, name, net) = (known.clone(), name.clone(), net.clone());
        tokio::spawn(async move {
            let Ok((conn, fingerprint)) = transport::handshake(incoming).await else { return };
            let Some(machine) = known.read().ok().and_then(|k| k.get(&fingerprint).map(|k| k.machine)) else {
                conn.close(1u32.into(), b"not paired");
                return;
            };
            match greet(&conn, false, &name, caps).await {
                Ok((send, recv, name, caps, rest)) => {
                    let _ = net.send(Event::Up { machine, name, caps, dialed: false, conn, send, recv, rest }).await;
                }
                Err(_) => conn.close(1u32.into(), b"no hello"),
            }
        });
    }
}

async fn connect(identity: Arc<Identity>, name: String, caps: Caps, machine: Machine, addr: SocketAddr, expected: Fingerprint, net: mpsc::Sender<Event>) {
    let Ok(conn) = transport::connect(&identity, addr, expected).await else { return };
    match greet(&conn, true, &name, caps).await {
        Ok((send, recv, name, caps, rest)) => {
            let _ = net.send(Event::Up { machine, name, caps, dialed: true, conn, send, recv, rest }).await;
        }
        Err(_) => conn.close(1u32.into(), b"no hello"),
    }
}

/// Opens the stream messages travel on and exchanges Hello, within
/// HELLO_TIMEOUT. The side that connected speaks first. Returns the stream, the
/// other machine's name and what it can do, and any bytes that arrived after
/// its Hello.
async fn greet(conn: &quinn::Connection, connected: bool, my_name: &str, my_caps: Caps) -> Result<(quinn::SendStream, quinn::RecvStream, String, Caps, Vec<u8>), Error> {
    let closed = |e: &dyn std::fmt::Display| Error::Closed(e.to_string());
    let exchange = async {
        let mut hello = Vec::new();
        Message::Hello { major: VERSION_MAJOR, minor: VERSION_MINOR, caps: my_caps, name: my_name.to_string() }.encode(&mut hello);
        let (mut send, mut recv) = if connected { conn.open_bi().await.map_err(|e| closed(&e))? } else { conn.accept_bi().await.map_err(|e| closed(&e))? };
        if connected {
            send.write_all(&hello).await.map_err(|e| closed(&e))?;
        }
        let mut buf = Vec::new();
        let mut chunk = [0u8; 512];
        let (name, caps, used) = loop {
            match Message::decode(&buf).map_err(|m| Error::Protocol(m.0))? {
                Some((Message::Hello { major, name, caps, .. }, used)) if major == VERSION_MAJOR => break (name, caps, used),
                Some((Message::Hello { .. }, _)) => return Err(Error::Protocol("the other machine runs a version this one cannot talk to")),
                Some(_) => return Err(Error::Protocol("something other than Hello came first")),
                None => match recv.read(&mut chunk).await.map_err(|e| closed(&e))? {
                    Some(n) => buf.extend_from_slice(&chunk[..n]),
                    None => return Err(Error::Closed("the stream ended before Hello".into())),
                },
            }
        };
        if !connected {
            send.write_all(&hello).await.map_err(|e| closed(&e))?;
        }
        Ok((send, recv, name, caps, buf.split_off(used)))
    };
    tokio::time::timeout(HELLO_TIMEOUT, exchange).await.map_err(|_| Error::Timeout)?
}

async fn write_messages(mut send: quinn::SendStream, mut waiting: mpsc::Receiver<Message>) {
    let mut bytes = Vec::new();
    while let Some(message) = waiting.recv().await {
        bytes.clear();
        message.encode(&mut bytes);
        if send.write_all(&bytes).await.is_err() {
            break;
        }
    }
    let _ = send.finish();
}

async fn read_messages(machine: Machine, link: usize, conn: quinn::Connection, mut recv: quinn::RecvStream, mut buf: Vec<u8>, net: mpsc::Sender<Event>) {
    let mut chunk = [0u8; 4096];
    'stream: loop {
        // `buf` never grows past one message and one chunk: a whole message is
        // taken out as soon as it is there.
        loop {
            match Message::decode(&buf) {
                Ok(Some((message, used))) => {
                    buf.drain(..used);
                    // Waits when the loop is behind: the peer is slowed, not the loop.
                    if net.send(Event::Message { machine, link, message }).await.is_err() {
                        break 'stream;
                    }
                }
                Ok(None) => break,
                Err(_) => {
                    conn.close(2u32.into(), b"malformed");
                    break 'stream;
                }
            }
        }
        match recv.read(&mut chunk).await {
            Ok(Some(n)) => buf.extend_from_slice(&chunk[..n]),
            _ => break,
        }
    }
    let _ = net.send(Event::Down { machine, link }).await;
}

async fn read_datagrams(machine: Machine, link: usize, conn: quinn::Connection, net: mpsc::Sender<Event>) {
    while let Ok(bytes) = conn.read_datagram().await {
        if let Some(datagram) = Datagram::decode(&bytes) {
            // Movement that finds the queue full is dropped: it is stale anyway.
            let _ = net.try_send(Event::Datagram { machine, link, datagram });
        }
    }
}

// ── The clipboard ─────────────────────────────────────────────────────────────
//
// It follows the pointer and nothing else moves it. A machine the pointer
// arrives on asks the machine it came from for its clipboard, on a stream of
// its own; that machine answers only a machine that holds the Clipboard
// permission and that the pointer is on. So what is copied on a machine
// leaves it when the user goes to another machine, and not before.
//
// Nothing watches the clipboard: its sequence number says whether it changed
// since a machine last had the same content, and the content is read only to
// be sent.

struct Clips {
    board: Arc<dyn Board>,
    limits: ClipLimits,
    known: Shared,
    /// The machine that may be handed this clipboard now, and until when
    /// (None: for as long as the session stays as it is). Set by the loop.
    open_to: Mutex<Option<(Machine, Option<Instant>)>>,
    /// This clipboard's sequence when a machine and this one last held the
    /// same content: it came from there, or went there.
    level: Mutex<HashMap<Machine, u64>>,
}

impl Clips {
    /// The user gave that machine the Clipboard permission here.
    fn may(&self, machine: Machine) -> bool {
        self.known.read().is_ok_and(|k| k.values().any(|k| k.machine == machine && k.may_clip))
    }

    fn open_to(&self, machine: Machine) -> bool {
        match self.open_to.lock().ok().and_then(|o| *o) {
            Some((open, until)) => open == machine && until.is_none_or(|t| Instant::now() < t),
            None => false,
        }
    }

    fn level(&self, machine: Machine) -> Option<u64> {
        self.level.lock().ok().and_then(|l| l.get(&machine).copied())
    }

    fn set_level(&self, machine: Machine, sequence: u64) {
        if let Ok(mut level) = self.level.lock() {
            level.insert(machine, sequence);
        }
    }

    /// What a machine that asks is told, the content to send after it, and
    /// the sequence the content was read at when the clipboard held still.
    async fn answer(&self, machine: Machine, asked: ClipLimits) -> (ClipAnswer, Option<Clip>, Option<u64>) {
        let nothing = (ClipAnswer::Nothing, None, None);
        if !self.may(machine) || !self.open_to(machine) {
            return nothing;
        }
        let sequence = self.board.sequence();
        if self.level(machine) == Some(sequence) {
            return (ClipAnswer::Same, None, None);
        }
        let limits = ClipLimits { text: asked.text.min(self.limits.text), image: asked.image.min(self.limits.image) };
        let board = self.board.clone();
        let Ok(Some(clip)) = tokio::task::spawn_blocking(move || board.read(limits)).await else { return nothing };
        // The limits are this file's to hold to, whatever the clipboard handed over.
        let Some(clip) = clip.within(limits) else { return nothing };
        let Ok(len) = u32::try_from(clip.wire_len()) else { return nothing };
        let held_still = (self.board.sequence() == sequence).then_some(sequence);
        (ClipAnswer::Content { parts: clip.parts.len() as u8, len }, Some(clip), held_still)
    }
}

/// Answers the streams a connected machine opens, one at a time: a machine
/// that opens many waits for each.
async fn serve_clipboard(clips: Arc<Clips>, machine: Machine, conn: quinn::Connection) {
    while let Ok((send, recv)) = conn.accept_bi().await {
        let _ = tokio::time::timeout(CLIP_TIMEOUT, hand_over(&clips, machine, send, recv)).await;
    }
}

async fn hand_over(clips: &Clips, machine: Machine, mut send: quinn::SendStream, mut recv: quinn::RecvStream) -> Option<()> {
    let mut asked = [0u8; ClipRequest::LEN];
    recv.read_exact(&mut asked).await.ok()?;
    // A stream that asks for something this version does not know is dropped.
    let request = ClipRequest::decode(&asked)?;
    let (answer, clip, sequence) = clips.answer(machine, request.limits).await;
    send.write_all(&answer.encode()).await.ok()?;
    for part in clip.iter().flat_map(|c| &c.parts) {
        send.write_all(&clip_part_head(part.kind, part.data.len() as u32)).await.ok()?;
        send.write_all(&part.data).await.ok()?;
    }
    send.finish().ok()?;
    // Read to the end by the other machine: from here both hold the same.
    if let (Ok(None), Some(sequence)) = (send.stopped().await, sequence) {
        clips.set_level(machine, sequence);
    }
    Some(())
}

/// Asks a machine for its clipboard and puts what comes on this one's.
async fn fetch_clipboard(clips: Arc<Clips>, machine: Machine, conn: quinn::Connection, net: mpsc::Sender<Event>) {
    let before = clips.board.sequence();
    let Ok(Ok(Some(clip))) = tokio::time::timeout(CLIP_TIMEOUT, receive_clipboard(&conn, clips.limits)).await else { return };
    let board = clips.board.clone();
    let wrote = tokio::task::spawn_blocking(move || {
        // Something was copied here while this was on its way: it stays.
        if board.sequence() != before {
            return None;
        }
        board.write(clip).then(|| board.sequence())
    });
    if let Ok(Some(sequence)) = wrote.await {
        clips.set_level(machine, sequence);
        let _ = net.send(Event::ClipArrived { from: machine }).await;
    }
}

/// None when the other machine has nothing new for this one.
async fn receive_clipboard(conn: &quinn::Connection, limits: ClipLimits) -> Result<Option<Clip>, Error> {
    let closed = |e: &dyn std::fmt::Display| Error::Closed(e.to_string());
    let (mut send, mut recv) = conn.open_bi().await.map_err(|e| closed(&e))?;
    send.write_all(&ClipRequest { limits }.encode()).await.map_err(|e| closed(&e))?;
    let _ = send.finish();
    let mut head = [0u8; ClipAnswer::LEN];
    recv.read_exact(&mut head).await.map_err(|e| closed(&e))?;
    let ClipAnswer::Content { parts, len } = ClipAnswer::decode(&head) else { return Ok(None) };
    // Everything here came from the network. The whole is held to what was
    // asked for before a byte of content is read and counted as it arrives;
    // then each form's length is held to its own limit (proto::clip_parts).
    if len as u64 > limits.total() {
        return Err(Error::Protocol("a clipboard bigger than asked for"));
    }
    let content = recv.read_to_end(len as usize).await.map_err(|e| closed(&e))?;
    if content.len() != len as usize {
        return Err(Error::Protocol("a clipboard shorter than announced"));
    }
    let mut clip = Clip::default();
    for (kind, at) in clip_parts(&content, parts, limits).map_err(|m| Error::Protocol(m.0))? {
        let data = &content[at];
        if kind != ClipKind::Png && std::str::from_utf8(data).is_err() {
            return Err(Error::Protocol("clipboard text that is not text"));
        }
        clip.parts.push(ClipPart { kind, data: data.to_vec() });
    }
    // Only forms this version does not know, or formatting without its text.
    Ok(clip.within(limits))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::Rect;

    const A: Machine = 1;
    const B: Machine = 2;

    #[derive(Debug, PartialEq)]
    enum Did {
        Capture(bool, Option<(Edge, u16)>),
        Inject(Inject),
    }

    /// A back end that only reports what it was asked to do.
    struct Fake(mpsc::UnboundedSender<Did>);

    impl Backend for Fake {
        fn capture(&mut self, on: bool, pointer: Option<(Edge, u16)>) {
            let _ = self.0.send(Did::Capture(on, pointer));
        }
        fn inject(&mut self, what: Inject) {
            let _ = self.0.send(Did::Inject(what));
        }
    }

    struct Seat {
        node: Node,
        did: mpsc::UnboundedReceiver<Did>,
        notices: mpsc::UnboundedReceiver<Notice>,
    }

    fn layout() -> Layout {
        let mut layout = Layout::default();
        layout.place(A, Rect { x: 0, y: 0, width: 2000, height: 1000 });
        layout.place(B, Rect { x: 2000, y: 0, width: 1000, height: 1000 });
        layout
    }

    fn start(me: Machine, identity: Identity, known: Vec<Known>) -> Seat {
        start_on(me, identity, known, layout(), None)
    }

    fn start_on(me: Machine, identity: Identity, known: Vec<Known>, layout: Layout, paper: Option<Arc<Paper>>) -> Seat {
        let (tx, did) = mpsc::unbounded_channel();
        let clipboard = paper.map(|board| Clipboard { board, limits: LIMITS });
        let config = Config { identity, name: format!("machine {me}"), me, listen: "127.0.0.1:0".parse().unwrap(), allow_public: false, clipboard };
        let (node, notices) = Node::start(config, known, layout, Fake(tx)).unwrap();
        Seat { node, did, notices }
    }

    const LIMITS: ClipLimits = ClipLimits { text: 1 << 20, image: 1 << 20 };

    #[derive(Default)]
    struct Sheet {
        sequence: u64,
        clip: Option<Clip>,
        private: bool,
        reads: u32,
        writes: u32,
    }

    /// A clipboard in memory.
    #[derive(Default)]
    struct Paper(Mutex<Sheet>);

    impl Paper {
        fn copy(&self, text: &str) {
            let mut sheet = self.0.lock().unwrap();
            sheet.sequence += 1;
            sheet.clip = Some(Clip::of(ClipKind::Text, text.as_bytes().to_vec()));
        }

        fn copy_clip(&self, clip: Clip) {
            let mut sheet = self.0.lock().unwrap();
            sheet.sequence += 1;
            sheet.clip = Some(clip);
        }

        fn clip(&self) -> Option<Clip> {
            self.0.lock().unwrap().clip.clone()
        }

        fn text(&self) -> Option<String> {
            self.clip().and_then(|c| c.part(ClipKind::Text).map(|t| String::from_utf8_lossy(t).into_owned()))
        }

        fn reads(&self) -> u32 {
            self.0.lock().unwrap().reads
        }

        fn writes(&self) -> u32 {
            self.0.lock().unwrap().writes
        }
    }

    impl Board for Paper {
        fn sequence(&self) -> u64 {
            self.0.lock().unwrap().sequence
        }

        // The limits are the engine's to hold to: this clipboard hands over anything.
        fn read(&self, _limits: ClipLimits) -> Option<Clip> {
            let mut sheet = self.0.lock().unwrap();
            sheet.reads += 1;
            if sheet.private {
                return None;
            }
            sheet.clip.clone()
        }

        fn write(&self, clip: Clip) -> bool {
            let mut sheet = self.0.lock().unwrap();
            sheet.sequence += 1;
            sheet.writes += 1;
            sheet.clip = Some(clip);
            true
        }
    }

    /// A and B connected, each allowed to drive the other, each with a clipboard.
    async fn desk_with_clipboards(a_shares: bool, b_shares: bool) -> (Seat, Seat, Arc<Paper>, Arc<Paper>) {
        let (id_a, id_b) = (Identity::generate(), Identity::generate());
        let (fp_a, fp_b) = (id_a.fingerprint(), id_b.fingerprint());
        let (paper_a, paper_b) = (Arc::new(Paper::default()), Arc::new(Paper::default()));
        let mut a = start_on(A, id_a, vec![Known { machine: B, fingerprint: fp_b, may_drive: true, may_clip: a_shares }], layout(), Some(paper_a.clone()));
        let mut b = start_on(B, id_b, vec![Known { machine: A, fingerprint: fp_a, may_drive: true, may_clip: b_shares }], layout(), Some(paper_b.clone()));
        a.node.connect(B, b.node.local_addr());
        next(&mut a.notices).await;
        next(&mut b.notices).await;
        (a, b, paper_a, paper_b)
    }

    async fn until(what: &str, mut holds: impl FnMut() -> bool) {
        let since = Instant::now();
        while !holds() {
            assert!(since.elapsed() < Duration::from_secs(5), "never: {what}");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    const BACK: Input = Input::PointerAtEdge { edge: Edge::Left, along: 12000, button_held: false };

    /// A and B, each knowing the other, A connected to B.
    async fn desk(a_may_drive_b: bool) -> (Seat, Seat) {
        let (id_a, id_b) = (Identity::generate(), Identity::generate());
        let (fp_a, fp_b) = (id_a.fingerprint(), id_b.fingerprint());
        let mut a = start(A, id_a, vec![Known { machine: B, fingerprint: fp_b, may_drive: true, may_clip: false }]);
        let mut b = start(B, id_b, vec![Known { machine: A, fingerprint: fp_a, may_drive: a_may_drive_b, may_clip: false }]);
        a.node.connect(B, b.node.local_addr());
        assert_eq!(next(&mut a.notices).await, Notice::PeerUp { machine: B, name: "machine 2".into() });
        assert_eq!(next(&mut b.notices).await, Notice::PeerUp { machine: A, name: "machine 1".into() });
        (a, b)
    }

    async fn next<T>(from: &mut mpsc::UnboundedReceiver<T>) -> T {
        tokio::time::timeout(Duration::from_secs(5), from.recv()).await.expect("something within five seconds").expect("the node is still running")
    }

    async fn nothing<T: std::fmt::Debug>(from: &mut mpsc::UnboundedReceiver<T>) {
        if let Ok(got) = tokio::time::timeout(Duration::from_millis(300), from.recv()).await {
            panic!("expected nothing, got {got:?}");
        }
    }

    const PUSH: Input = Input::PointerAtEdge { edge: Edge::Right, along: 30000, button_held: false };

    #[tokio::test]
    async fn one_keyboard_drives_the_other_machine_over_a_real_connection() {
        let (mut a, mut b) = desk(true).await;
        assert!(a.node.input(PUSH));
        assert_eq!(next(&mut a.did).await, Did::Capture(true, None));
        assert_eq!(next(&mut b.did).await, Did::Inject(Inject::PointerTo { edge: Edge::Left, along: 30000 }));
        assert_eq!(next(&mut a.notices).await, Notice::State(State::Driving(B)));
        assert_eq!(next(&mut b.notices).await, Notice::State(State::Driven(A)));

        a.node.input(Input::Key { usage: 4, down: true });
        a.node.input(Input::Key { usage: 4, down: false });
        a.node.input(Input::Button { button: 1, down: true });
        assert_eq!(next(&mut b.did).await, Did::Inject(Inject::Key { usage: 4, down: true }));
        assert_eq!(next(&mut b.did).await, Did::Inject(Inject::Key { usage: 4, down: false }));
        assert_eq!(next(&mut b.did).await, Did::Inject(Inject::Button { button: 1, down: true }));
        // Movement travels as a datagram.
        a.node.input(Input::Motion { dx: 25, dy: -7 });
        assert_eq!(next(&mut b.did).await, Did::Inject(Inject::Motion { dx: 25, dy: -7 }));

        // The pointer reaches B's left edge: back to A, at the same height.
        b.node.input(Input::PointerAtEdge { edge: Edge::Left, along: 12000, button_held: false });
        assert_eq!(next(&mut b.did).await, Did::Inject(Inject::ReleaseAll));
        assert_eq!(next(&mut a.did).await, Did::Capture(false, Some((Edge::Right, 12000))));
        assert_eq!(next(&mut a.notices).await, Notice::State(State::Local));
        assert_eq!(next(&mut b.notices).await, Notice::State(State::Local));
    }

    /// How long a stopped machine's port stays taken.
    async fn freed_after(seat: Seat) -> Duration {
        let addr = seat.node.local_addr();
        let since = Instant::now();
        seat.node.stop();
        while std::net::UdpSocket::bind(addr).is_err() {
            assert!(since.elapsed() < Duration::from_secs(10), "the port never came back");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        since.elapsed()
    }

    #[tokio::test]
    async fn a_stopped_machine_gives_its_port_back_within_a_moment() {
        // Not at once: stopping is a message to the engine's task. The app
        // starts the engine again on the same port and waits this out.
        let alone = start(A, Identity::generate(), Vec::new());
        assert!(freed_after(alone).await < Duration::from_secs(1));
        let (a, _b) = desk(true).await;
        assert!(freed_after(a).await < Duration::from_secs(1));
    }

    #[tokio::test]
    async fn the_clipboard_follows_the_pointer_there_and_back() {
        let (mut a, mut b, paper_a, paper_b) = desk_with_clipboards(true, true).await;
        paper_a.copy("copied on A");
        // Copying sends nothing: the pointer has not moved.
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!((paper_a.reads(), paper_b.text()), (0, None));

        a.node.input(PUSH);
        until("B has what A copied", || paper_b.text().as_deref() == Some("copied on A")).await;

        // Back on A with nothing new copied on B: nothing travels.
        b.node.input(BACK);
        assert_eq!(next(&mut a.notices).await, Notice::State(State::Driving(B)));
        assert_eq!(next(&mut a.notices).await, Notice::State(State::Local));
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!((paper_a.writes(), paper_b.reads()), (0, 0));

        // To B again, where something is copied, and back.
        tokio::time::sleep(crate::session::SETTLE).await;
        a.node.input(PUSH);
        assert_eq!(next(&mut b.notices).await, Notice::State(State::Driven(A)));
        assert_eq!(next(&mut b.notices).await, Notice::State(State::Local));
        assert_eq!(next(&mut b.notices).await, Notice::State(State::Driven(A)));
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!((paper_a.reads(), paper_b.writes()), (1, 1), "what B already had was not sent again");
        paper_b.copy("copied on B");
        b.node.input(BACK);
        until("A has what B copied", || paper_a.text().as_deref() == Some("copied on B")).await;
        let _ = (&mut a.did, &mut b.did);
    }

    #[tokio::test]
    async fn what_is_copied_on_a_driven_machine_reaches_the_next_one_in_the_row() {
        // A has the keyboard; B sits beside it and C beside B.
        const C: Machine = 3;
        let row = || {
            let mut row = layout();
            row.place(C, Rect { x: 3000, y: 0, width: 1000, height: 1000 });
            row
        };
        let ids = [Identity::generate(), Identity::generate(), Identity::generate()];
        let fp: Vec<Fingerprint> = ids.iter().map(|i| i.fingerprint()).collect();
        let papers = [Arc::new(Paper::default()), Arc::new(Paper::default()), Arc::new(Paper::default())];
        let knows = |machine: Machine| Known { machine, fingerprint: fp[machine as usize - 1], may_drive: true, may_clip: true };
        let [id_a, id_b, id_c] = ids;
        let mut a = start_on(A, id_a, vec![knows(B), knows(C)], row(), Some(papers[0].clone()));
        let b = start_on(B, id_b, vec![knows(A)], row(), Some(papers[1].clone()));
        let c = start_on(C, id_c, vec![knows(A)], row(), Some(papers[2].clone()));
        a.node.connect(B, b.node.local_addr());
        a.node.connect(C, c.node.local_addr());
        next(&mut a.notices).await;
        next(&mut a.notices).await;

        papers[0].copy("copied on A");
        a.node.input(PUSH);
        until("B has what A copied", || papers[1].text().as_deref() == Some("copied on A")).await;
        // Copied on B, then straight on to C without going back to A: A fetches
        // it from B as the pointer leaves, and tells C to ask again.
        papers[1].copy("copied on B");
        b.node.input(Input::PointerAtEdge { edge: Edge::Right, along: 20000, button_held: false });
        until("C has what B copied", || papers[2].text().as_deref() == Some("copied on B")).await;
        assert_eq!(papers[0].text().as_deref(), Some("copied on B"));
    }

    #[tokio::test]
    async fn a_clipboard_is_handed_only_to_a_machine_that_may_have_it() {
        // A does not share with B: B asks, and is handed nothing.
        let (a, mut b, paper_a, paper_b) = desk_with_clipboards(false, true).await;
        paper_a.copy("stays on A");
        a.node.input(PUSH);
        assert_eq!(next(&mut b.notices).await, Notice::State(State::Driven(A)));
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!((paper_a.reads(), paper_b.text()), (0, None));

        // B does not share with A: it does not even ask.
        let (a, mut b, paper_a, paper_b) = desk_with_clipboards(true, false).await;
        paper_a.copy("not wanted on B");
        a.node.input(PUSH);
        assert_eq!(next(&mut b.notices).await, Notice::State(State::Driven(A)));
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!((paper_a.reads(), paper_b.text()), (0, None));
    }

    #[tokio::test]
    async fn what_is_marked_private_does_not_leave() {
        let (a, mut b, paper_a, paper_b) = desk_with_clipboards(true, true).await;
        paper_a.copy("a password");
        paper_a.0.lock().unwrap().private = true;
        a.node.input(PUSH);
        assert_eq!(next(&mut b.notices).await, Notice::State(State::Driven(A)));
        until("A was asked", || paper_a.reads() == 1).await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(paper_b.text(), None);
    }

    #[tokio::test]
    async fn only_the_machine_the_pointer_is_on_is_handed_the_clipboard() {
        let paper = Arc::new(Paper::default());
        paper.copy("hello");
        let known = vec![Known { machine: B, fingerprint: Identity::generate().fingerprint(), may_drive: true, may_clip: true }];
        let clips = Clips {
            board: paper.clone(),
            limits: LIMITS,
            known: Arc::new(RwLock::new(known.into_iter().map(|k| (k.fingerprint, k)).collect())),
            open_to: Mutex::new(None),
            level: Mutex::new(HashMap::new()),
        };
        let open = |to: Option<(Machine, Option<Instant>)>| *clips.open_to.lock().unwrap() = to;
        let content = ClipAnswer::Content { parts: 1, len: 10 };

        // The pointer is here: nobody is handed anything, and nothing is read.
        assert_eq!(clips.answer(B, LIMITS).await.0, ClipAnswer::Nothing);
        // It is on B: B, and no other machine.
        open(Some((B, None)));
        assert_eq!(clips.answer(B, LIMITS).await, (content, Some(Clip::of(ClipKind::Text, b"hello".to_vec())), Some(1)));
        assert_eq!(clips.answer(3, LIMITS).await.0, ClipAnswer::Nothing);
        // It went back to B a moment ago, then long ago.
        open(Some((B, Some(Instant::now() + Duration::from_secs(5)))));
        assert_eq!(clips.answer(B, LIMITS).await.0, content);
        open(Some((B, Some(Instant::now() - Duration::from_secs(1)))));
        assert_eq!(clips.answer(B, LIMITS).await.0, ClipAnswer::Nothing);
        assert_eq!(paper.reads(), 2);

        // More than B takes, or than this machine gives: nothing.
        open(Some((B, None)));
        assert_eq!(clips.answer(B, ClipLimits { text: 4, image: 0 }).await.0, ClipAnswer::Nothing);
        // Once B has it, it is not sent again until something else is copied.
        clips.set_level(B, 1);
        assert_eq!(clips.answer(B, LIMITS).await.0, ClipAnswer::Same);
        paper.copy("more");
        assert_eq!(clips.answer(B, LIMITS).await.0, ClipAnswer::Content { parts: 1, len: 9 });
    }

    #[tokio::test]
    async fn text_travels_with_its_formatting_and_a_picture_alone() {
        let (mut a, mut b, paper_a, paper_b) = desk_with_clipboards(true, true).await;
        let formatted = Clip::of(ClipKind::Text, "Total\t42".into()).with(ClipKind::Html, "<table><tr><td>Total</td><td><b>42</b></td></tr></table>".into());
        paper_a.copy_clip(formatted.clone());
        a.node.input(PUSH);
        until("B has the text and its formatting", || paper_b.clip() == Some(formatted.clone())).await;

        // A picture copied on B comes back as it is, byte for byte.
        let picture = Clip::of(ClipKind::Png, (0..=255u8).cycle().take(300_000).collect());
        paper_b.copy_clip(picture.clone());
        b.node.input(BACK);
        until("A has the picture", || paper_a.clip() == Some(picture.clone())).await;
        let _ = (&mut a.notices, &mut b.notices);
    }

    #[test]
    fn what_does_not_fit_is_left_behind_form_by_form() {
        let limits = ClipLimits { text: 8, image: 8 };
        let text = |t: &str| Clip::of(ClipKind::Text, t.into());
        // Formatting too big for the limit: the text goes without it.
        assert_eq!(text("short").with(ClipKind::Html, "<b>much too long</b>".into()).within(limits), Some(text("short")));
        // Text too big: its formatting does not go alone.
        assert_eq!(text("much too long").with(ClipKind::Html, "<b>x</b>".into()).within(limits), None);
        assert_eq!(Clip::of(ClipKind::Html, "<b>x</b>".into()).within(limits), None);
        // The same form twice, an empty one, nothing at all.
        assert_eq!(text("one").with(ClipKind::Text, "two".into()).within(limits), Some(text("one")));
        assert_eq!(text("").within(limits), None);
        assert_eq!(Clip::default().within(limits), None);
        let both = text("hi").with(ClipKind::Html, "<i>hi</i>".into());
        assert_eq!(both.clone().within(ClipLimits { text: 9, image: 0 }), Some(both.clone()));
        assert_eq!(both.wire_len(), 5 + 2 + 5 + 9);
    }

    #[tokio::test]
    async fn a_machine_without_the_permission_gets_the_pointer_sent_back() {
        let (mut a, mut b) = desk(false).await;
        a.node.input(PUSH);
        assert_eq!(next(&mut a.did).await, Did::Capture(true, None));
        assert_eq!(next(&mut a.did).await, Did::Capture(false, Some((Edge::Right, 30000))));
        nothing(&mut b.did).await;
    }

    #[tokio::test]
    async fn when_the_driving_machine_stops_the_other_lets_go_of_everything() {
        let (mut a, mut b) = desk(true).await;
        a.node.input(PUSH);
        assert_eq!(next(&mut b.did).await, Did::Inject(Inject::PointerTo { edge: Edge::Left, along: 30000 }));
        a.node.input(Input::Key { usage: 4, down: true });
        assert_eq!(next(&mut b.did).await, Did::Inject(Inject::Key { usage: 4, down: true }));
        assert_eq!(next(&mut b.notices).await, Notice::State(State::Driven(A)));

        a.node.stop();
        assert_eq!(next(&mut b.did).await, Did::Inject(Inject::ReleaseAll));
        assert_eq!(next(&mut b.notices).await, Notice::PeerDown(A));
        assert_eq!(next(&mut b.notices).await, Notice::State(State::Local));
        // And A gave its own input back on the way out.
        assert_eq!(next(&mut a.did).await, Did::Capture(true, None));
        assert_eq!(next(&mut a.did).await, Did::Capture(false, None));
    }

    #[tokio::test]
    async fn unpairing_a_machine_while_it_drives_ends_it_at_once() {
        let (mut a, mut b) = desk(true).await;
        a.node.input(PUSH);
        assert_eq!(next(&mut a.did).await, Did::Capture(true, None));
        assert_eq!(next(&mut b.did).await, Did::Inject(Inject::PointerTo { edge: Edge::Left, along: 30000 }));

        b.node.set_known(Vec::new());
        assert_eq!(next(&mut b.did).await, Did::Inject(Inject::ReleaseAll));
        assert_eq!(next(&mut a.did).await, Did::Capture(false, None));
        // A cannot come back: B's listener no longer knows its key.
        a.node.connect(B, b.node.local_addr());
        assert_eq!(next(&mut a.notices).await, Notice::State(State::Driving(B)));
        assert_eq!(next(&mut a.notices).await, Notice::PeerDown(B));
        assert_eq!(next(&mut a.notices).await, Notice::State(State::Local));
        nothing(&mut a.notices).await;
    }

    #[tokio::test]
    async fn a_machine_that_is_not_paired_never_reaches_the_loop() {
        let id_b = Identity::generate();
        let fp_b = id_b.fingerprint();
        let mut b = start(B, id_b, Vec::new());
        let mut stranger = start(A, Identity::generate(), vec![Known { machine: B, fingerprint: fp_b, may_drive: true, may_clip: false }]);
        stranger.node.connect(B, b.node.local_addr());
        nothing(&mut b.notices).await;
        nothing(&mut stranger.notices).await;
    }

    #[test]
    fn two_machines_that_call_each_other_keep_the_same_connection() {
        let (a, b) = (Identity::generate().fingerprint(), Identity::generate().fingerprint());
        // The connection a made is "dialed" at a and "answered" at b, and the
        // other way round. Whichever arrives second on each side, both sides
        // must end up with the same one.
        for a_made_the_first in [true, false] {
            for b_saw_it_first in [true, false] {
                // At a: the current one was made by a or not; the new one is the other.
                let a_keeps_new = keeps_new(&a, &b, a_made_the_first, !a_made_the_first);
                let a_keeps_the_one_a_made = if a_keeps_new { !a_made_the_first } else { a_made_the_first };
                // At b, the connections may have arrived in the other order.
                let b_current_is_the_one_a_made = if b_saw_it_first { a_made_the_first } else { !a_made_the_first };
                let b_keeps_new = keeps_new(&b, &a, !b_current_is_the_one_a_made, b_current_is_the_one_a_made);
                let b_keeps_the_one_a_made = if b_keeps_new { !b_current_is_the_one_a_made } else { b_current_is_the_one_a_made };
                assert_eq!(a_keeps_the_one_a_made, b_keeps_the_one_a_made);
                assert_eq!(a_keeps_the_one_a_made, a.as_bytes() < b.as_bytes());
            }
        }
        // The same side calling again always replaces.
        assert!(keeps_new(&a, &b, true, true) && keeps_new(&a, &b, false, false));
    }

    #[tokio::test]
    async fn two_machines_that_dial_each_other_at_once_end_up_linked() {
        for _ in 0..5 {
            let (id_a, id_b) = (Identity::generate(), Identity::generate());
            let (fp_a, fp_b) = (id_a.fingerprint(), id_b.fingerprint());
            let mut a = start(A, id_a, vec![Known { machine: B, fingerprint: fp_b, may_drive: true, may_clip: false }]);
            let mut b = start(B, id_b, vec![Known { machine: A, fingerprint: fp_a, may_drive: true, may_clip: false }]);
            a.node.connect(B, b.node.local_addr());
            b.node.connect(A, a.node.local_addr());
            // Let both calls land and the surplus connection go.
            tokio::time::sleep(Duration::from_millis(400)).await;
            for seat in [&mut a, &mut b] {
                let mut up = false;
                while let Ok(notice) = seat.notices.try_recv() {
                    match notice {
                        Notice::PeerUp { .. } => up = true,
                        Notice::PeerDown(_) => up = false,
                        Notice::State(_) => {}
                    }
                }
                assert!(up, "a machine ended up without its link");
            }
            // And it is one link, shared: what a sends, b acts on.
            a.node.input(PUSH);
            assert_eq!(next(&mut b.did).await, Did::Inject(Inject::PointerTo { edge: Edge::Left, along: 30000 }));
        }
    }

    #[tokio::test]
    async fn a_second_connection_from_the_same_machine_replaces_the_first() {
        let (mut a, mut b) = desk(true).await;
        a.node.connect(B, b.node.local_addr());
        // Each side sees the old link go and the new one come, in that order.
        assert_eq!(next(&mut b.notices).await, Notice::PeerDown(A));
        assert_eq!(next(&mut b.notices).await, Notice::PeerUp { machine: A, name: "machine 1".into() });
        assert_eq!(next(&mut a.notices).await, Notice::PeerDown(B));
        assert_eq!(next(&mut a.notices).await, Notice::PeerUp { machine: B, name: "machine 2".into() });
        // And the new link carries input.
        a.node.input(PUSH);
        assert_eq!(next(&mut b.did).await, Did::Inject(Inject::PointerTo { edge: Edge::Left, along: 30000 }));
    }
}
