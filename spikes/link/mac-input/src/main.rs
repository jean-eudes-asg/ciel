// Spike for Ciel Link on macOS: can a background process see and hold the
// keyboard and pointer, and hide and pin the cursor while another machine has
// them?
//
//   link-mac-input-spike check
//       Which permissions this process has. Asks for nothing, shows no prompt.
//   link-mac-input-spike tap [seconds]
//       An event tap that could withhold events, here letting every one through
//       untouched, for 5 seconds. Counts events by kind; never reads a key.
//   link-mac-input-spike cursor
//       Hides the cursor for 3 seconds with the public call, then for 3 seconds
//       with the private setting other tools use, then pins it for 3 seconds.
//       Watch the screen: what you see is the result.
//
// macOS gives these permissions to the program that started this one: run from
// a terminal, it is the terminal that needs Accessibility.

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("this spike is for macOS");
}

#[cfg(target_os = "macos")]
fn main() {
    mac::main();
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, c_void};
    use std::sync::atomic::{AtomicPtr, AtomicU32, Ordering};
    use std::time::Duration;

    type CFTypeRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFMachPortRef = *mut c_void;
    type CFRunLoopSourceRef = *mut c_void;
    type CFRunLoopRef = *mut c_void;
    type CGEventRef = *mut c_void;
    type TapCallback = extern "C" fn(proxy: *mut c_void, kind: u32, event: CGEventRef, info: *mut c_void) -> CGEventRef;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFRunLoopCommonModes: CFStringRef;
        static kCFRunLoopDefaultMode: CFStringRef;
        static kCFBooleanTrue: CFTypeRef;
        static kCFBooleanFalse: CFTypeRef;
        fn CFRunLoopGetCurrent() -> CFRunLoopRef;
        fn CFRunLoopAddSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
        fn CFRunLoopRunInMode(mode: CFStringRef, seconds: f64, return_after_source_handled: u8) -> i32;
        fn CFMachPortCreateRunLoopSource(allocator: *const c_void, port: CFMachPortRef, order: isize) -> CFRunLoopSourceRef;
        fn CFStringCreateWithCString(allocator: *const c_void, text: *const c_char, encoding: u32) -> CFStringRef;
        fn CFRelease(what: CFTypeRef);
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> u8;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightListenEventAccess() -> bool;
        fn CGPreflightPostEventAccess() -> bool;
        fn CGEventTapCreate(tap: u32, place: u32, options: u32, events: u64, callback: TapCallback, info: *mut c_void) -> CFMachPortRef;
        fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
        fn CGMainDisplayID() -> u32;
        fn CGDisplayHideCursor(display: u32) -> i32;
        fn CGDisplayShowCursor(display: u32) -> i32;
        fn CGCursorIsVisible() -> u32;
        fn CGAssociateMouseAndMouseCursorPosition(connected: u32) -> i32;
        fn CGEventCreate(source: *const c_void) -> CGEventRef;
        fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
        // Private, in every macOS since 10.5 and used by Barrier, Deskflow and
        // lan-mouse: lets a process that is not in front hide the cursor.
        fn _CGSDefaultConnection() -> i32;
        fn CGSSetConnectionProperty(connection: i32, target: i32, key: CFStringRef, value: CFTypeRef) -> i32;
    }

    const SESSION_TAP: u32 = 1;
    const HEAD_INSERT: u32 = 0;
    const CAN_WITHHOLD: u32 = 0;
    const DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
    const DISABLED_BY_USER_INPUT: u32 = 0xFFFF_FFFF;
    const UTF8: u32 = 0x0800_0100;

    static KEYS: AtomicU32 = AtomicU32::new(0);
    static MOVES: AtomicU32 = AtomicU32::new(0);
    static BUTTONS: AtomicU32 = AtomicU32::new(0);
    static SCROLLS: AtomicU32 = AtomicU32::new(0);
    static TIMEOUTS: AtomicU32 = AtomicU32::new(0);
    static USER_DISABLES: AtomicU32 = AtomicU32::new(0);
    static TAP: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

    /// Counts the event by kind and hands it back untouched. Nothing about the
    /// event is read: not the key, not the position.
    extern "C" fn on_event(_proxy: *mut c_void, kind: u32, event: CGEventRef, _info: *mut c_void) -> CGEventRef {
        match kind {
            10 | 11 | 12 => KEYS.fetch_add(1, Ordering::Relaxed),
            5 | 6 | 7 | 27 => MOVES.fetch_add(1, Ordering::Relaxed),
            1 | 2 | 3 | 4 | 25 | 26 => BUTTONS.fetch_add(1, Ordering::Relaxed),
            22 => SCROLLS.fetch_add(1, Ordering::Relaxed),
            DISABLED_BY_TIMEOUT => {
                // What the engine must do: macOS switched the tap off, switch it back on.
                unsafe { CGEventTapEnable(TAP.load(Ordering::Relaxed), true) };
                TIMEOUTS.fetch_add(1, Ordering::Relaxed)
            }
            DISABLED_BY_USER_INPUT => USER_DISABLES.fetch_add(1, Ordering::Relaxed),
            _ => 0,
        };
        event
    }

    fn yes_no(b: bool) -> &'static str {
        if b {
            "yes"
        } else {
            "no"
        }
    }

    fn check() -> bool {
        let (trusted, listen, post) = unsafe { (AXIsProcessTrusted() != 0, CGPreflightListenEventAccess(), CGPreflightPostEventAccess()) };
        println!("Accessibility (hold and withhold events)   {}", yes_no(trusted));
        println!("Input Monitoring (see events)              {}", yes_no(listen));
        println!("Posting events (inject keys and pointer)   {}", yes_no(post));
        if !trusted {
            println!("\nWithout Accessibility the tap cannot be made. Grant it to the program that\nstarts this one (System Settings, Privacy & Security, Accessibility), then run again.");
        }
        trusted
    }

    fn tap(seconds: f64) {
        if !check() {
            std::process::exit(1);
        }
        // Keys, modifier changes, movement, drags, buttons, scroll.
        let kinds: [u32; 14] = [1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 22, 25, 26, 27];
        let mask = kinds.iter().fold(0u64, |m, k| m | (1u64 << k));
        let port = unsafe { CGEventTapCreate(SESSION_TAP, HEAD_INSERT, CAN_WITHHOLD, mask, on_event, std::ptr::null_mut()) };
        if port.is_null() {
            println!("\nFAIL macOS refused the tap although Accessibility reads as granted");
            std::process::exit(1);
        }
        TAP.store(port, Ordering::Relaxed);
        unsafe {
            let source = CFMachPortCreateRunLoopSource(std::ptr::null(), port, 0);
            CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopCommonModes);
            CGEventTapEnable(port, true);
            println!("\ntap is on for {seconds:.0} s: type and move the pointer; every event passes through untouched");
            CFRunLoopRunInMode(kCFRunLoopDefaultMode, seconds, 0);
            CGEventTapEnable(port, false);
        }
        println!("PASS the tap was made and ran");
        println!("  key events        {}", KEYS.load(Ordering::Relaxed));
        println!("  pointer moves     {}", MOVES.load(Ordering::Relaxed));
        println!("  button events     {}", BUTTONS.load(Ordering::Relaxed));
        println!("  scroll events     {}", SCROLLS.load(Ordering::Relaxed));
        println!("  switched off by macOS for slowness, switched back on   {}", TIMEOUTS.load(Ordering::Relaxed));
        println!("  switched off by secure input or the user               {}", USER_DISABLES.load(Ordering::Relaxed));
    }

    fn visible() -> &'static str {
        if unsafe { CGCursorIsVisible() } != 0 {
            "visible"
        } else {
            "hidden"
        }
    }

    fn pointer() -> CGPoint {
        unsafe {
            let event = CGEventCreate(std::ptr::null());
            let at = CGEventGetLocation(event);
            CFRelease(event as CFTypeRef);
            at
        }
    }

    fn pause(seconds: u64) {
        std::thread::sleep(Duration::from_secs(seconds));
    }

    /// Puts the cursor back however the test ends.
    struct Restore(u32);
    impl Drop for Restore {
        fn drop(&mut self) {
            unsafe {
                CGAssociateMouseAndMouseCursorPosition(1);
                for _ in 0..4 {
                    CGDisplayShowCursor(self.0);
                }
            }
        }
    }

    fn set_background_cursor(on: bool) -> i32 {
        unsafe {
            let key = CFStringCreateWithCString(std::ptr::null(), c"SetsCursorInBackground".as_ptr(), UTF8);
            let result = CGSSetConnectionProperty(_CGSDefaultConnection(), _CGSDefaultConnection(), key, if on { kCFBooleanTrue } else { kCFBooleanFalse });
            CFRelease(key);
            result
        }
    }

    fn cursor() {
        let display = unsafe { CGMainDisplayID() };
        let _restore = Restore(display);
        println!("Keep moving the pointer and watch it. This process is in the background, as Ciel would be.\n");
        pause(2);

        println!("1. public call only, 3 s: the cursor should disappear");
        let code = unsafe { CGDisplayHideCursor(display) };
        pause(1);
        println!("   call returned {code}; macOS reports the cursor as {}", visible());
        pause(2);
        unsafe { CGDisplayShowCursor(display) };
        println!("   shown again\n");
        pause(2);

        println!("2. with the private background setting, 3 s: the cursor should disappear");
        let set = set_background_cursor(true);
        let code = unsafe { CGDisplayHideCursor(display) };
        pause(1);
        println!("   setting returned {set}, call returned {code}; macOS reports the cursor as {}", visible());
        pause(2);
        unsafe { CGDisplayShowCursor(display) };
        println!("   shown again\n");
        pause(2);

        println!("3. pinned, 3 s: the cursor should stay where it is while you move the mouse");
        let before = pointer();
        let code = unsafe { CGAssociateMouseAndMouseCursorPosition(0) };
        pause(3);
        let after = pointer();
        unsafe { CGAssociateMouseAndMouseCursorPosition(1) };
        let moved = ((after.x - before.x).powi(2) + (after.y - before.y).powi(2)).sqrt();
        println!("   call returned {code}; the cursor moved {moved:.0} points while pinned (0 means it held, if you were moving the mouse)");
        set_background_cursor(false);
        println!("\nDone. What you saw in steps 1 to 3 is the result; the reported values are only what macOS says.");
    }

    pub fn main() {
        let args: Vec<String> = std::env::args().skip(1).collect();
        match args.first().map(String::as_str) {
            Some("check") => {
                check();
            }
            Some("tap") => tap(args.get(1).and_then(|s| s.parse().ok()).unwrap_or(5.0)),
            Some("cursor") => cursor(),
            _ => {
                eprintln!("usage: link-mac-input-spike check | tap [seconds] | cursor");
                std::process::exit(2);
            }
        }
    }
}
