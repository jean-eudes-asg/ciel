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
// - nothing runs on a timer unless this machine is driving or being driven.

use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use bytes::Bytes;
use tokio::sync::mpsc;

use crate::identity::{Fingerprint, Identity};
use crate::layout::{Layout, Machine};
use crate::proto::{Caps, Datagram, Edge, Message, VERSION_MAJOR, VERSION_MINOR};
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

/// A paired machine as the loop knows it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Known {
    pub machine: Machine,
    pub fingerprint: Fingerprint,
    /// The user gave it the Control permission here.
    pub may_drive: bool,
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
}

enum Event {
    Input(Input),
    Up { machine: Machine, name: String, dialed: bool, conn: quinn::Connection, send: quinn::SendStream, recv: quinn::RecvStream, rest: Vec<u8> },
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

        tokio::spawn(accept_loop(endpoint.clone(), config.allow_public, known.clone(), config.name.clone(), net_tx.clone()));
        let running = Running {
            identity: Arc::new(config.identity),
            name: config.name,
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
    /// This machine made the connection, rather than answered it.
    dialed: bool,
    conn: quinn::Connection,
    outbox: mpsc::Sender<Message>,
}

struct Running {
    identity: Arc<Identity>,
    name: String,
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
                self.shown = self.session.state();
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
            Event::Up { machine, name, dialed, conn, send, recv, rest } => self.peer_up(machine, name, dialed, conn, send, recv, rest),
            Event::Message { machine, link, message } => {
                if self.peers.get(&machine).is_some_and(|p| p.link == link) {
                    let actions = self.session.message(machine, message, now);
                    self.act(actions);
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
                    tokio::spawn(connect(self.identity.clone(), self.name.clone(), machine, addr, expected, self.net_tx.clone()));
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

    #[allow(clippy::too_many_arguments)]
    fn peer_up(&mut self, machine: Machine, name: String, dialed: bool, conn: quinn::Connection, send: quinn::SendStream, recv: quinn::RecvStream, rest: Vec<u8>) {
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
        self.peers.insert(machine, Peer { link, dialed, conn, outbox });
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

async fn accept_loop(endpoint: quinn::Endpoint, allow_public: bool, known: Shared, name: String, net: mpsc::Sender<Event>) {
    while let Some(incoming) = transport::accept(&endpoint, allow_public).await {
        let (known, name, net) = (known.clone(), name.clone(), net.clone());
        tokio::spawn(async move {
            let Ok((conn, fingerprint)) = transport::handshake(incoming).await else { return };
            let Some(machine) = known.read().ok().and_then(|k| k.get(&fingerprint).map(|k| k.machine)) else {
                conn.close(1u32.into(), b"not paired");
                return;
            };
            match greet(&conn, false, &name).await {
                Ok((send, recv, name, rest)) => {
                    let _ = net.send(Event::Up { machine, name, dialed: false, conn, send, recv, rest }).await;
                }
                Err(_) => conn.close(1u32.into(), b"no hello"),
            }
        });
    }
}

async fn connect(identity: Arc<Identity>, name: String, machine: Machine, addr: SocketAddr, expected: Fingerprint, net: mpsc::Sender<Event>) {
    let Ok(conn) = transport::connect(&identity, addr, expected).await else { return };
    match greet(&conn, true, &name).await {
        Ok((send, recv, name, rest)) => {
            let _ = net.send(Event::Up { machine, name, dialed: true, conn, send, recv, rest }).await;
        }
        Err(_) => conn.close(1u32.into(), b"no hello"),
    }
}

/// Opens the stream messages travel on and exchanges Hello, within
/// HELLO_TIMEOUT. The side that connected speaks first. Returns the stream, the
/// other machine's name, and any bytes that arrived after its Hello.
async fn greet(conn: &quinn::Connection, connected: bool, my_name: &str) -> Result<(quinn::SendStream, quinn::RecvStream, String, Vec<u8>), Error> {
    let closed = |e: &dyn std::fmt::Display| Error::Closed(e.to_string());
    let exchange = async {
        let mut hello = Vec::new();
        Message::Hello { major: VERSION_MAJOR, minor: VERSION_MINOR, caps: Caps::CONTROL, name: my_name.to_string() }.encode(&mut hello);
        let (mut send, mut recv) = if connected { conn.open_bi().await.map_err(|e| closed(&e))? } else { conn.accept_bi().await.map_err(|e| closed(&e))? };
        if connected {
            send.write_all(&hello).await.map_err(|e| closed(&e))?;
        }
        let mut buf = Vec::new();
        let mut chunk = [0u8; 512];
        let (name, used) = loop {
            match Message::decode(&buf).map_err(|m| Error::Protocol(m.0))? {
                Some((Message::Hello { major, name, .. }, used)) if major == VERSION_MAJOR => break (name, used),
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
        Ok((send, recv, name, buf.split_off(used)))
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
        let (tx, did) = mpsc::unbounded_channel();
        let config = Config { identity, name: format!("machine {me}"), me, listen: "127.0.0.1:0".parse().unwrap(), allow_public: false };
        let (node, notices) = Node::start(config, known, layout(), Fake(tx)).unwrap();
        Seat { node, did, notices }
    }

    /// A and B, each knowing the other, A connected to B.
    async fn desk(a_may_drive_b: bool) -> (Seat, Seat) {
        let (id_a, id_b) = (Identity::generate(), Identity::generate());
        let (fp_a, fp_b) = (id_a.fingerprint(), id_b.fingerprint());
        let mut a = start(A, id_a, vec![Known { machine: B, fingerprint: fp_b, may_drive: true }]);
        let mut b = start(B, id_b, vec![Known { machine: A, fingerprint: fp_a, may_drive: a_may_drive_b }]);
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
        let mut stranger = start(A, Identity::generate(), vec![Known { machine: B, fingerprint: fp_b, may_drive: true }]);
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
            let mut a = start(A, id_a, vec![Known { machine: B, fingerprint: fp_b, may_drive: true }]);
            let mut b = start(B, id_b, vec![Known { machine: A, fingerprint: fp_a, may_drive: true }]);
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
