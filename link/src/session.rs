// Which machine has the keyboard and pointer, and what each event does about it.
//
// A machine is in one of three states:
//   Local    its own keyboard and pointer act on it, as without Ciel Link;
//   Driving  its keyboard and pointer are withheld here and sent to a peer;
//   Driven   a peer's keyboard and pointer act here.
//
// This file is the rules and nothing else. It opens no socket and touches no
// system call: events come in (from this machine's own input, from a peer, from
// the clock) and actions come out for the caller to carry out. That keeps every
// rule testable with two or three sessions wired together in memory.
//
// What it never does on a peer's word alone:
// - act on input from a machine other than the one driving it;
// - be driven by a machine the user has not given Control to;
// - keep a key held once the machine that pressed it is gone or silent;
// - answer a peer in a way that lets it keep both machines busy for nothing: a
//   hand-over that bounces straight back is not retried for a moment.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use crate::layout::{Layout, Machine};
use crate::proto::{Datagram, Edge, Message};

/// While one machine drives another, how often the driver says it is alive.
pub const BEAT: Duration = Duration::from_secs(1);
/// How long without a word before the other side is taken for gone.
pub const SILENCE: Duration = Duration::from_secs(3);
/// After the pointer comes back, how long before an edge may hand it over again.
pub const SETTLE: Duration = Duration::from_millis(300);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Local,
    Driving(Machine),
    Driven(Machine),
}

/// What this machine's own keyboard and pointer did, as the capture back end
/// reports it. In the Local state the back end reports only the edge and the
/// return shortcut: nothing else is looked at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Input {
    /// The pointer was pushed against an edge of this machine's screens.
    PointerAtEdge { edge: Edge, along: u16, button_held: bool },
    Motion { dx: i16, dy: i16 },
    Scroll { dx: i16, dy: i16 },
    Key { usage: u16, down: bool },
    Button { button: u8, down: bool },
    /// The shortcut that brings the keyboard and pointer back to this machine.
    ReturnShortcut,
    /// The system stopped the capture (a password field on macOS, a revoked
    /// permission): local input must act locally again at once.
    CaptureLost,
}

/// What to do on this machine with a peer's input.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Inject {
    /// Put the pointer at an edge of this machine's screens.
    PointerTo { edge: Edge, along: u16 },
    Motion { dx: i16, dy: i16 },
    Scroll { dx: i16, dy: i16 },
    Key { usage: u16, down: bool },
    Button { button: u8, down: bool },
    /// Let go of every key and button injected so far.
    ReleaseAll,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    Send(Machine, Message),
    SendDatagram(Machine, Datagram),
    /// Start or stop withholding this machine's own input and hiding its
    /// cursor. When stopping, `pointer` is where the cursor reappears; None
    /// leaves it where it was.
    Capture { on: bool, pointer: Option<(Edge, u16)> },
    Inject(Inject),
}

pub struct Session {
    me: Machine,
    layout: Layout,
    state: State,
    /// The connected machines, and whether each may drive this one.
    peers: HashMap<Machine, bool>,
    seq: u32,
    beat: u32,
    last_sent: Option<Instant>,
    last_heard: Option<Instant>,
    /// While Driven: where the pointer came in, and which edges hand it on.
    entry: (Edge, u16),
    exits: u8,
    /// Until then, an edge does not hand the pointer over.
    settle_until: Option<Instant>,
}

impl Session {
    pub fn new(me: Machine) -> Self {
        Session {
            me,
            layout: Layout::default(),
            state: State::Local,
            peers: HashMap::new(),
            seq: 0,
            beat: 0,
            last_sent: None,
            last_heard: None,
            entry: (Edge::Left, 0),
            exits: 0,
            settle_until: None,
        }
    }

    pub fn state(&self) -> State {
        self.state
    }

    /// The arrangement of machines. Only the machine with the keyboard needs
    /// it: a driven machine is told its exits when the pointer comes in.
    pub fn set_layout(&mut self, layout: Layout) {
        self.layout = layout;
    }

    /// True while a clock is needed: `tick` should be called about every
    /// quarter of a second. False in the Local state, where nothing runs.
    pub fn wants_ticks(&self) -> bool {
        self.state != State::Local
    }

    /// A paired machine connected. `may_drive` is whether the user gave it the
    /// Control permission here.
    pub fn peer_connected(&mut self, peer: Machine, may_drive: bool) {
        self.peers.insert(peer, may_drive);
    }

    /// The user gave or took back a machine's Control permission. Taking it
    /// back from the machine driving this one ends that at once.
    pub fn set_may_drive(&mut self, peer: Machine, may_drive: bool, now: Instant) -> Vec<Action> {
        let mut out = Vec::new();
        if let Some(allowed) = self.peers.get_mut(&peer) {
            *allowed = may_drive;
        }
        if !may_drive && self.state == State::Driven(peer) {
            self.stop_being_driven(now, &mut out);
            out.push(Action::Send(peer, Message::Leave { edge: self.entry.0, along: self.entry.1 }));
        }
        out
    }

    /// A machine's connection ended, cleanly or not.
    pub fn peer_disconnected(&mut self, peer: Machine, now: Instant) -> Vec<Action> {
        let mut out = Vec::new();
        self.peers.remove(&peer);
        match self.state {
            State::Driving(p) if p == peer => self.take_back(None, now, &mut out),
            State::Driven(by) if by == peer => self.stop_being_driven(now, &mut out),
            _ => {}
        }
        out
    }

    /// This machine's own keyboard or pointer did something.
    pub fn local(&mut self, input: Input, now: Instant) -> Vec<Action> {
        let mut out = Vec::new();
        match (self.state, input) {
            (State::Local, Input::PointerAtEdge { edge, along, button_held }) => {
                // Mid-drag, or just back from another machine: the edge is only an edge.
                if button_held || self.settle_until.is_some_and(|until| now < until) {
                    return out;
                }
                if let Some(crossing) = self.layout.cross(self.me, edge, along) {
                    if self.peers.contains_key(&crossing.to) {
                        out.push(Action::Capture { on: true, pointer: None });
                        self.hand_over(crossing.to, crossing.edge, crossing.along, now, &mut out);
                    }
                }
            }
            (State::Driving(peer), Input::Motion { dx, dy }) => {
                let seq = self.next_seq();
                out.push(Action::SendDatagram(peer, Datagram::Motion { seq, dx, dy }));
            }
            (State::Driving(peer), Input::Scroll { dx, dy }) => {
                let seq = self.next_seq();
                out.push(Action::SendDatagram(peer, Datagram::Scroll { seq, dx, dy }));
            }
            (State::Driving(peer), Input::Key { usage, down }) => out.push(Action::Send(peer, Message::Key { usage, down })),
            (State::Driving(peer), Input::Button { button, down }) => out.push(Action::Send(peer, Message::Button { button, down })),
            (State::Driving(peer), Input::ReturnShortcut | Input::CaptureLost) => {
                out.push(Action::Send(peer, Message::Recall));
                self.take_back(None, now, &mut out);
            }
            (State::Driven(by), Input::PointerAtEdge { edge, along, .. }) => {
                if self.exits & edge.bit() != 0 {
                    self.stop_being_driven(now, &mut out);
                    out.push(Action::Send(by, Message::Leave { edge, along }));
                }
            }
            // Someone at this machine wants it back: the pointer returns to the
            // driver through the edge it came in by.
            (State::Driven(by), Input::ReturnShortcut) => {
                self.stop_being_driven(now, &mut out);
                out.push(Action::Send(by, Message::Leave { edge: self.entry.0, along: self.entry.1 }));
            }
            _ => {}
        }
        out
    }

    /// A connected machine sent a message. One from a machine that is not
    /// connected, or that has no business sending it, does nothing.
    pub fn message(&mut self, from: Machine, message: Message, now: Instant) -> Vec<Action> {
        let mut out = Vec::new();
        let Some(&may_drive) = self.peers.get(&from) else { return out };
        match (self.state, message) {
            (state, Message::Enter { edge, along, exits }) => {
                let free = state == State::Local || state == State::Driven(from);
                if free && may_drive {
                    self.state = State::Driven(from);
                    self.entry = (edge, along);
                    self.exits = exits & 0b1111;
                    self.last_heard = Some(now);
                    out.push(Action::Inject(Inject::PointerTo { edge, along }));
                } else {
                    // Not allowed, or busy with another machine: straight back.
                    out.push(Action::Send(from, Message::Leave { edge, along }));
                }
            }
            (State::Driven(by), message) if by == from => {
                self.last_heard = Some(now);
                match message {
                    Message::Key { usage, down } => out.push(Action::Inject(Inject::Key { usage, down })),
                    Message::Button { button, down } => out.push(Action::Inject(Inject::Button { button, down })),
                    Message::ReleaseAll => out.push(Action::Inject(Inject::ReleaseAll)),
                    Message::Heartbeat(n) => out.push(Action::Send(from, Message::Heartbeat(n))),
                    Message::Recall | Message::Bye => self.stop_being_driven(now, &mut out),
                    _ => {}
                }
            }
            (State::Driving(peer), message) if peer == from => {
                self.last_heard = Some(now);
                match message {
                    Message::Leave { edge, along } => self.pointer_left(peer, edge, along, now, &mut out),
                    Message::Bye => self.take_back(None, now, &mut out),
                    _ => {}
                }
            }
            _ => {}
        }
        out
    }

    /// A connected machine sent pointer movement or scroll. Only the machine
    /// driving this one is listened to.
    pub fn datagram(&mut self, from: Machine, datagram: Datagram, now: Instant) -> Vec<Action> {
        if self.state != State::Driven(from) {
            return Vec::new();
        }
        self.last_heard = Some(now);
        vec![Action::Inject(match datagram {
            Datagram::Motion { dx, dy, .. } => Inject::Motion { dx, dy },
            Datagram::Scroll { dx, dy, .. } => Inject::Scroll { dx, dy },
        })]
    }

    /// The clock, while `wants_ticks`. Sends the driver's proof of life and
    /// gives up on a machine that has gone silent.
    pub fn tick(&mut self, now: Instant) -> Vec<Action> {
        let mut out = Vec::new();
        let silent = self.last_heard.is_some_and(|heard| now.saturating_duration_since(heard) > SILENCE);
        match self.state {
            State::Driving(peer) if silent => {
                out.push(Action::Send(peer, Message::Recall));
                self.take_back(None, now, &mut out);
            }
            State::Driving(peer) => {
                if self.last_sent.is_none_or(|sent| now.saturating_duration_since(sent) >= BEAT) {
                    self.last_sent = Some(now);
                    self.beat = self.beat.wrapping_add(1);
                    out.push(Action::Send(peer, Message::Heartbeat(self.beat)));
                }
            }
            State::Driven(_) if silent => self.stop_being_driven(now, &mut out),
            _ => {}
        }
        out
    }

    fn next_seq(&mut self) -> u32 {
        self.seq = self.seq.wrapping_add(1);
        self.seq
    }

    /// Gives the keyboard and pointer to `peer`. The capture is already on.
    fn hand_over(&mut self, peer: Machine, edge: Edge, along: u16, now: Instant, out: &mut Vec<Action>) {
        out.push(Action::Send(peer, Message::Enter { edge, along, exits: self.layout.exits(peer) }));
        self.state = State::Driving(peer);
        self.last_heard = Some(now);
        self.last_sent = Some(now);
    }

    /// The keyboard and pointer act on this machine again.
    fn take_back(&mut self, pointer: Option<(Edge, u16)>, now: Instant, out: &mut Vec<Action>) {
        self.state = State::Local;
        self.settle_until = Some(now + SETTLE);
        out.push(Action::Capture { on: false, pointer });
    }

    fn stop_being_driven(&mut self, now: Instant, out: &mut Vec<Action>) {
        self.state = State::Local;
        self.settle_until = Some(now + SETTLE);
        out.push(Action::Inject(Inject::ReleaseAll));
    }

    /// The machine being driven says the pointer left through one of its
    /// edges, or sent it straight back because it would not be driven.
    fn pointer_left(&mut self, peer: Machine, edge: Edge, along: u16, now: Instant, out: &mut Vec<Action>) {
        match self.layout.cross(peer, edge, along) {
            Some(crossing) if crossing.to == self.me => self.take_back(Some((crossing.edge, crossing.along)), now, out),
            // Past that edge is a third machine: it gets the pointer directly.
            Some(crossing) if self.peers.contains_key(&crossing.to) => self.hand_over(crossing.to, crossing.edge, crossing.along, now, out),
            // Nothing there, or a machine that is not connected. Sending the
            // pointer back in would have a peer that keeps saying "left" spin
            // both machines, so the pointer comes home instead.
            _ => self.take_back(None, now, out),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::Rect;

    const A: Machine = 1;
    const B: Machine = 2;
    const C: Machine = 3;

    /// Machines wired together in memory: what one sends, the other receives at
    /// once. What a machine is told to do locally is kept in its log.
    struct Desk {
        sessions: HashMap<Machine, Session>,
        logs: HashMap<Machine, Vec<Action>>,
        now: Instant,
        sent: usize,
    }

    impl Desk {
        /// A and B side by side, B to the right; with `three`, C to the right
        /// of B. A has the keyboard. Everyone may drive everyone.
        fn new(three: bool) -> Self {
            let mut layout = Layout::default();
            layout.place(A, Rect { x: 0, y: 0, width: 2000, height: 1000 });
            layout.place(B, Rect { x: 2000, y: 0, width: 1000, height: 1000 });
            let machines: &[Machine] = if three { &[A, B, C] } else { &[A, B] };
            if three {
                layout.place(C, Rect { x: 3000, y: 0, width: 1000, height: 1000 });
            }
            let mut sessions = HashMap::new();
            for &m in machines {
                let mut s = Session::new(m);
                s.set_layout(layout.clone());
                for &other in machines.iter().filter(|o| **o != m) {
                    s.peer_connected(other, true);
                }
                sessions.insert(m, s);
            }
            Desk { sessions, logs: machines.iter().map(|m| (*m, Vec::new())).collect(), now: Instant::now(), sent: 0 }
        }

        fn deliver(&mut self, from: Machine, actions: Vec<Action>) {
            for action in actions {
                self.sent += 1;
                assert!(self.sent < 10_000, "two machines are answering each other without end");
                match action {
                    Action::Send(to, message) => {
                        let replies = self.sessions.get_mut(&to).map(|s| s.message(from, message, self.now)).unwrap_or_default();
                        self.deliver(to, replies);
                    }
                    Action::SendDatagram(to, datagram) => {
                        let replies = self.sessions.get_mut(&to).map(|s| s.datagram(from, datagram, self.now)).unwrap_or_default();
                        self.deliver(to, replies);
                    }
                    other => self.logs.get_mut(&from).unwrap().push(other),
                }
            }
        }

        fn input(&mut self, at: Machine, input: Input) {
            let actions = self.sessions.get_mut(&at).unwrap().local(input, self.now);
            self.deliver(at, actions);
        }

        fn tick_all(&mut self) {
            for m in self.sessions.keys().copied().collect::<Vec<_>>() {
                let actions = self.sessions.get_mut(&m).unwrap().tick(self.now);
                self.deliver(m, actions);
            }
        }

        fn wait(&mut self, time: Duration) {
            self.now += time;
        }

        fn state(&self, m: Machine) -> State {
            self.sessions[&m].state()
        }

        /// What `m` was told to do locally since the last call.
        fn took(&mut self, m: Machine) -> Vec<Action> {
            std::mem::take(self.logs.get_mut(&m).unwrap())
        }

        fn push_right_edge_of_a(&mut self) {
            self.input(A, Input::PointerAtEdge { edge: Edge::Right, along: 30000, button_held: false });
        }
    }

    #[test]
    fn pushing_the_edge_hands_the_keyboard_and_pointer_over() {
        let mut desk = Desk::new(false);
        desk.push_right_edge_of_a();
        assert_eq!((desk.state(A), desk.state(B)), (State::Driving(B), State::Driven(A)));
        assert_eq!(desk.took(A), [Action::Capture { on: true, pointer: None }]);
        assert_eq!(desk.took(B), [Action::Inject(Inject::PointerTo { edge: Edge::Left, along: 30000 })]);
        assert!(desk.sessions[&A].wants_ticks() && desk.sessions[&B].wants_ticks());
    }

    #[test]
    fn what_is_typed_and_moved_reaches_the_driven_machine_and_only_it() {
        let mut desk = Desk::new(true);
        desk.push_right_edge_of_a();
        desk.took(B);
        desk.input(A, Input::Key { usage: 4, down: true });
        desk.input(A, Input::Motion { dx: 12, dy: -3 });
        desk.input(A, Input::Button { button: 1, down: true });
        desk.input(A, Input::Scroll { dx: 0, dy: -120 });
        assert_eq!(
            desk.took(B),
            [
                Action::Inject(Inject::Key { usage: 4, down: true }),
                Action::Inject(Inject::Motion { dx: 12, dy: -3 }),
                Action::Inject(Inject::Button { button: 1, down: true }),
                Action::Inject(Inject::Scroll { dx: 0, dy: -120 }),
            ]
        );
        assert!(desk.took(C).is_empty());
    }

    #[test]
    fn nothing_is_sent_while_the_pointer_is_at_home() {
        let mut desk = Desk::new(false);
        for input in [Input::Key { usage: 4, down: true }, Input::Motion { dx: 5, dy: 5 }, Input::Button { button: 1, down: true }, Input::Scroll { dx: 0, dy: 1 }] {
            desk.input(A, input);
        }
        assert_eq!(desk.sent, 0);
        assert!(!desk.sessions[&A].wants_ticks());
        let now = desk.now;
        assert!(desk.sessions.get_mut(&A).unwrap().tick(now).is_empty());
    }

    #[test]
    fn the_pointer_comes_back_through_the_edge_it_left_by() {
        let mut desk = Desk::new(false);
        desk.push_right_edge_of_a();
        desk.input(A, Input::Key { usage: 4, down: true });
        desk.took(A);
        desk.took(B);
        // On B, the top edge leads nowhere: reaching it does nothing.
        desk.input(B, Input::PointerAtEdge { edge: Edge::Top, along: 100, button_held: false });
        assert_eq!(desk.state(B), State::Driven(A));
        // Its left edge leads back to A.
        desk.input(B, Input::PointerAtEdge { edge: Edge::Left, along: 50000, button_held: false });
        assert_eq!((desk.state(A), desk.state(B)), (State::Local, State::Local));
        assert_eq!(desk.took(B), [Action::Inject(Inject::ReleaseAll)]);
        assert_eq!(desk.took(A), [Action::Capture { on: false, pointer: Some((Edge::Right, 50000)) }]);
    }

    #[test]
    fn a_drag_does_not_cross_the_edge() {
        let mut desk = Desk::new(false);
        desk.input(A, Input::PointerAtEdge { edge: Edge::Right, along: 30000, button_held: true });
        assert_eq!(desk.state(A), State::Local);
        assert_eq!(desk.sent, 0);
    }

    #[test]
    fn an_edge_with_no_machine_or_an_unconnected_one_is_only_an_edge() {
        let mut desk = Desk::new(false);
        desk.input(A, Input::PointerAtEdge { edge: Edge::Left, along: 30000, button_held: false });
        assert_eq!(desk.state(A), State::Local);
        let now = desk.now;
        desk.sessions.get_mut(&A).unwrap().peer_disconnected(B, now);
        desk.push_right_edge_of_a();
        assert_eq!(desk.state(A), State::Local);
        assert_eq!(desk.sent, 0);
    }

    #[test]
    fn a_machine_without_the_permission_cannot_drive_and_is_not_asked_again_at_once() {
        let mut desk = Desk::new(false);
        let now = desk.now;
        desk.sessions.get_mut(&B).unwrap().set_may_drive(A, false, now);
        desk.push_right_edge_of_a();
        assert_eq!((desk.state(A), desk.state(B)), (State::Local, State::Local));
        assert!(desk.took(B).is_empty(), "nothing was injected on the machine that said no");
        assert_eq!(desk.took(A), [Action::Capture { on: true, pointer: None }, Action::Capture { on: false, pointer: Some((Edge::Right, 30000)) }]);
        // The pointer is still against the edge: no second try until it settles.
        let before = desk.sent;
        desk.push_right_edge_of_a();
        assert_eq!(desk.sent, before);
        desk.wait(SETTLE);
        desk.push_right_edge_of_a();
        assert!(desk.sent > before);
        assert_eq!(desk.state(A), State::Local);
    }

    #[test]
    fn taking_the_permission_back_ends_the_driving_at_once() {
        let mut desk = Desk::new(false);
        desk.push_right_edge_of_a();
        desk.input(A, Input::Key { usage: 4, down: true });
        desk.took(A);
        desk.took(B);
        let now = desk.now;
        let actions = desk.sessions.get_mut(&B).unwrap().set_may_drive(A, false, now);
        desk.deliver(B, actions);
        assert_eq!((desk.state(A), desk.state(B)), (State::Local, State::Local));
        assert_eq!(desk.took(B), [Action::Inject(Inject::ReleaseAll)]);
        assert_eq!(desk.took(A), [Action::Capture { on: false, pointer: Some((Edge::Right, 30000)) }]);
    }

    #[test]
    fn the_return_shortcut_works_from_either_machine() {
        let mut desk = Desk::new(false);
        desk.push_right_edge_of_a();
        desk.took(A);
        desk.took(B);
        desk.input(A, Input::ReturnShortcut);
        assert_eq!((desk.state(A), desk.state(B)), (State::Local, State::Local));
        assert_eq!(desk.took(A), [Action::Capture { on: false, pointer: None }]);
        assert_eq!(desk.took(B), [Action::Inject(Inject::ReleaseAll)]);

        desk.wait(SETTLE);
        desk.push_right_edge_of_a();
        desk.took(A);
        desk.took(B);
        desk.input(B, Input::ReturnShortcut);
        assert_eq!((desk.state(A), desk.state(B)), (State::Local, State::Local));
        assert_eq!(desk.took(B), [Action::Inject(Inject::ReleaseAll)]);
        assert_eq!(desk.took(A), [Action::Capture { on: false, pointer: Some((Edge::Right, 30000)) }]);
    }

    #[test]
    fn losing_the_capture_gives_the_keyboard_back_to_this_machine() {
        let mut desk = Desk::new(false);
        desk.push_right_edge_of_a();
        desk.took(A);
        desk.took(B);
        desk.input(A, Input::CaptureLost);
        assert_eq!((desk.state(A), desk.state(B)), (State::Local, State::Local));
        assert_eq!(desk.took(B), [Action::Inject(Inject::ReleaseAll)]);
    }

    #[test]
    fn a_dropped_connection_frees_both_machines_and_every_held_key() {
        let mut desk = Desk::new(false);
        desk.push_right_edge_of_a();
        desk.input(A, Input::Key { usage: 4, down: true });
        desk.took(A);
        desk.took(B);
        let now = desk.now;
        let at_a = desk.sessions.get_mut(&A).unwrap().peer_disconnected(B, now);
        let at_b = desk.sessions.get_mut(&B).unwrap().peer_disconnected(A, now);
        assert_eq!(at_a, [Action::Capture { on: false, pointer: None }]);
        assert_eq!(at_b, [Action::Inject(Inject::ReleaseAll)]);
        assert_eq!((desk.state(A), desk.state(B)), (State::Local, State::Local));
    }

    #[test]
    fn heartbeats_keep_a_quiet_link_up() {
        let mut desk = Desk::new(false);
        desk.push_right_edge_of_a();
        for _ in 0..40 {
            desk.wait(Duration::from_millis(250));
            desk.tick_all();
        }
        assert_eq!((desk.state(A), desk.state(B)), (State::Driving(B), State::Driven(A)));
    }

    #[test]
    fn a_machine_that_goes_silent_is_given_up_on() {
        // B stops answering: A takes its keyboard back.
        let mut desk = Desk::new(false);
        desk.push_right_edge_of_a();
        desk.took(A);
        let silent_b = desk.sessions.remove(&B).unwrap();
        desk.wait(SILENCE + Duration::from_millis(1));
        desk.tick_all();
        assert_eq!(desk.state(A), State::Local);
        assert_eq!(desk.took(A), [Action::Capture { on: false, pointer: None }]);

        // A stops sending: B lets go of what A held.
        let mut b = silent_b;
        assert_eq!(b.state(), State::Driven(A));
        assert!(b.tick(desk.now - Duration::from_millis(2)).is_empty());
        assert_eq!(b.tick(desk.now), [Action::Inject(Inject::ReleaseAll)]);
        assert_eq!(b.state(), State::Local);
    }

    #[test]
    fn only_the_machine_driving_is_listened_to() {
        let mut desk = Desk::new(true);
        desk.push_right_edge_of_a();
        desk.took(B);
        let now = desk.now;
        let b = desk.sessions.get_mut(&B).unwrap();
        // C is paired, connected and allowed to drive, but it is not driving.
        assert!(b.message(C, Message::Key { usage: 4, down: true }, now).is_empty());
        assert!(b.message(C, Message::Recall, now).is_empty());
        assert!(b.datagram(C, Datagram::Motion { seq: 1, dx: 9, dy: 9 }, now).is_empty());
        assert_eq!(b.state(), State::Driven(A));
        // It cannot take over either: it is sent straight back.
        assert_eq!(b.message(C, Message::Enter { edge: Edge::Right, along: 5, exits: 0 }, now), [Action::Send(C, Message::Leave { edge: Edge::Right, along: 5 })]);
        // And a machine that is not connected at all gets no answer.
        assert!(b.message(77, Message::Enter { edge: Edge::Right, along: 5, exits: 0 }, now).is_empty());
        assert!(b.datagram(77, Datagram::Motion { seq: 1, dx: 9, dy: 9 }, now).is_empty());

        // The machine with the keyboard takes no input from the one it drives.
        let a = desk.sessions.get_mut(&A).unwrap();
        assert!(a.message(B, Message::Key { usage: 4, down: true }, now).is_empty());
        assert!(a.datagram(B, Datagram::Motion { seq: 1, dx: 9, dy: 9 }, now).is_empty());
        assert_eq!(a.message(B, Message::Enter { edge: Edge::Left, along: 5, exits: 0 }, now), [Action::Send(B, Message::Leave { edge: Edge::Left, along: 5 })]);
        assert_eq!(a.state(), State::Driving(B));
    }

    #[test]
    fn the_pointer_goes_on_to_a_third_machine_and_all_the_way_back() {
        let mut desk = Desk::new(true);
        desk.push_right_edge_of_a();
        desk.took(A);
        desk.took(B);
        // Across B and out of its right edge: C is there.
        desk.input(B, Input::PointerAtEdge { edge: Edge::Right, along: 10000, button_held: false });
        assert_eq!((desk.state(A), desk.state(B), desk.state(C)), (State::Driving(C), State::Local, State::Driven(A)));
        assert!(desk.took(A).is_empty(), "the capture stays on from B to C");
        assert_eq!(desk.took(B), [Action::Inject(Inject::ReleaseAll)]);
        assert_eq!(desk.took(C), [Action::Inject(Inject::PointerTo { edge: Edge::Left, along: 10000 })]);
        desk.input(A, Input::Key { usage: 5, down: true });
        assert_eq!(desk.took(C), [Action::Inject(Inject::Key { usage: 5, down: true })]);
        assert!(desk.took(B).is_empty());
        // Back through B to A.
        desk.input(C, Input::PointerAtEdge { edge: Edge::Left, along: 20000, button_held: false });
        assert_eq!((desk.state(A), desk.state(B), desk.state(C)), (State::Driving(B), State::Driven(A), State::Local));
        desk.input(B, Input::PointerAtEdge { edge: Edge::Left, along: 20000, button_held: false });
        assert_eq!((desk.state(A), desk.state(B), desk.state(C)), (State::Local, State::Local, State::Local));
    }

    #[test]
    fn a_machine_that_keeps_saying_the_pointer_left_cannot_keep_two_machines_busy() {
        let mut desk = Desk::new(false);
        desk.push_right_edge_of_a();
        let now = desk.now;
        let a = desk.sessions.get_mut(&A).unwrap();
        // B claims the pointer left through an edge that leads nowhere.
        let actions = a.message(B, Message::Leave { edge: Edge::Top, along: 1 }, now);
        assert_eq!(actions, [Action::Capture { on: false, pointer: None }]);
        assert_eq!(a.state(), State::Local);
        // Further claims do nothing at all.
        assert!(a.message(B, Message::Leave { edge: Edge::Top, along: 1 }, now).is_empty());
        assert!(a.message(B, Message::Leave { edge: Edge::Left, along: 1 }, now).is_empty());
    }
}
