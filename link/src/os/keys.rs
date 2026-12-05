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
