// The macOS back end: an event tap that sees this Mac's keyboard and pointer
// and can withhold them, and Core Graphics events posted for a peer's input.
//
// The tap runs on a thread of its own, and its callback does three things only:
// count, decide, hand over. Anything slower and macOS switches the tap off.
//
// What keeps a fault here from taking the keyboard away from the person at it:
// - Control+Option+Escape gives the keyboard and pointer back, and it is
//   handled inside the callback itself, before the rest of the engine hears of
//   it: it works even if the loop is stuck or the link is dead;
// - if macOS switches the tap off (a password field does), input is given back
//   first and reported after;
// - everything this file sets is per process: if the process ends, however it
//   ends, the cursor shows and input flows again;
// - events this file posts carry a mark, and the tap lets them through
//   untouched, so a Mac never captures what it was told to type.
//
// Needs the Accessibility permission, which macOS gives to the program that
// started this one. Nothing here asks for it or shows a prompt.

use std::ffi::{c_char, c_void};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicPtr, AtomicU32, AtomicU8, Ordering};
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant};

use crate::node::{Backend, InputSender};
use crate::os::edge::{Bounds, Push};
use crate::os::motion::{small, Movement};
use crate::os::keys;
use crate::proto::Edge;
use crate::session::{Inject, Input};

type CFTypeRef = *const c_void;
type CGEventRef = *mut c_void;
type TapCallback = extern "C" fn(proxy: *mut c_void, kind: u32, event: CGEventRef, info: *mut c_void) -> CGEventRef;

#[repr(C)]
#[derive(Clone, Copy)]
struct CGPoint {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct CGRect {
    origin: CGPoint,
    width: f64,
    height: f64,
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFRunLoopCommonModes: CFTypeRef;
    static kCFBooleanTrue: CFTypeRef;
    static kCFBooleanFalse: CFTypeRef;
    fn CFRunLoopGetCurrent() -> *mut c_void;
    fn CFRunLoopAddSource(run_loop: *mut c_void, source: *mut c_void, mode: CFTypeRef);
    fn CFRunLoopRun();
    fn CFMachPortCreateRunLoopSource(allocator: *const c_void, port: *mut c_void, order: isize) -> *mut c_void;
    fn CFStringCreateWithCString(allocator: *const c_void, text: *const c_char, encoding: u32) -> CFTypeRef;
    fn CFRelease(what: CFTypeRef);
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> u8;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightPostEventAccess() -> bool;
    fn CGEventTapCreate(tap: u32, place: u32, options: u32, events: u64, callback: TapCallback, info: *mut c_void) -> *mut c_void;
    fn CGEventTapEnable(tap: *mut c_void, enable: bool);
    fn CGEventCreate(source: *const c_void) -> CGEventRef;
    fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
    fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
    fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
    fn CGEventGetFlags(event: CGEventRef) -> u64;
    fn CGEventSetFlags(event: CGEventRef, flags: u64);
    fn CGEventCreateMouseEvent(source: *const c_void, kind: u32, position: CGPoint, button: u32) -> CGEventRef;
    fn CGEventCreateKeyboardEvent(source: *const c_void, key: u16, down: bool) -> CGEventRef;
    fn CGEventCreateScrollWheelEvent2(source: *const c_void, units: u32, wheels: u32, wheel1: i32, wheel2: i32, wheel3: i32) -> CGEventRef;
    fn CGEventPost(tap: u32, event: CGEventRef);
    fn CGGetActiveDisplayList(max: u32, displays: *mut u32, count: *mut u32) -> i32;
    fn CGDisplayBounds(display: u32) -> CGRect;
    fn CGMainDisplayID() -> u32;
    fn CGDisplayHideCursor(display: u32) -> i32;
    fn CGDisplayShowCursor(display: u32) -> i32;
    fn CGAssociateMouseAndMouseCursorPosition(connected: u32) -> i32;
    fn CGWarpMouseCursorPosition(to: CGPoint) -> i32;
    // Private, in every macOS since 10.5 and what Barrier, Deskflow and
    // lan-mouse use: lets a process that is not in front hide the cursor.
    fn _CGSDefaultConnection() -> i32;
    fn CGSSetConnectionProperty(connection: i32, target: i32, key: CFTypeRef, value: CFTypeRef) -> i32;
}

// The clipboard's change count and types are only reachable through AppKit,
// asked here through the Objective-C runtime by hand, as everything else is.
#[link(name = "AppKit", kind = "framework")]
extern "C" {}

#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> *mut c_void;
    fn sel_registerName(name: *const c_char) -> *mut c_void;
    fn objc_msgSend();
    fn objc_autoreleasePoolPush() -> *mut c_void;
    fn objc_autoreleasePoolPop(pool: *mut c_void);
}

/// What an app sets beside what it copies to say "this is a secret", "this is
/// here for a moment" or "the user did not copy this": the three types of
/// nspasteboard.org, which password managers on macOS follow, then the four
/// older ones that page asks to honour too (1Password, TextExpander and
/// Butler, TypeIt4Me, Typinator).
const PRIVATE_TYPES: [&std::ffi::CStr; 7] = [
    c"org.nspasteboard.ConcealedType",
    c"org.nspasteboard.TransientType",
    c"org.nspasteboard.AutoGeneratedType",
    c"com.agilebits.onepassword",
    c"de.petermaurer.TransientPasteboardType",
    c"com.typeit4me.clipping",
    c"Pasteboard generator type",
];

/// Runs `f` with the general pasteboard, inside an autorelease pool: this is
/// called from threads that have none.
fn with_pasteboard<T>(f: impl FnOnce(*mut c_void) -> T) -> T {
    unsafe {
        let pool = objc_autoreleasePoolPush();
        let send: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        let out = f(send(objc_getClass(c"NSPasteboard".as_ptr()), sel_registerName(c"generalPasteboard".as_ptr())));
        objc_autoreleasePoolPop(pool);
        out
    }
}

/// A number that changes each time something is copied on this Mac.
pub fn clipboard_sequence() -> u64 {
    with_pasteboard(|board| unsafe {
        let send: unsafe extern "C" fn(*mut c_void, *mut c_void) -> isize = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        send(board, sel_registerName(c"changeCount".as_ptr())) as u64
    })
}

/// The app that copied what is on the clipboard marked it as not to be kept
/// or shown elsewhere. Only the list of types is asked for, never the content:
/// nothing is read from the clipboard to learn that it must not be read.
pub fn clipboard_private() -> bool {
    with_pasteboard(|board| unsafe {
        let get: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        let contains: unsafe extern "C" fn(*mut c_void, *mut c_void, CFTypeRef) -> u8 = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        let types = get(board, sel_registerName(c"types".as_ptr()));
        if types.is_null() {
            // An empty clipboard has nothing to keep private.
            return false;
        }
        let contains_object = sel_registerName(c"containsObject:".as_ptr());
        PRIVATE_TYPES.iter().any(|name| {
            // A CFString is an NSString.
            let kind = CFStringCreateWithCString(std::ptr::null(), name.as_ptr(), 0x0800_0100);
            if kind.is_null() {
                // Can't tell: better not to hand it over.
                return true;
            }
            let found = contains(types, contains_object, kind) != 0;
            CFRelease(kind);
            found
        })
    })
}

// Event kinds.
const LEFT_DOWN: u32 = 1;
const LEFT_UP: u32 = 2;
const RIGHT_DOWN: u32 = 3;
const RIGHT_UP: u32 = 4;
const MOVED: u32 = 5;
const LEFT_DRAGGED: u32 = 6;
const RIGHT_DRAGGED: u32 = 7;
const KEY_DOWN: u32 = 10;
const KEY_UP: u32 = 11;
const FLAGS_CHANGED: u32 = 12;
const SCROLL: u32 = 22;
const OTHER_DOWN: u32 = 25;
const OTHER_UP: u32 = 26;
const OTHER_DRAGGED: u32 = 27;
const DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
const DISABLED_BY_USER_INPUT: u32 = 0xFFFF_FFFF;

// Event fields.
const CLICK_COUNT: u32 = 1;
const BUTTON_NUMBER: u32 = 3;
const DELTA_X: u32 = 4;
const DELTA_Y: u32 = 5;
const KEYCODE: u32 = 9;
const USER_DATA: u32 = 42;
const SCROLL_POINTS_VERTICAL: u32 = 96;
const SCROLL_POINTS_HORIZONTAL: u32 = 97;

// Modifier flags, and the bits that say which side's key it is.
const CAPS: u64 = 0x1_0000;
const SHIFT: u64 = 0x2_0000;
const CONTROL: u64 = 0x4_0000;
const OPTION: u64 = 0x8_0000;
const COMMAND: u64 = 0x10_0000;

const ESCAPE: i64 = 53;
/// On every event this file posts: "ciel" in ASCII.
const MARK: i64 = 0x6369_656C;

/// What gives the keyboard and pointer back to this Mac, for the tool to say.
pub const RETURN_SHORTCUT: &str = "Control+Option+Escape";

const LOCAL: u8 = 0;
const CAPTURING: u8 = 1;
const DRIVEN: u8 = 2;

struct Shared {
    mode: AtomicU8,
    tap: AtomicPtr<c_void>,
    hidden: AtomicBool,
    push: Mutex<Push>,
    movement: Mutex<Movement>,
    bounds: Mutex<Option<(Bounds, Instant)>>,
    /// Where what the tap sees goes. None while Link is off: the tap is then
    /// switched off too.
    sender: RwLock<Option<InputSender>>,
}

static SHARED: Shared = Shared {
    mode: AtomicU8::new(LOCAL),
    tap: AtomicPtr::new(std::ptr::null_mut()),
    hidden: AtomicBool::new(false),
    push: Mutex::new(Push::new()),
    movement: Mutex::new(Movement::new()),
    bounds: Mutex::new(None),
    sender: RwLock::new(None),
};

/// Scroll this Mac was asked to act on, for `trace`: how many, and how many
/// pixels they add up to.
static SCROLLS_INJECTED: AtomicU32 = AtomicU32::new(0);
static SCROLL_PIXELS: AtomicI64 = AtomicI64::new(0);

/// What the back end counted, for finding where an event went. Empty when
/// there is nothing to say.
pub fn trace() -> String {
    match SCROLLS_INJECTED.load(Ordering::Relaxed) {
        0 => String::new(),
        n => format!("scroll events from the other machine acted on here: {n}, adding up to {} pixels", SCROLL_PIXELS.load(Ordering::Relaxed)),
    }
}

fn send(input: Input) {
    if let Ok(sender) = SHARED.sender.read() {
        if let Some(sender) = sender.as_ref() {
            sender.send(input);
        }
    }
}

/// (usage, the flag bit for that side's key) of the modifier with this key code.
fn modifier(code: i64) -> Option<(u16, u64)> {
    Some(match code {
        59 => (keys::LEFT_CONTROL, 0x1),
        56 => (keys::LEFT_SHIFT, 0x2),
        60 => (keys::RIGHT_SHIFT, 0x4),
        55 => (keys::LEFT_GUI, 0x8),
        54 => (keys::RIGHT_GUI, 0x10),
        58 => (keys::LEFT_ALT, 0x20),
        61 => (keys::RIGHT_ALT, 0x40),
        62 => (keys::RIGHT_CONTROL, 0x2000),
        _ => return None,
    })
}

/// The flags an event carries while these modifier keys are held.
fn flags_for(held: &[u16], caps: bool) -> u64 {
    let mut flags = if caps { CAPS } else { 0 };
    for usage in held {
        flags |= match *usage {
            keys::LEFT_CONTROL => CONTROL | 0x1,
            keys::RIGHT_CONTROL => CONTROL | 0x2000,
            keys::LEFT_SHIFT => SHIFT | 0x2,
            keys::RIGHT_SHIFT => SHIFT | 0x4,
            keys::LEFT_ALT => OPTION | 0x20,
            keys::RIGHT_ALT => OPTION | 0x40,
            keys::LEFT_GUI => COMMAND | 0x8,
            keys::RIGHT_GUI => COMMAND | 0x10,
            _ => 0,
        };
    }
    flags
}

/// The rectangle all screens cover, asked of the system at most every two
/// seconds: the tap's callback reads it on every movement.
fn bounds() -> Bounds {
    let mut cached = SHARED.bounds.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((bounds, at)) = *cached {
        if at.elapsed() < Duration::from_secs(2) {
            return bounds;
        }
    }
    let mut displays = [0u32; 16];
    let mut count = 0u32;
    let mut all: Option<Bounds> = None;
    unsafe {
        if CGGetActiveDisplayList(displays.len() as u32, displays.as_mut_ptr(), &mut count) == 0 {
            for display in &displays[..(count as usize).min(displays.len())] {
                let r = CGDisplayBounds(*display);
                let b = Bounds { x0: r.origin.x, y0: r.origin.y, x1: r.origin.x + r.width, y1: r.origin.y + r.height };
                all = Some(match all {
                    Some(a) => Bounds { x0: a.x0.min(b.x0), y0: a.y0.min(b.y0), x1: a.x1.max(b.x1), y1: a.y1.max(b.y1) },
                    None => b,
                });
            }
        }
    }
    let bounds = all.unwrap_or(Bounds { x0: 0.0, y0: 0.0, x1: 1.0, y1: 1.0 });
    *cached = Some((bounds, Instant::now()));
    bounds
}

fn pointer() -> (f64, f64) {
    unsafe {
        let event = CGEventCreate(std::ptr::null());
        if event.is_null() {
            return (0.0, 0.0);
        }
        let at = CGEventGetLocation(event);
        CFRelease(event as CFTypeRef);
        (at.x, at.y)
    }
}

fn set_background_cursor(on: bool) {
    unsafe {
        let key = CFStringCreateWithCString(std::ptr::null(), c"SetsCursorInBackground".as_ptr(), 0x0800_0100);
        if !key.is_null() {
            CGSSetConnectionProperty(_CGSDefaultConnection(), _CGSDefaultConnection(), key, if on { kCFBooleanTrue } else { kCFBooleanFalse });
            CFRelease(key);
        }
    }
}

/// Withholds this Mac's input from now on: the tap swallows it and hands it
/// over, the cursor is hidden and held in place.
fn withhold() {
    SHARED.mode.store(CAPTURING, Ordering::SeqCst);
    unsafe {
        set_background_cursor(true);
        if !SHARED.hidden.swap(true, Ordering::SeqCst) {
            CGDisplayHideCursor(CGMainDisplayID());
        }
        CGAssociateMouseAndMouseCursorPosition(0);
    }
}

/// Gives this Mac its input back. Safe to call twice, and from the callback.
fn give_back(pointer: Option<(Edge, u16)>) {
    SHARED.mode.store(LOCAL, Ordering::SeqCst);
    if let Ok(mut movement) = SHARED.movement.lock() {
        *movement = Movement::new();
    }
    unsafe {
        if let Some((edge, along)) = pointer {
            let (x, y) = bounds().point(edge, along);
            CGWarpMouseCursorPosition(CGPoint { x, y });
        }
        // After the warp, not before: macOS ignores the mouse for a quarter of
        // a second after a warp, and the pointer coming back from the other
        // computer would stop at the edge mid-movement. Tying the mouse to the
        // cursor again ends that wait at once.
        CGAssociateMouseAndMouseCursorPosition(1);
        if SHARED.hidden.swap(false, Ordering::SeqCst) {
            CGDisplayShowCursor(CGMainDisplayID());
        }
    }
}

extern "C" fn on_event(_proxy: *mut c_void, kind: u32, event: CGEventRef, _info: *mut c_void) -> CGEventRef {
    let swallow: CGEventRef = std::ptr::null_mut();
    unsafe {
        if kind == DISABLED_BY_TIMEOUT {
            CGEventTapEnable(SHARED.tap.load(Ordering::SeqCst), true);
            return event;
        }
        if kind == DISABLED_BY_USER_INPUT {
            if SHARED.mode.load(Ordering::SeqCst) == CAPTURING {
                give_back(None);
                send(Input::CaptureLost);
            }
            return event;
        }
        if CGEventGetIntegerValueField(event, USER_DATA) == MARK {
            return event;
        }
        let mode = SHARED.mode.load(Ordering::SeqCst);

        // Control+Option+Escape: back to this Mac, first here, then everywhere.
        if kind == KEY_DOWN && CGEventGetIntegerValueField(event, KEYCODE) == ESCAPE {
            let flags = CGEventGetFlags(event);
            if flags & CONTROL != 0 && flags & OPTION != 0 {
                if mode == CAPTURING {
                    give_back(None);
                }
                send(Input::ReturnShortcut);
                return if mode == CAPTURING { swallow } else { event };
            }
        }

        match mode {
            LOCAL => {
                if matches!(kind, MOVED | LEFT_DRAGGED | RIGHT_DRAGGED | OTHER_DRAGGED) {
                    let at = CGEventGetLocation(event);
                    let (dx, dy) = (CGEventGetIntegerValueField(event, DELTA_X), CGEventGetIntegerValueField(event, DELTA_Y));
                    let hit = bounds().hit(at.x, at.y, dx, dy);
                    let amount = match hit {
                        Some((Edge::Left | Edge::Right, _)) => dx,
                        Some(_) => dy,
                        None => 0,
                    };
                    let through = SHARED.push.lock().map(|mut push| push.feed(hit.map(|h| h.0), amount)).unwrap_or(false);
                    if let (true, Some((edge, along))) = (through, hit) {
                        send(Input::PointerAtEdge { edge, along, button_held: kind != MOVED });
                    }
                }
                event
            }
            CAPTURING => {
                forward(kind, event);
                swallow
            }
            _ => event,
        }
    }
}

/// Hands one withheld event over as what it means.
unsafe fn forward(kind: u32, event: CGEventRef) {
    let field = |f: u32| unsafe { CGEventGetIntegerValueField(event, f) };
    let moving = matches!(kind, MOVED | LEFT_DRAGGED | RIGHT_DRAGGED | OTHER_DRAGGED);
    let ready = SHARED.movement.lock().ok().and_then(|mut movement| if moving { movement.add(field(DELTA_X), field(DELTA_Y), Instant::now()) } else { movement.take() });
    if let Some((dx, dy)) = ready {
        send(Input::Motion { dx, dy });
    }
    match kind {
        LEFT_DOWN | LEFT_UP => send(Input::Button { button: 1, down: kind == LEFT_DOWN }),
        RIGHT_DOWN | RIGHT_UP => send(Input::Button { button: 2, down: kind == RIGHT_DOWN }),
        OTHER_DOWN | OTHER_UP => send(Input::Button { button: (field(BUTTON_NUMBER).clamp(2, 30) + 1) as u8, down: kind == OTHER_DOWN }),
        SCROLL => send(Input::Scroll { dx: small(field(SCROLL_POINTS_HORIZONTAL)), dy: small(field(SCROLL_POINTS_VERTICAL)) }),
        KEY_DOWN | KEY_UP => {
            if let Some(usage) = u16::try_from(field(KEYCODE)).ok().and_then(keys::usage_of_mac) {
                send(Input::Key { usage, down: kind == KEY_DOWN });
            }
        }
        FLAGS_CHANGED => {
            let code = field(KEYCODE);
            if let Some((usage, bit)) = modifier(code) {
                send(Input::Key { usage, down: unsafe { CGEventGetFlags(event) } & bit != 0 });
            } else if code == 57 {
                // Caps Lock reports a change of state, not a press: send the press.
                send(Input::Key { usage: keys::CAPS_LOCK, down: true });
                send(Input::Key { usage: keys::CAPS_LOCK, down: false });
            }
        }
        _ => {}
    }
}

/// Whether this process may watch and withhold input, and post it. Asks for
/// nothing and shows no prompt.
pub fn permissions() -> (bool, bool) {
    unsafe { (AXIsProcessTrusted() != 0, CGPreflightPostEventAccess()) }
}

/// Stops watching: gives this Mac its input back if it was withheld, and
/// switches the tap off, so nothing here runs on a mouse movement any more.
/// `watch` switches it back on.
pub fn stop() {
    give_back(None);
    if let Ok(mut sender) = SHARED.sender.write() {
        *sender = None;
    }
    let tap = SHARED.tap.load(Ordering::SeqCst);
    if !tap.is_null() {
        unsafe { CGEventTapEnable(tap, false) };
    }
}

/// Hands what the tap sees to `sender`, starting the tap on a thread of its
/// own the first time and switching it back on after a `stop`. Fails without
/// the Accessibility permission.
pub fn watch(sender: InputSender) -> Result<(), &'static str> {
    if !permissions().0 {
        return Err("no Accessibility permission: grant it to the program that starts this one, in System Settings, Privacy & Security");
    }
    if let Ok(mut current) = SHARED.sender.write() {
        *current = Some(sender);
    }
    let tap = SHARED.tap.load(Ordering::SeqCst);
    if !tap.is_null() {
        unsafe { CGEventTapEnable(tap, true) };
        return Ok(());
    }
    let (started, result) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("ciel-link tap".into())
        .spawn(move || unsafe {
            let kinds = [LEFT_DOWN, LEFT_UP, RIGHT_DOWN, RIGHT_UP, MOVED, LEFT_DRAGGED, RIGHT_DRAGGED, KEY_DOWN, KEY_UP, FLAGS_CHANGED, SCROLL, OTHER_DOWN, OTHER_UP, OTHER_DRAGGED];
            let mask = kinds.iter().fold(0u64, |m, k| m | (1u64 << k));
            // A session tap, first in line, allowed to withhold.
            let port = CGEventTapCreate(1, 0, 0, mask, on_event, std::ptr::null_mut());
            if port.is_null() {
                let _ = started.send(false);
                return;
            }
            SHARED.tap.store(port, Ordering::SeqCst);
            let source = CFMachPortCreateRunLoopSource(std::ptr::null(), port, 0);
            CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopCommonModes);
            CGEventTapEnable(port, true);
            let _ = started.send(true);
            CFRunLoopRun();
        })
        .map_err(|_| "could not start the tap's thread")?;
    match result.recv_timeout(Duration::from_secs(5)) {
        Ok(true) => Ok(()),
        _ => Err("macOS refused the event tap"),
    }
}

/// What the loop calls: withholds this Mac's input, and acts on a peer's.
pub struct MacBackend {
    at: (f64, f64),
    buttons: Vec<u8>,
    keys: Vec<u16>,
    caps: bool,
    push: Push,
    /// The last press: which button, when, where, and its count.
    click: Option<(u8, Instant, (f64, f64), i64)>,
}

impl Default for MacBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl MacBackend {
    pub fn new() -> Self {
        MacBackend { at: (0.0, 0.0), buttons: Vec::new(), keys: Vec::new(), caps: false, push: Push::new(), click: None }
    }

    fn flags(&self) -> u64 {
        flags_for(&self.keys, self.caps)
    }

    /// Posts an event with the mark and the modifiers held, then lets go of it.
    unsafe fn post(&self, event: CGEventRef) {
        if event.is_null() {
            return;
        }
        unsafe {
            CGEventSetIntegerValueField(event, USER_DATA, MARK);
            CGEventSetFlags(event, self.flags());
            // 0: where hardware events come in.
            CGEventPost(0, event);
            CFRelease(event as CFTypeRef);
        }
    }

    fn moved(&self, dx: i16, dy: i16) {
        let (kind, button) = match self.buttons.first() {
            None => (MOVED, 0),
            Some(1) => (LEFT_DRAGGED, 0),
            Some(2) => (RIGHT_DRAGGED, 1),
            Some(n) => (OTHER_DRAGGED, (*n as u32).saturating_sub(1)),
        };
        unsafe {
            let event = CGEventCreateMouseEvent(std::ptr::null(), kind, CGPoint { x: self.at.0, y: self.at.1 }, button);
            if !event.is_null() {
                CGEventSetIntegerValueField(event, DELTA_X, dx as i64);
                CGEventSetIntegerValueField(event, DELTA_Y, dy as i64);
            }
            self.post(event);
        }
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
        // A second press soon after the first, in the same place, is a double click.
        let count = match (down, self.click) {
            (true, Some((b, when, at, count))) if b == button && when.elapsed() < Duration::from_millis(500) && (at.0 - self.at.0).abs() < 4.0 && (at.1 - self.at.1).abs() < 4.0 => count + 1,
            (true, _) => 1,
            (false, Some((b, _, _, count))) if b == button => count,
            (false, _) => 1,
        };
        if down {
            self.click = Some((button, Instant::now(), self.at, count));
        }
        let (kind, number) = match (button, down) {
            (1, true) => (LEFT_DOWN, 0),
            (1, false) => (LEFT_UP, 0),
            (2, true) => (RIGHT_DOWN, 1),
            (2, false) => (RIGHT_UP, 1),
            (n, true) => (OTHER_DOWN, (n as u32).saturating_sub(1)),
            (n, false) => (OTHER_UP, (n as u32).saturating_sub(1)),
        };
        unsafe {
            let event = CGEventCreateMouseEvent(std::ptr::null(), kind, CGPoint { x: self.at.0, y: self.at.1 }, number);
            if !event.is_null() {
                CGEventSetIntegerValueField(event, CLICK_COUNT, count);
            }
            self.post(event);
        }
    }

    fn key(&mut self, usage: u16, down: bool) {
        let Some(code) = keys::mac_of_usage(usage) else { return };
        if down {
            if !self.keys.contains(&usage) {
                self.keys.push(usage);
            }
            if usage == keys::CAPS_LOCK {
                self.caps = !self.caps;
            }
        } else {
            self.keys.retain(|k| *k != usage);
        }
        unsafe { self.post(CGEventCreateKeyboardEvent(std::ptr::null(), code, down)) };
    }
}

impl Backend for MacBackend {
    fn capture(&mut self, on: bool, pointer: Option<(Edge, u16)>) {
        if on {
            withhold();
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
                self.moved(0, 0);
            }
            Inject::Motion { dx, dy } => {
                let bounds = bounds();
                self.at = bounds.clamp((self.at.0 + dx as f64, self.at.1 + dy as f64));
                self.moved(dx, dy);
                // The pointer this Mac is being lent reached one of its edges.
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
            Inject::Scroll { dx, dy } => unsafe {
                SCROLLS_INJECTED.fetch_add(1, Ordering::Relaxed);
                SCROLL_PIXELS.fetch_add((dx as i64).abs() + (dy as i64).abs(), Ordering::Relaxed);
                // 0: in pixels; two wheels, vertical first.
                self.post(CGEventCreateScrollWheelEvent2(std::ptr::null(), 0, 2, dy as i32, dx as i32, 0));
            },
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
                self.at = pointer();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn held_modifiers_become_the_flags_macos_expects() {
        assert_eq!(flags_for(&[], false), 0);
        assert_eq!(flags_for(&[keys::LEFT_SHIFT], false), SHIFT | 0x2);
        assert_eq!(flags_for(&[keys::RIGHT_GUI, keys::LEFT_ALT], true), COMMAND | 0x10 | OPTION | 0x20 | CAPS);
        // A key that is not a modifier adds nothing.
        assert_eq!(flags_for(&[0x04, keys::LEFT_CONTROL], false), CONTROL | 0x1);
    }

    #[test]
    fn every_modifier_key_code_is_the_one_the_key_table_has() {
        for code in [54, 55, 56, 58, 59, 60, 61, 62] {
            let (usage, bit) = modifier(code).unwrap();
            assert_eq!(keys::mac_of_usage(usage), Some(code as u16));
            assert!(keys::is_modifier(usage));
            // The side bit this file reads is the one it writes.
            assert_eq!(flags_for(&[usage], false) & bit, bit);
        }
        assert_eq!(modifier(57), None);
        assert_eq!(modifier(0), None);
    }

    #[test]
    fn asking_about_permissions_and_screens_shows_no_prompt_and_does_not_fail() {
        let _ = permissions();
        let b = bounds();
        assert!(b.x1 > b.x0 && b.y1 > b.y0);
    }
}
