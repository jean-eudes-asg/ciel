//! Ciel Link's engine: what lets one keyboard and mouse drive every machine the
//! user paired.
//!
//! - `identity`: this machine's key, and the list of machines it trusts.
//! - `transport`: the encrypted connection, where each end accepts only a key
//!   it was told to expect.
//! - `pairing`: how two machines come to trust each other, with a six-digit
//!   number the user compares on both screens.
//! - `proto`: the messages, and a decoder that never trusts a length or an index
//!   from the network.
//! - `layout`: which machine is past which screen edge.
//! - `session`: which machine has the keyboard and pointer, and what each
//!   event does about it.
//! - `node`: one machine's end, running: the listener, the connections, and
//!   the loop that feeds the session and carries out what it decides.
//! - `os`: the system back ends that see and withhold a machine's own input
//!   and act on a peer's.
//!
//! Nothing here knows about Tauri, the keychain or the island: the app starts
//! the engine and shows its state.
//!
//! A paired machine that holds the Control permission can type anything on this
//! one. Pairing is the boundary: nothing in this crate trusts a name, an address
//! or anything else a peer says about itself.

pub mod identity;
pub mod layout;
pub mod node;
pub mod os;
pub mod pairing;
pub mod proto;
pub mod session;
pub mod transport;

/// What can go wrong between two machines. The text is for the log, never shown
/// as is to the user.
#[derive(Debug)]
pub enum Error {
    /// The socket could not be opened.
    Io(std::io::Error),
    /// The connection was not made: no answer, or one side refused the other's key.
    Connect(String),
    /// The connection or a stream ended before the exchange did.
    Closed(String),
    /// The peer sent something the protocol does not allow.
    Protocol(&'static str),
    /// A step took longer than it may.
    Timeout,
    /// The user, here or on the other machine, said no.
    Rejected,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Io(e) => write!(f, "socket: {e}"),
            Error::Connect(e) => write!(f, "no connection: {e}"),
            Error::Closed(e) => write!(f, "closed early: {e}"),
            Error::Protocol(e) => write!(f, "protocol: {e}"),
            Error::Timeout => f.write_str("timed out"),
            Error::Rejected => f.write_str("refused by the user"),
        }
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Error::Io(e)
    }
}
