// A path follows the exposed sides of the work areas. Each segment describes
// the centre of the little drop, even when the feet turn onto another wall.
use super::{Drop, Motion, Point, Step, Wall, World, DT, PET};
use serde::Serialize;
use std::collections::VecDeque;

pub(super) mod roam;

const NEAR: f64 = 200.0;
const WALK_SPEED: f64 = 275.0;
const STRIDE: f64 = 34.0;
const TIPTOE_SPEED: f64 = 245.0;
const TIPTOE_STRIDE: f64 = 21.0;
const TURN_SECONDS: f64 = 0.32;
const HOP_SECONDS: f64 = 0.50;
const ASIDE_MARGIN: f64 = 36.0;

fn distance(a: Point, b: Point) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind { Walk, Paddle, Turn, Down, Up }

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Gait {
    pub kind: Kind,
    pub edge: Point,
    pub next: Point,
    pub direction: f64,
    pub phase: f64,
    pub stride: f64,
    pub progress: f64,
    pub tiptoe: bool,
    pub ledge: Point,
}

#[derive(Debug)]
struct Segment {
    from: Point,
    to: Point,
    kind: Kind,
    edge: Point,
    next: Point,
}

#[derive(Debug, Default)]
struct Path {
    segments: VecDeque<Segment>,
    length: f64,
}

impl Path {
    fn add(&mut self, from: Point, to: Point, kind: Kind, edge: Point, next: Point) {
        if from == to && kind != Kind::Turn && kind != Kind::Down { return; }
        self.length += distance(from, to);
        self.segments.push_back(Segment { from, to, kind, edge, next });
    }

    fn straight(&mut self, a: Point, b: Point, edge: Point) {
        self.add(a, b, if edge == [0.0; 2] { Kind::Paddle } else { Kind::Walk }, edge, edge);
    }
}

impl Wall {
    fn normal(self) -> Point {
        let mut n = [0.0; 2];
        n[self.axis] = self.dir;
        n
    }

    fn point(self, along: f64) -> Point {
        let mut p = [along; 2];
        p[self.axis] = self.at;
        p
    }

    fn centre(self, along: f64) -> Point {
        let mut p = self.point(along);
        p[self.axis] -= self.dir * PET[self.axis] * self.scale / 2.0;
        p
    }

    fn end(self, forward: bool) -> Point {
        let increasing = (self.axis == 0) == (self.dir > 0.0);
        self.point(if increasing == forward { self.to } else { self.from })
    }
}

impl World {
    fn nearest(&self, p: Point) -> (usize, Point) {
        let mut best = (0, p);
        let mut least = f64::INFINITY;
        for (i, w) in self.walls.iter().enumerate() {
            let along = p[1 - w.axis].clamp(w.from, w.to);
            let d = distance(p, w.point(along));
            if d < least {
                least = d;
                best = (i, self.fit(w.centre(along)));
            }
        }
        best
    }

    fn underfoot(&self, p: Point) -> Option<usize> {
        let edge = self.contact(p, PET);
        self.walls.iter().enumerate().filter(|(_, w)| {
            let along = p[1 - w.axis];
            let reach = PET[1 - w.axis] * w.scale / 2.0;
            edge[w.axis] == w.dir && (w.centre(along)[w.axis] - p[w.axis]).abs() < 0.5
                && along + reach > w.from && along - reach < w.to
        }).min_by_key(|(_, w)| {
            let along = p[1 - w.axis];
            !(w.from..w.to).contains(&along)
        }).map(|(i, _)| i)
    }

    fn neighbour(&self, i: usize, forward: bool) -> Option<usize> {
        let end = self.walls[i].end(forward);
        // Two displays meeting at a single pixel do not make a passage.
        let mut exits = self.walls.iter().enumerate().filter(|(_, w)| w.end(!forward) == end);
        let (j, _) = exits.next()?;
        exits.next().is_none().then_some(j)
    }

    // Try both directions around this component. A gap is a stop, never a
    // shortcut through another desktop. A riser between parallel ledges is
    // crossed in one hop, with room for the pet on either side.
    fn trace(&self, start: usize, mut p: Point, goal: usize, target: Point, forward: bool) -> Option<Path> {
        let mut path = Path::default();
        let mut i = start;
        for _ in 0..=self.walls.len() {
            let w = self.walls[i];
            let edge = w.normal();
            if i == goal {
                path.straight(p, target, edge);
                return Some(path);
            }
            let j = self.neighbour(i, forward)?;
            let next = self.walls[j];
            let along = 1 - w.axis;
            let seam = w.end(forward)[along];
            if next.axis == w.axis {
                let joint = w.centre(seam);
                path.straight(p, joint, edge);
                p = next.centre(seam);
            } else if let Some(k) = self.neighbour(j, forward).filter(|&k| {
                j != goal && self.walls[k].normal() == edge
            }) {
                let far = self.walls[k];
                let dir = (seam - w.end(!forward)[along]).signum();
                let takeoff = self.fit(w.centre(seam - dir * PET[along] * w.scale / 2.0));
                let landing = self.fit(far.centre(seam + dir * PET[along] * far.scale / 2.0));
                path.straight(p, takeoff, edge);
                let down = (far.at - w.at) * w.dir > 0.0;
                path.add(takeoff, landing, if down { Kind::Down } else { Kind::Up }, edge, edge);
                p = landing;
                i = k;
                continue;
            } else {
                let joint = self.fit(w.centre(seam - next.dir * PET[along] * w.scale / 2.0));
                path.straight(p, joint, edge);
                path.add(joint, joint, Kind::Turn, edge, next.normal());
                p = joint;
            }
            i = j;
        }
        None
    }

    fn path(&self, p: Point, pointer: Point) -> Path {
        let (goal, target) = self.nearest(pointer);
        if let Some(start) = self.underfoot(p) {
            return [true, false].into_iter().filter_map(|f| self.trace(start, p, goal, target, f))
                .min_by(|a, b| a.length.total_cmp(&b.length)).unwrap_or_default();
        }
        let mut path = Path::default();
        path.straight(p, target, [0.0; 2]);
        path
    }

    // A sidestep stays on its straight stretch of wall. Continue over
    // level seams but stop before a corner or a step down.
    fn straight_span(&self, p: Point, axis: usize, edge: Point, mut ends: Point) -> Point {
        let Some(i) = self.walls.iter().position(|w| w.axis != axis && w.dir == edge[w.axis]
            && (w.centre(p[axis])[w.axis] - p[w.axis]).abs() < 0.5 && (w.from..=w.to).contains(&p[axis]))
        else { return ends };
        for forward in [false, true] {
            let mut j = i;
            while let Some(next) = self.neighbour(j, forward) {
                if self.walls[next].normal() != edge { break; }
                j = next;
            }
            let w = self.walls[j];
            let half = PET[axis] * w.scale / 2.0;
            if w.end(forward)[axis] == w.from {
                ends[0] = ends[0].max(w.from + half).min(p[axis]);
            } else {
                ends[1] = ends[1].min(w.to - half).max(p[axis]);
            }
        }
        ends
    }

    fn aside(&self, p: Point) -> (Point, Point) {
        let scale = self.display(p).scale;
        let limits = self.limits(p, scale);
        let mut best = (p, [0.0; 2]);
        let mut room = -1.0;
        let edge = self.contact(p, PET);
        for axis in 0..2 {
            let mut normal = edge;
            normal[axis] = 0.0;
            let ends = if normal != [0.0; 2] {
                self.straight_span(p, axis, normal, limits[axis])
            } else if axis == 0 && edge == [0.0; 2] {
                limits[axis]
            } else {
                continue;
            };
            for end in ends {
                let gap = end - p[axis];
                if gap.abs() <= room { continue; }
                let mut target = p;
                target[axis] += gap.signum() * gap.abs().min((PET[axis] + ASIDE_MARGIN) * scale);
                if normal != [0.0; 2] {
                    let next_scale = self.display(target).scale;
                    target[1 - axis] += normal[1 - axis] * PET[1 - axis] * (scale - next_scale) / 2.0;
                }
                best = (self.fit(target), normal);
                room = gap.abs();
            }
        }
        best
    }
}

#[derive(Debug)]
pub struct Walk {
    path: Path,
    gait: Gait,
    travelled: f64,
}

impl Walk {
    fn segment_start(segment: &Segment, tiptoe: bool, phase: f64) -> Gait {
        let &Segment { kind, edge, next, from, to } = segment;
        let along = (to[0] - from[0]) * edge[1] - (to[1] - from[1]) * edge[0];
        Gait { kind, edge, next, phase, progress: 0.0, direction: along.signum(), tiptoe, ledge: to,
            stride: if tiptoe { TIPTOE_STRIDE } else { STRIDE * 0.48 } }
    }

    fn advance(&mut self, scale: f64) -> (Point, bool) {
        let segment = &self.path.segments[0];
        let g = &mut self.gait;
        // A change of scale can move the centre perpendicular to the floor.
        // Only motion along it contributes to the stride.
        let distance = if g.kind == Kind::Walk {
            let along = usize::from(g.edge[0] != 0.0);
            (segment.to[along] - segment.from[along]).abs()
        } else {
            distance(segment.from, segment.to)
        } / scale;
        let lengthen = 0.48 + 0.52 * (self.travelled / 520.0).min(1.0);
        let seconds = match g.kind {
            Kind::Turn => TURN_SECONDS,
            Kind::Up | Kind::Down => HOP_SECONDS + distance / 2300.0,
            _ => distance / if g.tiptoe { TIPTOE_SPEED } else { WALK_SPEED * lengthen },
        };
        let last = g.progress;
        g.progress = (g.progress + DT / seconds).min(1.0);
        let t = g.progress;
        let mut p = std::array::from_fn(|i| segment.from[i] + (segment.to[i] - segment.from[i]) * t);
        let hop = matches!(g.kind, Kind::Up | Kind::Down);
        if hop {
            let up = g.kind == Kind::Up;
            let normal = usize::from(g.edge[1] != 0.0);
            let tangent = 1 - normal;
            // Lift free of a higher wall before moving across it. On the way
            // down clear the lip before dropping onto the lower surface.
            let u = if up { ((t - 0.38) / 0.62).max(0.0) } else { (t / 0.65).min(1.0) };
            let v = if up { ((t - 0.16) / 0.22).clamp(0.0, 1.0) } else { ((t - 0.65) / 0.35).max(0.0) };
            let mix = |i: usize, s: f64| segment.from[i] + (segment.to[i] - segment.from[i]) * s;
            p[tangent] = mix(tangent, u);
            let arc = ((t - 0.16) / 0.84).max(0.0);
            p[normal] = mix(normal, v) - g.edge[normal] * 42.0 * scale * (arc * std::f64::consts::PI).sin();
        } else if g.kind != Kind::Turn {
            let step = (t - last) * distance;
            self.travelled += step;
            if !g.tiptoe { g.stride = STRIDE * lengthen; }
            g.phase = (g.phase + step / (2.0 * g.stride)).fract();
        }
        if t < 1.0 { return (p, false); }
        let end = segment.to;
        self.path.segments.pop_front();
        if let Some(next) = self.path.segments.front() {
            *g = Self::segment_start(next, g.tiptoe, g.phase);
        }
        (end, hop)
    }
}

impl Drop {
    pub fn gait(&self) -> Option<Gait> {
        match &self.motion { Motion::Walk(walk) => Some(walk.gait), _ => None }
    }

    pub fn finish_walk(&mut self) {
        let Motion::Walk(walk) = &self.motion else { return };
        self.pos = walk.path.segments.back().unwrap().to;
        self.splash = None;
        self.stop();
    }

    fn start(&mut self, path: Path, tiptoe: bool, reduced: bool) -> Step {
        self.panel = None;
        let Some(first) = path.segments.front() else {
            if self.seat().is_some() { return Step::Rest; }
            self.splash = None;
            self.hit = [0.0; 2];
            self.impact = 0.0;
            return self.stop();
        };
        self.velocity = [0.0; 2];
        self.impact = 0.0;
        self.hit = [0.0; 2];
        self.splash = None;
        if reduced {
            self.pos = path.segments.back().unwrap().to;
            self.stop();
            return Step::Rest;
        }
        let gait = Walk::segment_start(first, tiptoe, 0.0);
        self.motion = Motion::Walk(Walk { path, gait, travelled: 0.0 });
        Step::Moving
    }

    pub fn come(&mut self, world: &World, pointer: Point, reduced: bool) -> Step {
        let (centre, size) = self.body();
        let scale = world.display(centre).scale;
        let over = (0..2).all(|i| (pointer[i] - centre[i]).abs() <= size[i] * scale / 2.0);
        if over || distance(pointer, centre) <= NEAR * scale { return Step::Home; }
        self.start(world.path(self.pos, pointer), false, reduced)
    }

    pub fn sidestep(&mut self, world: &World, back: Option<(Point, Point)>, reduced: bool) -> (Step, Point) {
        let (to, edge) = back.unwrap_or_else(|| world.aside(self.pos));
        let mut path = Path::default();
        path.straight(self.pos, to, edge);
        (self.start(path, true, reduced), edge)
    }

    pub fn hop_off(&mut self, world: &World, reduced: bool) -> Step {
        let (i, to) = world.nearest(self.pos);
        let edge = world.walls[i].normal();
        let mut path = Path::default();
        path.add(self.pos, to, Kind::Down, edge, edge);
        self.start(path, false, reduced)
    }

    pub(super) fn walk_tick(&mut self, world: &World) -> Step {
        let Motion::Walk(walk) = &mut self.motion else { unreachable!() };
        let scale = world.display(self.pos).scale;
        let gait = walk.gait;
        let (mut next, landed) = walk.advance(scale);
        self.velocity = std::array::from_fn(|i| (next[i] - self.pos[i]) / DT);
        if gait.kind == Kind::Walk {
            // A sidestep can cross a seam in one segment. Keep the feet on
            // the same line and change the centre only as the window resizes.
            let axis = usize::from(gait.edge[1] != 0.0);
            let change = scale - world.display(next).scale;
            next[axis] = self.pos[axis] + gait.edge[axis] * PET[axis] * change / 2.0;
            self.velocity[axis] = 0.0;
        }
        self.pos = next;
        if landed {
            self.splash = Some("patter");
            self.impact = 0.4;
        }
        if !walk.path.segments.is_empty() { return Step::Moving; }
        self.stop();
        if landed || !gait.tiptoe {
            self.impact = 0.4;
            self.splash = Some(if landed { "patter" } else { "splash" });
        }
        Step::Rest
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::logic::{home_zone, Display, Rect};
    use crate::dock::Bar;
    use crate::pet::logic::State;

    fn display(x: f64, h: f64) -> Display {
        let work = Rect { x, y: 0.0, w: 1200.0, h };
        Display { work, frame: work, scale: 1.0 }
    }

    fn desk() -> World {
        World::new(vec![display(0.0, 900.0)], home_zone(600.0, 0.0, 1.0))
    }

    fn run(drop: &mut Drop, world: &World) -> Vec<Kind> {
        let mut steps = Vec::new();
        for _ in 0..1500 {
            if !drop.moving() {
                steps.dedup();
                return steps;
            }
            if let Some(g) = drop.gait() { steps.push(g.kind); }
            drop.tick(world);
        }
        panic!("did not settle at {:?}", drop.pos);
    }

    #[test]
    fn walks_the_shorter_way_round_a_corner_then_parks() {
        let world = desk();
        let mut drop = Drop::at([440.0, 868.0]);
        assert_eq!(drop.come(&world, [1190.0, 300.0], false), Step::Moving);
        let first = drop.gait().unwrap();
        assert_eq!(first.edge, [0.0, 1.0]);
        for _ in 0..40 { drop.tick(&world); }
        assert!(drop.gait().unwrap().stride > first.stride);
        assert_eq!(run(&mut drop, &world), [Kind::Walk, Kind::Turn, Kind::Walk]);
        assert_eq!(drop.pos, [1168.0, 300.0]);
        assert_eq!(drop.cue(), Some("splash"));
        assert!(!drop.moving());
    }

    #[test]
    fn crosses_a_step_in_both_directions_and_patters_on_landing() {
        let world = World::new(vec![display(0.0, 900.0), display(1200.0, 1100.0)], desk().home);
        let mut drop = Drop::at([600.0, 868.0]);
        for (pointer, target, hop) in [
            ([1800.0, 1098.0], [1800.0, 1068.0], Kind::Down),
            ([600.0, 898.0], [600.0, 868.0], Kind::Up),
        ] {
            drop.come(&world, pointer, false);
            let mut landed = false;
            for _ in 0..600 {
                let Some(g) = drop.gait() else { break };
                drop.tick(&world);
                if g.kind == hop && drop.splash.is_some() {
                    assert_eq!(drop.cue(), Some("patter"));
                    landed = true;
                }
                if drop.pos[0] < 1232.0 { assert!(drop.pos[1] <= 868.001); }
            }
            assert!(landed);
            assert_eq!(drop.pos, target);
        }
    }

    #[test]
    fn walls_stop_an_aside_and_a_gap_has_no_route() {
        let world = World::new(vec![display(0.0, 900.0), display(1300.0, 900.0)], desk().home);
        let mut drop = Drop::at([32.0, 450.0]);
        assert_eq!(drop.come(&world, [1600.0, 900.0], false), Step::Rest);
        assert_eq!(drop.pos, [32.0, 450.0]);
        drop.sidestep(&world, None, false);
        assert_eq!(run(&mut drop, &world), [Kind::Walk]);
        assert_eq!(drop.pos, [32.0, 350.0]);
    }

    #[test]
    fn nearest_exposed_point_not_monitor_seam_and_near_pointer_goes_home() {
        let world = World::new(vec![display(0.0, 900.0), display(1200.0, 900.0)], desk().home);
        assert_eq!(world.nearest([1198.0, 530.0]).1, [1198.0, 868.0]);
        let mut drop = Drop::at([400.0, 450.0]);
        assert_eq!(drop.come(&world, [599.0, 450.0], false), Step::Home);
        drop.come(&world, [1198.0, 530.0], false);
        assert_eq!(drop.pose().state, State::Paddling);
        assert_eq!(run(&mut drop, &world), [Kind::Paddle]);
        assert_eq!(drop.pos, [1198.0, 868.0]);
        assert_eq!(drop.come(&world, [10.0, 300.0], true), Step::Rest);
        assert_eq!(drop.pos, [32.0, 300.0]);
    }

    #[test]
    fn alt_takes_the_roomier_side_and_can_reverse_before_finishing() {
        let world = desk();
        for (from, dir, kind) in [
            ([300.0, 868.0], 1.0, Kind::Walk),
            ([900.0, 868.0], -1.0, Kind::Walk),
            ([340.0, 510.0], 1.0, Kind::Paddle),
        ] {
            let mut drop = Drop::at(from);
            let (_, edge) = drop.sidestep(&world, None, false);
            assert_eq!(drop.gait().unwrap().kind, kind);
            for _ in 0..12 { drop.tick(&world); }
            assert!((drop.pos[0] - from[0]) * dir > 0.0);
            drop.sidestep(&world, Some((from, edge)), false);
            run(&mut drop, &world);
            assert_eq!(drop.pos, from);
            drop.sidestep(&world, None, true);
            assert_eq!(drop.pos[0], from[0] + dir * (PET[0] + ASIDE_MARGIN));
        }
    }

    #[test]
    fn a_scale_change_keeps_both_feet_on_the_same_floor() {
        let mut right = display(1200.0, 1000.0);
        right.scale = 2.0;
        let world = World::new(vec![display(0.0, 1000.0), right], desk().home);
        let mut drop = Drop::at([600.0, 968.0]);
        for target in [[1750.0, 998.0], [500.0, 998.0]] {
            drop.come(&world, target, false);
            for _ in 0..500 {
                if !drop.moving() { break; }
                drop.tick(&world);
                assert_eq!(world.contact(drop.pos, PET)[1], 1.0);
            }
            assert_eq!(drop.pos[0], target[0]);
        }
    }

    #[test]
    fn tiptoeing_across_a_scale_change_keeps_contact_until_alt_up_and_back() {
        let mut right = display(1200.0, 1000.0);
        right.scale = 2.0;
        let world = World::new(vec![display(0.0, 1000.0), right], desk().home);
        let origin = [1150.0, 968.0];
        let mut drop = Drop::at(origin);
        for back in [None, Some((origin, [0.0, 1.0]))] {
            drop.sidestep(&world, back, false);
            for _ in 0..200 {
                if !drop.moving() { break; }
                drop.tick(&world);
                assert_eq!(world.contact(drop.pos, PET)[1], 1.0);
            }
            assert!(!drop.moving());
            assert_eq!(drop.pos, if back.is_some() { origin } else { [1250.0, 936.0] });
        }
    }

    #[test]
    fn only_a_drop_or_descending_throw_over_the_painted_bar_can_sit() {
        let mut world = desk();
        world.bars.push(Bar { label: "dock".into(), left: 400.0, right: 800.0, top: 908.0 });
        for x in [399.0, 801.0] {
            let mut drop = Drop::at([x, 868.0]);
            drop.release(&world, [0.0; 2]);
            assert_eq!(drop.seat(), None);
        }
        let mut drop = Drop::at([600.0, 500.0]);
        drop.release(&world, [0.0, 2400.0]);
        run(&mut drop, &world);
        assert_eq!(drop.seat(), Some("dock"));
        assert_eq!(drop.pos, [600.0, 876.0]);
        drop.hold(&world, drop.pos);
        assert_eq!(drop.seat(), None);
        drop.release(&world, [0.0, -300.0]);
        assert_eq!(drop.seat(), None);
        drop.come(&world, [600.0, 895.0], true);
        assert_eq!(drop.seat(), None);
    }

    #[test]
    fn opening_on_the_dock_keeps_the_seat_and_a_call_walks_away_small() {
        let mut world = desk();
        world.bars.push(Bar { label: "dock".into(), left: 400.0, right: 800.0, top: 908.0 });
        let mut drop = Drop::at([600.0, 868.0]);
        drop.release(&world, [0.0; 2]);
        let seat = drop.body();
        assert_eq!(seat, ([600.0, 876.0], PET));
        drop.set_panel(&world, true, false);
        run(&mut drop, &world);
        assert_eq!(drop.seat(), Some("dock"));
        assert_eq!(drop.body().0, [600.0, 690.0]);
        drop.set_panel(&world, false, false);
        run(&mut drop, &world);
        assert_eq!(drop.seat(), Some("dock"));
        assert_eq!(drop.body(), seat);
        drop.set_panel(&world, true, true);
        assert_eq!(drop.come(&world, [1020.0, 880.0], false), Step::Moving);
        assert_eq!(drop.body().1, PET);
        assert_eq!(drop.seat(), None);
        run(&mut drop, &world);
        assert_eq!(drop.body(), ([1020.0, 868.0], PET));
    }

    #[test]
    fn the_seat_hold_ends_on_pickup_home_fullscreen_or_dock_shutdown() {
        let mut world = desk();
        world.bars.push(Bar { label: "dock-2".into(), left: 400.0, right: 800.0, top: 908.0 });
        for exit in ["pickup", "home", "fullscreen", "disabled"] {
            let mut drop = Drop::at([600.0, 868.0]);
            assert_eq!(drop.release(&world, [0.0; 2]), Step::Rest);
            assert_eq!(drop.seat(), Some("dock-2"));
            assert!(!drop.moving());
            match exit {
                "pickup" => drop.hold(&world, drop.pos),
                "home" => drop.go_home(world.neck(32.0)),
                _ => {
                    let mut after = desk();
                    if exit == "disabled" { after = World::new(vec![display(0.0, 968.0)], world.home); }
                    drop.hop_off(&after, false);
                    assert_eq!(drop.seat(), None);
                    assert_eq!(run(&mut drop, &after), [Kind::Down]);
                    assert_eq!(drop.pose().state, State::Rest);
                    assert_eq!(after.contact(drop.body().0, drop.body().1), [0.0, 1.0]);
                }
            }
            assert_eq!(drop.seat(), None);
        }
    }
}
