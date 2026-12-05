// The messages two linked machines exchange, and their bytes.
//
// On a stream, a message is one byte of type, two bytes of length (little
// endian), then that many bytes. A receiver skips a type it does not know using
// the length, and ignores bytes after the fields it knows, so a newer Ciel can
// add messages and fields without breaking an older one.
//
// Pointer movement and scroll go as datagrams instead: nine bytes, no length.
// One lost on the way is not sent again.
//
// Everything read here came from the network. Each length and index is checked
// before it is used, and nothing in this file can panic on any input.

/// The protocol's version. Peers with different majors do not talk; a higher
/// minor only adds what an older peer skips.
pub const VERSION_MAJOR: u8 = 1;
pub const VERSION_MINOR: u8 = 0;

/// The most bytes a message carries after its three-byte header.
pub const MAX_PAYLOAD: usize = u16::MAX as usize;
/// The most bytes of a machine's name.
pub const MAX_NAME: usize = 64;
/// The most screens one machine reports.
pub const MAX_SCREENS: usize = 16;

/// What a machine can do, sent in Hello. Peers use what both have.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Caps(pub u32);

impl Caps {
    pub const CONTROL: Caps = Caps(1);
    pub const CLIPBOARD: Caps = Caps(1 << 1);
    pub const FILES: Caps = Caps(1 << 2);
    pub const MICROPHONE: Caps = Caps(1 << 3);
    pub const SCREEN: Caps = Caps(1 << 4);

    pub fn has(self, other: Caps) -> bool {
        self.0 & other.0 == other.0
    }

    pub fn with(self, other: Caps) -> Caps {
        Caps(self.0 | other.0)
    }

    pub fn common(self, other: Caps) -> Caps {
        Caps(self.0 & other.0)
    }
}

/// A side of a machine's screen area.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Edge {
    Left,
    Right,
    Top,
    Bottom,
}

impl Edge {
    pub fn opposite(self) -> Edge {
        match self {
            Edge::Left => Edge::Right,
            Edge::Right => Edge::Left,
            Edge::Top => Edge::Bottom,
            Edge::Bottom => Edge::Top,
        }
    }

    /// This edge's bit in a set of edges (Enter's `exits`).
    pub fn bit(self) -> u8 {
        1 << self.code()
    }

    fn code(self) -> u8 {
        match self {
            Edge::Left => 0,
            Edge::Right => 1,
            Edge::Top => 2,
            Edge::Bottom => 3,
        }
    }

    fn from_code(code: u8) -> Option<Edge> {
        Some(match code {
            0 => Edge::Left,
            1 => Edge::Right,
            2 => Edge::Top,
            3 => Edge::Bottom,
            _ => return None,
        })
    }
}

/// One monitor, in its machine's own coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Screen {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    /// The scale in thousandths: 2000 on a Retina screen.
    pub scale_permille: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Message {
    /// First on every connection, both ways.
    Hello { major: u8, minor: u8, caps: Caps, name: String },
    /// This machine's monitors, sent after Hello and whenever they change.
    Screens(Vec<Screen>),
    /// "The keyboard and pointer are yours": the pointer comes in through the
    /// receiver's `edge`, `along` of the way down or across it (0 to 65535).
    /// `exits` is the set of the receiver's edges (`Edge::bit`) with a machine
    /// past them: reaching one of those hands the pointer on.
    Enter { edge: Edge, along: u16, exits: u8 },
    /// "Take them back": the pointer left through the sender's `edge`.
    Leave { edge: Edge, along: u16 },
    /// A physical key, as its USB HID usage on the keyboard page. The machine
    /// that receives it decides the character with its own layout.
    Key { usage: u16, down: bool },
    /// A mouse button: 1 left, 2 right, 3 middle, then the extra ones.
    Button { button: u8, down: bool },
    /// Let go of every key and button held on the sender's behalf.
    ReleaseAll,
    /// "I am taking the keyboard and pointer back", from the machine that had
    /// handed them over. The receiver lets go of everything it held.
    Recall,
    /// Proof of life while one machine drives another; the number comes back.
    Heartbeat(u32),
    /// A clean goodbye.
    Bye,
    /// A type this version does not know: skipped.
    Unknown(u8),
}

/// Why bytes are not a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Malformed(pub &'static str);

const HELLO: u8 = 1;
const SCREENS: u8 = 2;
const ENTER: u8 = 3;
const LEAVE: u8 = 4;
const KEY: u8 = 5;
const BUTTON: u8 = 6;
const RELEASE_ALL: u8 = 7;
const HEARTBEAT: u8 = 8;
const BYE: u8 = 9;
const RECALL: u8 = 10;

/// `name` cut to MAX_NAME bytes without splitting a character.
fn clip(name: &str) -> &str {
    let mut end = name.len().min(MAX_NAME);
    while !name.is_char_boundary(end) {
        end -= 1;
    }
    &name[..end]
}

impl Message {
    /// Adds the message's bytes to `out`. An Unknown adds nothing: it is only
    /// ever read.
    pub fn encode(&self, out: &mut Vec<u8>) {
        let kind = match self {
            Message::Hello { .. } => HELLO,
            Message::Screens(_) => SCREENS,
            Message::Enter { .. } => ENTER,
            Message::Leave { .. } => LEAVE,
            Message::Key { .. } => KEY,
            Message::Button { .. } => BUTTON,
            Message::ReleaseAll => RELEASE_ALL,
            Message::Heartbeat(_) => HEARTBEAT,
            Message::Bye => BYE,
            Message::Recall => RECALL,
            Message::Unknown(_) => return,
        };
        let start = out.len();
        out.extend_from_slice(&[kind, 0, 0]);
        match self {
            Message::Hello { major, minor, caps, name } => {
                let name = clip(name);
                out.extend_from_slice(&[*major, *minor]);
                out.extend_from_slice(&caps.0.to_le_bytes());
                out.push(name.len() as u8);
                out.extend_from_slice(name.as_bytes());
            }
            Message::Screens(screens) => {
                let screens = &screens[..screens.len().min(MAX_SCREENS)];
                out.push(screens.len() as u8);
                for s in screens {
                    out.extend_from_slice(&s.x.to_le_bytes());
                    out.extend_from_slice(&s.y.to_le_bytes());
                    out.extend_from_slice(&s.width.to_le_bytes());
                    out.extend_from_slice(&s.height.to_le_bytes());
                    out.extend_from_slice(&s.scale_permille.to_le_bytes());
                }
            }
            Message::Enter { edge, along, exits } => {
                out.push(edge.code());
                out.extend_from_slice(&along.to_le_bytes());
                out.push(*exits);
            }
            Message::Leave { edge, along } => {
                out.push(edge.code());
                out.extend_from_slice(&along.to_le_bytes());
            }
            Message::Key { usage, down } => {
                out.extend_from_slice(&usage.to_le_bytes());
                out.push(*down as u8);
            }
            Message::Button { button, down } => out.extend_from_slice(&[*button, *down as u8]),
            Message::Heartbeat(n) => out.extend_from_slice(&n.to_le_bytes()),
            Message::ReleaseAll | Message::Recall | Message::Bye | Message::Unknown(_) => {}
        }
        let len = (out.len() - start - 3) as u16;
        out[start + 1..start + 3].copy_from_slice(&len.to_le_bytes());
    }

    /// The first message in `buf` and how many bytes it took, or None when the
    /// rest of it has not arrived yet.
    pub fn decode(buf: &[u8]) -> Result<Option<(Message, usize)>, Malformed> {
        let Some(&[kind, lo, hi]) = buf.first_chunk::<3>() else {
            return Ok(None);
        };
        let len = u16::from_le_bytes([lo, hi]) as usize;
        let Some(payload) = buf.get(3..3 + len) else {
            return Ok(None);
        };
        let mut r = Reader(payload);
        let message = match kind {
            HELLO => {
                let (major, minor) = (r.u8()?, r.u8()?);
                let caps = Caps(r.u32()?);
                let len = r.u8()? as usize;
                if len > MAX_NAME {
                    return Err(Malformed("a name longer than allowed"));
                }
                let name = std::str::from_utf8(r.bytes(len)?).map_err(|_| Malformed("a name that is not text"))?;
                Message::Hello { major, minor, caps, name: clean_name(name) }
            }
            SCREENS => {
                let count = r.u8()? as usize;
                if count > MAX_SCREENS {
                    return Err(Malformed("more screens than allowed"));
                }
                let mut screens = Vec::with_capacity(count);
                for _ in 0..count {
                    screens.push(Screen { x: r.i32()?, y: r.i32()?, width: r.u32()?, height: r.u32()?, scale_permille: r.u16()? });
                }
                Message::Screens(screens)
            }
            ENTER | LEAVE => {
                let edge = Edge::from_code(r.u8()?).ok_or(Malformed("an edge that does not exist"))?;
                let along = r.u16()?;
                if kind == ENTER {
                    // Only the four edges: any other bit is dropped.
                    Message::Enter { edge, along, exits: r.u8()? & 0b1111 }
                } else {
                    Message::Leave { edge, along }
                }
            }
            KEY => Message::Key { usage: r.u16()?, down: r.flag()? },
            BUTTON => Message::Button { button: r.u8()?, down: r.flag()? },
            RELEASE_ALL => Message::ReleaseAll,
            HEARTBEAT => Message::Heartbeat(r.u32()?),
            BYE => Message::Bye,
            RECALL => Message::Recall,
            other => Message::Unknown(other),
        };
        Ok(Some((message, 3 + len)))
    }
}

/// A name as it may be shown: no control characters, so it cannot break a line
/// in the log or in the trust list's file.
pub fn clean_name(name: &str) -> String {
    clip(name).chars().filter(|c| !c.is_control()).collect::<String>().trim().to_string()
}

/// Reads fields off the front of a payload; short data is an error, never a panic.
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn bytes(&mut self, n: usize) -> Result<&'a [u8], Malformed> {
        if self.0.len() < n {
            return Err(Malformed("a message shorter than its fields"));
        }
        let (head, rest) = self.0.split_at(n);
        self.0 = rest;
        Ok(head)
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N], Malformed> {
        let mut out = [0u8; N];
        out.copy_from_slice(self.bytes(N)?);
        Ok(out)
    }

    fn u8(&mut self) -> Result<u8, Malformed> {
        Ok(self.array::<1>()?[0])
    }

    fn flag(&mut self) -> Result<bool, Malformed> {
        match self.u8()? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(Malformed("a yes/no that is neither")),
        }
    }

    fn u16(&mut self) -> Result<u16, Malformed> {
        Ok(u16::from_le_bytes(self.array()?))
    }

    fn u32(&mut self) -> Result<u32, Malformed> {
        Ok(u32::from_le_bytes(self.array()?))
    }

    fn i32(&mut self) -> Result<i32, Malformed> {
        Ok(i32::from_le_bytes(self.array()?))
    }
}

// ── Datagrams ─────────────────────────────────────────────────────────────────

/// What travels unreliably. Movement is relative, so datagrams that arrive out
/// of order still add up to the right place; `seq` only lets the receiver count
/// what was lost.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Datagram {
    Motion { seq: u32, dx: i16, dy: i16 },
    Scroll { seq: u32, dx: i16, dy: i16 },
}

const MOTION: u8 = 1;
const SCROLL: u8 = 2;

impl Datagram {
    pub fn encode(&self) -> [u8; 9] {
        let (kind, seq, dx, dy) = match *self {
            Datagram::Motion { seq, dx, dy } => (MOTION, seq, dx, dy),
            Datagram::Scroll { seq, dx, dy } => (SCROLL, seq, dx, dy),
        };
        let mut out = [0u8; 9];
        out[0] = kind;
        out[1..5].copy_from_slice(&seq.to_le_bytes());
        out[5..7].copy_from_slice(&dx.to_le_bytes());
        out[7..9].copy_from_slice(&dy.to_le_bytes());
        out
    }

    /// None for anything that is not a datagram this version knows: it is dropped.
    pub fn decode(buf: &[u8]) -> Option<Datagram> {
        let mut r = Reader(buf);
        let kind = r.u8().ok()?;
        let seq = r.u32().ok()?;
        let dx = i16::from_le_bytes(r.array().ok()?);
        let dy = i16::from_le_bytes(r.array().ok()?);
        match kind {
            MOTION => Some(Datagram::Motion { seq, dx, dy }),
            SCROLL => Some(Datagram::Scroll { seq, dx, dy }),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(m: &Message) -> Vec<u8> {
        let mut out = Vec::new();
        m.encode(&mut out);
        out
    }

    fn samples() -> Vec<Message> {
        vec![
            Message::Hello { major: VERSION_MAJOR, minor: VERSION_MINOR, caps: Caps::CONTROL.with(Caps::CLIPBOARD), name: "Bureau de Théo".into() },
            Message::Screens(vec![
                Screen { x: 0, y: 0, width: 2560, height: 1440, scale_permille: 1000 },
                Screen { x: -1512, y: 200, width: 1512, height: 982, scale_permille: 2000 },
            ]),
            Message::Screens(vec![]),
            Message::Enter { edge: Edge::Left, along: 40000, exits: Edge::Left.bit() | Edge::Top.bit() },
            Message::Leave { edge: Edge::Bottom, along: 0 },
            Message::Key { usage: 0x04, down: true },
            Message::Button { button: 2, down: false },
            Message::ReleaseAll,
            Message::Heartbeat(u32::MAX),
            Message::Recall,
            Message::Bye,
        ]
    }

    #[test]
    fn every_message_comes_back_as_it_was_sent() {
        for m in samples() {
            let b = bytes(&m);
            assert_eq!(Message::decode(&b), Ok(Some((m, b.len()))));
        }
    }

    #[test]
    fn a_message_cut_short_waits_for_the_rest() {
        for m in samples() {
            let b = bytes(&m);
            for cut in 0..b.len() {
                assert_eq!(Message::decode(&b[..cut]), Ok(None), "{m:?} cut at {cut}");
            }
        }
    }

    #[test]
    fn messages_in_a_row_are_read_one_at_a_time() {
        let mut stream = Vec::new();
        for m in samples() {
            m.encode(&mut stream);
        }
        let mut rest = &stream[..];
        for m in samples() {
            let (got, used) = Message::decode(rest).unwrap().unwrap();
            assert_eq!(got, m);
            rest = &rest[used..];
        }
        assert!(rest.is_empty());
    }

    #[test]
    fn an_unknown_type_is_skipped_by_its_length() {
        let mut stream = vec![200, 4, 0, 9, 9, 9, 9];
        Message::Bye.encode(&mut stream);
        assert_eq!(Message::decode(&stream), Ok(Some((Message::Unknown(200), 7))));
        assert_eq!(Message::decode(&stream[7..]), Ok(Some((Message::Bye, 3))));
    }

    #[test]
    fn fields_added_by_a_newer_version_are_ignored() {
        // A Key with two bytes after the fields this version knows.
        let b = [KEY, 5, 0, 0x04, 0, 1, 77, 77];
        assert_eq!(Message::decode(&b), Ok(Some((Message::Key { usage: 4, down: true }, 8))));
    }

    #[test]
    fn what_the_protocol_does_not_allow_is_refused() {
        // A length that says less than the fields need.
        assert!(Message::decode(&[KEY, 1, 0, 4]).is_err());
        // An edge that does not exist.
        assert!(Message::decode(&[ENTER, 4, 0, 9, 0, 0, 0]).is_err());
        // Bits that are no edge are dropped from the exits.
        assert_eq!(Message::decode(&[ENTER, 4, 0, 1, 0, 0, 0xff]), Ok(Some((Message::Enter { edge: Edge::Right, along: 0, exits: 0b1111 }, 7))));
        // A yes/no of 2.
        assert!(Message::decode(&[BUTTON, 2, 0, 1, 2]).is_err());
        // More screens than allowed.
        assert!(Message::decode(&[SCREENS, 1, 0, 17]).is_err());
        // A name longer than allowed, and one that is not text.
        let mut long = vec![HELLO, 0, 0, 1, 0, 0, 0, 0, 0, 65];
        long.extend_from_slice(&[b'a'; 65]);
        let len = (long.len() - 3) as u16;
        long[1..3].copy_from_slice(&len.to_le_bytes());
        assert!(Message::decode(&long).is_err());
        assert!(Message::decode(&[HELLO, 9, 0, 1, 0, 0, 0, 0, 0, 2, 0xff, 0xfe]).is_err());
    }

    #[test]
    fn a_name_is_cut_at_a_character_and_cleaned() {
        let long = "é".repeat(40);
        let b = bytes(&Message::Hello { major: 1, minor: 0, caps: Caps::default(), name: long });
        let Some((Message::Hello { name, .. }, _)) = Message::decode(&b).unwrap() else { panic!() };
        assert_eq!(name, "é".repeat(32));
        assert_eq!(clean_name("  PC\n\tdu salon\u{7} "), "PCdu salon");
    }

    #[test]
    fn datagrams_come_back_and_junk_is_dropped() {
        for d in [Datagram::Motion { seq: 7, dx: -3, dy: 250 }, Datagram::Scroll { seq: u32::MAX, dx: 0, dy: -120 }] {
            assert_eq!(Datagram::decode(&d.encode()), Some(d));
        }
        assert_eq!(Datagram::decode(&[]), None);
        assert_eq!(Datagram::decode(&[MOTION, 1, 2, 3]), None);
        assert_eq!(Datagram::decode(&[99, 0, 0, 0, 0, 0, 0, 0, 0]), None);
    }

    #[test]
    fn caps_combine() {
        let mine = Caps::CONTROL.with(Caps::CLIPBOARD).with(Caps::SCREEN);
        let theirs = Caps::CONTROL.with(Caps::FILES);
        assert_eq!(mine.common(theirs), Caps::CONTROL);
        assert!(mine.has(Caps::SCREEN) && !theirs.has(Caps::SCREEN));
    }

    /// Not a fuzzer, but half a million buffers of noise and of damaged real
    /// messages: decoding any of them returns, and never claims more bytes than
    /// it was given.
    #[test]
    fn no_input_makes_the_decoder_panic() {
        let mut state = 0x9E37_79B9_7F4A_7C15u64;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        let real: Vec<Vec<u8>> = samples().iter().map(bytes).collect();
        for round in 0..500_000u32 {
            let mut buf = if round % 2 == 0 {
                (0..next() % 40).map(|_| next() as u8).collect::<Vec<u8>>()
            } else {
                real[(next() % real.len() as u64) as usize].clone()
            };
            if round % 2 == 1 && !buf.is_empty() {
                let at = (next() % buf.len() as u64) as usize;
                buf[at] = next() as u8;
            }
            if let Ok(Some((_, used))) = Message::decode(&buf) {
                assert!(used <= buf.len());
            }
            let _ = Datagram::decode(&buf);
        }
    }
}
