// Windows: the other apps' notifications as cards in the island, in place of
// Windows' own pop-ups (Settings → Preferences → Notifications, off by
// default). The other half of notify.rs's `desktop`, which does it on Linux.
//
// Windows draws every pop-up in one window of its ShellExperienceHost. Ciel is
// told as that window comes up, hides it before anything is drawn, reads what
// is new in Windows' list (dock/toasts.rs) and gives it to the island. No
// setting of Windows changes: with Ciel closed or stopped, the next pop-up is
// Windows' again. Windows still plays the sound, and keeps its list.
//
// Whatever is in doubt goes back to Windows, which then shows its pop-up as
// usual (`Watch`): the island can't have it (paused, or in a call it records),
// the app is one the user leaves to Windows, nothing new is in the list, or the
// pop-up stays up longer than an ordinary one, as a reminder or a call does
// until it is answered. One may then show twice rather than not at all. Should
// Ciel be killed while several wait their turn, those are only in Windows'
// list; its pop-ups are back with the next notification.
//
// Nothing runs between two pop-ups: Windows calls when a window comes up. What
// they say goes to the island, never to the brain, the log or the disk: the log
// has how many, how fast, and why one went back.

use std::collections::{BTreeMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::AppHandle;
use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::Threading::{GetCurrentThread, GetCurrentThreadId, SetThreadPriority, THREAD_PRIORITY_HIGHEST};
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetAncestor, GetClassNameW, GetMessageW, GetSystemMetrics, GetWindowRect, GetWindowThreadProcessId, KillTimer, PeekMessageW,
    PostThreadMessageW, SetTimer, SetWindowPos, ShowWindow, SystemParametersInfoW, EVENT_OBJECT_CLOAKED, EVENT_OBJECT_SHOW, EVENT_OBJECT_UNCLOAKED,
    GA_ROOT, IsWindow, MSG, PM_NOREMOVE, SM_CYVIRTUALSCREEN, SM_YVIRTUALSCREEN, SPI_GETMESSAGEDURATION, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SW_HIDE, SW_SHOWNA, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, WINEVENT_OUTOFCONTEXT,
    WM_APP, WM_QUIT, WM_TIMER,
};

use crate::dock::toasts;
use crate::notify::{self, Notification, Target};

/// Before a notification's number, in the id of its card (src/core/notifications.ts).
const CARD_ID: &str = "popup:";
/// To the listening thread: the list was read; the island answered (wparam: it took the card).
const READ: u32 = WM_APP + 1;
const ANSWERED: u32 = WM_APP + 2;
/// How often it looks again while a pop-up is hidden.
const TICK_MS: u32 = 250;
/// One pop-up is told in two or three events, up to a second apart. The next
/// one waits for longer: Windows leaves each at least 3 s when others wait.
const SAME_MS: u64 = 2_000;
/// The window has its place and its height by then.
const SETTLED_MS: u64 = 1_000;
/// Windows' list has a notification by then.
const LISTED_MS: u64 = 300;
/// A read of the list or an answer of the island that takes longer isn't waited for.
const READ_MS: u64 = 2_000;
const ANSWER_MS: u64 = 800;
/// An ordinary pop-up is gone this long after its time (it slides in and out).
const SPARE_MS: u64 = 4_000;
/// One made this long before the window came up isn't what it shows.
const RECENT_MS: f64 = 5_000.0;

// ── What to do with the window ────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq)]
enum Phase {
    /// No pop-up.
    Idle,
    /// One is up, hidden: the island has it, or is about to.
    Hidden,
    /// One is up and Windows shows it, with those that follow, until its window goes.
    Theirs,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Do {
    Nothing,
    Hide,
    GiveBack,
}

/// Follows the pop-ups' window. Times are in ms, from any start.
struct Watch {
    phase: Phase,
    /// When the pop-up that is up now came.
    up: u64,
    /// It is one that was read in the list.
    known: bool,
    /// Read already, their pop-ups still to come: Windows shows them one by one.
    owed: usize,
    /// A card the island hasn't answered for, since.
    asked: Option<u64>,
    /// An ordinary pop-up is gone by then.
    longest: u64,
    /// Why the last one went back to Windows, for the log.
    why: &'static str,
}

impl Watch {
    fn new(shown_ms: u64) -> Watch {
        Watch { phase: Phase::Idle, up: 0, known: false, owed: 0, asked: None, longest: shown_ms + SPARE_MS, why: "" }
    }

    /// The window comes up, or its next pop-up does.
    fn up(&mut self, now: u64) -> Do {
        match self.phase {
            Phase::Theirs => return Do::Nothing,
            Phase::Hidden if now.saturating_sub(self.up) < SAME_MS => return Do::Hide,
            Phase::Hidden => {
                self.known = self.owed > 0;
                self.owed = self.owed.saturating_sub(1);
            }
            Phase::Idle => {
                self.known = false;
                self.owed = 0;
                self.asked = None;
            }
        }
        self.phase = Phase::Hidden;
        self.up = now;
        Do::Hide
    }

    /// The window comes up and isn't Ciel's to hide.
    fn leave(&mut self, now: u64) {
        self.phase = Phase::Theirs;
        self.up = now;
    }

    /// The window has gone. True: Windows was showing it.
    fn down(&mut self) -> bool {
        std::mem::replace(&mut self.phase, Phase::Idle) == Phase::Theirs
    }

    /// The list was read, from `started`: `cards` go to the island, unless
    /// there are some for Windows to show.
    fn read(&mut self, started: u64, now: u64, cards: usize, theirs: bool) -> Do {
        if self.phase != Phase::Hidden {
            return Do::Nothing;
        }
        if theirs {
            return self.give_back("left to Windows");
        }
        if cards == 0 && !self.known && started.saturating_sub(self.up) >= LISTED_MS && started >= self.up {
            return self.give_back("not in its list");
        }
        if cards > 0 {
            self.owed += if self.known { cards } else { cards - 1 };
            self.known = true;
            self.asked.get_or_insert(now);
        }
        Do::Nothing
    }

    fn answered(&mut self, taken: bool) -> Do {
        self.asked = None;
        if taken || self.phase != Phase::Hidden {
            return Do::Nothing;
        }
        self.give_back("the island can't have it")
    }

    fn tick(&mut self, now: u64) -> Do {
        let since = |at: u64| now.saturating_sub(at);
        if self.phase != Phase::Hidden {
            return Do::Nothing;
        }
        if self.asked.is_some_and(|at| since(at) > ANSWER_MS) {
            return self.give_back("no answer from the island");
        }
        if !self.known && since(self.up) > READ_MS {
            return self.give_back("its list takes too long");
        }
        if since(self.up) > self.longest {
            return self.give_back("it stays up");
        }
        Do::Nothing
    }

    fn give_back(&mut self, why: &'static str) -> Do {
        self.why = why;
        self.phase = Phase::Theirs;
        self.asked = None;
        Do::GiveBack
    }
}

/// The pop-ups' window among the others of its process: at the side of the
/// screen and small. The notification center, of the same kind, is as tall as
/// the screen; an app's jump list is over its icon.
fn like_a_popup(window: &RECT, screen: &RECT) -> bool {
    let tall = (window.bottom - window.top) * 10 >= (screen.bottom - screen.top) * 7;
    let aside = window.right == screen.right || window.left == screen.left;
    window.right > window.left && aside && !tall
}

/// Apps whose pop-ups are answered on the spot (Answer, Snooze), which only
/// Windows' own can do: left to Windows until the user says otherwise.
const ANSWERED_THERE: [&str; 7] = ["windowsalarms", "yourphone", "teams", "whatsapp", "zoom.us", "webex", "skype"];

/// Whether Windows shows this app's: the user's choice, else as above.
fn left_to_windows(app: &str, choices: &BTreeMap<String, String>) -> bool {
    match choices.get(app).map(String::as_str) {
        Some("windows") => true,
        Some("ciel") => false,
        _ => {
            let app = app.to_lowercase();
            ANSWERED_THERE.iter().any(|name| app.contains(name))
        }
    }
}

// ── Listening ─────────────────────────────────────────────────────────────────

static CHOICES: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());
/// The listening thread (0: none), and what it says once it has ended.
static THREAD: AtomicU32 = AtomicU32::new(0);
static ENDED: Mutex<Option<Receiver<()>>> = Mutex::new(None);
/// Ciel is paused from the tray: Windows shows them all.
static PAUSED: AtomicBool = AtomicBool::new(false);

pub fn sync(app: &AppHandle, on: bool, choices: &BTreeMap<String, String>) {
    *CHOICES.lock().unwrap() = choices.clone();
    let mut ended = ENDED.lock().unwrap();
    if !on {
        stop(&mut ended);
        return;
    }
    // Still running: nothing has come through, and its end isn't cut off.
    if ended.as_ref().is_some_and(|e| matches!(e.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty))) {
        return;
    }
    let (end, wait) = channel();
    let (ready, started) = channel();
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("ciel-popups".into()).spawn(move || {
        listen(Box::new(move |new| show(&app, new)), ready);
        THREAD.store(0, Ordering::SeqCst);
        let _ = end.send(());
    });
    if spawned.is_ok() {
        // Its queue is there: a stop right after is heard.
        let _ = started.recv_timeout(Duration::from_secs(1));
        *ended = Some(wait);
    }
}

/// Turned off, or Ciel quits: a pop-up hidden now is Windows' again.
pub fn shutdown() {
    stop(&mut ENDED.lock().unwrap());
}

fn stop(ended: &mut Option<Receiver<()>>) {
    let Some(ended) = ended.take() else { return };
    tell(WM_QUIT, 0);
    let _ = ended.recv_timeout(Duration::from_millis(500));
}

pub fn pause(paused: bool) {
    PAUSED.store(paused, Ordering::SeqCst);
}

fn tell(message: u32, value: usize) {
    let thread = THREAD.load(Ordering::SeqCst);
    if thread != 0 {
        let _ = unsafe { PostThreadMessageW(thread, message, WPARAM(value), LPARAM(0)) };
    }
}

/// The island's answer for a card: it shows it (or keeps it quietly, as the
/// user asked), or Windows should.
pub fn taken(id: &str, taken: bool) {
    if id.starts_with(CARD_ID) {
        tell(ANSWERED, taken as usize);
    }
}

/// What the reading thread is asked.
enum Ask {
    /// What came since then (Unix ms).
    New(f64),
    /// What is there now was Windows' to show.
    Seen,
}

struct Answer {
    /// When the read began, in the listening thread's time.
    started: u64,
    cards: Vec<toasts::New>,
    theirs: bool,
}

struct Run {
    /// Gives one to the island.
    show: Box<dyn Fn(toasts::New)>,
    start: Instant,
    watch: Watch,
    /// The pop-ups' window, once one of its process looked like it.
    window: isize,
    /// It had a notification of the list at least once.
    sure: bool,
    /// It came up with nothing in the list: maybe another window. Left alone, until sure.
    stranger: isize,
    /// ShellExperienceHost, and the hook that follows it alone.
    host: u32,
    shows: Option<HWINEVENTHOOK>,
    timer: usize,
    /// When this row of pop-ups began (Unix ms).
    since: f64,
    asks: Sender<(Ask, u64)>,
    answers: Receiver<Answer>,
    reading: bool,
    /// Where the window was before it was moved off the screen (`park`).
    parked: Option<RECT>,
    /// A stranger is up: whether it is the pop-ups' window after all is looked at once.
    look: bool,
}

thread_local! {
    static RUN: std::cell::RefCell<Option<Run>> = const { std::cell::RefCell::new(None) };
}

fn unix_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

/// How long Windows keeps a pop-up up (Settings → Accessibility → Visual effects).
fn shown_ms() -> u64 {
    let mut seconds = 0u32;
    let read = unsafe {
        SystemParametersInfoW(SPI_GETMESSAGEDURATION, 0, Some(&mut seconds as *mut u32 as *mut _), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0))
    };
    if read.is_ok() && seconds > 0 { seconds as u64 * 1000 } else { 5_000 }
}

fn listen(show: Box<dyn Fn(toasts::New)>, ready: Sender<()>) {
    let mut msg = MSG::default();
    unsafe {
        // Makes this thread's queue.
        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
        THREAD.store(GetCurrentThreadId(), Ordering::SeqCst);
        // The window is to be hidden before its first frame.
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
    }
    let _ = ready.send(());
    if !toasts::allowed() {
        log("Windows keeps the other apps' from Ciel, its pop-ups stay".into());
        return;
    }
    let (asks, asked) = channel::<(Ask, u64)>();
    let (answer, answers) = channel();
    std::thread::spawn(move || read_when_asked(asked, answer));
    RUN.with(|run| {
        *run.borrow_mut() = Some(Run {
            show,
            start: Instant::now(),
            watch: Watch::new(shown_ms()),
            window: 0,
            sure: false,
            stranger: 0,
            host: 0,
            shows: None,
            timer: 0,
            since: 0.0,
            asks,
            answers,
            reading: false,
            parked: None,
            look: false,
        })
    });
    // Every program's: a window is uncloaked a few times a minute at most.
    let hook = unsafe { SetWinEventHook(EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED, None, Some(on_event), 0, 0, WINEVENT_OUTOFCONTEXT) };
    if hook.is_invalid() {
        log("Windows doesn't tell of its pop-ups, they stay".into());
    } else {
        log("the other apps' show in the island".into());
        while unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 > 0 {
            match msg.message {
                READ => with(|run| run.take_answers()),
                WM_TIMER => with(|run| run.look_again()),
                ANSWERED => with(|run| {
                    let to_do = run.watch.answered(msg.wParam.0 != 0);
                    run.act(to_do);
                }),
                _ => {
                    unsafe { DispatchMessageW(&msg) };
                }
            }
        }
        let _ = unsafe { UnhookWinEvent(hook) };
        log("the other apps' are Windows' again".into());
    }
    if let Some(mut run) = RUN.with(|run| run.borrow_mut().take()) {
        if run.watch.phase == Phase::Hidden {
            run.act(Do::GiveBack);
        }
        run.ticking(false);
        if let Some(shows) = run.shows {
            let _ = unsafe { UnhookWinEvent(shows) };
        }
    }
}

/// Hiding a window can bring its next event in before it returns: that one is skipped, it says the same.
fn with(f: impl FnOnce(&mut Run)) {
    RUN.with(|run| {
        if let Ok(mut run) = run.try_borrow_mut() {
            if let Some(run) = run.as_mut() {
                f(run);
            }
        }
    });
}

unsafe extern "system" fn on_event(_: HWINEVENTHOOK, event: u32, hwnd: HWND, object: i32, _: i32, _: u32, _: u32) {
    // A window itself, not something in it.
    if object != 0 || hwnd.is_invalid() {
        return;
    }
    let mut class = [0u16; 64];
    let len = unsafe { GetClassNameW(hwnd, &mut class) } as usize;
    if String::from_utf16_lossy(&class[..len]) != "Windows.UI.Core.CoreWindow" || unsafe { GetAncestor(hwnd, GA_ROOT) } != hwnd {
        return;
    }
    with(|run| run.event(event, hwnd));
}

impl Run {
    fn now(&self) -> u64 {
        self.start.elapsed().as_millis() as u64
    }

    fn event(&mut self, event: u32, hwnd: HWND) {
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        if pid != self.host {
            let host = crate::dock::process_path(pid).is_some_and(|p| p.to_lowercase().ends_with("\\shellexperiencehost.exe"));
            if !host {
                return;
            }
            self.follow(pid);
        }
        if event == EVENT_OBJECT_CLOAKED {
            if hwnd.0 as isize == self.window {
                self.gone();
            }
            return;
        }
        let (mut window, mut info) = (RECT::default(), MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() });
        let read = unsafe {
            GetWindowRect(hwnd, &mut window).is_ok() && GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info).as_bool()
        };
        // Known already, it may be off the screen (`park`).
        let known = self.sure && hwnd.0 as isize == self.window;
        if !known && !(read && like_a_popup(&window, &info.rcMonitor)) {
            return;
        }
        if hwnd.0 as isize != self.window {
            self.parked = None;
            // Once sure of the window, the others of its process are never touched, unless it is gone.
            if self.sure && unsafe { IsWindow(Some(HWND(self.window as *mut _))) }.as_bool() {
                return;
            }
            (self.window, self.sure) = (hwnd.0 as isize, false);
            self.watch.down();
        }
        let now = self.now();
        if self.watch.phase == Phase::Idle {
            self.since = unix_ms() - RECENT_MS;
        }
        if PAUSED.load(Ordering::SeqCst) || self.stranger == self.window {
            self.look = self.stranger == self.window && self.watch.phase != Phase::Theirs;
            self.watch.leave(now);
            self.ticking(self.look);
            return;
        }
        let to_do = self.watch.up(now);
        self.act(to_do);
        self.ticking(self.watch.phase == Phase::Hidden);
        self.ask();
    }

    /// ShellExperienceHost started, or started again: its windows shown are told
    /// too. A hidden one that Windows brings up for the next pop-up isn't uncloaked.
    fn follow(&mut self, pid: u32) {
        if let Some(old) = self.shows.take() {
            let _ = unsafe { UnhookWinEvent(old) };
        }
        self.host = pid;
        (self.window, self.stranger, self.sure) = (0, 0, false);
        self.parked = None;
        self.watch.down();
        let hook = unsafe { SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_SHOW, None, Some(on_event), pid, 0, WINEVENT_OUTOFCONTEXT) };
        self.shows = (!hook.is_invalid()).then_some(hook);
    }

    fn gone(&mut self) {
        if self.watch.down() {
            // Those were shown by Windows: not to be shown again with the next.
            let _ = self.asks.send((Ask::Seen, 0));
        }
        self.look = false;
        self.ticking(false);
        self.unpark();
    }

    /// Windows brings the next of a row up in the same window, drawn already:
    /// hidden 3 ms later, it could still be seen for a frame. While one is on
    /// its way, the hidden window waits off the screen.
    fn park(&mut self) {
        let (hwnd, mut at) = (HWND(self.window as *mut _), RECT::default());
        if self.parked.is_some() || unsafe { GetWindowRect(hwnd, &mut at) }.is_err() || at.bottom <= at.top {
            return;
        }
        let below = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) + GetSystemMetrics(SM_CYVIRTUALSCREEN) } + 200;
        if move_to(hwnd, at.left, below) {
            self.parked = Some(at);
        }
    }

    /// Back where it was, on its bottom edge, unless Windows moved it since.
    fn unpark(&mut self) {
        let Some(was) = self.parked.take() else { return };
        let (hwnd, mut at) = (HWND(self.window as *mut _), RECT::default());
        let bottom = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) + GetSystemMetrics(SM_CYVIRTUALSCREEN) };
        if unsafe { GetWindowRect(hwnd, &mut at) }.is_ok() && at.top >= bottom + 200 {
            let height = if at.bottom > at.top { at.bottom - at.top } else { was.bottom - was.top };
            move_to(hwnd, was.left, was.bottom - height);
        }
    }

    fn act(&mut self, to_do: Do) {
        let hwnd = HWND(self.window as *mut _);
        match to_do {
            Do::Nothing => {}
            Do::Hide => {
                let _ = unsafe { ShowWindow(hwnd, SW_HIDE) };
            }
            Do::GiveBack => {
                log(format!("a pop-up went back to Windows after {} ms: {}", self.now().saturating_sub(self.watch.up), self.watch.why));
                self.unpark();
                let _ = unsafe { ShowWindow(hwnd, SW_SHOWNA) };
                self.ticking(false);
            }
        }
    }

    fn ticking(&mut self, on: bool) {
        if on && self.timer == 0 {
            self.timer = unsafe { SetTimer(None, 0, TICK_MS, None) };
        } else if !on && self.timer != 0 {
            let _ = unsafe { KillTimer(None, self.timer) };
            self.timer = 0;
        }
    }

    fn ask(&mut self) {
        if !self.reading {
            self.reading = self.asks.send((Ask::New(self.since), self.now())).is_ok();
        }
    }

    fn take_answers(&mut self) {
        while let Ok(answer) = self.answers.try_recv() {
            self.reading = false;
            self.read(answer);
        }
    }

    fn look_again(&mut self) {
        self.take_answers();
        let now = self.now();
        if self.look && now.saturating_sub(self.watch.up) >= LISTED_MS {
            self.look = false;
            self.ticking(false);
            self.ask();
        }
        let to_do = self.watch.tick(now);
        self.act(to_do);
        if self.watch.phase == Phase::Hidden {
            self.ask();
            if now.saturating_sub(self.watch.up) >= SETTLED_MS {
                if self.watch.owed > 0 { self.park() } else { self.unpark() }
            }
        }
    }

    fn read(&mut self, answer: Answer) {
        let now = self.now();
        let some = !answer.cards.is_empty() || answer.theirs;
        if some {
            self.sure = true;
            self.stranger = 0;
        }
        let windows_shows = self.watch.phase == Phase::Theirs;
        let to_do = self.watch.read(answer.started, now, answer.cards.len(), answer.theirs);
        if to_do == Do::GiveBack && !some && !self.sure {
            self.stranger = self.window;
        }
        self.act(to_do);
        // Its pop-up may have gone while it was read: the island still has it.
        if to_do == Do::GiveBack || windows_shows {
            return;
        }
        if !answer.cards.is_empty() {
            log(format!("{} for the island, {} ms after the pop-up", answer.cards.len(), now.saturating_sub(self.watch.up)));
        }
        for new in answer.cards {
            (self.show)(new);
        }
    }
}

/// One line in ciel.log. Tests must never write to the real one.
fn log(message: String) {
    #[cfg(not(test))]
    crate::log::line(format!("notifications: {message}"));
    #[cfg(test)]
    println!("{message}");
}

fn move_to(hwnd: HWND, x: i32, y: i32) -> bool {
    unsafe { SetWindowPos(hwnd, None, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE) }.is_ok()
}

fn show(app: &AppHandle, new: toasts::New) {
    let card = Notification {
        id: format!("{CARD_ID}{}", new.toast.id),
        source: "desktop".into(),
        app: new.toast.app,
        title: new.toast.title,
        body: new.toast.body,
        icon: new.toast.icon,
        at: new.toast.at,
        tag: None,
        buttons: Vec::new(),
        until: None,
        time: None,
    };
    notify::show(app, card, Target::Toast { id: new.toast.id, app: new.start });
}

/// Reads Windows' list each time it is asked: that can take a while, and the
/// next pop-up is to be hidden meanwhile. Ends with the listening thread.
fn read_when_asked(asks: Receiver<(Ask, u64)>, answers: Sender<Answer>) {
    let mut seen: HashSet<(u32, u64)> = HashSet::new();
    while let Ok((ask, started)) = asks.recv() {
        let mut there = HashSet::new();
        let found = toasts::pick(|id, at| {
            there.insert((id, at as u64));
            !seen.contains(&(id, at as u64)) && matches!(ask, Ask::New(since) if at >= since)
        });
        if found.is_some() {
            seen = there;
        }
        if matches!(ask, Ask::Seen) {
            continue;
        }
        let choices = CHOICES.lock().unwrap().clone();
        let (mut cards, mut theirs) = (Vec::new(), false);
        for one in found.unwrap_or_default() {
            match one {
                Some(new) if !left_to_windows(&new.start, &choices) => cards.push(new),
                // The user's choice, or one Ciel can't show or open.
                _ => theirs = true,
            }
        }
        if answers.send(Answer { started, cards, theirs }).is_err() {
            return;
        }
        tell(READ, 0);
    }
}

// ── Settings ──────────────────────────────────────────────────────────────────

/// An app of the list in Settings.
#[derive(Serialize, Debug)]
pub struct App {
    id: String,
    name: String,
    icon: Option<String>,
    /// Windows shows its pop-ups.
    windows: bool,
}

#[derive(Serialize, Debug)]
pub struct Apps {
    /// "refused" (Windows keeps them from Ciel) or "on".
    state: &'static str,
    list: Vec<App>,
}

/// The apps with a notification in Windows' list now, and those the user chose for.
/// Waits on Windows: never on the main thread.
pub fn apps() -> Apps {
    let Some(found) = toasts::pick(|_, _| true) else { return Apps { state: "refused", list: Vec::new() } };
    let choices = CHOICES.lock().unwrap().clone();
    let mut list: Vec<App> = Vec::new();
    for new in found.into_iter().flatten() {
        if !list.iter().any(|a| a.id == new.start) {
            let windows = left_to_windows(&new.start, &choices);
            list.push(App { id: new.start, name: new.toast.app, icon: new.toast.icon, windows });
        }
    }
    for id in choices.keys() {
        if list.iter().any(|a| a.id == *id) {
            continue;
        }
        // Uninstalled since: nothing to choose.
        if let Some(name) = crate::quick::app_name(id) {
            list.push(App { id: id.clone(), name, icon: crate::quick::app_icon(id), windows: left_to_windows(id, &choices) });
        }
    }
    list.sort_by_key(|a| a.name.to_lowercase());
    Apps { state: "on", list }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHOWN: u64 = 5_000;

    /// `cargo test -- --ignored popups --nocapture`, with a program that sends
    /// notifications meanwhile: hides those of this PC for 50 s, and prints
    /// what it does, never what they say unless they are the test's ("Ciel
    /// test"). One that says "then Windows" leaves its app to Windows.
    #[test]
    #[ignore]
    fn this_pcs_popups_are_hidden() {
        let start = Instant::now();
        let (ready, started) = channel();
        let listening = std::thread::spawn(move || {
            let show = move |new: toasts::New| {
                let ours = new.toast.title == "Ciel test";
                println!("{:>6} ms  card: {}", start.elapsed().as_millis(), if ours { new.toast.body.as_str() } else { "(another app's)" });
                if new.toast.body.contains("then Windows") {
                    CHOICES.lock().unwrap().insert(new.start, "windows".into());
                }
                tell(ANSWERED, 1);
            };
            listen(Box::new(show), ready);
        });
        started.recv().unwrap();
        println!("listening");
        std::thread::sleep(Duration::from_secs(50));
        tell(WM_QUIT, 0);
        listening.join().unwrap();
    }

    /// A pop-up came at 1000 and was hidden.
    fn hidden() -> Watch {
        let mut w = Watch::new(SHOWN);
        assert_eq!(w.up(1_000), Do::Hide);
        w
    }

    #[test]
    fn a_popup_is_hidden_and_its_card_taken() {
        let mut w = hidden();
        assert_eq!(w.read(1_000, 1_100, 1, false), Do::Nothing);
        assert_eq!(w.answered(true), Do::Nothing);
        assert_eq!(w.tick(7_500), Do::Nothing);
        assert!(!w.down());
        assert_eq!(w.phase, Phase::Idle);
    }

    #[test]
    fn the_events_of_one_window_coming_up_are_one_popup() {
        let mut w = hidden();
        w.read(1_000, 1_050, 2, false);
        assert_eq!(w.owed, 1);
        // As seen: hidden, it was told again 20 ms later, and once most of a second later.
        for again in [1_020, 1_900] {
            assert_eq!(w.up(again), Do::Hide);
            assert_eq!((w.owed, w.up, w.known), (1, 1_000, true));
        }
    }

    #[test]
    fn those_in_a_row_are_read_before_their_popup_comes() {
        let mut w = hidden();
        w.read(1_000, 1_100, 1, false);
        w.answered(true);
        // Two more, while the first is up.
        w.read(2_000, 2_100, 1, false);
        w.answered(true);
        w.read(2_500, 2_600, 1, false);
        w.answered(true);
        for up in [7_500, 14_500] {
            assert_eq!(w.up(up), Do::Hide);
            assert_eq!(w.read(up + 600, up + 700, 0, false), Do::Nothing, "it was read already");
            assert_eq!(w.tick(up + 6_900), Do::Nothing);
        }
        // One more that no read of the list explains.
        assert_eq!(w.up(21_500), Do::Hide);
        assert_eq!(w.read(21_900, 22_000, 0, false), Do::GiveBack);
    }

    #[test]
    fn nothing_new_in_the_list_gives_it_back_but_not_too_soon() {
        let mut w = hidden();
        assert_eq!(w.read(1_000, 1_100, 0, false), Do::Nothing, "the list may be late");
        assert_eq!(w.read(1_350, 1_450, 0, false), Do::GiveBack);
        assert_eq!(w.phase, Phase::Theirs);
    }

    #[test]
    fn a_read_from_before_the_popup_says_nothing_of_it() {
        let mut w = hidden();
        w.read(1_000, 1_100, 1, false);
        w.answered(true);
        assert_eq!(w.up(8_000), Do::Hide);
        assert_eq!(w.read(7_900, 8_050, 0, false), Do::Nothing);
    }

    #[test]
    fn an_app_left_to_windows_has_its_popup_back_and_those_behind_it() {
        let mut w = hidden();
        assert_eq!(w.read(1_000, 1_100, 1, true), Do::GiveBack);
        assert_eq!(w.up(8_000), Do::Nothing);
        assert_eq!(w.read(8_000, 8_100, 1, false), Do::Nothing);
        assert_eq!(w.tick(60_000), Do::Nothing);
        assert!(w.down(), "Windows showed them");
        assert_eq!(w.up(70_000), Do::Hide);
    }

    #[test]
    fn the_island_says_no_or_nothing_and_windows_shows_it() {
        let mut w = hidden();
        w.read(1_000, 1_100, 1, false);
        assert_eq!(w.answered(false), Do::GiveBack);
        let mut w = hidden();
        w.read(1_000, 1_100, 1, false);
        assert_eq!(w.tick(1_800), Do::Nothing);
        assert_eq!(w.tick(1_901), Do::GiveBack);
    }

    #[test]
    fn one_that_waits_for_an_answer_comes_back() {
        let mut w = hidden();
        w.read(1_000, 1_100, 1, false);
        w.answered(true);
        assert_eq!(w.tick(1_000 + SHOWN + SPARE_MS), Do::Nothing);
        assert_eq!(w.tick(1_001 + SHOWN + SPARE_MS), Do::GiveBack);
        assert_eq!(w.answered(true), Do::Nothing);
    }

    #[test]
    fn a_list_that_never_comes_gives_it_back() {
        let mut w = hidden();
        assert_eq!(w.tick(3_000), Do::Nothing);
        assert_eq!(w.tick(3_001), Do::GiveBack);
    }

    #[test]
    fn the_popups_window_is_told_by_its_place_and_size() {
        let rect = |left, top, width, height| RECT { left, top, right: left + width, bottom: top + height };
        let screen = rect(0, 0, 3440, 1440);
        // As seen on Windows 11: before it has a height, one, two on top of each other.
        for popup in [rect(3044, 1440, 396, 0), rect(3044, 1288, 396, 152), rect(3044, 1119, 396, 321)] {
            assert!(like_a_popup(&popup, &screen));
        }
        // Right to left, it is at the other side.
        assert!(like_a_popup(&rect(0, 1288, 396, 152), &screen));
        assert!(!like_a_popup(&rect(3080, 0, 360, 1440), &screen), "the notification center");
        assert!(!like_a_popup(&rect(3080, 0, 360, 1392), &screen), "the same over a taskbar");
        assert!(!like_a_popup(&rect(1500, 1000, 300, 380), &screen), "a jump list");
        assert!(!like_a_popup(&RECT::default(), &screen));
        // A second screen, left of the main one.
        let left = rect(-1920, 0, 1920, 1080);
        assert!(like_a_popup(&rect(-396, 928, 396, 152), &left));
    }

    #[test]
    fn calls_and_alarms_stay_windows_until_the_user_chooses() {
        let mut choices = BTreeMap::new();
        for app in ["Microsoft.WindowsAlarms_8wekyb3d8bbwe!App", "MSTeams_8wekyb3d8bbwe!MSTeams", "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App"] {
            assert!(left_to_windows(app, &choices), "{app}");
        }
        assert!(!left_to_windows("com.squirrel.Discord.Discord", &choices));
        choices.insert("com.squirrel.Discord.Discord".into(), "windows".into());
        choices.insert("MSTeams_8wekyb3d8bbwe!MSTeams".into(), "ciel".into());
        choices.insert("Microsoft.WindowsAlarms_8wekyb3d8bbwe!App".into(), "?".into());
        assert!(left_to_windows("com.squirrel.Discord.Discord", &choices));
        assert!(!left_to_windows("MSTeams_8wekyb3d8bbwe!MSTeams", &choices));
        assert!(left_to_windows("Microsoft.WindowsAlarms_8wekyb3d8bbwe!App", &choices), "a value it doesn't know is no choice");
    }
}
