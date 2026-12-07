// This machine's clipboard, for the engine (node.rs): text, with its
// formatted form (HTML) beside it when the app that copied it gave one, and
// pictures as PNG. Read only when another machine is about to be handed it,
// written only with what another machine handed over.
//
// The formatted form is what makes cells paste as cells and bold as bold on
// the other machine; the plain text beside it is what a terminal takes. It is
// handed over as the clipboard holds it and never read here: on the other
// machine, the app that pastes it is the one that reads it. Rich Text (RTF),
// which a few apps give instead of HTML, does not travel yet.
//
// What does not travel: files (their paths mean nothing on another machine),
// anything the app that copied it marked private, and anything over the
// limits. A picture from another machine is decoded here, so its size is held
// to a limit before a pixel is allocated.
//
// Text travels with LF line ends, whatever the system it was copied on: a
// Windows clipboard holds CR LF, and the CR pasted on a Mac shows up as ^M in
// a terminal and as a stray character elsewhere.

use std::borrow::Cow;
use std::io::Cursor;

use crate::node::{Board, Clip};
use crate::proto::{ClipKind, ClipLimits};

#[cfg(target_os = "macos")]
use super::macos as system;
#[cfg(windows)]
use super::windows as system;

/// A picture with more pixels than this neither leaves nor arrives (an 8K
/// screenshot has 33 million). The same limit as the app's clipboard history.
const MAX_PIXELS: u64 = 40_000_000;

pub struct SystemBoard;

impl Board for SystemBoard {
    fn sequence(&self) -> u64 {
        system::clipboard_sequence()
    }

    fn read(&self, limits: ClipLimits) -> Option<Clip> {
        if system::clipboard_private() {
            return None;
        }
        let mut board = arboard::Clipboard::new().ok()?;
        if board.get().file_list().is_ok_and(|files| !files.is_empty()) {
            return None;
        }
        if let Ok(text) = board.get_text() {
            if !text.is_empty() {
                let text = line_feeds(&text);
                if text.len() as u64 > limits.text as u64 {
                    return None;
                }
                let mut clip = Clip::of(ClipKind::Text, text.into_bytes());
                // Formatting too big to travel stays behind; the text goes.
                if let Ok(html) = board.get().html() {
                    if !html.is_empty() && html.len() as u64 <= limits.text as u64 {
                        clip = clip.with(ClipKind::Html, html.into_bytes());
                    }
                }
                return Some(clip);
            }
        }
        if limits.image == 0 {
            return None;
        }
        let picture = board.get_image().ok()?;
        let png = encode(picture.width, picture.height, &picture.bytes)?;
        (png.len() as u64 <= limits.image as u64).then(|| Clip::of(ClipKind::Png, png))
    }

    fn write(&self, clip: Clip) -> bool {
        let Ok(mut board) = arboard::Clipboard::new() else { return false };
        let words = |kind| clip.part(kind).and_then(|data| std::str::from_utf8(data).ok());
        match (words(ClipKind::Text), words(ClipKind::Html), clip.part(ClipKind::Png)) {
            // Both in one go: the formatted form with the plain text as what
            // an app that takes no formatting pastes.
            (Some(text), Some(html), _) => board.set().html(html.to_string(), Some(local_lines(text))).is_ok(),
            (Some(text), None, _) => board.set_text(local_lines(text)).is_ok(),
            (None, _, Some(png)) => decode(png).is_some_and(|(width, height, rgba)| board.set_image(arboard::ImageData { width, height, bytes: Cow::Owned(rgba) }).is_ok()),
            (None, _, None) => false,
        }
    }
}

/// Text as it travels: every CR LF is a LF.
fn line_feeds(text: &str) -> String {
    text.replace("\r\n", "\n")
}

/// Text as Windows apps expect it on the clipboard: every line end is CR LF,
/// whether it came with LF or already with CR LF.
#[cfg_attr(not(windows), allow(dead_code))]
fn carriage_returns(text: &str) -> String {
    line_feeds(text).replace('\n', "\r\n")
}

/// Text from another machine, with the line ends this system's apps expect.
fn local_lines(text: &str) -> String {
    #[cfg(windows)]
    return carriage_returns(text);
    #[cfg(not(windows))]
    line_feeds(text)
}

fn pixels_allowed(width: u64, height: u64) -> bool {
    width > 0 && height > 0 && width.saturating_mul(height) <= MAX_PIXELS
}

/// RGBA pixels, as the clipboard gives them, to a PNG file.
fn encode(width: usize, height: usize, rgba: &[u8]) -> Option<Vec<u8>> {
    if !pixels_allowed(width as u64, height as u64) {
        return None;
    }
    let picture = image::RgbaImage::from_raw(width as u32, height as u32, rgba.to_vec())?;
    let mut png = Vec::new();
    picture.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png).ok()?;
    Some(png)
}

/// A PNG file from another machine to RGBA pixels. The file says its own
/// size: it is read and held to the limit before anything is decoded.
fn decode(png: &[u8]) -> Option<(usize, usize, Vec<u8>)> {
    let (width, height) = image::ImageReader::with_format(Cursor::new(png), image::ImageFormat::Png).into_dimensions().ok()?;
    if !pixels_allowed(width as u64, height as u64) {
        return None;
    }
    let mut reader = image::ImageReader::with_format(Cursor::new(png), image::ImageFormat::Png);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(width);
    limits.max_image_height = Some(height);
    limits.max_alloc = Some(MAX_PIXELS * 4 + (1 << 20));
    reader.limits(limits);
    let picture = reader.decode().ok()?.into_rgba8();
    Some((picture.width() as usize, picture.height() as usize, picture.into_raw()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_comes_back_from_its_png_as_it_was() {
        let rgba: Vec<u8> = (0..3 * 2 * 4).map(|i| (i * 11) as u8).collect();
        let png = encode(3, 2, &rgba).unwrap();
        assert_eq!(&png[..4], b"\x89PNG");
        assert_eq!(decode(&png), Some((3, 2, rgba)));
    }

    /// Touches the real clipboard, so it only runs when asked for:
    /// `cargo test -p ciel-link real_clipboard -- --ignored`. Whatever was
    /// copied is replaced.
    #[test]
    #[ignore]
    fn what_is_written_to_the_real_clipboard_reads_back() {
        let limits = ClipLimits { text: 1 << 20, image: 32 << 20 };
        let board = SystemBoard;

        let before = board.sequence();
        let formatted = Clip::of(ClipKind::Text, "Total\t42\nline two".into()).with(ClipKind::Html, "<table><tr><td>Total</td><td><b>42</b></td></tr></table>".into());
        assert!(board.write(formatted));
        assert_ne!(board.sequence(), before, "a write moves the sequence");
        let read = board.read(limits).expect("text and its formatting");
        assert_eq!(read.part(ClipKind::Text), Some(&b"Total\t42\nline two"[..]));
        let html = String::from_utf8(read.part(ClipKind::Html).expect("the formatted form").to_vec()).unwrap();
        assert!(html.contains("<td><b>42</b></td>"), "{html}");

        assert!(board.write(Clip::of(ClipKind::Text, "plain".into())));
        let read = board.read(limits).expect("plain text");
        assert_eq!((read.parts.len(), read.part(ClipKind::Text)), (1, Some(&b"plain"[..])));

        let rgba: Vec<u8> = (0..8 * 6).flat_map(|i| [i as u8 * 5, 200, 30, 255]).collect();
        assert!(board.write(Clip::of(ClipKind::Png, encode(8, 6, &rgba).unwrap())));
        let read = board.read(limits).expect("a picture");
        let (width, height, _) = decode(read.part(ClipKind::Png).expect("as PNG")).unwrap();
        assert_eq!((read.parts.len(), width, height), (1, 8, 6));
    }

    #[test]
    fn line_ends_are_lf_on_the_way_and_what_windows_expects_there() {
        assert_eq!(line_feeds("one\r\ntwo\nthree\r\n"), "one\ntwo\nthree\n");
        // A lone CR is content, not a line end.
        assert_eq!(line_feeds("a\rb"), "a\rb");
        assert_eq!(carriage_returns("one\ntwo\r\nthree"), "one\r\ntwo\r\nthree");
        // There and back changes nothing, however often it crosses.
        let windows = "x\r\ny\r\n";
        assert_eq!(carriage_returns(&line_feeds(&carriage_returns(&line_feeds(windows)))), windows);
    }

    #[test]
    fn what_is_not_a_picture_or_is_too_big_is_refused() {
        assert_eq!(decode(b"not a picture"), None);
        assert_eq!(decode(&[]), None);
        // Pixels that do not match the size given.
        assert_eq!(encode(3, 2, &[0; 5]), None);
        assert_eq!(encode(0, 2, &[]), None);
        // A PNG whose header was changed to announce 60000 x 60000.
        let mut huge = encode(1, 1, &[1, 2, 3, 255]).unwrap();
        huge[16..20].copy_from_slice(&60000u32.to_be_bytes());
        huge[20..24].copy_from_slice(&60000u32.to_be_bytes());
        assert_eq!(decode(&huge), None);
        assert!(!pixels_allowed(u64::MAX, 2));
    }
}
