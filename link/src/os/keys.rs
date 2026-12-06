// Keys, between what travels and what each system calls them.
//
// A key travels as its USB HID usage on the keyboard page: the number for the
// physical key, the same on every system and for every layout. Each back end
// turns its own key codes into usages on the way out and back on the way in,
// so the receiving machine's layout decides the character.

/// (HID usage, macOS virtual key code). One line per physical key.
const MAC: &[(u16, u16)] = &[
    // Letters, in HID order (a to z).
    (0x04, 0), (0x05, 11), (0x06, 8), (0x07, 2), (0x08, 14), (0x09, 3), (0x0a, 5), (0x0b, 4), (0x0c, 34),
    (0x0d, 38), (0x0e, 40), (0x0f, 37), (0x10, 46), (0x11, 45), (0x12, 31), (0x13, 35), (0x14, 12), (0x15, 15),
    (0x16, 1), (0x17, 17), (0x18, 32), (0x19, 9), (0x1a, 13), (0x1b, 7), (0x1c, 16), (0x1d, 6),
    // Digits 1 to 9, then 0.
    (0x1e, 18), (0x1f, 19), (0x20, 20), (0x21, 21), (0x22, 23), (0x23, 22), (0x24, 26), (0x25, 28), (0x26, 25), (0x27, 29),
    // Return, Escape, Backspace, Tab, Space.
    (0x28, 36), (0x29, 53), (0x2a, 51), (0x2b, 48), (0x2c, 49),
    // - = [ ] \ ; ' ` , . /
    (0x2d, 27), (0x2e, 24), (0x2f, 33), (0x30, 30), (0x31, 42), (0x33, 41), (0x34, 39), (0x35, 50), (0x36, 43), (0x37, 47), (0x38, 44),
    // Caps Lock, F1 to F12.
    (0x39, 57),
    (0x3a, 122), (0x3b, 120), (0x3c, 99), (0x3d, 118), (0x3e, 96), (0x3f, 97), (0x40, 98), (0x41, 100), (0x42, 101), (0x43, 109), (0x44, 103), (0x45, 111),
    // Insert (Help on a Mac keyboard), Home, Page Up, Delete, End, Page Down, arrows.
    (0x49, 114), (0x4a, 115), (0x4b, 116), (0x4c, 117), (0x4d, 119), (0x4e, 121), (0x4f, 124), (0x50, 123), (0x51, 125), (0x52, 126),
    // Keypad: Clear, / * - + Enter, 1 to 9, 0, decimal point.
    (0x53, 71), (0x54, 75), (0x55, 67), (0x56, 78), (0x57, 69), (0x58, 76),
    (0x59, 83), (0x5a, 84), (0x5b, 85), (0x5c, 86), (0x5d, 87), (0x5e, 88), (0x5f, 89), (0x60, 91), (0x61, 92), (0x62, 82), (0x63, 65),
    // The extra key of ISO keyboards, keypad =, F13 to F20.
    (0x64, 10), (0x67, 81),
    (0x68, 105), (0x69, 107), (0x6a, 113), (0x6b, 106), (0x6c, 64), (0x6d, 79), (0x6e, 80), (0x6f, 90),
    // Left Control, Shift, Alt/Option, Windows/Command, then the right ones.
    (0xe0, 59), (0xe1, 56), (0xe2, 58), (0xe3, 55), (0xe4, 62), (0xe5, 60), (0xe6, 61), (0xe7, 54),
];

/// (HID usage, Windows scan code). The scan code is the keyboard's own number
/// for the key (set 1); 0x100 is added for the keys that send an E0 prefix.
/// One line per physical key.
const WINDOWS: &[(u16, u16)] = &[
    // Letters, in HID order (a to z).
    (0x04, 0x1e), (0x05, 0x30), (0x06, 0x2e), (0x07, 0x20), (0x08, 0x12), (0x09, 0x21), (0x0a, 0x22), (0x0b, 0x23), (0x0c, 0x17),
    (0x0d, 0x24), (0x0e, 0x25), (0x0f, 0x26), (0x10, 0x32), (0x11, 0x31), (0x12, 0x18), (0x13, 0x19), (0x14, 0x10), (0x15, 0x13),
    (0x16, 0x1f), (0x17, 0x14), (0x18, 0x16), (0x19, 0x2f), (0x1a, 0x11), (0x1b, 0x2d), (0x1c, 0x15), (0x1d, 0x2c),
    // Digits 1 to 9, then 0.
    (0x1e, 0x02), (0x1f, 0x03), (0x20, 0x04), (0x21, 0x05), (0x22, 0x06), (0x23, 0x07), (0x24, 0x08), (0x25, 0x09), (0x26, 0x0a), (0x27, 0x0b),
    // Return, Escape, Backspace, Tab, Space.
    (0x28, 0x1c), (0x29, 0x01), (0x2a, 0x0e), (0x2b, 0x0f), (0x2c, 0x39),
    // - = [ ] \ ; ' ` , . /
    (0x2d, 0x0c), (0x2e, 0x0d), (0x2f, 0x1a), (0x30, 0x1b), (0x31, 0x2b), (0x33, 0x27), (0x34, 0x28), (0x35, 0x29), (0x36, 0x33), (0x37, 0x34), (0x38, 0x35),
    // Caps Lock, F1 to F12.
    (0x39, 0x3a),
    (0x3a, 0x3b), (0x3b, 0x3c), (0x3c, 0x3d), (0x3d, 0x3e), (0x3e, 0x3f), (0x3f, 0x40), (0x40, 0x41), (0x41, 0x42), (0x42, 0x43), (0x43, 0x44), (0x44, 0x57), (0x45, 0x58),
    // Print Screen, Scroll Lock.
    (0x46, 0x137), (0x47, 0x46),
    // Insert, Home, Page Up, Delete, End, Page Down, arrows.
    (0x49, 0x152), (0x4a, 0x147), (0x4b, 0x149), (0x4c, 0x153), (0x4d, 0x14f), (0x4e, 0x151), (0x4f, 0x14d), (0x50, 0x14b), (0x51, 0x150), (0x52, 0x148),
    // Keypad: Num Lock, / * - + Enter, 1 to 9, 0, decimal point.
    (0x53, 0x145), (0x54, 0x135), (0x55, 0x37), (0x56, 0x4a), (0x57, 0x4e), (0x58, 0x11c),
    (0x59, 0x4f), (0x5a, 0x50), (0x5b, 0x51), (0x5c, 0x4b), (0x5d, 0x4c), (0x5e, 0x4d), (0x5f, 0x47), (0x60, 0x48), (0x61, 0x49), (0x62, 0x52), (0x63, 0x53),
    // The extra key of ISO keyboards, the menu key, keypad = (on the few PC
    // keyboards that have one), F13 to F20.
    (0x64, 0x56), (0x65, 0x15d), (0x67, 0x59),
    (0x68, 0x64), (0x69, 0x65), (0x6a, 0x66), (0x6b, 0x67), (0x6c, 0x68), (0x6d, 0x69), (0x6e, 0x6a), (0x6f, 0x6b),
    // Left Control, Shift, Alt, Windows, then the right ones.
    (0xe0, 0x1d), (0xe1, 0x2a), (0xe2, 0x38), (0xe3, 0x15b), (0xe4, 0x11d), (0xe5, 0x36), (0xe6, 0x138), (0xe7, 0x15c),
];

/// The usage of a key as a Windows low-level keyboard hook reports it: its
/// virtual-key code, its scan code, and whether it is an "extended" key.
///
/// The hook's scan code is not to be trusted for a few keys (right Shift comes
/// marked extended, Num Lock and Pause swap), so the keys Windows names by side
/// or by function are read from the virtual-key code instead.
pub fn usage_of_windows(virtual_key: u32, scan: u32, extended: bool) -> Option<u16> {
    match virtual_key {
        0xa0 => return Some(LEFT_SHIFT),
        0xa1 => return Some(RIGHT_SHIFT),
        0xa2 => return Some(LEFT_CONTROL),
        0xa3 => return Some(RIGHT_CONTROL),
        0xa4 => return Some(LEFT_ALT),
        0xa5 => return Some(RIGHT_ALT),
        0x5b => return Some(LEFT_GUI),
        0x5c => return Some(RIGHT_GUI),
        0x90 => return Some(0x53),
        // Pause has no scan code that can be sent back as one.
        0x13 => return None,
        _ => {}
    }
    // Anything above eight bits is not a key's own code: the Control that
    // Windows makes up for AltGr comes with 0x21d.
    if scan == 0 || scan > 0xff {
        return None;
    }
    let code = scan as u16 | if extended { 0x100 } else { 0 };
    WINDOWS.iter().find(|(_, win)| *win == code).map(|(usage, _)| *usage)
}

/// The Windows scan code for a usage, with 0x100 added for an extended key.
/// None for a key Windows has no scan code for.
pub fn windows_of_usage(usage: u16) -> Option<u16> {
    WINDOWS.iter().find(|(u, _)| *u == usage).map(|(_, win)| *win)
}

/// The usage of the eight modifier keys, left Control to right Command.
pub const LEFT_CONTROL: u16 = 0xe0;
pub const LEFT_SHIFT: u16 = 0xe1;
pub const LEFT_ALT: u16 = 0xe2;
pub const LEFT_GUI: u16 = 0xe3;
pub const RIGHT_CONTROL: u16 = 0xe4;
pub const RIGHT_SHIFT: u16 = 0xe5;
pub const RIGHT_ALT: u16 = 0xe6;
pub const RIGHT_GUI: u16 = 0xe7;
pub const CAPS_LOCK: u16 = 0x39;

pub fn is_modifier(usage: u16) -> bool {
    (LEFT_CONTROL..=RIGHT_GUI).contains(&usage)
}

/// The usage of a macOS virtual key code. None for a key with no usage (the Fn
/// key, media keys): it stays on the machine it was pressed on.
pub fn usage_of_mac(code: u16) -> Option<u16> {
    MAC.iter().find(|(_, mac)| *mac == code).map(|(usage, _)| *usage)
}

/// The macOS virtual key code for a usage. None for a key a Mac has no code for.
pub fn mac_of_usage(usage: u16) -> Option<u16> {
    MAC.iter().find(|(u, _)| *u == usage).map(|(_, mac)| *mac)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_key_has_one_usage_and_one_code_and_they_lead_back_to_each_other() {
        for (i, (usage, mac)) in MAC.iter().enumerate() {
            for (other_usage, other_mac) in &MAC[i + 1..] {
                assert_ne!(usage, other_usage, "usage {usage:#x} is there twice");
                assert_ne!(mac, other_mac, "macOS code {mac} is there twice");
            }
            assert_eq!(usage_of_mac(*mac), Some(*usage));
            assert_eq!(mac_of_usage(*usage), Some(*mac));
        }
    }

    #[test]
    fn every_windows_key_has_one_usage_and_one_scan_code() {
        for (i, (usage, win)) in WINDOWS.iter().enumerate() {
            for (other_usage, other_win) in &WINDOWS[i + 1..] {
                assert_ne!(usage, other_usage, "usage {usage:#x} is there twice");
                assert_ne!(win, other_win, "scan code {win:#x} is there twice");
            }
            assert_eq!(windows_of_usage(*usage), Some(*win));
            // A key that is not named by its virtual-key code is found by its scan code.
            assert_eq!(usage_of_windows(0, (*win & 0xff) as u32, *win > 0xff), Some(*usage), "{win:#x}");
        }
    }

    #[test]
    fn windows_keys_are_where_the_standards_put_them_and_the_hooks_quirks_are_handled() {
        // Scan code set 1, as in Microsoft's keyboard scan code specification.
        for (usage, win, name) in [
            (0x04, 0x1e, "A"), (0x14, 0x10, "Q"), (0x1d, 0x2c, "Z"), (0x1e, 0x02, "1"), (0x27, 0x0b, "0"), (0x28, 0x1c, "Enter"),
            (0x29, 0x01, "Escape"), (0x2a, 0x0e, "Backspace"), (0x2b, 0x0f, "Tab"), (0x2c, 0x39, "Space"), (0x3a, 0x3b, "F1"),
            (0x45, 0x58, "F12"), (0x4f, 0x14d, "Right"), (0x50, 0x14b, "Left"), (0x51, 0x150, "Down"), (0x52, 0x148, "Up"),
            (0x4c, 0x153, "Delete"), (0x58, 0x11c, "keypad Enter"), (0xe0, 0x1d, "Left Control"), (0xe4, 0x11d, "Right Control"),
            (0xe2, 0x38, "Left Alt"), (0xe6, 0x138, "Right Alt"), (0xe3, 0x15b, "Left Windows"),
        ] {
            assert_eq!(windows_of_usage(usage), Some(win), "{name}");
        }
        // Right Shift arrives from the hook marked extended: the virtual-key code says which it is.
        assert_eq!(usage_of_windows(0xa1, 0x36, true), Some(RIGHT_SHIFT));
        assert_eq!(usage_of_windows(0xa0, 0x2a, false), Some(LEFT_SHIFT));
        // Num Lock and Pause share a scan code in the hook; Pause does not travel.
        assert_eq!(usage_of_windows(0x90, 0x45, true), Some(0x53));
        assert_eq!(usage_of_windows(0x13, 0x45, false), None);
        // The Control that Windows makes up for AltGr is dropped; the real right Alt is kept.
        assert_eq!(usage_of_windows(0xa2, 0x21d, false), Some(LEFT_CONTROL));
        assert_eq!(usage_of_windows(0, 0x21d, false), None);
        assert_eq!(usage_of_windows(0xa5, 0x38, true), Some(RIGHT_ALT));
        // The arrows and the keypad share scan codes, told apart by "extended".
        assert_eq!(usage_of_windows(0x25, 0x4b, true), Some(0x50));
        assert_eq!(usage_of_windows(0x64, 0x4b, false), Some(0x5c));
        assert_eq!(usage_of_windows(0, 0, false), None);
    }

    #[test]
    fn a_key_pressed_on_one_system_is_the_same_key_on_the_other() {
        // Every key a Mac can send has a Windows scan code, and the other way
        // round for what a Mac keyboard has.
        for (usage, mac) in MAC {
            assert!(windows_of_usage(*usage).is_some(), "macOS key {mac} (usage {usage:#x}) has no Windows scan code");
        }
        for name in [0x04u16, 0x28, 0x29, 0x2c, 0x4f, 0xe0, 0xe1, 0xe2, 0xe3] {
            assert!(mac_of_usage(name).is_some() && windows_of_usage(name).is_some());
        }
    }

    #[test]
    fn the_keys_people_type_with_are_where_the_standards_put_them() {
        // From the USB HID usage tables and Apple's Events.h (kVK_ANSI_A = 0, ...).
        for (usage, mac, name) in [
            (0x04, 0, "A"), (0x14, 12, "Q"), (0x1d, 6, "Z"), (0x1e, 18, "1"), (0x27, 29, "0"), (0x28, 36, "Return"), (0x29, 53, "Escape"),
            (0x2a, 51, "Backspace"), (0x2b, 48, "Tab"), (0x2c, 49, "Space"), (0x4f, 124, "Right"), (0x50, 123, "Left"), (0x51, 125, "Down"),
            (0x52, 126, "Up"), (0x3a, 122, "F1"), (0x45, 111, "F12"), (0xe0, 59, "Left Control"), (0xe1, 56, "Left Shift"),
            (0xe2, 58, "Left Option"), (0xe3, 55, "Left Command"), (0xe7, 54, "Right Command"), (0x39, 57, "Caps Lock"),
        ] {
            assert_eq!(mac_of_usage(usage), Some(mac), "{name}");
        }
        assert_eq!(usage_of_mac(63), None, "the Fn key does not travel");
        assert_eq!(mac_of_usage(0x46), None, "a Mac has no Print Screen");
        assert!(is_modifier(LEFT_SHIFT) && is_modifier(RIGHT_GUI) && !is_modifier(CAPS_LOCK) && !is_modifier(0x04));
    }
}
