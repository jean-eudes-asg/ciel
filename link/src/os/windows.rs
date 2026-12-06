// The Windows back end: low-level keyboard and mouse hooks that see this PC's
// input and can withhold it, and SendInput for a peer's.
//
// The hooks run on a thread of their own with a message loop, and each
// callback only decides and hands over: Windows removes, without a word, a
// low-level hook whose callback is slow.
//
// What keeps a fault here from taking the keyboard away from the person at it:
// - Control+Alt+Escape gives the keyboard and pointer back, and it is handled
//   inside the hook itself, before the rest of the engine hears of it;
// - a hook belongs to its process: if the process ends, however it ends, the
//   hooks go and input flows again;
// - what this file injects carries a mark, and the hooks let it through
//   untouched, so a PC never captures what it was told to type.
//
// Known limits, by design of Windows and left for the system service later:
// injected input does not reach windows that run elevated, UAC prompts or the
// lock screen. While this PC's input is withheld its cursor stays where it was,
// still visible.
//
// The system calls are declared here by hand, as on macOS, so nothing depends
// on which version of a bindings crate is in use. This file is type-checked on
// other systems with `--cfg ciel_link_check_windows`.

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU8, Ordering};
use std::sync::{Mutex, Once, OnceLock};
use std::time::{Duration, Instant};

use crate::node::{Backend, InputSender};
use crate::os::edge::{Bounds, Push};
use crate::os::keys;
use crate::os::motion::{pixels_of_wheel, small, wheel_of_pixels, Movement};
use crate::proto::Edge;
use crate::session::{Inject, Input};

type HookProc = unsafe extern "system" fn(code: i32, wparam: usize, lparam: isize) -> isize;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Point {
    x: i32,
    y: i32,
}

/// MSLLHOOKSTRUCT.
#[repr(C)]
struct MouseEvent {
    at: Point,
    data: u32,
    flags: u32,
    time: u32,
    extra: usize,
}

/// KBDLLHOOKSTRUCT.
#[repr(C)]
struct KeyEvent {
    virtual_key: u32,
    scan: u32,
    flags: u32,
    time: u32,
    extra: usize,
}

/// MOUSEINPUT.
#[repr(C)]
#[derive(Clone, Copy)]
struct MouseInput {
    dx: i32,
    dy: i32,
    data: u32,
    flags: u32,
    time: u32,
    extra: usize,
}

/// KEYBDINPUT.
#[repr(C)]
#[derive(Clone, Copy)]
struct KeyInput {
    virtual_key: u16,
    scan: u16,
    flags: u32,
    time: u32,
    extra: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
union InputBody {
    mouse: MouseInput,
    key: KeyInput,
}

/// INPUT.
#[repr(C)]
#[derive(Clone, Copy)]
struct SystemInput {
    kind: u32,
    body: InputBody,
}

// SendInput is told the size of INPUT and reads its fields at fixed offsets, and
// the hooks read theirs the same way: a wrong layout here fails the build, not
// the user's keyboard.
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(std::mem::size_of::<SystemInput>() == 40);
    assert!(std::mem::offset_of!(SystemInput, body) == 8);
    assert!(std::mem::size_of::<MouseInput>() == 32);
    assert!(std::mem::size_of::<KeyInput>() == 24);
    assert!(std::mem::size_of::<MouseEvent>() == 32 && std::mem::offset_of!(MouseEvent, extra) == 24);
    assert!(std::mem::size_of::<KeyEvent>() == 24 && std::mem::offset_of!(KeyEvent, extra) == 16);
    assert!(std::mem::size_of::<Message>() >= 48);
};

/// MSG, with room to spare: only its address is used.
#[repr(C)]
struct Message {
    space: [u64; 8],
}

#[cfg_attr(windows, link(name = "user32"))]
extern "system" {
    fn SetWindowsHookExW(kind: i32, callback: HookProc, module: *mut c_void, thread: u32) -> *mut c_void;
    fn CallNextHookEx(hook: *mut c_void, code: i32, wparam: usize, lparam: isize) -> isize;
    fn GetMessageW(message: *mut Message, window: *mut c_void, first: u32, last: u32) -> i32;
    fn SendInput(count: u32, inputs: *const SystemInput, size: i32) -> u32;
    fn GetCursorPos(at: *mut Point) -> i32;
    fn SetCursorPos(x: i32, y: i32) -> i32;
    fn GetSystemMetrics(which: i32) -> i32;
    fn SetProcessDpiAwarenessContext(context: isize) -> i32;
}

#[cfg_attr(windows, link(name = "kernel32"))]
extern "system" {
    fn GetModuleHandleW(name: *const u16) -> *mut c_void;
}

// Hook kinds.
const WH_KEYBOARD_LL: i32 = 13;
const WH_MOUSE_LL: i32 = 14;

// Mouse messages.
const WM_MOUSEMOVE: u32 = 0x0200;
const WM_LBUTTONDOWN: u32 = 0x0201;
const WM_LBUTTONUP: u32 = 0x0202;
const WM_RBUTTONDOWN: u32 = 0x0204;
const WM_RBUTTONUP: u32 = 0x0205;
const WM_MBUTTONDOWN: u32 = 0x0207;
const WM_MBUTTONUP: u32 = 0x0208;
const WM_MOUSEWHEEL: u32 = 0x020a;
const WM_XBUTTONDOWN: u32 = 0x020b;
const WM_XBUTTONUP: u32 = 0x020c;
const WM_MOUSEHWHEEL: u32 = 0x020e;

// Keyboard hook flags.
const LLKHF_EXTENDED: u32 = 0x01;
const LLKHF_UP: u32 = 0x80;

// SendInput.
const INPUT_MOUSE: u32 = 0;
const INPUT_KEYBOARD: u32 = 1;
const MOUSEEVENTF_MOVE: u32 = 0x0001;
const MOUSEEVENTF_LEFTDOWN: u32 = 0x0002;
const MOUSEEVENTF_LEFTUP: u32 = 0x0004;
const MOUSEEVENTF_RIGHTDOWN: u32 = 0x0008;
const MOUSEEVENTF_RIGHTUP: u32 = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN: u32 = 0x0020;
const MOUSEEVENTF_MIDDLEUP: u32 = 0x0040;
const MOUSEEVENTF_XDOWN: u32 = 0x0080;
const MOUSEEVENTF_XUP: u32 = 0x0100;
const MOUSEEVENTF_WHEEL: u32 = 0x0800;
const MOUSEEVENTF_HWHEEL: u32 = 0x1000;
const MOUSEEVENTF_VIRTUALDESK: u32 = 0x4000;
const MOUSEEVENTF_ABSOLUTE: u32 = 0x8000;
const KEYEVENTF_EXTENDEDKEY: u32 = 0x0001;
const KEYEVENTF_KEYUP: u32 = 0x0002;
const KEYEVENTF_SCANCODE: u32 = 0x0008;

// The rectangle all monitors cover.
const SM_XVIRTUALSCREEN: i32 = 76;
const SM_YVIRTUALSCREEN: i32 = 77;
const SM_CXVIRTUALSCREEN: i32 = 78;
const SM_CYVIRTUALSCREEN: i32 = 79;

const VK_ESCAPE: u32 = 0x1b;
/// On everything this file injects: "ciel" in ASCII.
const MARK: usize = 0x6369_656c;

/// What gives the keyboard and pointer back to this PC, for the tool to say.
pub const RETURN_SHORTCUT: &str = "Control+Alt+Escape";

const LOCAL: u8 = 0;
const CAPTURING: u8 = 1;
const DRIVEN: u8 = 2;

struct Shared {
    mode: AtomicU8,
    control: AtomicBool,
    alt: AtomicBool,
    /// How many mouse buttons are down on this PC's own mouse.
    held: AtomicI32,
    push: Mutex<Push>,
    movement: Mutex<Movement>,
    bounds: Mutex<Option<(Bounds, Instant)>>,
    sender: OnceLock<InputSender>,
}

static SHARED: Shared = Shared {
    mode: AtomicU8::new(LOCAL),
    control: AtomicBool::new(false),
    alt: AtomicBool::new(false),
    held: AtomicI32::new(0),
    push: Mutex::new(Push::new()),
    movement: Mutex::new(Movement::new()),
    bounds: Mutex::new(None),
    sender: OnceLock::new(),
};

fn send(input: Input) {
    if let Some(sender) = SHARED.sender.get() {
        sender.send(input);
    }
}

/// Coordinates in real pixels on every monitor, whatever its scaling. Without
/// this Windows hands a scaled-down picture of the screens to the process.
fn real_pixels() {
    static ONCE: Once = Once::new();
    // -4: aware of each monitor's scaling (Windows 10 1703 and later). On an
    // older Windows the call fails and coordinates stay scaled.
    ONCE.call_once(|| unsafe {
        SetProcessDpiAwarenessContext(-4);
    });
}

/// The rectangle all monitors cover, asked of the system at most every two
/// seconds: the mouse hook reads it on every movement.
fn bounds() -> Bounds {
    let mut cached = SHARED.bounds.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((bounds, at)) = *cached {
        if at.elapsed() < Duration::from_secs(2) {
            return bounds;
        }
    }
    let (x, y, width, height) = unsafe { (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN), GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN)) };
    let bounds = Bounds { x0: x as f64, y0: y as f64, x1: (x + width.max(1)) as f64, y1: (y + height.max(1)) as f64 };
    *cached = Some((bounds, Instant::now()));
    bounds
}

fn pointer() -> (f64, f64) {
    let mut at = Point::default();
    unsafe { GetCursorPos(&mut at) };
    (at.x as f64, at.y as f64)
}

/// Gives this PC its input back. Safe to call twice, and from a hook.
fn give_back(pointer: Option<(Edge, u16)>) {
    SHARED.mode.store(LOCAL, Ordering::SeqCst);
    if let Ok(mut movement) = SHARED.movement.lock() {
        *movement = Movement::new();
    }
    if let Some((edge, along)) = pointer {
        let (x, y) = bounds().point(edge, along);
        unsafe { SetCursorPos(x as i32, y as i32) };
    }
}

/// What is waiting of the movement, handed over before anything else.
fn flush_movement() {
    if let Some((dx, dy)) = SHARED.movement.lock().ok().and_then(|mut m| m.take()) {
        send(Input::Motion { dx, dy });
    }
}

unsafe extern "system" fn mouse_hook(code: i32, wparam: usize, lparam: isize) -> isize {
    let pass = || unsafe { CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam) };
    if code < 0 || lparam == 0 {
        return pass();
    }
    let event = unsafe { &*(lparam as *const MouseEvent) };
    if event.extra == MARK {
        return pass();
    }
    let message = wparam as u32;
    match message {
        WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_XBUTTONDOWN => {
            SHARED.held.fetch_add(1, Ordering::SeqCst);
        }
        WM_LBUTTONUP | WM_RBUTTONUP | WM_MBUTTONUP | WM_XBUTTONUP => {
            // Only this thread writes it.
            let held = SHARED.held.load(Ordering::SeqCst);
            SHARED.held.store((held - 1).max(0), Ordering::SeqCst);
        }
        _ => {}
    }
    match SHARED.mode.load(Ordering::SeqCst) {
        LOCAL => {
            if message == WM_MOUSEMOVE {
                // The hook is told where the pointer would go, which may be past
                // the screens; the pointer itself has not moved yet.
                let now = pointer();
                let (dx, dy) = (event.at.x as i64 - now.0 as i64, event.at.y as i64 - now.1 as i64);
                let bounds = bounds();
                let (x, y) = bounds.clamp((event.at.x as f64, event.at.y as f64));
                let hit = bounds.hit(x, y, dx, dy);
                let amount = match hit {
                    Some((Edge::Left | Edge::Right, _)) => dx,
                    Some(_) => dy,
                    None => 0,
                };
                let through = SHARED.push.lock().map(|mut push| push.feed(hit.map(|h| h.0), amount)).unwrap_or(false);
                if let (true, Some((edge, along))) = (through, hit) {
                    send(Input::PointerAtEdge { edge, along, button_held: SHARED.held.load(Ordering::SeqCst) > 0 });
                }
            }
            pass()
        }
        CAPTURING => {
            forward_mouse(message, event);
            // Withheld: the pointer stays where it is, and nothing here sees the click.
            1
        }
        _ => pass(),
    }
}

/// Hands one withheld mouse event over as what it means.
fn forward_mouse(message: u32, event: &MouseEvent) {
    if message == WM_MOUSEMOVE {
        // Withheld movement never moves the pointer, so each report is how far
        // the mouse went since the last one.
        let now = pointer();
        let (dx, dy) = (event.at.x as i64 - now.0 as i64, event.at.y as i64 - now.1 as i64);
        if let Some((dx, dy)) = SHARED.movement.lock().ok().and_then(|mut m| m.add(dx, dy, Instant::now())) {
            send(Input::Motion { dx, dy });
        }
        return;
    }
    flush_movement();
    // The high half of `data`: the wheel's amount, or which extra button.
    let high = (event.data >> 16) as u16;
    match message {
        WM_LBUTTONDOWN | WM_LBUTTONUP => send(Input::Button { button: 1, down: message == WM_LBUTTONDOWN }),
        WM_RBUTTONDOWN | WM_RBUTTONUP => send(Input::Button { button: 2, down: message == WM_RBUTTONDOWN }),
        WM_MBUTTONDOWN | WM_MBUTTONUP => send(Input::Button { button: 3, down: message == WM_MBUTTONDOWN }),
        WM_XBUTTONDOWN | WM_XBUTTONUP => send(Input::Button { button: if high == 2 { 5 } else { 4 }, down: message == WM_XBUTTONDOWN }),
        WM_MOUSEWHEEL => send(Input::Scroll { dx: 0, dy: small(pixels_of_wheel(high as i16 as i64)) }),
        WM_MOUSEHWHEEL => send(Input::Scroll { dx: small(pixels_of_wheel(high as i16 as i64)), dy: 0 }),
        _ => {}
    }
}

unsafe extern "system" fn keyboard_hook(code: i32, wparam: usize, lparam: isize) -> isize {
    let pass = || unsafe { CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam) };
    if code < 0 || lparam == 0 {
        return pass();
    }
    let event = unsafe { &*(lparam as *const KeyEvent) };
    if event.extra == MARK {
        return pass();
    }
    let down = event.flags & LLKHF_UP == 0;
    match event.virtual_key {
        0x11 | 0xa2 | 0xa3 => SHARED.control.store(down, Ordering::SeqCst),
        0x12 | 0xa4 | 0xa5 => SHARED.alt.store(down, Ordering::SeqCst),
        _ => {}
    }
    let mode = SHARED.mode.load(Ordering::SeqCst);

    // Control+Alt+Escape: back to this PC, first here, then everywhere.
    if down && event.virtual_key == VK_ESCAPE && SHARED.control.load(Ordering::SeqCst) && SHARED.alt.load(Ordering::SeqCst) {
        if mode == CAPTURING {
            give_back(None);
        }
        send(Input::ReturnShortcut);
        return if mode == CAPTURING { 1 } else { pass() };
    }

    if mode == CAPTURING {
        flush_movement();
        if let Some(usage) = keys::usage_of_windows(event.virtual_key, event.scan, event.flags & LLKHF_EXTENDED != 0) {
            send(Input::Key { usage, down });
        }
        return 1;
    }
    pass()
}

/// Whether this process may watch and withhold input, and inject it. Always so
/// on Windows, for windows that do not run elevated.
pub fn permissions() -> (bool, bool) {
    (true, true)
}

/// Installs the hooks on a thread of their own and hands what they see to
/// `sender`. Once per process.
pub fn watch(sender: InputSender) -> Result<(), &'static str> {
    real_pixels();
    if SHARED.sender.set(sender).is_err() {
        return Err("the hooks are already installed");
    }
    let (started, result) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("ciel-link hooks".into())
        .spawn(move || unsafe {
            let module = GetModuleHandleW(std::ptr::null());
            let mouse = SetWindowsHookExW(WH_MOUSE_LL, mouse_hook, module, 0);
            let keyboard = SetWindowsHookExW(WH_KEYBOARD_LL, keyboard_hook, module, 0);
            let _ = started.send(!mouse.is_null() && !keyboard.is_null());
            if mouse.is_null() || keyboard.is_null() {
                return;
            }
            // Low-level hooks are called through this thread's message loop.
            let mut message = Message { space: [0; 8] };
            while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {}
        })
        .map_err(|_| "could not start the hooks' thread")?;
    match result.recv_timeout(Duration::from_secs(5)) {
        Ok(true) => Ok(()),
        _ => Err("Windows refused the keyboard and mouse hooks"),
    }
}

/// What the loop calls: withholds this PC's input, and acts on a peer's.
pub struct WindowsBackend {
    at: (f64, f64),
    buttons: Vec<u8>,
    keys: Vec<u16>,
    push: Push,
    /// Scroll that did not make a whole wheel unit yet: across, down.
    scroll_rest: (i64, i64),
}

impl Default for WindowsBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl WindowsBackend {
    pub fn new() -> Self {
        real_pixels();
        WindowsBackend { at: (0.0, 0.0), buttons: Vec::new(), keys: Vec::new(), push: Push::new(), scroll_rest: (0, 0) }
    }

    fn mouse(&self, flags: u32, data: u32, dx: i32, dy: i32) {
        let input = SystemInput { kind: INPUT_MOUSE, body: InputBody { mouse: MouseInput { dx, dy, data, flags, time: 0, extra: MARK } } };
        unsafe { SendInput(1, &input, std::mem::size_of::<SystemInput>() as i32) };
    }

    /// Puts the pointer at `self.at`. Absolute, over all monitors: a relative
    /// move would go through Windows' pointer acceleration.
    fn place(&self) {
        let b = bounds();
        let scale = |value: f64, from: f64, length: f64| (((value - from) * 65535.0 / (length - 1.0).max(1.0)).round()).clamp(0.0, 65535.0) as i32;
        let (x, y) = (scale(self.at.0, b.x0, b.x1 - b.x0), scale(self.at.1, b.y0, b.y1 - b.y0));
        self.mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, 0, x, y);
    }

    fn button(&mut self, button: u8, down: bool) {
        if down == self.buttons.contains(&button) {
            return;
        }
        if down {
            self.buttons.push(button);
        } else {
            self.buttons.retain(|b| *b != button);
        }
        let (flags, data) = match (button, down) {
            (1, true) => (MOUSEEVENTF_LEFTDOWN, 0),
            (1, false) => (MOUSEEVENTF_LEFTUP, 0),
            (2, true) => (MOUSEEVENTF_RIGHTDOWN, 0),
            (2, false) => (MOUSEEVENTF_RIGHTUP, 0),
            (3, true) => (MOUSEEVENTF_MIDDLEDOWN, 0),
            (3, false) => (MOUSEEVENTF_MIDDLEUP, 0),
            // The two extra buttons: 1 is "back", 2 is "forward".
            (n, true) => (MOUSEEVENTF_XDOWN, if n == 5 { 2 } else { 1 }),
            (n, false) => (MOUSEEVENTF_XUP, if n == 5 { 2 } else { 1 }),
        };
        self.mouse(flags, data, 0, 0);
    }

    fn key(&mut self, usage: u16, down: bool) {
        let Some(code) = keys::windows_of_usage(usage) else { return };
        if down {
            if !self.keys.contains(&usage) {
                self.keys.push(usage);
            }
        } else {
            self.keys.retain(|k| *k != usage);
        }
        let mut flags = KEYEVENTF_SCANCODE;
        if code > 0xff {
            flags |= KEYEVENTF_EXTENDEDKEY;
        }
        if !down {
            flags |= KEYEVENTF_KEYUP;
        }
        // By scan code: the physical key, so this PC's layout decides the character.
        let input = SystemInput { kind: INPUT_KEYBOARD, body: InputBody { key: KeyInput { virtual_key: 0, scan: code & 0xff, flags, time: 0, extra: MARK } } };
        unsafe { SendInput(1, &input, std::mem::size_of::<SystemInput>() as i32) };
    }
}

impl Backend for WindowsBackend {
    fn capture(&mut self, on: bool, pointer: Option<(Edge, u16)>) {
        if on {
            SHARED.mode.store(CAPTURING, Ordering::SeqCst);
        } else {
            give_back(pointer);
        }
    }

    fn inject(&mut self, what: Inject) {
        match what {
            Inject::PointerTo { edge, along } => {
                SHARED.mode.store(DRIVEN, Ordering::SeqCst);
                self.push = Push::new();
                self.at = bounds().point(edge, along);
                self.place();
            }
            Inject::Motion { dx, dy } => {
                let bounds = bounds();
                self.at = bounds.clamp((self.at.0 + dx as f64, self.at.1 + dy as f64));
                self.place();
                // The pointer this PC is being lent reached one of its edges.
                let hit = bounds.hit(self.at.0, self.at.1, dx as i64, dy as i64);
                let amount = match hit {
                    Some((Edge::Left | Edge::Right, _)) => dx,
                    Some(_) => dy,
                    None => 0,
                };
                if let (true, Some((edge, along))) = (self.push.feed(hit.map(|h| h.0), amount as i64), hit) {
                    send(Input::PointerAtEdge { edge, along, button_held: !self.buttons.is_empty() });
                }
            }
            Inject::Scroll { dx, dy } => {
                let down = wheel_of_pixels(dy as i64, &mut self.scroll_rest.1);
                if down != 0 {
                    self.mouse(MOUSEEVENTF_WHEEL, down as i32 as u32, 0, 0);
                }
                let across = wheel_of_pixels(dx as i64, &mut self.scroll_rest.0);
                if across != 0 {
                    self.mouse(MOUSEEVENTF_HWHEEL, across as i32 as u32, 0, 0);
                }
            }
            Inject::Key { usage, down } => self.key(usage, down),
            Inject::Button { button, down } => self.button(button, down),
            Inject::ReleaseAll => {
                for button in self.buttons.clone() {
                    self.button(button, false);
                }
                for usage in self.keys.clone() {
                    self.key(usage, false);
                }
                if SHARED.mode.load(Ordering::SeqCst) == DRIVEN {
                    SHARED.mode.store(LOCAL, Ordering::SeqCst);
                }
                self.scroll_rest = (0, 0);
                self.at = pointer();
            }
        }
    }
}
