// Which machine is past which screen edge.
//
// The user arranges machines side by side in Settings, as monitors are arranged
// in a system's display settings. Each machine is a rectangle on one shared
// plane; two machines are neighbours when their rectangles touch along an edge.
// Any number of machines fits: there is no grid and no fixed count.
//
// Positions along an edge are fractions (0 to 65535), never pixels, so that a
// small screen beside a large one, or two screens of different densities, need
// no conversion between machines.

use crate::proto::Edge;

/// A machine's place in the arrangement: its index in whatever list the caller
/// keeps. This file attaches no meaning to it.
pub type Machine = u32;

/// A machine's rectangle on the shared plane, in the plane's own units.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Rect {
    fn right(&self) -> i64 {
        self.x as i64 + self.width as i64
    }

    fn bottom(&self) -> i64 {
        self.y as i64 + self.height as i64
    }

    /// Where the given edge starts and how long it is, along its own direction.
    fn span(&self, edge: Edge) -> (i64, i64) {
        match edge {
            Edge::Left | Edge::Right => (self.y as i64, self.height as i64),
            Edge::Top | Edge::Bottom => (self.x as i64, self.width as i64),
        }
    }

    /// Does `other` sit right against this rectangle's `edge`?
    fn touches(&self, edge: Edge, other: &Rect) -> bool {
        match edge {
            Edge::Left => other.right() == self.x as i64,
            Edge::Right => other.x as i64 == self.right(),
            Edge::Top => other.bottom() == self.y as i64,
            Edge::Bottom => other.y as i64 == self.bottom(),
        }
    }
}

/// Where the pointer lands after leaving a machine through an edge.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Crossing {
    pub to: Machine,
    /// The edge of `to` the pointer comes in through.
    pub edge: Edge,
    /// How far along that edge, 0 to 65535.
    pub along: u16,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Layout {
    machines: Vec<(Machine, Rect)>,
}

impl Layout {
    /// Puts a machine at a place, or moves it. An empty rectangle removes it.
    pub fn place(&mut self, machine: Machine, rect: Rect) {
        self.remove(machine);
        if rect.width > 0 && rect.height > 0 {
            self.machines.push((machine, rect));
        }
    }

    pub fn remove(&mut self, machine: Machine) {
        self.machines.retain(|(m, _)| *m != machine);
    }

    pub fn rect(&self, machine: Machine) -> Option<Rect> {
        self.machines.iter().find(|(m, _)| *m == machine).map(|(_, r)| *r)
    }

    /// The pointer left `from` through `edge`, `along` of the way: where does it
    /// go? None when no machine is there.
    ///
    /// With one neighbour on that edge, the whole edge leads to the whole facing
    /// edge, in proportion: no part of either is a dead end. With several (two
    /// machines stacked beside a tall one), each takes the stretch it touches.
    pub fn cross(&self, from: Machine, edge: Edge, along: u16) -> Option<Crossing> {
        let here = self.rect(from)?;
        let (start, length) = here.span(edge);
        let neighbours = self.neighbours(from, edge);
        match neighbours.as_slice() {
            [] => None,
            [(to, _, _, _)] => Some(Crossing { to: *to, edge: edge.opposite(), along }),
            several => {
                // The point on the plane, then its place along the neighbour it falls on.
                let point = start + (length * along as i64) / 65535;
                let point = point.min(start + length - 1);
                several.iter().find(|(_, _, lo, hi)| (*lo..*hi).contains(&point)).map(|(to, rect, _, _)| {
                    let (other_start, other_length) = rect.span(edge);
                    let along = ((point - other_start) * 65535 / (other_length - 1).max(1)).clamp(0, 65535) as u16;
                    Crossing { to: *to, edge: edge.opposite(), along }
                })
            }
        }
    }
}

impl Layout {
    /// The machines against `edge` of `of`, each with the stretch of that edge
    /// it touches.
    fn neighbours(&self, of: Machine, edge: Edge) -> Vec<(Machine, Rect, i64, i64)> {
        let Some(here) = self.rect(of) else { return Vec::new() };
        let (start, length) = here.span(edge);
        self.machines
            .iter()
            .filter(|(m, r)| *m != of && here.touches(edge, r))
            .filter_map(|(m, r)| {
                let (other_start, other_length) = r.span(edge);
                let (lo, hi) = (start.max(other_start), (start + length).min(other_start + other_length));
                (hi > lo).then_some((*m, *r, lo, hi))
            })
            .collect()
    }

    /// The edges of `of` with a machine past them, as a set of `Edge::bit`.
    pub fn exits(&self, of: Machine) -> u8 {
        [Edge::Left, Edge::Right, Edge::Top, Edge::Bottom].into_iter().filter(|e| !self.neighbours(of, *e).is_empty()).fold(0, |set, e| set | e.bit())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i32, y: i32, width: u32, height: u32) -> Rect {
        Rect { x, y, width, height }
    }

    #[test]
    fn two_machines_side_by_side_lead_to_each_other() {
        let mut layout = Layout::default();
        layout.place(1, rect(0, 0, 2560, 1440));
        layout.place(2, rect(2560, 0, 1512, 982));
        // The whole right edge of the large one leads to the whole left edge of
        // the small one, bottom included.
        for along in [0, 20000, 65535] {
            assert_eq!(layout.cross(1, Edge::Right, along), Some(Crossing { to: 2, edge: Edge::Left, along }));
            assert_eq!(layout.cross(2, Edge::Left, along), Some(Crossing { to: 1, edge: Edge::Right, along }));
        }
        assert_eq!(layout.cross(1, Edge::Left, 100), None);
        assert_eq!(layout.cross(1, Edge::Top, 100), None);
        assert_eq!(layout.cross(2, Edge::Right, 100), None);
        assert_eq!(layout.cross(3, Edge::Left, 100), None);
    }

    #[test]
    fn a_machine_knows_which_of_its_edges_lead_somewhere() {
        let mut layout = Layout::default();
        layout.place(1, rect(0, 0, 1000, 1000));
        layout.place(2, rect(1000, 0, 1000, 1000));
        layout.place(3, rect(1000, -500, 1000, 500));
        assert_eq!(layout.exits(1), Edge::Right.bit());
        assert_eq!(layout.exits(2), Edge::Left.bit() | Edge::Top.bit());
        assert_eq!(layout.exits(3), Edge::Bottom.bit());
        assert_eq!(layout.exits(9), 0);
    }

    #[test]
    fn machines_above_and_below_work_the_same() {
        let mut layout = Layout::default();
        layout.place(1, rect(0, 0, 1920, 1080));
        layout.place(2, rect(200, -900, 1440, 900));
        assert_eq!(layout.cross(1, Edge::Top, 30000), Some(Crossing { to: 2, edge: Edge::Bottom, along: 30000 }));
        assert_eq!(layout.cross(2, Edge::Bottom, 30000), Some(Crossing { to: 1, edge: Edge::Top, along: 30000 }));
    }

    #[test]
    fn two_machines_stacked_beside_a_tall_one_each_take_their_stretch() {
        let mut layout = Layout::default();
        layout.place(1, rect(0, 0, 1000, 2000));
        layout.place(2, rect(1000, 0, 800, 1000));
        layout.place(3, rect(1000, 1000, 800, 1000));
        // Top quarter of the tall one: halfway down the upper neighbour.
        let upper = layout.cross(1, Edge::Right, 65535 / 4).unwrap();
        assert_eq!((upper.to, upper.edge), (2, Edge::Left));
        assert!((upper.along as i32 - 65535 / 2).abs() < 200, "{}", upper.along);
        // Three quarters down: halfway down the lower one.
        let lower = layout.cross(1, Edge::Right, 65535 / 4 * 3).unwrap();
        assert_eq!((lower.to, lower.edge), (3, Edge::Left));
        assert!((lower.along as i32 - 65535 / 2).abs() < 200, "{}", lower.along);
        // The very ends.
        assert_eq!(layout.cross(1, Edge::Right, 0).map(|c| (c.to, c.along)), Some((2, 0)));
        assert_eq!(layout.cross(1, Edge::Right, 65535).map(|c| (c.to, c.along)), Some((3, 65535)));
        // And back: each small one has the tall one as its only neighbour.
        assert_eq!(layout.cross(3, Edge::Left, 100), Some(Crossing { to: 1, edge: Edge::Right, along: 100 }));
    }

    #[test]
    fn a_gap_or_a_corner_is_not_a_neighbour() {
        let mut layout = Layout::default();
        layout.place(1, rect(0, 0, 1000, 1000));
        // One unit away, and one that only meets at a corner.
        layout.place(2, rect(1001, 0, 1000, 1000));
        layout.place(3, rect(-1000, 1000, 1000, 1000));
        assert_eq!(layout.cross(1, Edge::Right, 500), None);
        assert_eq!(layout.cross(1, Edge::Left, 500), None);
        assert_eq!(layout.cross(1, Edge::Bottom, 500), None);
    }

    #[test]
    fn moving_and_removing_a_machine_changes_its_neighbours() {
        let mut layout = Layout::default();
        layout.place(1, rect(0, 0, 1000, 1000));
        layout.place(2, rect(1000, 0, 1000, 1000));
        assert!(layout.cross(1, Edge::Right, 1).is_some());
        layout.place(2, rect(-1000, 0, 1000, 1000));
        assert_eq!(layout.cross(1, Edge::Right, 1), None);
        assert_eq!(layout.cross(1, Edge::Left, 1).map(|c| c.to), Some(2));
        layout.remove(2);
        assert_eq!(layout.cross(1, Edge::Left, 1), None);
        layout.place(1, rect(0, 0, 0, 1000));
        assert_eq!(layout.rect(1), None);
    }

    #[test]
    fn rectangles_at_the_limits_of_the_plane_do_not_overflow() {
        let mut layout = Layout::default();
        layout.place(1, rect(i32::MAX - 10, i32::MIN, u32::MAX, u32::MAX));
        layout.place(2, rect(i32::MIN, i32::MIN, 5, u32::MAX));
        for edge in [Edge::Left, Edge::Right, Edge::Top, Edge::Bottom] {
            for along in [0, 1, 65535] {
                let _ = layout.cross(1, edge, along);
                let _ = layout.cross(2, edge, along);
            }
        }
    }
}
