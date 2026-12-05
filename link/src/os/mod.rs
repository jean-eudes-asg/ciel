// The system side: what sees and withholds a machine's own input, and what
// acts on a peer's. One back end per system; what they share (the key table,
// the arithmetic of screen edges) is plain code tested everywhere.

pub mod edge;
pub mod keys;

#[cfg(target_os = "macos")]
pub mod macos;
