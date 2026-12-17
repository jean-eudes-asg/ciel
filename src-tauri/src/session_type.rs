// Only the pet's message box calls this. Pane targets are learned from the
// relay's own ancestors, never from a message, hook payload or webview.
use std::process::{Command, Stdio};
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Clone, PartialEq, Debug)]
enum Target {
    Zellij { session: String, pane: String },
    Tmux { socket: String, pane: String },
}

#[derive(Clone, PartialEq, Debug)]
pub struct Pane {
    pid: u32,
    started: u64,
    target: Target,
}

#[cfg(any(target_os = "linux", test))]
fn environment(bytes: &[u8]) -> Option<Target> {
    let get = |key: &[u8]| {
        let raw = bytes.split(|b| *b == 0).find_map(|v| v.strip_prefix(key))?;
        std::str::from_utf8(raw).ok().filter(|s| !s.is_empty() && !s.contains(char::is_control))
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if let (Some(session), Some(pane)) = (get(b"ZELLIJ_SESSION_NAME="), get(b"ZELLIJ_PANE_ID=")) {
        if !session.starts_with('-') && digits(pane.strip_prefix("terminal_").unwrap_or(pane)) {
            return Some(Target::Zellij { session: session.into(), pane: pane.into() });
        }
    }
    let pane = get(b"TMUX_PANE=")?;
    // The two suffixes are the server pid and the session number. The
    // socket path itself can contain commas.
    let mut parts = get(b"TMUX=")?.rsplitn(3, ',');
    if !digits(parts.next()?) || !digits(parts.next()?) || !digits(pane.strip_prefix('%')?) { return None; }
    let socket = parts.next()?;
    if !socket.starts_with('/') { return None; }
    Some(Target::Tmux { socket: socket.into(), pane: pane.into() })
}

#[cfg(any(target_os = "linux", test))]
fn choose(ancestors: &[u32], mut read: impl FnMut(u32) -> Option<(String, u64, Vec<u8>)>) -> Option<Pane> {
    // A short-lived hook wrapper can inherit the same pane as the agent.
    // Use the agent's lifetime, and never jump out to an enclosing pane.
    let mut wrapper: Option<Pane> = None;
    for &pid in ancestors {
        let Some((name, started, env)) = read(pid) else { continue };
        let Some(target) = environment(&env) else { continue };
        if wrapper.as_ref().is_some_and(|p| p.target != target) { break; }
        let pane = Pane { pid, started, target };
        if !matches!(name.as_str(), "sh" | "bash" | "dash" | "fish" | "zsh" | "env" | "timeout") {
            return Some(pane);
        }
        wrapper.get_or_insert(pane);
    }
    wrapper
}

#[cfg(target_os = "linux")]
fn identity(pid: u32) -> Option<(String, u64)> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let (name, _) = crate::session_window::parse_stat(&stat)?;
    // Field 22 distinguishes a live ancestor from a recycled process id.
    let mut fields = stat.rsplit_once(')')?.1.split_ascii_whitespace();
    if matches!(fields.next()?, "Z" | "X") { return None; }
    Some((name, fields.nth(18)?.parse().ok()?))
}

pub fn find_pane(ancestors: &[u32]) -> Option<Pane> {
    #[cfg(target_os = "linux")]
    return choose(ancestors, |pid| {
        let (name, started) = identity(pid)?;
        Some((name, started, std::fs::read(format!("/proc/{pid}/environ")).ok()?))
    });
    #[cfg(windows)]
    { let _ = ancestors; None }
}

impl Pane {
    fn alive(&self) -> bool {
        #[cfg(target_os = "linux")]
        return identity(self.pid).is_some_and(|(_, start)| start == self.started);
        #[cfg(windows)]
        false
    }
}

// Everything below an idle input must be terminal chrome. A separator
// alone is too common in agent output to identify a model or cwd line.
fn footer(line: &str) -> bool {
    const HINTS: &[&str] = &["? for shortcuts", "context left", "shift+tab", "for newline"];
    const MODELS: &[&str] = &["gpt-", "codex", "claude", "opus", "sonnet", "haiku", "o3", "o4-mini"];
    if line.chars().all(|c| c == ' ' || ('\u{2500}'..='\u{257f}').contains(&c)) { return true; }
    if HINTS.iter().any(|hint| line.contains(hint)) { return true; }
    line.contains(" · ") && line.split(" · ").any(|part| {
        let part = part.trim();
        part.starts_with('/') || part.starts_with("~/") || part.starts_with("./") || part.starts_with("../")
            || part.get(1..3) == Some(":\\") || MODELS.iter().any(|model| part.starts_with(model))
    })
}

fn asking(screen: &str) -> bool {
    const PROMPTS: &[&str] = &[
        "do you want", "would you like", "allow ", "allow?", "permission required",
        "requires approval", "approve this", "esc to cancel", "esc to exit", "esc to interrupt", "enter to select",
        "enter to confirm", "select an option", "choose an option", "tab to amend",
        "y/n", "yes/no", "[y]", "[n]", "(y)", "(n)", "confirm?", "proceed?",
    ];
    // A highlighted choice can use exactly the same arrow as the composer.
    // Once we see anything else, no arrow above it can end the scan.
    let mut footer_only = true;
    let mut highlighted = false;
    for line in screen.lines().rev().map(str::trim).filter(|s| !s.is_empty()).take(12) {
        let lower = line.to_lowercase();
        let inside = lower.trim_matches([' ', '│', '┃', '║', '|']);
        let arrow = inside.starts_with(['❯', '›', '>']);
        let s = inside.trim_start_matches([' ', '❯', '›', '>']);
        if s.starts_with(['→', '●', '○', '▸', '▶', '☐', '☑']) { return true; }
        let number = s.trim_start_matches(|c: char| c.is_ascii_digit());
        let numbered = number.len() < s.len();
        if numbered && number.starts_with(['.', ')']) { return true; }
        let label = s.split([' ', ',', '(', ':']).next().unwrap_or_default();
        if matches!(label, "yes" | "no" | "allow" | "deny" | "approve" | "reject" | "other")
            || s.starts_with("type something") || s.starts_with("type your own")
            || s.starts_with("type your answer") || s.starts_with("enter your own") {
            return true;
        }
        if footer_only && arrow { break; }
        highlighted |= arrow;
        if (numbered && number.starts_with(':')) || PROMPTS.iter().any(|p| s.contains(p)) { return true; }
        footer_only &= footer(&lower);
    }
    highlighted
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome { Sent, Copied, Refused, Failed }

use Outcome::*;

fn run(program: &str, args: &[&str]) -> Result<String, Outcome> {
    use std::io::Read;
    use std::time::{Duration, Instant};

    // A stopped multiplexer must not leave a paste queued indefinitely.
    // Drain captures concurrently so a large viewport cannot fill the pipe.
    let capture = args.get(3) == Some(&"dump-screen") || args.get(2) == Some(&"capture-pane");
    let mut child = Command::new(program).args(args).stdin(Stdio::null()).stderr(Stdio::null())
        .stdout(if capture { Stdio::piped() } else { Stdio::null() }).spawn().map_err(|_| Failed)?;
    let deadline = Instant::now() + Duration::from_secs(3);
    let read = child.stdout.take().map(|out| {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut data = String::new();
            let result = out.take(1_048_577).read_to_string(&mut data);
            let _ = tx.send(result.map(|_| data));
        });
        rx
    });
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return Err(Failed),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(8)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(Failed);
            }
        }
    }
    let Some(read) = read else { return Ok(String::new()) };
    match read.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        Ok(Ok(data)) if data.len() <= 1_048_576 => Ok(data),
        _ => Err(Failed),
    }
}

// Serialize the paste brackets and Enter, including when two sessions share
// a pane. Recheck the request and the process after reading the screen and
// again before Enter. A failed capture must never fall through to a paste.
static SENDING: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn deliver(
    pane: Option<&Pane>, text: &str, pending: impl Fn() -> bool, alive: impl Fn(&Pane) -> bool,
    command: impl FnMut(&str, &[&str]) -> Result<String, Outcome>, copy: impl FnOnce() -> bool,
) -> Outcome {
    if pending() { return Refused; }
    // An injected closing bracket or carriage return must not turn part
    // of a message into a second submission.
    if text.trim().is_empty() || text.len() > 64 * 1024 || text.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\t')) {
        return Failed;
    }
    let Some(pane) = pane else { return if copy() { Copied } else { Failed }; };
    match paste(pane, text, pending, alive, command) {
        Ok(()) => Sent,
        Err(reason) => reason,
    }
}

fn paste(
    pane: &Pane, text: &str, pending: impl Fn() -> bool, alive: impl Fn(&Pane) -> bool,
    mut command: impl FnMut(&str, &[&str]) -> Result<String, Outcome>,
) -> Result<(), Outcome> {
    let check = || {
        if pending() { return Err(Refused); }
        if !alive(pane) { return Err(Failed); }
        Ok(())
    };
    check()?;
    let screen = match &pane.target {
        Target::Zellij { session, pane } => command("zellij", &["--session", session, "action", "dump-screen", "--pane-id", pane])?,
        Target::Tmux { socket, pane } => command("tmux", &["-S", socket, "capture-pane", "-p", "-t", pane])?,
    };
    if screen.trim().is_empty() { return Err(Failed); }
    if asking(&screen) { return Err(Refused); }
    check()?;
    match &pane.target {
        Target::Zellij { session, pane: id } => {
            let mut write = |action, tail: &[&str]| {
                let mut args = vec!["--session", session.as_str(), "action", action, "--pane-id", id.as_str()];
                args.extend_from_slice(tail);
                command("zellij", &args)
            };
            write("write", &["27", "91", "50", "48", "48", "126"])?;
            let pasted = check().and_then(|_| write("write-chars", &["--", text]));
            // Close an opened paste even after an error, but only in its original pane.
            if !alive(pane) { return Err(Failed); }
            write("write", &["27", "91", "50", "48", "49", "126"])?;
            pasted?;
            check()?;
            write("write", &["13"])?;
        }
        Target::Tmux { socket, pane: id } => {
            let name = format!("ciel-{}", std::process::id());
            command("tmux", &["-S", socket, "set-buffer", "-b", &name, "--", text])?;
            let pasted = check().and_then(|_| command("tmux", &["-S", socket, "paste-buffer", "-p", "-d", "-r", "-b", &name, "-t", id]));
            if let Err(reason) = pasted {
                let _ = command("tmux", &["-S", socket, "delete-buffer", "-b", &name]);
                return Err(reason);
            }
            check()?;
            command("tmux", &["-S", socket, "send-keys", "-t", id, "Enter"])?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn session_type(app: AppHandle, window: WebviewWindow, session_id: String, text: String) -> Outcome {
    if window.label() != crate::pet::LABEL || !crate::pet::panel_open(&app) { return Failed; }
    if app.state::<crate::pipe::Pending>().asking(&session_id) { return Refused; }
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(_sending) = SENDING.try_lock() else { return Failed };
        let pending = app.state::<crate::pipe::Pending>();
        let session = crate::session_window::target(&session_id);
        let pane = session.as_ref().and_then(|s| s.pane.as_ref());
        deliver(pane, &text, || pending.asking(&session_id),
            |p| p.alive() && crate::session_window::target(&session_id).and_then(|s| s.pane).as_ref() == Some(p),
            run, || {
                if !crate::clipboard::copy_text(&text) { return false; }
                crate::open_session(Some(session_id.clone()), session.as_ref().and_then(|s| s.cwd.clone()));
                true
            })
    }).await.unwrap_or(Failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    const Z: &[u8] = b"X=other\0ZELLIJ_PANE_ID=3\0ZELLIJ_SESSION_NAME=desk\0";
    const T: &[u8] = b"TMUX=/tmp/sock,a,108,1\0TMUX_PANE=%4\0";

    fn pane(bytes: &[u8]) -> Pane {
        Pane { pid: 55, started: 123, target: environment(bytes).unwrap() }
    }

    #[test]
    fn only_complete_pane_pairs_from_one_process() {
        assert_eq!(environment(Z), Some(Target::Zellij { session: "desk".into(), pane: "3".into() }));
        assert_eq!(environment(T), Some(Target::Tmux { socket: "/tmp/sock,a".into(), pane: "%4".into() }));
        assert_eq!(environment(b"ZELLIJ_SESSION_NAME=z\0TMUX_PANE=%2\0"), None);
        assert_eq!(environment(b"TMUX=/tmp/x,6,9\0TMUX_PANE=a\0"), None);
        assert_eq!(environment(b"ZELLIJ_SESSION_NAME=z\0ZELLIJ_PANE_ID=plugin_3"), None);
        assert_eq!(choose(&[57, 56, 55, 54], |pid| match pid {
            56 => Some(("bash".into(), 200, Z.to_vec())),
            55 => Some(("codex".into(), 123, Z.to_vec())),
            54 => Some(("tmux".into(), 99, T.to_vec())),
            _ => None,
        }), Some(pane(Z)));
    }

    #[test]
    fn detects_permission_and_question_cards_but_not_the_idle_composer() {
        for prompt in [
            "Bash command\n  git status\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n Esc to cancel",
            "Would you like to run the following command?\n$ cargo test\n› 1. Yes, proceed (y)\n  2. No (esc)",
            "│ 1) Blue\n│ 2) Green", "Allow once", "Continue (y/N)", "Esc to cancel",
        ] {
            assert!(asking(prompt), "{prompt}");
        }
        assert!(!asking("Tests passed.\n\n❯ \n ? for shortcuts\n"));
        assert!(!asking("Updated src/main.ts\n› Summarize recent commits\n gpt-5 · 76% context left"));
    }

    #[test]
    fn idle_composers_separate_numbered_replies_from_live_choices() {
        let reply = "1. Fixed x\n2. Added y\nDo you want me to run the tests?";
        assert!(!asking(&format!("{reply}\n╭────────╮\n│ ❯      │\n╰────────╯\n? for shortcuts")));
        assert!(!asking(&format!("{reply}\n› Summarize recent commits\n gpt-5 · 76% context left")));
        assert!(!asking(&format!("{reply}\n›\n gpt-5.2 high · ~/ciel")));
        assert!(!asking(&format!("{reply}\n❯\nshift+tab to cycle\nctrl+j for newline")));
        assert!(!asking("Allow once\n┃ > Do you want a test?"));
        assert!(!asking("1. Fixed x\n> 12:30 meeting"));
        assert!(asking("❯ 1. Yes"));
        assert!(asking("│ › 2) No"));
        assert!(asking("› old input\nEsc to cancel"));
    }

    #[test]
    fn a_highlighted_option_cannot_hide_a_prompt() {
        for screen in [
            "Do you want to proceed?\n❯ Yes\n  No",
            "Do you want to proceed?\n  Yes\n❯ No",
            "● Yes, allow once\n○ No",
            "Do you want to proceed?\n❯ Allow once",
            "Which colour?\n❯ Cyan\n  Magenta",
            "Do you want to proceed?\n│ ❯ Continue │\n│   Go back  │\n╰────────────╯",
            "Would you like to proceed?\n› Continue\n  Back · cancel",
            "Do you want to proceed?\n› Continue\n gpt-5 · esc to interrupt",
            "Which colour?\n  1. Blue\n  2. Green\n❯ Type something.",
            "Which colour?\n  Blue\n❯ Other (type your answer)",
            "Select an option\n❯ Blue\n  Other (type your own answer)\nEnter to select",
        ] {
            assert!(asking(screen), "{screen}");
        }
    }

    #[test]
    fn bracketed_multiline_message_and_enter_target_only_the_original_pane() {
        let message = "--a 'quote'\nsecond line";
        for env in [Z, T] {
            let mut calls = Vec::new();
            let result = deliver(Some(&pane(env)), message, || false, |_| true, |program, args| {
                calls.push((program.to_owned(), args.iter().map(|a| a.to_string()).collect::<Vec<_>>()));
                Ok("❯ ".to_owned())
            }, || panic!());
            assert_eq!(result, Sent);
            if env == Z {
                assert!(calls.iter().all(|(cmd, args)| cmd == "zellij" && args[..3] == ["--session", "desk", "action"]
                    && args[4..6] == ["--pane-id", "3"]));
                assert_eq!(calls[0].1[3], "dump-screen");
                assert_eq!(calls[1].1[6..], ["27", "91", "50", "48", "48", "126"]);
                assert_eq!(calls[2].1[3], "write-chars");
                assert_eq!(calls[2].1[6..], ["--", message]);
                assert_eq!(calls[3].1[6..], ["27", "91", "50", "48", "49", "126"]);
                assert_eq!(calls[4].1[6..], ["13"]);
            } else {
                assert!(calls.iter().all(|(cmd, args)| cmd == "tmux" && args[..2] == ["-S", "/tmp/sock,a"]));
                assert_eq!(calls[0].1[2..], ["capture-pane", "-p", "-t", "%4"]);
                assert_eq!(calls[1].1[2], "set-buffer");
                assert_eq!(calls[1].1.last().unwrap(), message);
                assert_eq!(calls[2].1[2..5], ["paste-buffer", "-p", "-d"]);
                assert_eq!(calls[3].1[2..], ["send-keys", "-t", "%4", "Enter"]);
            }
        }
    }

    #[test]
    fn a_pending_request_a_dead_process_or_an_escape_never_gets_a_send() {
        let waiting = crate::pipe::Pending::default();
        let _rx = waiting.register("id", "one");
        assert!(!waiting.asking("two"));
        for target in [Some(&pane(Z)), None] {
            assert_eq!(deliver(target, "yes", || waiting.asking("one"), |_| true, |_, _| panic!(), || panic!()), Refused);
        }
        assert_eq!(deliver(Some(&pane(T)), "hello", || false, |_| false, |_, _| panic!(), || panic!()), Failed);
        assert_eq!(deliver(Some(&pane(Z)), "\x1b[201~x", || false, |_| true, |_, _| panic!(), || panic!()), Failed);
        let mut calls = 0;
        assert_eq!(deliver(Some(&pane(Z)), "hello", || false, |_| true, |_, _| {
            calls += 1;
            Ok("Allow?".into())
        }, || panic!()), Refused);
        assert_eq!(calls, 1);
    }

    #[test]
    fn a_request_arriving_during_the_paste_suppresses_enter() {
        let waiting = std::cell::Cell::new(false);
        let result = deliver(Some(&pane(Z)), "hello", || waiting.get(), |_| true, |_, args| {
            if args.contains(&"write-chars") { waiting.set(true); }
            assert!(!args.contains(&"13"));
            Ok("❯".into())
        }, || panic!());
        assert_eq!(result, Refused);
    }

    #[test]
    fn capture_must_succeed_and_the_original_process_must_survive_it() {
        for capture in [Err(Failed), Ok(String::new()), Ok("idle".into())] {
            let captured = std::cell::Cell::new(false);
            let outcome = deliver(Some(&pane(T)), "hello", || false, |_| !captured.get(), |_, args| {
                assert_eq!(args[2], "capture-pane");
                captured.set(true);
                capture.clone()
            }, || panic!());
            assert_eq!(outcome, Failed);
            assert!(captured.get());
        }
    }

    #[test]
    fn without_a_pane_only_copy_and_raise() {
        for copied in [true, false] {
            assert_eq!(deliver(None, "hello", || false, |_| panic!(), |_, _| panic!(), || copied),
                if copied { Copied } else { Failed });
        }
    }
}
