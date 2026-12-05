// The arithmetic of screen edges, shared by every back end: is the pointer
// against an edge, how far along it, and where on an edge it comes back in.
//
// Touching an edge is not enough to change machine: a scroll bar lives there.
// The pointer has to be pushed against it for a little distance (`Push`).

use crate::proto::Edge;

/// The rectangle a machine's screens cover, in its own coordinates. `x1` and
/// `y1` are just past the last pixel.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

fn fraction(value: f64, from: f64, length: f64) -> u16 {
    ((value - from) / (length - 1.0).max(1.0) * 65535.0).clamp(0.0, 65535.0) as u16
}

impl Bounds {
    /// The edge the pointer at (x, y) is against while moving by (dx, dy), and
    /// how far along it. None when it is not against one, or moving away.
    pub fn hit(&self, x: f64, y: f64, dx: i64, dy: i64) -> Option<(Edge, u16)> {
        let sideways = if dx < 0 && x <= self.x0 + 1.0 {
            Some(Edge::Left)
        } else if dx > 0 && x >= self.x1 - 2.0 {
            Some(Edge::Right)
        } else {
            None
        };
        let updown = if dy < 0 && y <= self.y0 + 1.0 {
            Some(Edge::Top)
        } else if dy > 0 && y >= self.y1 - 2.0 {
            Some(Edge::Bottom)
        } else {
            None
        };
        // In a corner, the direction pushed harder wins.
        let edge = match (sideways, updown) {
            (Some(s), Some(u)) => {
                if dx.abs() >= dy.abs() {
                    s
                } else {
                    u
                }
            }
            (Some(e), None) | (None, Some(e)) => e,
            (None, None) => return None,
        };
        Some((edge, self.along(edge, x, y)))
    }

    fn along(&self, edge: Edge, x: f64, y: f64) -> u16 {
        match edge {
            Edge::Left | Edge::Right => fraction(y, self.y0, self.y1 - self.y0),
            Edge::Top | Edge::Bottom => fraction(x, self.x0, self.x1 - self.x0),
        }
    }

    /// Where the pointer goes when it comes in through `edge`: just inside it,
    /// so it is not at once against the edge it came by.
    pub fn point(&self, edge: Edge, along: u16) -> (f64, f64) {
        const INSIDE: f64 = 3.0;
        let part = along as f64 / 65535.0;
        let x = self.x0 + part * (self.x1 - self.x0 - 1.0).max(0.0);
        let y = self.y0 + part * (self.y1 - self.y0 - 1.0).max(0.0);
        self.clamp(match edge {
            Edge::Left => (self.x0 + INSIDE, y),
            Edge::Right => (self.x1 - 1.0 - INSIDE, y),
            Edge::Top => (x, self.y0 + INSIDE),
            Edge::Bottom => (x, self.y1 - 1.0 - INSIDE),
        })
    }

    /// The nearest point on the screens.
    pub fn clamp(&self, (x, y): (f64, f64)) -> (f64, f64) {
        (x.clamp(self.x0, (self.x1 - 1.0).max(self.x0)), y.clamp(self.y0, (self.y1 - 1.0).max(self.y0)))
    }
}

/// How hard an edge has been pushed. Movement against the same edge adds up;
/// anything else starts over.
#[derive(Debug, Default)]
pub struct Push {
    edge: Option<Edge>,
    total: i64,
}

impl Push {
    /// How far, in pixels of movement, before the pointer goes through.
    pub const NEEDED: i64 = 24;

    pub const fn new() -> Self {
        Push { edge: None, total: 0 }
    }

    /// `hit` is what `Bounds::hit` said for this movement, `amount` how far the
    /// pointer tried to move. True once: the count starts over after that.
    pub fn feed(&mut self, hit: Option<Edge>, amount: i64) -> bool {
        match hit {
            Some(edge) if self.edge == Some(edge) => self.total += amount.abs(),
            Some(edge) => {
                self.edge = Some(edge);
                self.total = amount.abs();
            }
            None => {
                self.edge = None;
                self.total = 0;
            }
        }
        if self.total >= Self::NEEDED {
            self.edge = None;
            self.total = 0;
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Bounds = Bounds { x0: 0.0, y0: 0.0, x1: 1920.0, y1: 1080.0 };

    #[test]
    fn the_pointer_is_against_an_edge_only_when_pushed_into_it() {
        assert_eq!(SCREEN.hit(1919.0, 540.0, 5, 0).map(|h| h.0), Some(Edge::Right));
        assert_eq!(SCREEN.hit(0.0, 540.0, -5, 0).map(|h| h.0), Some(Edge::Left));
        assert_eq!(SCREEN.hit(960.0, 0.0, 0, -5).map(|h| h.0), Some(Edge::Top));
        assert_eq!(SCREEN.hit(960.0, 1079.0, 0, 5).map(|h| h.0), Some(Edge::Bottom));
        // At the edge but moving along it or away from it.
        assert_eq!(SCREEN.hit(1919.0, 540.0, 0, 9), None);
        assert_eq!(SCREEN.hit(1919.0, 540.0, -5, 0), None);
        // In the middle.
        assert_eq!(SCREEN.hit(900.0, 500.0, 50, 50), None);
        // In a corner, the harder push wins.
        assert_eq!(SCREEN.hit(1919.0, 1079.0, 9, 2).map(|h| h.0), Some(Edge::Right));
        assert_eq!(SCREEN.hit(1919.0, 1079.0, 2, 9).map(|h| h.0), Some(Edge::Bottom));
    }

    #[test]
    fn how_far_along_runs_from_one_end_to_the_other() {
        assert_eq!(SCREEN.hit(1919.0, 0.0, 1, 0), Some((Edge::Right, 0)));
        assert_eq!(SCREEN.hit(1919.0, 1079.0, 1, 0), Some((Edge::Right, 65535)));
        let (_, middle) = SCREEN.hit(960.0, 0.0, 0, -1).unwrap();
        assert!((middle as i32 - 32767).abs() < 40, "{middle}");
        // Screens that do not start at zero (a monitor to the left of the main one).
        let left = Bounds { x0: -1440.0, y0: 200.0, x1: 0.0, y1: 1100.0 };
        assert_eq!(left.hit(-1440.0, 200.0, -3, 0), Some((Edge::Left, 0)));
        assert_eq!(left.hit(-1440.0, 1099.0, -3, 0), Some((Edge::Left, 65535)));
    }

    #[test]
    fn the_pointer_comes_in_just_inside_the_edge() {
        for edge in [Edge::Left, Edge::Right, Edge::Top, Edge::Bottom] {
            for along in [0, 30000, 65535] {
                let (x, y) = SCREEN.point(edge, along);
                assert!((0.0..1920.0).contains(&x) && (0.0..1080.0).contains(&y), "{edge:?} {along}: {x}, {y}");
                // Not against any edge at once, whichever way it then moves a little.
                assert_eq!(SCREEN.hit(x, y, 0, 0), None);
                if along == 30000 {
                    assert_eq!(SCREEN.hit(x, y, 1, 1), None);
                    assert_eq!(SCREEN.hit(x, y, -1, -1), None);
                }
            }
        }
        assert_eq!(SCREEN.point(Edge::Left, 0), (3.0, 0.0));
        assert_eq!(SCREEN.point(Edge::Right, 65535), (1916.0, 1079.0));
        // A screen too small to step inside of does not send the pointer outside.
        let tiny = Bounds { x0: 0.0, y0: 0.0, x1: 2.0, y1: 2.0 };
        assert_eq!(tiny.point(Edge::Right, 65535), (0.0, 1.0));
    }

    #[test]
    fn an_edge_gives_way_only_to_a_steady_push() {
        let mut push = Push::default();
        // A touch, then away: nothing.
        assert!(!push.feed(Some(Edge::Right), 10));
        assert!(!push.feed(None, 30));
        assert!(!push.feed(Some(Edge::Right), 10));
        // Another edge starts the count over.
        assert!(!push.feed(Some(Edge::Top), 20));
        assert!(!push.feed(Some(Edge::Right), 20));
        // A steady push goes through, once.
        assert!(push.feed(Some(Edge::Right), 10));
        assert!(!push.feed(Some(Edge::Right), 10));
        // One hard shove is a push too.
        assert!(push.feed(Some(Edge::Right), -40));
    }
}
