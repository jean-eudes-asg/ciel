// The system side: what sees and withholds a machine's own input, and what
// acts on a peer's. One back end per system; what they share (the key table,
// the arithmetic of screen edges) is plain code tested everywhere.

#[cfg(any(target_os = "macos", windows))]
pub mod board;
pub mod edge;
pub mod keys;
pub mod motion;

#[cfg(target_os = "macos")]
pub mod macos;

// `ciel_link_check_windows` lets the Windows back end be type-checked on
// another system: RUSTFLAGS='--cfg ciel_link_check_windows' cargo check -p ciel-link --lib
#[cfg(any(windows, ciel_link_check_windows))]
pub mod windows;
