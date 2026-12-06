// Pointer movement on its way out, shared by every back end.
//
// What watches a mouse at the system's level sees every report it makes,
// uncoalesced: a thousand a second from some. Sending each would be eight times
// the traffic for nothing the eye can see.

use std::time::{Duration, Instant};

/// Movement is handed over at most this often.
pub const MOTION_EVERY: Duration = Duration::from_millis(8);

/// A count that fits what travels.
pub fn small(value: i64) -> i16 {
    value.clamp(i16::MIN as i64, i16::MAX as i64) as i16
}

/// Movement waiting to leave. Reports are added up and handed over at most
/// every MOTION_EVERY, and always before a click, a key or a scroll (`take`),
/// so those land where the pointer really is.
#[derive(Debug)]
pub struct Movement {
    dx: i64,
    dy: i64,
    sent: Option<Instant>,
}

impl Default for Movement {
    fn default() -> Self {
        Self::new()
    }
}

impl Movement {
    pub const fn new() -> Self {
        Movement { dx: 0, dy: 0, sent: None }
    }

    /// Adds a movement; returns what to hand over now, if it is time.
    pub fn add(&mut self, dx: i64, dy: i64, now: Instant) -> Option<(i16, i16)> {
        self.dx = self.dx.saturating_add(dx);
        self.dy = self.dy.saturating_add(dy);
        if self.sent.is_none_or(|sent| now.saturating_duration_since(sent) >= MOTION_EVERY) {
            self.sent = Some(now);
            self.take()
        } else {
            None
        }
    }

    /// What is waiting, if anything, and nothing is waiting after.
    pub fn take(&mut self) -> Option<(i16, i16)> {
        if self.dx == 0 && self.dy == 0 {
            return None;
        }
        let out = (small(self.dx), small(self.dy));
        self.dx = 0;
        self.dy = 0;
        Some(out)
    }
}

/// Scroll travels in pixels, as a trackpad reports it. A wheel reports notches
/// of 120 on Windows: one notch is taken to be this many pixels.
pub const PIXELS_PER_NOTCH: i64 = 40;

/// A Windows wheel amount (120 a notch) as pixels to send. A smooth wheel
/// reports a few units at a time, less than one pixel each: what does not make
/// a whole pixel is kept in `rest` for the next call, or it would all be lost.
pub fn pixels_of_wheel(wheel: i64, rest: &mut i64) -> i64 {
    let total = wheel * PIXELS_PER_NOTCH + *rest;
    let pixels = total / 120;
    *rest = total - pixels * 120;
    pixels
}

/// Pixels received, as a Windows wheel amount. What does not make a whole unit
/// is kept in `rest` for the next call, so slow scrolling is not lost.
pub fn wheel_of_pixels(pixels: i64, rest: &mut i64) -> i64 {
    let total = pixels * 120 + *rest;
    let wheel = total / PIXELS_PER_NOTCH;
    *rest = total - wheel * PIXELS_PER_NOTCH;
    wheel
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fast_mouse_is_added_up_and_nothing_is_lost() {
        let start = Instant::now();
        let mut movement = Movement::new();
        // The first report leaves at once.
        assert_eq!(movement.add(3, -1, start), Some((3, -1)));
        // A thousand a second for a tenth of a second: about one in eight leaves,
        // and what left adds up to everything that came.
        let (mut sent, mut total) = (0, (0i64, 0i64));
        for i in 1..=100u64 {
            if let Some((dx, dy)) = movement.add(2, 1, start + Duration::from_millis(i)) {
                sent += 1;
                total = (total.0 + dx as i64, total.1 + dy as i64);
            }
        }
        if let Some((dx, dy)) = movement.take() {
            total = (total.0 + dx as i64, total.1 + dy as i64);
        }
        assert!((10..=14).contains(&sent), "{sent}");
        assert_eq!(total, (200, 100));
        // Nothing waiting: nothing to hand over, before a click or otherwise.
        assert_eq!(movement.take(), None);
        // What waits is handed over before a click, whatever the clock says.
        assert_eq!(movement.add(5, 5, start + Duration::from_millis(101)), None);
        assert_eq!(movement.take(), Some((5, 5)));
    }

    #[test]
    fn a_wheel_notch_and_trackpad_pixels_convert_both_ways() {
        let mut rest = 0;
        assert_eq!(pixels_of_wheel(120, &mut rest), 40);
        assert_eq!(pixels_of_wheel(-240, &mut rest), -80);
        assert_eq!(rest, 0);
        // A smooth wheel: one or two units at a time, each less than a pixel.
        // A full notch's worth still comes out as a full notch of pixels.
        let mut rest = 0;
        let total: i64 = (0..120).map(|_| pixels_of_wheel(1, &mut rest)).sum();
        assert_eq!(total, 40);
        let mut rest = 0;
        let total: i64 = (0..60).map(|_| pixels_of_wheel(-2, &mut rest)).sum();
        assert_eq!(total, -40);
        // And a round trip through both conversions gives back what was scrolled.
        let (mut out_rest, mut in_rest) = (0, 0);
        let back: i64 = (0..120).map(|_| wheel_of_pixels(pixels_of_wheel(3, &mut out_rest), &mut in_rest)).sum();
        assert_eq!(back, 360);
        let mut rest = 0;
        assert_eq!(wheel_of_pixels(40, &mut rest), 120);
        assert_eq!(rest, 0);
        // A trackpad's small steps add up to what a notch would have been.
        let mut rest = 0;
        let total: i64 = (0..40).map(|_| wheel_of_pixels(1, &mut rest)).sum();
        assert_eq!(total, 120);
        let mut rest = 0;
        assert_eq!(wheel_of_pixels(-13, &mut rest), -39);
        assert_eq!(small(1 << 40), i16::MAX);
        assert_eq!(small(-(1 << 40)), i16::MIN);
    }
}
