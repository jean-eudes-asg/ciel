use super::{distance, Drop, Kind, Path, Point, Step, World, NEAR, PET};
use super::super::{Reason, Rect};

pub struct Trip {
    pub reason: Reason,
    pub pointer: Point,
    pub seat: Option<String>,
}

// Check the whole swept body, including the height of a hop. A conservative
// rectangle can rule out a diagonal paddle, in which case he just waits.
impl Path {
    fn clear(&self, world: &World, pointer: Point, blocked: &[Rect]) -> bool {
        let Some(last) = self.segments.back() else { return false };
        if distance(last.to, pointer) < NEAR * world.display(last.to).scale { return false; }
        self.segments.iter().all(|s| {
            let scale = world.display(s.from).scale.max(world.display(s.to).scale);
            let pad = scale * (PET[0] / 2.0 + if matches!(s.kind, Kind::Up | Kind::Down) { 42.0 } else { 0.0 });
            let lo = [s.from[0].min(s.to[0]) - pad, s.from[1].min(s.to[1]) - pad];
            let hi = [s.from[0].max(s.to[0]) + pad, s.from[1].max(s.to[1]) + pad];
            if blocked.iter().any(|r| lo[0] < r.x + r.w && hi[0] > r.x && lo[1] < r.y + r.h && hi[1] > r.y) {
                return false;
            }
            let gap = 30.0 * scale;
            (0..2).any(|i| pointer[i] < lo[i] - gap || pointer[i] > hi[i] + gap)
        })
    }
}

impl World {
    fn floor_path(&self, from: Point, target: Point, pointer: Point, blocked: &[Rect]) -> Option<Path> {
        let display = self.display(target);
        let floor = display.work.y + display.work.h;
        let to = [target[0], floor - PET[1] * display.scale / 2.0];
        let (start, landing) = self.underfoot(from).map_or_else(|| self.nearest(from), |i| (i, from));
        let (goal, nearest) = self.nearest([to[0], floor]);
        let mut path = Path::default();
        path.straight(from, landing, [0.0; 2]);
        if distance(nearest, to) < 1.0 {
            let mut route = [true, false].into_iter()
                .filter_map(|forward| self.trace(start, landing, goal, to, forward))
                .min_by(|a, b| a.length.total_cmp(&b.length))?;
            path.length += route.length;
            path.segments.append(&mut route.segments);
        } else {
            // A stacked monitor can have an interior floor, with no wall to trace.
            path.straight(landing, to, [0.0; 2]);
        }
        path.clear(self, pointer, blocked).then_some(path)
    }

    fn stroll(&self, from: Point, pointer: Point, blocked: &[Rect], dock: bool, roll: u32) -> Option<(Path, Option<String>)> {
        let Some(start) = self.underfoot(from) else {
            let (_, to) = self.nearest(from);
            let mut path = Path::default();
            path.straight(from, to, [0.0; 2]);
            return (distance(to, pointer) >= distance(from, pointer) && path.clear(self, pointer, blocked))
                .then_some((path, None));
        };
        let scale = self.display(from).scale;
        if dock && roll % 10 == 0 {
            for bar in &self.bars {
                let at = [(bar.left + bar.right) / 2.0, bar.top];
                if distance(at, pointer) < distance(from, pointer) { continue; }
                if let Some(path) = self.floor_path(from, at, pointer, blocked) {
                    if path.length <= 640.0 * scale {
                        return Some((path, Some(bar.label.clone())));
                    }
                }
            }
        }

        let wall = self.walls[start];
        let along = 1 - wall.axis;
        let dir = if roll & 1 == 0 { 1.0 } else { -1.0 };
        let stride = (130 + roll / 10 % 231) as f64 * scale;
        for sign in [dir, -dir] {
            let projected = from[along] + sign * stride;
            // Prefer a continuation across a seam, including a change in
            // floor height. Fall back to a shorter walk on the current edge.
            let candidates = self.walls.iter().enumerate().filter(|(_, w)| {
                w.normal() == wall.normal() && (w.from..w.to).contains(&projected)
            });
            for (i, w) in candidates.chain(std::iter::once((start, &wall))) {
                let target = self.fit(w.centre(projected.clamp(w.from, w.to)));
                if (target[along] - from[along]) * sign < 70.0 * scale || distance(target, pointer) < distance(from, pointer) {
                    continue;
                }
                let forward = (wall.end(true)[along] - wall.end(false)[along]).signum() == sign;
                let Some(path) = self.trace(start, from, i, target, forward) else { continue };
                if path.length <= 540.0 * scale && path.clear(self, pointer, blocked) {
                    return Some((path, None));
                }
            }
        }
        None
    }
}

impl Drop {
    pub fn outing(&mut self, world: &World, reason: Reason, pointer: Point, blocked: &[Rect],
        auto_hide: bool, reduced: bool, roll: u32) -> Option<(Trip, Step)>
    {
        if self.panel.is_some() || self.moving() || matches!(self.motion, super::Motion::Held) { return None; }
        let seat = self.seat().is_some();
        let from = if seat { world.nearest(self.pos).1 } else { world.fit(self.pos) };
        let (mut path, dock) = match reason {
            Reason::Stroll if reduced => return None,
            Reason::Stroll => world.stroll(from, pointer, blocked, !auto_hide && !seat, roll)?,
            Reason::Approval => {
                let d = world.display(pointer);
                let work = d.work;
                let mut stops = [0.25, 0.75, 0.5];
                if pointer[0] < work.center().0 { stops.swap(0, 1); }
                let path = stops.into_iter().find_map(|fraction| {
                    let at = [work.x + work.w * fraction, work.y + work.h - 1.0];
                    world.floor_path(from, at, pointer, blocked)
                })?;
                (path, None)
            }
        };
        if seat {
            // The painted dock can sit a few pixels below the work area.
            path.segments.front_mut()?.from = self.pos;
            if !path.clear(world, pointer, blocked) { return None; }
        }
        let step = self.start(path, false, reduced);
        Some((Trip { reason, pointer, seat: dock }, step))
    }

    pub fn floor_point(&self, world: &World) -> Point {
        let scale = world.display(self.pos).scale;
        let bottom = self.pos[1] + PET[1] * scale / 2.0;
        for bar in &world.bars {
            if (bar.left..bar.right).contains(&self.pos[0]) && (bottom - bar.top).abs() <= 12.0 * scale {
                return [self.pos[0], bar.top - PET[1] * scale / 2.0];
            }
        }
        self.pos
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::logic::{home_zone, Display};
    use crate::dock::Bar;

    fn screen(x: f64, height: f64) -> Display {
        let frame = Rect { x, y: 0.0, w: 1200.0, h: height };
        Display { frame, work: frame, scale: 1.0 }
    }

    fn desk() -> World {
        World::new(vec![screen(0.0, 900.0), screen(1200.0, 1050.0)], home_zone(600.0, 0.0, 1.0))
    }

    fn run(world: &World, drop: &mut Drop) -> Vec<Kind> {
        let mut kinds = Vec::new();
        for _ in 0..1800 {
            if !drop.moving() {
                kinds.dedup();
                return kinds;
            }
            kinds.push(drop.gait().unwrap().kind);
            drop.tick(world);
        }
        panic!("stroll never stopped");
    }

    #[test]
    fn strolls_turn_away_and_reject_pointer_crossings_even_with_a_clear_end() {
        let world = desk();
        let from = [500.0, 868.0];
        let pointer = [610.0, 860.0];
        let (path, _) = world.stroll(from, pointer, &[], false, 2100).unwrap();
        let to = path.segments.back().unwrap().to;
        assert!(to[0] < from[0]);
        assert!(distance(to, pointer) >= NEAR);
        let across = world.path(from, [850.0, 899.0]);
        assert!(!across.clear(&world, pointer, &[]));
        assert!(!across.clear(&world, [990.0, 850.0], &[]));
        assert!(across.clear(&world, [990.0, 510.0], &[]));
    }

    #[test]
    fn a_step_to_the_next_screen_hops_and_parks_but_fullscreen_blocks_the_whole_route() {
        let world = desk();
        let mut drop = Drop::at([1080.0, 868.0]);
        let start = drop.pos;
        let pointer = [100.0, 200.0];
        let blocked = [world.displays[1].frame];
        assert!(drop.outing(&world, Reason::Stroll, pointer, &blocked, false, false, 1302).is_none());
        assert_eq!(drop.pos, start);
        assert_eq!(drop.outing(&world, Reason::Stroll, pointer, &[], false, false, 1302).unwrap().1, Step::Moving);
        assert_eq!(run(&world, &mut drop), [Kind::Walk, Kind::Down, Kind::Walk]);
        assert_eq!(drop.pos, [1340.0, 1018.0]);
        assert!(drop.outing(&world, Reason::Stroll, pointer, &blocked, false, false, 100).is_none());
        assert!(!drop.moving());
    }

    #[test]
    fn away_from_a_wall_paddle_to_the_nearest_edge_first() {
        let world = desk();
        let mut drop = Drop::at([420.0, 770.0]);
        drop.outing(&world, Reason::Stroll, [100.0, 250.0], &[], false, false, 11).unwrap();
        assert_eq!(run(&world, &mut drop), [Kind::Paddle]);
        assert_eq!(drop.pos, [420.0, 868.0]);
    }

    #[test]
    fn a_rare_dock_stop_requires_a_fixed_bar_and_leaves_on_a_later_trip() {
        let mut world = desk();
        world.bars.push(Bar { label: "dock".into(), left: 350.0, right: 850.0, top: 908.0 });
        let pointer = [50.0, 200.0];
        for (auto, roll, sit) in [(false, 10, true), (true, 10, false), (false, 12, false)] {
            let mut drop = Drop::at([300.0, 868.0]);
            let (trip, _) = drop.outing(&world, Reason::Stroll, pointer, &[], auto, false, roll).unwrap();
            assert_eq!(trip.seat.is_some(), sit);
            run(&world, &mut drop);
            if sit {
                assert_eq!(drop.floor_point(&world), [600.0, 876.0]);
                drop.sit(&world, &world.bars[0]);
                let (trip, _) = drop.outing(&world, Reason::Stroll, pointer, &[], false, false, 10).unwrap();
                assert!(trip.seat.is_none());
                assert_eq!(drop.seat(), None);
                run(&world, &mut drop);
            }
        }
    }

    #[test]
    fn reduced_motion_only_moves_to_an_approval_and_never_to_fullscreen() {
        let world = desk();
        let mut drop = Drop::at([600.0, 868.0]);
        let pointer = [2100.0, 200.0];
        assert!(drop.outing(&world, Reason::Stroll, pointer, &[], false, true, 22).is_none());
        let blocked = [world.displays[1].frame];
        assert!(drop.outing(&world, Reason::Approval, pointer, &blocked, false, true, 22).is_none());
        assert_eq!(drop.pos, [600.0, 868.0]);
        let (_, step) = drop.outing(&world, Reason::Approval, pointer, &[], false, true, 22).unwrap();
        assert_eq!(step, Step::Rest);
        assert!(!drop.moving());
        assert_eq!(drop.pos, [1500.0, 1018.0]);
    }

    #[test]
    fn an_open_panel_or_a_hand_prevents_any_automatic_trip() {
        let world = desk();
        let mut drop = Drop::at([400.0, 868.0]);
        for reason in [Reason::Stroll, Reason::Approval] {
            drop.set_panel(&world, true, true);
            assert!(drop.outing(&world, reason, [20.0, 20.0], &[], false, false, 22).is_none());
            drop.set_panel(&world, false, true);
            drop.hold(&world, [600.0, 868.0]);
            assert!(drop.outing(&world, reason, [20.0, 20.0], &[], false, false, 22).is_none());
        }
    }
}
