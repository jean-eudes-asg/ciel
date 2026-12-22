// A drop of Ciel. Its window follows the centre of the pet. The clear
// margin belongs to the drawing, never to the edge magnets or the mouse.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::desktop;
use crate::desktop::logic::{Display, Rect};
use crate::island;
use crate::platform::{self, DesktopMode};
use crate::settings::{self, PetSpot};

pub const LABEL: &str = "pet";
const PAD: f64 = 80.0;
const TICK_MS: u64 = 16;

mod logic {
    mod idle;
    mod walk;
    pub use idle::{Reason, Rest, Routine};
    pub use walk::roam::Trip;
    pub use walk::{Gait, Kind};
    use super::{Display, PetSpot, Rect, TICK_MS};
    use crate::desktop::logic::{clamp_rect, display_near, ease_in_out, lerp};
    use serde::Serialize;

    pub type Point = [f64; 2];

    pub const SIZE: f64 = 64.0;
    pub const PET: Point = [SIZE; 2];
    pub const PANEL: Point = [340.0, 420.0];
    const SWELL: u64 = 224;
    const THROW_SPEED: f64 = 850.0;

    pub fn changed_origin(last: &mut Option<[i32; 2]>, p: Point) -> Option<[i32; 2]> {
        let next = p.map(|v| v.round() as i32);
        (last.replace(next) != Some(next)).then_some(next)
    }

    fn is_throw(velocity: Point, scale: f64) -> bool {
        velocity[0].hypot(velocity[1]) >= THROW_SPEED * scale
    }

    struct Panel {
        centre: Point,
        open: bool,
        ms: u64,
    }

    fn panel_centre(d: Display, p: Point) -> Point {
        let [w, h] = PANEL.map(|v| v * d.scale);
        let (x, y) = clamp_rect((p[0] - w / 2.0, p[1] - h / 2.0), (w, h), d.work, 0.0);
        [x + w / 2.0, y + h / 2.0]
    }

    // Distances and speeds here are logical pixels and pixels per second.
    // Offset of the card from the pet's top left, in logical pixels.
    // Grow into the work area even on a secondary, scaled display.
    pub fn approval_rect(d: Display, centre: Point) -> [f64; 4] {
        let (w, h) = (290.0, 166.0);
        let (x, y) = (centre[0], centre[1]);
        let s = d.scale;
        let (cx, cy) = d.work.center();
        let gap = (SIZE / 2.0 + 5.0) * s;
        let left = if x < cx { x + gap } else { x - gap - w * s };
        let top = if y < cy { y + gap } else { y - gap - h * s };
        let side = (x - cx).abs() / d.work.w > (y - cy).abs() / d.work.h;
        let origin = if side { (left, y - h * s / 2.0) } else { (x - w * s / 2.0, top) };
        let (a, b) = clamp_rect(origin, (w * s, h * s), d.work, 0.0);
        [(a - x) / s + SIZE / 2.0, (b - y) / s + SIZE / 2.0, w, h]
    }

    const STIFFNESS: f64 = 350.0;
    const DAMPING: f64 = 33.0;
    const FRICTION: f64 = 3.2;
    const BOUNCE: f64 = 0.48;
    const MAGNET: f64 = 18.0;
    const CAPTURE_SPEED: f64 = 105.0;
    const HARD_HIT: f64 = 1650.0;
    const DT: f64 = TICK_MS as f64 / 1000.0;

    // The window changes size just once on each trip. Inside it the water
    // grows continuously. All the cues land on whole ticks.
    const SEED: Point = [80.0; 2];
    const PINCH: u64 = 320;
    const LAND: u64 = PINCH + 416;
    const OPEN: u64 = LAND + 352;
    const FOLD: u64 = 192;
    const SIP: u64 = FOLD + 384;
    const GONE: u64 = SIP + 576;

    #[derive(Clone, Copy, Debug, PartialEq, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub enum State { Arriving, Rest, Carried, Thrown, Home, Walking, Paddling, Sitting }

    #[derive(Clone, Copy, Debug, PartialEq, Serialize)]
    pub struct Pose {
        pub state: State,
        pub part: Option<&'static str>,
        pub progress: f64,
    }

    impl Pose {
        fn during(state: State, part: &'static str, ms: u64, from: u64, to: u64) -> Self {
            Self { state, part: Some(part), progress: (ms - from) as f64 / (to - from) as f64 }
        }
    }

    #[derive(Clone, Copy, Debug)]
    struct Wall {
        scale: f64,
        axis: usize,
        // -1 at the left and top, +1 at the right and bottom.
        dir: f64,
        at: f64,
        from: f64,
        to: f64,
    }

    fn span(r: Rect, axis: usize) -> (f64, f64) {
        if axis == 0 { (r.x, r.x + r.w) } else { (r.y, r.y + r.h) }
    }

    /// Cut the neighbours out of each edge. A short monitor next to a tall
    /// one leaves a wall above or below it, sometimes both.
    fn walls(displays: &[Display]) -> Vec<Wall> {
        let mut all = Vec::new();
        for d in displays {
            for axis in 0..2 {
                let (lo, hi) = span(d.work, axis);
                let (from, to) = span(d.work, 1 - axis);
                for (at, dir) in [(lo, -1.0), (hi, 1.0)] {
                    let mut pieces = vec![Wall { axis, dir, at, from, to, scale: d.scale }];
                    for other in displays {
                        let (a, b) = span(other.work, axis);
                        let covered = if dir < 0.0 { a < at && at <= b } else { a <= at && at < b };
                        if !covered { continue; }
                        let (start, end) = span(other.work, 1 - axis);
                        let mut left = Vec::new();
                        for w in pieces {
                            if start > w.from { left.push(Wall { to: start.min(w.to), ..w }); }
                            if end < w.to { left.push(Wall { from: end.max(w.from), ..w }); }
                        }
                        pieces = left;
                    }
                    all.extend(pieces);
                }
            }
        }
        all
    }

    pub struct World {
        pub displays: Vec<Display>,
        walls: Vec<Wall>,
        pub bars: Vec<crate::dock::Bar>,
        pub home: Rect,
    }

    impl World {
        pub fn new(displays: Vec<Display>, home: Rect) -> Self {
            Self { walls: walls(&displays), displays, home, bars: Vec::new() }
        }

        pub fn display(&self, p: Point) -> Display {
            display_near(p.into(), &self.displays).unwrap()
        }

        /// Room in each direction, measured at the leading side of the pet.
        /// The wall must meet some part of that side, not just its midpoint.
        fn limits(&self, p: Point, scale: f64) -> [[f64; 2]; 2] {
            let mut limits = [[f64::NEG_INFINITY, f64::INFINITY]; 2];
            for w in &self.walls {
                let i = w.axis;
                let j = 1 - i;
                let reach = PET[j] * scale / 2.0;
                if p[j] + reach <= w.from || p[j] - reach >= w.to || (w.at - p[i]) * w.dir < 0.0 {
                    continue;
                }
                let stop = w.at - w.dir * PET[i] * scale / 2.0;
                if w.dir < 0.0 {
                    limits[i][0] = limits[i][0].max(stop);
                } else {
                    limits[i][1] = limits[i][1].min(stop);
                }
            }
            limits
        }

        /// Outward normal on each axis. Two non-zero components mean a
        /// corner. Only the exposed parts of work areas wet the drop.
        pub fn contact(&self, p: Point, size: Point) -> Point {
            let mut edge = [0.0; 2];
            let scale = self.display(p).scale;
            for w in &self.walls {
                let i = w.axis;
                let j = 1 - i;
                let reach = size[j] * scale / 2.0;
                let side = p[i] + w.dir * size[i] * scale / 2.0;
                if (side - w.at).abs() < 0.5 && p[j] + reach > w.from && p[j] - reach < w.to {
                    edge[i] = w.dir;
                }
            }
            edge
        }

        pub fn neck(&self, bottom: f64) -> Point {
            let scale = self.home.w / crate::desktop::logic::HOME_ZONE_W;
            [self.home.center().0, self.home.y + (bottom + 32.0) * scale]
        }

        /// A drag can jump to another display in one event. Keep a spot
        /// straddling a seam when it fits. In a gap use the nearest display.
        pub fn fit(&self, mut p: Point) -> Point {
            let d = self.display(p);
            if d.work.contains(p.into()) {
                let limits = self.limits(p, d.scale);
                if limits.iter().all(|[a, b]| a <= b) {
                    for i in 0..2 {
                        p[i] = p[i].clamp(limits[i][0], limits[i][1]);
                    }
                    return p;
                }
            }
            let [w, h] = PET.map(|v| v * d.scale);
            let (x, y) = clamp_rect((p[0] - w / 2.0, p[1] - h / 2.0), (w, h), d.work, 0.0);
            [x + w / 2.0, y + h / 2.0]
        }

        pub fn restore(&self, saved: Option<(&PetSpot, Display)>) -> Point {
            if let Some((spot, d)) = saved {
                let p = [d.work.x + spot.x * d.scale, d.work.y + spot.y * d.scale];
                if d.frame.contains(p.into()) {
                    return self.fit(p);
                }
            }
            // Just below the island, clear of the way home on the first drag.
            let x = self.home.center().0;
            let scale = self.display([x, self.home.y]).scale;
            self.fit([x, self.home.y + self.home.h + 16.0 * scale])
        }
    }

    #[derive(Debug)]
    enum Motion {
        Walk(walk::Walk),
        Sitting(String),
        Still,
        Held,
        Thrown,
        Spring(Point),
        Birth { target: Point, ms: u64 },
        Home { from: Point, to: Point, size: Point, ms: u64 },
    }

    #[derive(Clone, Copy, Debug, PartialEq)]
    pub enum Step { Moving, Rest, Resized, Home, Hidden }

    pub struct Drop {
        // The small body keeps its spot while the panel opens inward.
        pub pos: Point,
        pub velocity: Point,
        pub impact: f64,
        pub hit: Point,
        pub splash: Option<&'static str>,
        motion: Motion,
        panel: Option<Panel>,
    }

    impl Drop {
        pub fn at(pos: Point) -> Self {
            Self { pos, velocity: [0.0; 2], motion: Motion::Still, splash: None, panel: None, impact: 0.0, hit: [0.0; 2] }
        }

        pub fn arrive(start: Point, target: Point) -> Self {
            Self { motion: Motion::Birth { target, ms: 0 }, ..Self::at(start) }
        }

        pub fn finish_birth(&mut self) {
            if let Motion::Birth { target, .. } = self.motion { *self = Self::at(target); }
        }

        pub fn go_home(&mut self, to: Point) {
            let (from, size) = self.body();
            *self = Self { motion: Motion::Home { from, to, size, ms: 0 }, ..Self::at(from) };
        }

        pub fn moving(&self) -> bool {
            self.resizing() || !matches!(self.motion, Motion::Still | Motion::Sitting(_) | Motion::Held)
        }

        pub fn travelling(&self) -> bool {
            matches!(self.motion, Motion::Birth { .. } | Motion::Home { .. })
        }

        pub fn pose(&self) -> Pose {
            use State::*;
            let state = match self.motion {
                Motion::Birth { ms, .. } => return if ms < PINCH {
                    Pose::during(Arriving, "bud", ms, 0, PINCH)
                } else if ms < LAND {
                    Pose::during(Arriving, "fall", ms, PINCH, LAND)
                } else {
                    Pose::during(Arriving, "open", ms, LAND, OPEN)
                },
                Motion::Home { ms, .. } => return if ms < FOLD {
                    Pose::during(Home, "fold", ms, 0, FOLD)
                } else if ms < SIP {
                    Pose::during(Home, "pull", ms, FOLD, SIP)
                } else {
                    Pose::during(Home, "sip", ms, SIP, GONE)
                },
                Motion::Walk(_) if self.gait().unwrap().kind == Kind::Paddle => Paddling,
                Motion::Walk(_) => Walking,
                Motion::Sitting(_) => Sitting,
                Motion::Held => Carried,
                Motion::Thrown | Motion::Spring(_) => Thrown,
                Motion::Still => Rest,
            };
            if let Some(panel) = self.panel.as_ref().filter(|_| self.resizing()) {
                let part = if panel.open { "expand" } else { "shrink" };
                return Pose::during(state, part, panel.ms, 0, SWELL);
            }
            Pose { state, part: None, progress: 0.0 }
        }

        pub fn cue(&self) -> Option<&'static str> {
            match self.motion {
                Motion::Birth { ms: 0, .. } => Some("squint"),
                Motion::Birth { ms: PINCH, .. } => Some("plip"),
                Motion::Birth { ms: LAND, .. } => Some("splash"),
                Motion::Home { ms: 0, .. } => Some("returning"),
                Motion::Home { ms: SIP, .. } => Some("slurp"),
                _ if self.splash.is_some() => self.splash,
                _ if self.impact >= 0.32 && self.hit != [0.0; 2] => Some("patter"),
                _ => None,
            }
        }

        pub fn body(&self) -> (Point, Point) {
            if let Some(panel) = &self.panel { return (panel.centre, PANEL); }
            let size = match self.motion {
                Motion::Birth { ms, .. } if ms < LAND => SEED,
                Motion::Home { ms, size, .. } => if ms < FOLD { size } else { SEED },
                _ => PET,
            };
            (self.pos, size)
        }

        pub fn seat(&self) -> Option<&str> {
            match &self.motion { Motion::Sitting(label) => Some(label), _ => None }
        }

        pub fn sit(&mut self, world: &World, bar: &crate::dock::Bar) -> Step {
            let scale = world.display(self.pos).scale;
            self.pos[0] = self.pos[0].clamp(bar.left, bar.right - 1.0);
            self.pos[1] = bar.top - PET[1] * scale / 2.0;
            if let Some(panel) = &mut self.panel {
                panel.centre = panel_centre(world.display(self.pos), self.pos);
            }
            self.motion = Motion::Sitting(bar.label.clone());
            self.splash = None;
            self.velocity = [0.0; 2];
            self.impact = 0.24;
            self.hit = [0.0; 2];
            Step::Rest
        }

        pub fn stay(&mut self, world: &World) -> Step {
            self.stop();
            self.pos = world.fit(self.pos);
            if let Some(panel) = &mut self.panel {
                panel.centre = panel_centre(world.display(self.pos), self.pos);
            }
            Step::Resized
        }

        // Test at release and on descending throw substeps only. A strut
        // reserves a small gap above the painted top of the bar.
        fn land_on_bar(&mut self, world: &World) -> bool {
            let scale = world.display(self.pos).scale;
            if self.velocity[1] < 0.0 || (self.velocity[1] == 0.0 && self.velocity[0].abs() > CAPTURE_SPEED * scale) {
                return false;
            }
            let bottom = self.pos[1] + PET[1] * scale / 2.0;
            for bar in &world.bars {
                if (bar.left..bar.right).contains(&self.pos[0]) && (bottom - bar.top).abs() <= MAGNET * scale {
                    self.sit(world, bar);
                    return true;
                }
            }
            false
        }

        pub fn hold(&mut self, world: &World, p: Point) {
            self.splash = None;
            self.motion = Motion::Held;
            self.velocity = [0.0; 2];
            if let Some(panel) = &mut self.panel {
                panel.centre = panel_centre(world.display(p), p);
                self.pos = panel.centre;
            } else {
                self.pos = world.fit(p);
            }
            self.impact = 0.0;
            self.hit = [0.0; 2];
        }

        pub fn release(&mut self, world: &World, velocity: Point) -> Step {
            if self.panel.is_some() {
                if !is_throw(velocity, world.display(self.pos).scale) {
                    return self.stop();
                }
                self.panel = None;
            }
            if world.home.contains(self.pos.into()) { return Step::Home; }
            self.velocity = velocity;
            if self.land_on_bar(world) { return Step::Rest; }
            self.motion = Motion::Thrown;
            let step = self.settle(world);
            if step == Step::Rest { self.impact = 0.2; }
            step
        }

        // Follow the same bounces, dock catches and home zone without showing intermediate frames.
        pub fn resolve_throw(&mut self, world: &World, mut step: Step, reduced: bool) -> Step {
            if reduced && matches!(self.motion, Motion::Thrown | Motion::Spring(_)) {
                // A throw lands in a few hundred ticks. Never hold the main thread on one that doesn't.
                for _ in 0..2000 {
                    if step != Step::Moving { break; }
                    step = self.tick(world);
                }
            }
            step
        }

        pub fn stop(&mut self) -> Step {
            self.velocity = [0.0; 2];
            self.motion = Motion::Still;
            Step::Rest
        }

        pub fn expanded(&self) -> bool {
            self.panel.as_ref().is_some_and(|p| p.open)
        }

        pub fn resizing(&self) -> bool {
            self.panel.as_ref().is_some_and(|p| !p.open || p.ms < SWELL)
        }

        pub fn set_panel(&mut self, world: &World, open: bool, reduced: bool) -> Step {
            if self.seat().is_none() { self.stop(); }
            self.impact = 0.0;
            self.hit = [0.0; 2];
            self.splash = None;
            if open {
                let panel = self.panel.get_or_insert_with(|| Panel {
                    centre: panel_centre(world.display(self.pos), self.pos), open, ms: 0,
                });
                panel.open = true;
                if reduced { panel.ms = SWELL; }
            } else if reduced {
                self.panel = None;
            } else if let Some(panel) = &mut self.panel {
                panel.open = false;
            }
            if self.resizing() { Step::Moving } else { Step::Resized }
        }

        fn resize(&mut self) -> Step {
            let panel = self.panel.as_mut().unwrap();
            if panel.open {
                panel.ms = (panel.ms + TICK_MS).min(SWELL);
            } else {
                panel.ms = panel.ms.saturating_sub(TICK_MS);
                if panel.ms == 0 { self.panel = None; }
            }
            if self.resizing() { Step::Moving } else { Step::Resized }
        }

        /// Only a slow free drop feels the edge. No latch to pull against
        /// when the user picks it up again.
        fn settle(&mut self, world: &World) -> Step {
            let scale = world.display(self.pos).scale;
            let speed = self.velocity[0].hypot(self.velocity[1]) / scale;
            if speed > CAPTURE_SPEED { return Step::Moving; }
            let mut target = self.pos;
            for (i, ends) in world.limits(self.pos, scale).iter().enumerate() {
                for &end in ends {
                    if (self.pos[i] - end).abs() <= MAGNET * scale {
                        target[i] = end;
                    }
                }
            }
            if target != self.pos {
                self.motion = Motion::Spring(target);
                self.velocity = [0.0; 2];
            } else if speed < 9.0 {
                return self.stop();
            }
            Step::Moving
        }

        fn spring(&mut self, target: Point) {
            for (i, end) in target.iter().enumerate() {
                let force = STIFFNESS * (end - self.pos[i]) - DAMPING * self.velocity[i];
                self.velocity[i] += force * DT;
                self.pos[i] += self.velocity[i] * DT;
            }
        }

        pub fn tick(&mut self, world: &World) -> Step {
            self.splash = None;
            self.impact = 0.0;
            self.hit = [0.0; 2];
            let scale = world.display(self.pos).scale;
            if self.resizing() { return self.resize(); }
            match self.motion {
                Motion::Still | Motion::Sitting(_) | Motion::Held => return Step::Rest,
                Motion::Walk(_) => return self.walk_tick(world),
                Motion::Birth { ms, target } => {
                    let ms = ms + TICK_MS;
                    self.motion = Motion::Birth { ms, target };
                    if ms > PINCH && ms < LAND {
                        self.spring(target);
                    } else if ms == LAND {
                        self.pos = target;
                        self.velocity = [0.0; 2];
                        self.impact = 0.72;
                        self.hit = [0.0, 1.0];
                    }
                    return if ms >= OPEN { self.stop() } else { Step::Moving };
                }
                Motion::Home { from, to, size, ms } => {
                    let ms = ms + TICK_MS;
                    // Leave the last, empty frame on screen for one tick.
                    if ms > GONE { return Step::Hidden; }
                    self.motion = Motion::Home { from, to, size, ms };
                    let t = ms.saturating_sub(FOLD).min(SIP - FOLD) as f64 / (SIP - FOLD) as f64;
                    let next: Point = lerp(from.into(), to.into(), ease_in_out(t)).into();
                    self.velocity = std::array::from_fn(|i| (next[i] - self.pos[i]) / DT);
                    self.pos = next;
                    return Step::Moving;
                }
                Motion::Spring(target) => {
                    self.spring(target);
                    let distance = (target[0] - self.pos[0]).hypot(target[1] - self.pos[1]);
                    if distance < 0.5 * scale && self.velocity[0].hypot(self.velocity[1]) < 12.0 * scale {
                        self.pos = target;
                        self.impact = 0.3;
                        return self.stop();
                    }
                    return Step::Moving;
                }
                Motion::Thrown => {}
            }

            // Take short steps so a fast throw sees even a narrow ledge and
            // the way home. Recheck the other axis after rounding a corner.
            let steps = (self.velocity[0].hypot(self.velocity[1]) * DT / 12.0).ceil().max(1.0) as usize;
            for _ in 0..steps {
                for i in 0..2 {
                    let scale = world.display(self.pos).scale;
                    let bounds = world.limits(self.pos, scale)[i];
                    let next = self.pos[i] + self.velocity[i] * DT / steps as f64;
                    let side = usize::from(self.velocity[i] > 0.0);
                    self.pos[i] = next.max(bounds[0]).min(bounds[1]);
                    if world.home.contains(self.pos.into()) { return Step::Home; }
                    if i == 1 && self.velocity[1] > 0.0 && self.land_on_bar(world) { return Step::Rest; }
                    if next != self.pos[i] {
                        let speed = self.velocity[i].abs() / scale;
                        self.impact = self.impact.max((speed / HARD_HIT).min(1.0));
                        self.hit[i] = if side == 0 { -1.0 } else { 1.0 };
                        if speed >= HARD_HIT { return self.stop(); }
                        self.velocity[i] *= -BOUNCE;
                    }
                    if scale != world.display(self.pos).scale {
                        self.pos = world.fit(self.pos);
                    }
                }
            }
            self.velocity = self.velocity.map(|v| v * (-FRICTION * DT).exp());
            self.settle(world)
        }
    }

    /// Recent pointer positions, before clamping. A pause before letting go
    /// means the hand stopped, even if no more move events came in.
    #[derive(Default)]
    pub struct Samples(std::collections::VecDeque<(f64, Point)>);

    impl Samples {
        pub fn push(&mut self, ms: f64, p: Point) {
            while self.0.front().is_some_and(|(t, _)| ms - t > 85.0) {
                self.0.pop_front();
            }
            self.0.push_back((ms, p));
        }

        pub fn velocity(&self, scale: f64) -> Point {
            let Some(&(first, a)) = self.0.front() else { return [0.0; 2] };
            let (last, b) = *self.0.back().unwrap();
            let dt = (last - first).max(8.0) / 1000.0;
            let max = 6000.0 * scale;
            std::array::from_fn(|i| ((b[i] - a[i]) / dt).clamp(-max, max))
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use crate::desktop::logic::home_zone;

        fn display(x: f64, y: f64, w: f64, h: f64) -> Display {
            let frame = Rect { x, y, w, h };
            Display { frame, work: frame, scale: 1.0 }
        }

        fn desk() -> World {
            World::new(vec![display(0.0, 0.0, 1600.0, 1000.0)], home_zone(800.0, 0.0, 1.0))
        }

        fn at(p: Point) -> Drop {
            Drop::at(p)
        }

        fn run(drop: &mut Drop, world: &World) -> Step {
            for _ in 0..200 {
                let result = drop.tick(world);
                if result != Step::Moving { return result; }
            }
            panic!("still ticking at {:?}, velocity {:?}", drop.pos, drop.velocity);
        }

        #[test]
        fn native_moves_only_follow_changes_to_the_rounded_origin() {
            let mut last = None;
            assert_eq!(changed_origin(&mut last, [-94.6, 12.4]), Some([-95, 12]));
            assert_eq!(changed_origin(&mut last, [-95.2, 12.0]), None);
            assert_eq!(changed_origin(&mut last, [-95.2, 12.5]), Some([-95, 13]));
            last = None;
            assert_eq!(changed_origin(&mut last, [-95.2, 12.5]), Some([-95, 13]));
        }

        #[test]
        fn an_expanded_pet_stays_inside_the_remaining_work_area_when_its_dock_disappears() {
            let remaining = desk();
            let other = display(1600.0, 0.0, 1600.0, 1000.0);
            let both = World::new(vec![remaining.displays[0], other], remaining.home);
            let mut drop = at([2400.0, 800.0]);
            drop.sit(&both, &crate::dock::Bar { label: "second".into(), left: 1600.0, right: 3200.0, top: 960.0 });
            drop.set_panel(&both, true, true);
            assert_eq!(drop.stay(&remaining), Step::Resized);
            assert_eq!(drop.seat(), None);
            assert_eq!(drop.body(), ([1430.0, 790.0], PANEL));
        }

        #[test]
        fn reduced_motion_finishes_a_throw_on_release_or_in_flight() {
            let world = desk();
            for (origin, speed) in [
                ([410.0, 600.0], [1800.0, 0.0]),
                ([45.0, 720.0], [-20.0, 0.0]),
                ([730.0, 600.0], [0.0, -5000.0]),
            ] {
                let mut animated = at(origin);
                assert_eq!(animated.release(&world, speed), Step::Moving);
                let end = run(&mut animated, &world);
                for elapsed in [0, 2] {
                    let mut drop = at(origin);
                    let mut step = drop.release(&world, speed);
                    for _ in 0..elapsed { step = drop.tick(&world); }
                    assert_eq!(drop.resolve_throw(&world, step, false), Step::Moving);
                    assert_eq!(drop.resolve_throw(&world, step, true), end);
                    assert_eq!(drop.pos, animated.pos);
                }
            }
        }

        #[test]
        fn approval_stays_on_screen_and_clear_of_the_pet() {
            let mut d = display(-1800.0, -120.0, 1800.0, 1200.0);
            for scale in [1.0, 1.5, 2.0] {
                d.scale = scale;
                let r = SIZE / 2.0 * scale;
                for x in [-1800.0 + r, -900.0, -r] {
                    for y in [-120.0 + r, 480.0, 1080.0 - r] {
                        let [a, b, w, h] = approval_rect(d, [x, y]);
                        assert!(a >= SIZE || b >= SIZE || a + w <= 0.0 || b + h <= 0.0);
                        let (left, top) = (x - r + a * scale, y - r + b * scale);
                        assert!(left >= -1800.0 && left + w * scale <= 0.0);
                        assert!(top >= -120.0 && top + h * scale <= 1080.0);
                    }
                }
            }
        }

        #[test]
        fn the_drop_pinches_off_and_lands_as_the_small_pet() {
            let world = desk();
            let target = world.restore(None);
            let mut drop = Drop::arrive(world.neck(40.0), target);
            assert_eq!(drop.body(), ([800.0, 72.0], SEED));
            let mut frames = Vec::new();
            let mut cues = Vec::new();
            loop {
                let pose = drop.pose();
                frames.push((pose.state, pose.part));
                if let Some(cue) = drop.cue() { cues.push(cue); }
                if !drop.moving() { break; }
                drop.tick(&world);
            }
            frames.dedup();
            assert_eq!(frames, [
                (State::Arriving, Some("bud")), (State::Arriving, Some("fall")),
                (State::Arriving, Some("open")), (State::Rest, None),
            ]);
            assert_eq!(cues, ["squint", "plip", "splash"]);
            assert_eq!(drop.body(), (target, PET));
        }

        #[test]
        fn reduced_motion_can_finish_a_birth_in_progress_without_a_landing() {
            let world = desk();
            let target = world.restore(None);
            let mut drop = Drop::arrive(world.neck(32.0), target);
            for _ in 0..31 { drop.tick(&world); }
            assert_eq!(drop.pose().part, Some("fall"));
            drop.finish_birth();
            assert_eq!(drop.body(), (target, PET));
            assert_eq!(drop.pose().state, State::Rest);
            assert_eq!(drop.cue(), None);
            assert!(!drop.moving());
        }

        #[test]
        fn home_keeps_the_window_for_the_legs_and_never_saves_the_notch() {
            let world = desk();
            for expanded in [false, true] {
                let mut drop = at([200.0, 500.0]);
                if expanded { drop.set_panel(&world, true, true); }
                let (from, size) = drop.body();
                drop.go_home(world.neck(32.0));
                assert_eq!(drop.body(), (from, size));
                let mut parts = Vec::new();
                let mut cues = Vec::new();
                for _ in 0..100 {
                    assert_eq!(drop.pose().state, State::Home);
                    parts.push(drop.pose().part);
                    if let Some(cue) = drop.cue() { cues.push(cue); }
                    if drop.pose().progress == 1.0 { break; }
                    assert_eq!(drop.tick(&world), Step::Moving);
                }
                assert_eq!(drop.tick(&world), Step::Hidden);
                parts.dedup();
                assert_eq!(parts, [Some("fold"), Some("pull"), Some("sip")]);
                assert_eq!(cues, ["returning", "slurp"]);
                assert_eq!(drop.body(), (world.neck(32.0), SEED));
            }
        }

        #[test]
        fn the_drawing_gets_corner_contact_and_the_normal_of_a_bounce() {
            let world = desk();
            assert_eq!(world.contact([1568.0, 968.0], PET), [1.0, 1.0]);
            let mut drop = at([36.0, 500.0]);
            drop.hold(&world, drop.pos);
            assert_eq!(drop.pose().state, State::Carried);
            drop.release(&world, [-950.0, 0.0]);
            drop.tick(&world);
            assert_eq!(drop.pose().state, State::Thrown);
            assert_eq!(drop.hit, [-1.0, 0.0]);
            assert_eq!(drop.cue(), Some("patter"));
            drop.tick(&world);
            assert_eq!(drop.hit, [0.0; 2]);
            assert_eq!(drop.cue(), None);
        }

        #[test]
        fn a_throw_crosses_a_seam_and_only_bounces_at_the_far_wall() {
            let world = World::new(vec![
                display(-1600.0, 0.0, 1600.0, 1000.0), desk().displays[0],
            ], desk().home);
            let mut drop = at([-190.0, 500.0]);
            drop.release(&world, [5900.0, 0.0]);
            while drop.pos[0] < 1568.0 {
                assert_eq!(drop.tick(&world), Step::Moving);
                assert!(drop.pos[0] == 1568.0 || drop.velocity[0] > 0.0);
            }
            assert!(drop.velocity[0] < 0.0);
            assert!(drop.impact > 0.0);
            assert_eq!(run(&mut drop, &world), Step::Rest);
        }

        #[test]
        fn the_open_part_of_a_short_neighbour_and_the_wall_below_it() {
            let world = World::new(vec![
                display(0.0, 0.0, 1200.0, 1400.0), display(1200.0, 0.0, 1200.0, 800.0),
            ], desk().home);
            let mut through = at([1010.0, 500.0]);
            through.release(&world, [1200.0, 0.0]);
            run(&mut through, &world);
            assert!(through.pos[0] > 1200.0);
            // Even at 780, the bottom of the pet meets the exposed wall.
            for y in [780.0, 1050.0] {
                let mut blocked = at([1163.0, y]);
                blocked.release(&world, [800.0, 0.0]);
                blocked.tick(&world);
                // The remainder of this tick already carries him away.
                assert!((1163.0..=1168.0).contains(&blocked.pos[0]));
                assert_eq!(blocked.pos[1], y);
                assert!(blocked.velocity[0] < 0.0);
            }
        }

        #[test]
        fn the_panel_grows_inward_and_returns_to_the_same_spot_on_each_edge() {
            let mut screen = display(-1800.0, -120.0, 1800.0, 1200.0);
            screen.scale = 1.5;
            let world = World::new(vec![screen], desk().home);
            for x in [-1752.0, -900.0, -48.0] {
                for y in [-72.0, 480.0, 1032.0] {
                    let mut drop = at([x, y]);
                    assert_eq!(drop.set_panel(&world, true, false), Step::Moving);
                    assert_eq!(drop.pose().part, Some("expand"));
                    assert_eq!(run(&mut drop, &world), Step::Resized);
                    let ([cx, cy], size) = drop.body();
                    assert_eq!(size, PANEL);
                    assert!((-1545.0..=-255.0).contains(&cx));
                    assert!((195.0..=765.0).contains(&cy));
                    assert_eq!(drop.set_panel(&world, false, false), Step::Moving);
                    assert_eq!(drop.pose().part, Some("shrink"));
                    assert_eq!(run(&mut drop, &world), Step::Resized);
                    assert_eq!(drop.body(), ([x, y], PET));
                    assert!(!drop.moving());
                }
            }
        }

        #[test]
        fn an_open_panel_survives_a_drag_but_a_throw_launches_the_small_pet() {
            let world = desk();
            let mut drop = at([32.0, 500.0]);
            assert_eq!(drop.set_panel(&world, true, true), Step::Resized);
            assert_eq!(drop.body(), ([170.0, 500.0], PANEL));
            drop.hold(&world, [650.0, 640.0]);
            assert_eq!(drop.release(&world, [350.0, 0.0]), Step::Rest);
            assert_eq!(drop.body(), ([650.0, 640.0], PANEL));
            drop.hold(&world, [700.0, 640.0]);
            assert_eq!(drop.release(&world, [1550.0, 0.0]), Step::Moving);
            assert_eq!(drop.body(), ([700.0, 640.0], PET));
            assert_eq!(drop.pose().state, State::Thrown);
            assert!(!drop.expanded());
        }

        #[test]
        fn dismissing_mid_swell_reverses_in_place_and_reduced_motion_snaps() {
            let world = desk();
            let mut drop = at([1568.0, 800.0]);
            drop.set_panel(&world, true, false);
            drop.tick(&world);
            let halfway = drop.pose().progress;
            drop.set_panel(&world, false, false);
            assert_eq!(drop.pose().progress, halfway);
            assert_eq!(drop.tick(&world), Step::Resized);
            assert_eq!(drop.body(), ([1568.0, 800.0], PET));
            drop.set_panel(&world, true, true);
            assert_eq!(drop.set_panel(&world, false, true), Step::Resized);
            assert!(!drop.moving());
        }

        #[test]
        fn stacked_monitors_use_work_areas_and_leave_gaps_closed() {
            let upper = display(0.0, -1000.0, 1600.0, 1000.0);
            let mut lower = display(0.0, 0.0, 1600.0, 1000.0);
            for gap in [0.0, 24.0] {
                lower.work.y = gap;
                lower.work.h = 1000.0 - gap;
                let world = World::new(vec![upper, lower], desk().home);
                let mut drop = at([240.0, -230.0]);
                drop.release(&world, [0.0, 1000.0]);
                run(&mut drop, &world);
                if gap == 0.0 { assert!(drop.pos[1] > 0.0); }
                else { assert!(drop.pos[1] <= -32.0); }
            }
        }

        #[test]
        fn the_magnet_catches_a_slow_corner_but_never_a_hand_or_a_fast_pass() {
            let world = desk();
            let mut drop = at([42.0, 960.0]);
            drop.release(&world, [-30.0, 25.0]);
            assert_eq!(run(&mut drop, &world), Step::Rest);
            assert_eq!(drop.pos, [32.0, 968.0]);
            drop.hold(&world, [181.0, 650.0]);
            assert!(!drop.moving());
            assert_eq!(drop.pos, [181.0, 650.0]);
            drop.release(&world, [900.0, 0.0]);
            run(&mut drop, &world);
            assert!(drop.pos[0] > 400.0);
        }

        #[test]
        fn landing_and_free_motion_both_park_the_clock() {
            let world = desk();
            let target = world.restore(None);
            let mut drop = Drop::arrive(world.neck(32.0), target);
            assert_eq!(run(&mut drop, &world), Step::Rest);
            assert_eq!(drop.pos, target);
            assert!(!drop.moving());
            assert!(!world.home.contains(target.into()));
            drop.release(&world, [400.0, 600.0]);
            assert_eq!(run(&mut drop, &world), Step::Rest);
            assert_eq!(drop.velocity, [0.0; 2]);
            assert!(!drop.moving());
        }

        #[test]
        fn both_a_drop_and_a_throw_find_the_island() {
            let world = desk();
            let mut drop = at([730.0, 280.0]);
            assert_eq!(drop.release(&world, [0.0; 2]), Step::Home);
            drop.hold(&world, [730.0, 600.0]);
            drop.release(&world, [0.0, -5000.0]);
            assert_eq!(run(&mut drop, &world), Step::Home);
            assert!(!drop.expanded());
        }

        #[test]
        fn a_hard_hit_parks_the_small_pet_flush_with_the_wall() {
            let world = desk();
            let mut drop = at([1500.0, 460.0]);
            drop.release(&world, [3500.0, 0.0]);
            assert_eq!(run(&mut drop, &world), Step::Rest);
            assert_eq!(drop.pose().state, State::Rest);
            assert_eq!(drop.hit, [1.0, 0.0]);
            assert_eq!(drop.cue(), Some("patter"));
            assert_eq!(drop.body(), ([1568.0, 460.0], [64.0; 2]));
        }

        #[test]
        fn a_spot_follows_a_moved_display_or_falls_back_under_the_island() {
            use crate::island::display_tests::d;
            use crate::pet::{DesktopMode, Screens};
            let old = d("Dell", -1600, 0, 1600, 1000);
            let spot = PetSpot { x: 1370.0, y: 660.0, space: "screen".into(), display: old.key() };
            let mut screens = Screens { world: desk(), ids: vec![d("LG", 0, 0, 1600, 1000)] };
            let restored = screens.restore(DesktopMode::Window, Some(&spot));
            assert_eq!(restored, screens.world.restore(None));
            assert!(screens.world.displays[0].work.contains(restored.into()));

            let moved = display(1600.0, 200.0, 1600.0, 1000.0);
            screens.ids.push(d("Dell", 1600, 200, 1600, 1000));
            screens.world = World::new(vec![screens.world.displays[0], moved], screens.world.home);
            assert_eq!(screens.restore(DesktopMode::Window, Some(&spot)), [2970.0, 860.0]);
        }

        #[test]
        fn a_throw_resizes_at_the_seam_and_stops_flush_at_double_scale() {
            let mut big = display(1600.0, 0.0, 3200.0, 2000.0);
            big.scale = 2.0;
            let world = World::new(vec![desk().displays[0], big], desk().home);
            let mut drop = at([1500.0, 500.0]);
            drop.release(&world, [1200.0, 0.0]);
            run(&mut drop, &world);
            assert!(drop.pos[0] > 1600.0);
            assert_eq!(world.display(drop.pos).scale, 2.0);
            assert_eq!(drop.body().1, PET);
            drop.hold(&world, [4726.0, 880.0]);
            drop.release(&world, [0.0; 2]);
            run(&mut drop, &world);
            assert_eq!(drop.pos, [4736.0, 880.0]);
        }

        #[test]
        fn velocity_uses_only_recent_samples_and_a_pause_cancels_the_throw() {
            let mut samples = Samples::default();
            samples.push(0.0, [0.0, 0.0]);
            samples.push(250.0, [100.0, 10.0]);
            samples.push(300.0, [200.0, -25.0]);
            assert_eq!(samples.velocity(1.0), [2000.0, -700.0]);
            samples.push(400.0, [200.0, -25.0]);
            assert_eq!(samples.velocity(1.0), [0.0; 2]);
        }
    }
}

use logic::{Drop, Point, Reason, Rest, Routine, Samples, Step, Trip, World, PET};

pub mod roaming;

// The screens are read when he comes out and again when picked up. A throw
// doesn't need to ask the window manager about every display every 16 ms.
struct Screens {
    world: World,
    ids: Vec<island::DisplayId>,
}

impl Screens {
    fn read(app: &AppHandle, win: &WebviewWindow, mode: DesktopMode) -> Option<Self> {
        if mode == DesktopMode::Layer {
            let d = platform::pet_layer_display(&island::window(app)?, win)?;
            let home = desktop::logic::home_zone(d.frame.w / 2.0, 0.0, 1.0);
            return Some(Self { world: World::new(vec![d], home), ids: Vec::new() });
        }
        let monitors = app.available_monitors().ok()?;
        if monitors.is_empty() { return None; }
        let (x, y, scale) = desktop::screen_anchor(app)?;
        let world = World::new(monitors.iter().map(desktop::display).collect(), desktop::logic::home_zone(x, y, scale));
        Some(Self { world, ids: monitors.iter().map(island::describe).collect() })
    }

    fn restore(&self, mode: DesktopMode, saved: Option<&PetSpot>) -> Point {
        let place = saved.filter(|s| s.space == mode.space()).and_then(|s| {
            let i = if mode == DesktopMode::Layer { 0 } else { island::pick_display(&s.display, &self.ids)? };
            Some((s, self.world.displays[i]))
        });
        self.world.restore(place)
    }

    fn spot(&self, mode: DesktopMode, p: Point) -> PetSpot {
        let d = self.world.display(p);
        let id = self.world.displays.iter().position(|other| *other == d).and_then(|i| self.ids.get(i));
        PetSpot {
            space: mode.space().into(),
            display: id.map(island::DisplayId::key).unwrap_or_default(),
            x: (p[0] - d.work.x) / d.scale,
            y: (p[1] - d.work.y) / d.scale,
        }
    }
}

struct Drag {
    start: Point,
    pointer: Point,
    // Pointer minus body centre, in logical pixels.
    grab: Point,
    samples: Samples,
    since: Instant,
    elapsed: f64,
}

struct Visit {
    routine: Routine,
    trip: Option<Trip>,
    perched: bool,
    screens: Screens,
    drop: Drop,
    drag: Option<Drag>,
    aside: Option<Aside>,
    // Logical body size and scale last given to the window manager.
    sized: Option<(Point, f64, bool, Option<[f64; 4]>)>,
    origin: Option<[i32; 2]>,
    approval: bool,
    #[cfg(windows)]
    clipped: Option<bool>,
    #[cfg(windows)]
    ignoring: Option<bool>,
}

struct Aside {
    origin: Point,
    edge: Point,
    returning: bool,
    seat: Option<String>,
}

struct Pet {
    roaming: bool,
    alarm: Option<(Instant, tauri::async_runtime::JoinHandle<()>)>,
    pending: Option<(Reason, Vec<Rect>)>,
    held: Option<String>,
    hovered: bool,
    focused: bool,
    watching: bool,
    request: u64,
    mode: DesktopMode,
    visit: Option<Visit>,
    scheduled: bool,
    reduced: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    mode: &'static str,
    #[serde(flatten)]
    pose: logic::Pose,
    rest: Rest,
    centre: Point,
    scale: f64,
    edge: Point,
    hit: Point,
    gait: Option<logic::Gait>,
    splash: bool,
    size: Point,
    pad: f64,
    offset: Point,
    bubble: Option<[f64; 4]>,
    anchor: Point,
    velocity: Point,
    impact: f64,
}

impl Visit {
    fn seat(&self) -> Option<&str> {
        self.drop.seat().or_else(|| self.aside.as_ref()?.seat.as_deref())
    }

    fn finish_return(&mut self) {
        if !self.aside.as_ref().is_some_and(|a| a.returning) { return; }
        let aside = self.aside.take().unwrap();
        if let Some(bar) = crate::dock::pet_bars().iter().find(|b| Some(&b.label) == aside.seat.as_ref()) {
            self.drop.sit(&self.screens.world, bar);
        }
    }

    fn frame(&self, mode: DesktopMode) -> Frame {
        let (mut centre, size) = self.drop.body();
        if self.trip.is_some() { centre = self.drop.floor_point(&self.screens.world); }
        let scale = self.screens.world.display(centre).scale;
        let overlay = mode == DesktopMode::Layer && self.drag.is_some();
        let bubble = (self.approval && size == PET && !self.drop.moving() && self.drag.is_none())
            .then(|| logic::approval_rect(self.screens.world.display(centre), centre));
        let offset = if overlay {
            std::array::from_fn(|i| centre[i] - size[i] / 2.0 - PAD)
        } else {
            bubble.map_or([0.0; 2], |r| std::array::from_fn(|i| (-r[i] - PAD).max(0.0)))
        };
        Frame {
            mode: mode.as_str(),
            pose: self.drop.pose(),
            rest: if self.idle() { self.routine.rest } else { Rest::Awake },
            centre,
            scale,
            edge: self.screens.world.contact(centre, size),
            hit: self.drop.hit,
            gait: self.drop.gait(),
            splash: self.drop.splash.is_some(),
            size,
            pad: PAD,
            offset,
            anchor: std::array::from_fn(|i| (self.drop.pos[i] - centre[i]) / scale),
            bubble,
            velocity: self.drop.velocity.map(|v| v / scale),
            impact: self.drop.impact,
        }
    }

    fn place(&mut self, win: &WebviewWindow, mode: DesktopMode) {
        let frame = self.frame(mode);
        let (centre, size, scale) = (frame.centre, frame.size, frame.scale);
        // Only the Windows and Linux windows below take the body's size.
        #[cfg_attr(target_os = "macos", allow(unused_variables))]
        let [w, h] = size;
        let origin = frame.offset.map(|v| v + PAD);
        let [x, y]: Point = std::array::from_fn(|i| centre[i] - (size[i] / 2.0 + origin[i]) * scale);
        let card = frame.bubble.map(|[a, b, w, h]| [origin[0] + a, origin[1] + b, w, h]);
        let pass = self.drop.travelling();
        let resize = self.sized != Some((size, scale, pass, frame.bubble));
        let overlay = mode == DesktopMode::Layer && self.drag.is_some();
        if overlay {
            self.sized = None;
            self.origin = None;
        } else {
            if let Some([left, top]) = logic::changed_origin(&mut self.origin, [x, y]) {
                if mode == DesktopMode::Layer {
                    platform::set_layer_margins(win, left.into(), top.into());
                } else {
                    let _ = win.set_position(PhysicalPosition::new(left, top));
                }
            }
            if resize {
                let outer: Point = std::array::from_fn(|i| {
                    let body = origin[i] + size[i] + PAD;
                    card.map_or(body, |r| body.max(r[i] + r[i + 2]).ceil())
                });
                if mode == DesktopMode::Layer {
                    let _ = win.set_size(tauri::LogicalSize::new(outer[0], outer[1]));
                } else {
                    let [pw, ph] = outer.map(|v| (v * scale).round() as u32);
                    let _ = win.set_size(PhysicalSize::new(pw, ph));
                }
                self.sized = Some((size, scale, pass, frame.bubble));
            }
        }
        #[cfg(target_os = "linux")]
        if resize || overlay {
            let body = if pass { [0.0; 4] } else { [origin[0], origin[1], w, h] };
            platform::set_pet_input_region(win, body, card);
        }
        #[cfg(windows)]
        {
            let resting = (!self.drop.moving() || self.drop.resizing()) && self.drag.is_none();
            let clip = resting.then(|| self.drop.seat().is_some());
            if clip != self.clipped || resize {
                let pixels = |r: [f64; 4]| r.map(|v| (v * scale).round() as i32);
                let rect = pixels([origin[0], origin[1], w, h]);
                platform::pet_rest_region(win, resting.then_some(rect), (clip == Some(true)).then_some(scale), card.map(pixels));
                self.clipped = clip;
            }
            let body = Rect { x: x + origin[0] * scale, y: y + origin[1] * scale, w: w * scale, h: h * scale };
            let ignore = pass || (!resting && self.drag.is_none() && !platform::cursor_physical().is_some_and(|p| body.contains(p)));
            if self.ignoring != Some(ignore) {
                self.ignoring = Some(ignore);
                let _ = win.set_ignore_cursor_events(ignore);
            }
        }
        let _ = win.emit_to(LABEL, "pet-frame", frame);
    }

    // On X11 the page has global coordinates. A layer surface covers its
    // display for the drag so client positions there are absolute too.
    fn drag_to(&mut self, point: Point, absolute: bool, ms: f64) {
        let Some(drag) = self.drag.as_mut() else { return };
        let world = &self.screens.world;
        let pointer = if absolute { point } else { std::array::from_fn(|i| drag.pointer[i] + point[i]) };
        let scale = world.display(pointer).scale;
        let pos = std::array::from_fn(|i| pointer[i] - drag.grab[i] * scale);
        // A change of scale moves the grabbed point on the panel. Only the
        // hand's movement should count towards a throw.
        drag.samples.push(ms, pointer);
        self.drop.hold(world, pos);
        self.drop.velocity = drag.samples.velocity(scale);
    }

    fn release(&mut self, win: &WebviewWindow, mode: DesktopMode, cancel: bool) -> Step {
        let drag = self.drag.take().unwrap();
        if mode == DesktopMode::Layer {
            platform::set_layer_overlay(win, false);
        }
        let world = &self.screens.world;
        if cancel {
            self.drop.hold(world, drag.start);
            // An inward-growing panel may have started far from its pet.
            if self.drop.expanded() { self.drop.pos = drag.start; }
            return self.drop.stop();
        }
        let scale = world.display(self.drop.pos).scale;
        let velocity = drag.samples.velocity(scale);
        self.routine.released(Instant::now(), velocity, scale);
        self.screens.world.bars = crate::dock::pet_bars();
        self.drop.release(&self.screens.world, velocity)
    }
}

pub fn setup(app: &AppHandle) {
    let mut mode = platform::desktop_mode();
    if mode != DesktopMode::Off {
        match desktop::floating_window(app, LABEL, PET[0] + 2.0 * PAD, PET[1] + 2.0 * PAD) {
            Some(win) if platform::prepare_desktop_window(&win, mode) => {
                platform::set_activating(&win, false);
                let handle = app.clone();
                win.on_window_event(move |event| {
                    // The page can defer dismissal during a decision or native drag.
                    if let tauri::WindowEvent::Focused(false) = event {
                        let _ = handle.emit_to(LABEL, "pet-blur", ());
                    }
                });
            }
            Some(win) => {
                let _ = win.destroy();
                mode = DesktopMode::Off;
            }
            None => mode = DesktopMode::Off,
        }
    }
    let roaming = app.state::<crate::Shared>().settings.lock().unwrap().pet_wander;
    app.manage(Mutex::new(Pet {
        roaming, alarm: None, pending: None,
        mode, visit: None, scheduled: false, reduced: false,
        held: None, hovered: false, focused: false, watching: false, request: 0,
    }));
}

fn remember(app: &AppHandle, spot: PetSpot) {
    let shared = app.state::<crate::Shared>();
    let mut settings = shared.settings.lock().unwrap();
    if settings.pet_spot.as_ref() == Some(&spot) { return; }
    settings.pet_spot = Some(spot);
    if let Err(err) = settings::save(&settings) {
        crate::log::line(format!("could not save the pet's spot: {err}"));
    }
}

fn unavailable(app: &AppHandle) {
    use crate::notify::{self, Notification, Target};
    notify::show(app, Notification {
        id: notify::next_id("pet"),
        source: "ciel".into(),
        app: "Ciel".into(),
        title: crate::i18n::t("The pet is unavailable on this desktop."),
        body: String::new(),
        icon: None,
        at: chrono::Utc::now().timestamp_millis() as f64,
        tag: Some("pet".into()),
        buttons: Vec::new(),
        until: None,
        time: None,
    }, Target::None);
}

// The panel window can be 320 px tall with just a 32 px island drawn in
// it. Start at the drawn shape. A hidden island opens to its compact size.
fn island_bottom(app: &AppHandle) -> f64 {
    let shared = app.state::<crate::Shared>();
    let compact = if shared.settings.lock().unwrap().island_shape == "sky" { 40.0 } else { 32.0 };
    let height = shared.gate.rect.lock().unwrap().h;
    height.max(compact)
}

impl Pet {
    #[cfg(target_os = "linux")]
    fn sync_alt(&mut self) {
        let visit = self.visit.as_ref();
        if self.hovered && visit.is_some_and(|v| !v.drop.expanded()) { return; }
        self.watching = false;
        let waiting = visit.and_then(|v| v.aside.as_ref()).is_some_and(|a| !a.returning);
        platform::stop_pet_alt(waiting);
    }

    fn sync_focus(&mut self, win: &WebviewWindow) {
        #[cfg(target_os = "linux")]
        self.sync_alt();
        let open = self.visit.as_ref().is_some_and(|v| v.drop.expanded());
        if open == self.focused { return; }
        self.focused = open;
        platform::set_activating(win, open);
        if open {
            let _ = win.set_focus();
        } else if win.is_focused().unwrap_or(false) {
            // On a real focus-out the user already chose another window.
            platform::give_focus_back();
        }
    }

    fn sync_hold(&mut self) {
        let seat = self.visit.as_ref().filter(|v| !v.perched).and_then(Visit::seat);
        if self.held.as_deref() == seat { return; }
        crate::dock::pet_hold(seat);
        self.held = seat.map(str::to_owned);
    }

    fn hide(&mut self, app: &AppHandle, win: &WebviewWindow) {
        let Some(visit) = self.visit.take() else { return };
        self.cancel_plan();
        self.hovered = false;
        self.sync_focus(win);
        self.sync_hold();
        if self.mode == DesktopMode::Layer && visit.drag.is_some() {
            platform::set_layer_overlay(win, false);
        }
        if desktop::PARK {
            let (x, y) = desktop::PARKED;
            let _ = win.set_position(PhysicalPosition::new(x as i32, y as i32));
        } else {
            let _ = win.hide();
        }
        let _ = win.emit_to(LABEL, "pet-frame", None::<Frame>);
        set_detached(app, false);
    }

    fn update(&mut self, app: &AppHandle, win: &WebviewWindow, step: Step) {
        let Some(visit) = self.visit.as_mut() else { return };
        let step = visit.drop.resolve_throw(&visit.screens.world, step, self.reduced);
        if step == Step::Hidden || (step == Step::Home && self.reduced) {
            self.hide(app, win);
            if !self.reduced {
                let _ = app.emit_to(island::WINDOW_LABEL, "pet-cue", "blink");
            }
            return;
        }
        if step == Step::Home {
            if self.mode == DesktopMode::Layer && visit.drag.is_some() {
                platform::set_layer_overlay(win, false);
            }
            visit.drag = None;
            visit.aside = None;
            visit.trip = None;
            visit.perched = false;
            visit.drop.go_home(visit.screens.world.neck(island_bottom(app)));
        }
        let automatic = if step == Step::Rest {
            visit.finish_return();
            visit.finish_outing()
        } else { None };
        self.sync_hold();
        let visit = self.visit.as_mut().unwrap();
        if let Some(cue) = visit.drop.cue().filter(|_| !self.reduced) {
            let _ = app.emit_to(island::WINDOW_LABEL, "pet-cue", cue);
        }
        if step == Step::Rest && !self.reduced && !visit.drop.expanded() {
            // Logical displacement from the top centre of the island window.
            // Its page knows where the eyes are within the current panel.
            let home = visit.screens.world.home;
            let scale = home.w / desktop::logic::HOME_ZONE_W;
            let [x, y] = visit.drop.body().0;
            let target = [(x - home.center().0) / scale, (y - home.y) / scale];
            let _ = app.emit_to(island::WINDOW_LABEL, "pet-landed", target);
            // One sample on landing. Layer surfaces use local hover coordinates.
            let pointer = automatic.or_else(|| {
                if self.mode == DesktopMode::Layer || (self.mode == DesktopMode::Window && !platform::sees_clicks_outside()) {
                    return None;
                }
                win.cursor_position().ok().map(|p| [p.x, p.y])
            });
            if let Some([px, py]) = pointer {
                let scale = visit.screens.world.display([x, y]).scale;
                let _ = win.emit_to(LABEL, "pet-look", [(px - x) / scale, (py - y) / scale]);
            }
        }
        visit.place(win, self.mode);
        if step == Step::Rest && automatic.is_none() && visit.aside.is_none() && visit.seat().is_none() {
            remember(app, visit.screens.spot(self.mode, visit.drop.pos));
        }
        let moving = visit.drop.moving() || (self.mode == DesktopMode::Poll && visit.drag.is_some());
        self.sync_focus(win);
        if moving { self.schedule(app); }
        self.plan(app);
    }

    fn schedule(&mut self, app: &AppHandle) {
        if self.scheduled { return; }
        self.scheduled = true;
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(TICK_MS)).await;
            let app = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                let Some(win) = app.get_webview_window(LABEL) else { return };
                app.state::<Mutex<Pet>>().lock().unwrap().tick(&app, &win);
            });
        });
    }

    /// One outstanding tick at most. A new drag or a trip home can take
    /// over a throw between any two ticks, without an old landing after it.
    fn tick(&mut self, app: &AppHandle, win: &WebviewWindow) {
        self.scheduled = false;
        let Some(visit) = self.visit.as_mut() else { return };
        let step = if let Some(drag) = &visit.drag {
            if self.mode != DesktopMode::Poll { return; }
            let ms = drag.elapsed + drag.since.elapsed().as_secs_f64() * 1000.0;
            let before = (visit.drop.pos, visit.drop.velocity);
            if let Some(cursor) = platform::cursor_physical() {
                visit.drag_to(cursor.into(), true, ms);
            }
            if !platform::left_button_down() {
                visit.release(win, self.mode, false)
            } else if before == (visit.drop.pos, visit.drop.velocity) {
                // Windows still needs to see the release, but a stationary
                // hand needn't move the window or wake the canvas.
                return self.schedule(app);
            } else {
                Step::Moving
            }
        } else if visit.drop.moving() {
            if visit.drop.pose().state == logic::State::Thrown {
                visit.screens.world.bars = crate::dock::pet_bars();
            }
            visit.drop.tick(&visit.screens.world)
        } else {
            return;
        };
        self.update(app, win, step);
    }
}

#[tauri::command]
pub fn pet_toggle(app: AppHandle, reduced_motion: bool, home: Option<bool>) {
    let state = app.state::<Mutex<Pet>>();
    let mut pet = state.lock().unwrap();
    let Some(win) = app.get_webview_window(LABEL) else { return unavailable(&app) };
    pet.reduced = reduced_motion;
    pet.cancel_plan();
    if home == Some(true) || !app.state::<crate::Shared>().settings.lock().unwrap().pet_enabled() {
        if pet.visit.is_some() { pet.update(&app, &win, Step::Home); }
        return;
    }
    if let Some(visit) = pet.visit.as_mut().filter(|v| v.drop.pose().state != logic::State::Home) {
        visit.routine.wake(Instant::now());
        let request = pet.request;
        drop(pet);
        platform::pet_pointer_once(app, request);
        return;
    }
    let Some(screens) = Screens::read(&app, &win, pet.mode) else { return unavailable(&app) };
    let saved = app.state::<crate::Shared>().settings.lock().unwrap().pet_spot.clone();
    let target = screens.restore(pet.mode, saved.as_ref());
    let drop = if reduced_motion {
        Drop::at(target)
    } else {
        Drop::arrive(screens.world.neck(island_bottom(&app)), target)
    };
    pet.visit = Some(Visit {
        routine: Routine::new(Instant::now()), trip: None, perched: false,
        drop,
        screens,
        drag: None,
        aside: None,
        sized: None,
        origin: None,
        approval: false,
        #[cfg(windows)]
        clipped: None,
        #[cfg(windows)]
        ignoring: None,
    });
    pet.update(&app, &win, if reduced_motion { Step::Rest } else { Step::Moving });
    if !desktop::PARK { let _ = win.show(); }
    let _ = win.set_always_on_top(true);
    set_detached(&app, true);
}

fn set_detached(app: &AppHandle, detached: bool) {
    let shared = app.state::<crate::Shared>();
    shared.gate.detached.store(detached, std::sync::atomic::Ordering::Relaxed);
    let screen = shared.settings.lock().unwrap().screen.clone();
    island::apply_geometry(app, &screen, &shared.gate);
    let _ = app.emit_to(island::WINDOW_LABEL, "pet-visible", detached);
}

// A delayed Shell reply cannot interrupt a newer call or pickup.
pub fn called(app: &AppHandle, request: u64, pointer: Option<Point>) {
    let Some(win) = app.get_webview_window(LABEL) else { return };
    let state = app.state::<Mutex<Pet>>();
    let mut pet = state.lock().unwrap();
    if request != pet.request { return; }
    if let Some((reason, blocked)) = pet.pending.take() {
        return pet.start_outing(app, &win, reason, pointer, &blocked);
    }
    let (mode, reduced) = (pet.mode, pet.reduced);
    let Some(visit) = pet.visit.as_mut() else { return };
    if visit.drop.pose().state == logic::State::Home { return; }
    if mode == DesktopMode::Layer && visit.drag.is_some() { platform::set_layer_overlay(&win, false); }
    visit.drag = None;
    visit.aside = None;
    if let Some(screens) = Screens::read(app, &win, mode) { visit.screens = screens; }
    visit.trip = None;
    visit.perched = false;
    visit.drop.finish_birth();
    // With no trustworthy global position, keep the original shortcut home.
    let step = pointer.map_or(Step::Home, |p| visit.drop.come(&visit.screens.world, p, reduced));
    pet.update(app, &win, step);
}

#[tauri::command]
pub fn pet_hover(app: AppHandle, over: bool) {
    let state = app.state::<Mutex<Pet>>();
    let mut pet = state.lock().unwrap();
    pet.hovered = over && pet.visit.as_ref().is_some_and(|v| !v.drop.expanded());
    #[cfg(target_os = "linux")]
    if !pet.hovered { return pet.sync_alt(); }
    if pet.hovered && !pet.watching {
        pet.watching = true;
        drop(pet);
        platform::watch_pet_alt(app);
    }
}

#[cfg(target_os = "linux")]
pub fn no_alt(app: &AppHandle) {
    app.state::<Mutex<Pet>>().lock().unwrap().watching = false;
}

// The pet moving out from under the pointer produces a leave. Keep just
// enough of the gesture alive to hear Alt up, including mid-stride.
pub fn alt_sample(app: &AppHandle, down: bool) -> bool {
    let state = app.state::<Mutex<Pet>>();
    let mut pet = state.lock().unwrap();
    let (hovered, reduced) = (pet.hovered, pet.reduced);
    let Some(visit) = pet.visit.as_mut() else {
        pet.watching = false;
        return false;
    };
    let mut step = None;
    if down && hovered && !visit.approval && !visit.drop.expanded()
        && visit.aside.is_none() && !visit.drop.moving() && visit.drag.is_none()
    {
        let origin = visit.drop.pos;
        let seat = visit.drop.seat().map(str::to_owned);
        let (result, edge) = visit.drop.sidestep(&visit.screens.world, None, reduced);
        visit.aside = Some(Aside { origin, edge, returning: false, seat });
        step = Some(result);
    } else if !down {
        if let Some(aside) = visit.aside.as_mut().filter(|a| !a.returning) {
            aside.returning = true;
            step = Some(visit.drop.sidestep(&visit.screens.world, Some((aside.origin, aside.edge)), reduced).0);
        }
    }
    pet.watching = (hovered && !visit.drop.expanded()) || visit.aside.as_ref().is_some_and(|a| !a.returning);
    if let Some(step) = step {
        if let Some(win) = app.get_webview_window(LABEL) { pet.update(app, &win, step); }
    }
    pet.watching
}

/// The island already hears about display changes. Follow the saved spot
/// without waking the pet to look for monitors of his own.
pub fn screens_changed(app: &AppHandle) {
    let state = app.state::<Mutex<Pet>>();
    let mut pet = state.lock().unwrap();
    let mode = pet.mode;
    let Some(visit) = pet.visit.as_mut() else { return };
    let Some(win) = app.get_webview_window(LABEL) else { return };
    let Some(screens) = Screens::read(app, &win, mode) else { return };
    if visit.screens.world.displays == screens.world.displays && visit.screens.ids == screens.ids {
        visit.screens.world.home = screens.world.home;
        return;
    }
    let spot = visit.screens.spot(mode, visit.drop.pos);
    let target = screens.restore(mode, Some(&spot));
    let expanded = visit.drop.expanded();
    if mode == DesktopMode::Layer && visit.drag.is_some() {
        platform::set_layer_overlay(&win, false);
    }
    visit.drag = None;
    visit.screens = screens;
    if visit.seat().is_some() {
        drop(pet);
        dock_changed(app);
        return;
    }
    visit.aside = None;
    if visit.drop.pose().state == logic::State::Home {
        visit.drop.go_home(visit.screens.world.neck(island_bottom(app)));
        return;
    }
    visit.trip = None;
    visit.perched = false;
    visit.drop = Drop::at(target);
    if expanded { visit.drop.set_panel(&visit.screens.world, true, true); }
    visit.place(&win, mode);
    #[cfg(target_os = "linux")]
    pet.sync_alt();
    pet.cancel_plan();
    pet.plan(app);
}

/// Placement, fullscreen and shutdown are already events in the dock. No
/// polling while perched. Refresh work areas after a strut disappears.
pub fn dock_changed(app: &AppHandle) {
    let state = app.state::<Mutex<Pet>>();
    let mut pet = state.lock().unwrap();
    let (mode, reduced) = (pet.mode, pet.reduced);
    if pet.pending.is_some() { pet.cancel_plan(); }
    let Some(visit) = pet.visit.as_mut() else { return };
    let Some(win) = app.get_webview_window(LABEL) else { return };
    // A dock disappearing can mean a new fullscreen window. Do not
    // continue an automatic route chosen for the old work areas.
    if visit.trip.is_some() {
        visit.stop_outing();
        visit.place(&win, mode);
    }
    let Some(label) = visit.seat() else { return pet.plan(app) };
    let bars = crate::dock::pet_bars();
    let bar = bars.iter().find(|b| b.label == label && !(visit.perched && crate::dock::pet_auto_hide()));
    if let Some(screens) = Screens::read(app, &win, mode) { visit.screens = screens; }
    let step = if let Some(bar) = bar {
        if visit.aside.is_some() { return; }
        visit.drop.sit(&visit.screens.world, bar)
    } else {
        visit.aside = None;
        let stay = visit.perched || visit.drop.expanded() || visit.routine.rest == Rest::Sleep;
        visit.perched = false;
        if stay {
            visit.drop.stay(&visit.screens.world)
        } else {
            visit.drop.hop_off(&visit.screens.world, reduced)
        }
    };
    pet.update(app, &win, step);
}

/// The page may have missed the first frame while it was loading.
#[tauri::command]
pub fn pet_frame(app: AppHandle, reduced_motion: bool) -> Option<Frame> {
    let state = app.state::<Mutex<Pet>>();
    let mut pet = state.lock().unwrap();
    pet.reduced = reduced_motion;
    if reduced_motion {
        if let Some(visit) = pet.visit.as_mut().filter(|v| v.drop.moving()) {
            let win = app.get_webview_window(LABEL)?;
            if visit.drop.pose().state == logic::State::Home {
                pet.hide(&app, &win);
                return None;
            }
            visit.drop.finish_birth();
            if visit.trip.as_ref().is_some_and(|trip| trip.reason == Reason::Stroll) {
                visit.stop_outing();
            }
            visit.drop.finish_walk();
            if visit.drop.resizing() {
                visit.drop.set_panel(&visit.screens.world, visit.drop.expanded(), true);
            }
            let step = if visit.drop.moving() { Step::Moving } else { Step::Rest };
            pet.update(&app, &win, step);
        }
    }
    pet.plan(&app);
    pet.visit.as_ref().map(|v| v.frame(pet.mode))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase { Start, Move, End, Cancel }

#[tauri::command]
pub fn pet_pointer(app: AppHandle, phase: Phase, point: Point, absolute: bool, ms: f64) {
    let Some(win) = app.get_webview_window(LABEL) else { return };
    let state = app.state::<Mutex<Pet>>();
    let mut pet = state.lock().unwrap();
    let mode = pet.mode;
    if matches!(phase, Phase::Start) { pet.cancel_plan(); }
    let Some(visit) = pet.visit.as_mut() else { return };
    if visit.drop.travelling() || visit.drop.resizing() { return; }
    let step = match phase {
        Phase::Start => {
            visit.routine.wake(Instant::now());
            visit.trip = None;
            visit.perched = false;
            visit.aside = None;
            if let Some(screens) = Screens::read(&app, &win, mode) { visit.screens = screens; }
            let start = visit.drop.body().0;
            let scale = visit.screens.world.display(start).scale;
            let pointer = std::array::from_fn(|i| start[i] + point[i] * scale);
            let mut samples = Samples::default();
            samples.push(0.0, pointer);
            visit.drag = Some(Drag { start: visit.drop.pos, pointer, grab: point, samples, since: Instant::now(), elapsed: ms });
            visit.drop.hold(&visit.screens.world, start);
            if mode == DesktopMode::Layer { platform::set_layer_overlay(&win, true); }
            Step::Moving
        }
        Phase::Move | Phase::End | Phase::Cancel => {
            if visit.drag.is_none() { return; }
            let cancel = matches!(phase, Phase::Cancel);
            if mode != DesktopMode::Poll { visit.drag_to(point, absolute, ms); }
            if matches!(phase, Phase::Move) {
                Step::Moving
            } else {
                visit.release(&win, mode, cancel)
            }
        }
    };
    pet.update(&app, &win, step);
}

#[tauri::command]
pub fn pet_approval(app: AppHandle, shown: bool) {
    let Some(win) = app.get_webview_window(LABEL) else { return };
    let state = app.state::<Mutex<Pet>>();
    let mut pet = state.lock().unwrap();
    let mode = pet.mode;
    let Some(visit) = pet.visit.as_mut() else { return };
    if visit.approval == shown { return; }
    visit.approval = shown;
    if visit.drop.body().1 == PET { visit.place(&win, mode); }
}

#[tauri::command]
pub fn pet_panel(app: AppHandle, open: bool) {
    let Some(win) = app.get_webview_window(LABEL) else { return };
    let state = app.state::<Mutex<Pet>>();
    let mut pet = state.lock().unwrap();
    let reduced = pet.reduced;
    let Some(visit) = pet.visit.as_mut() else { return };
    if visit.drag.is_some() || visit.drop.travelling() || visit.drop.expanded() == open { return; }
    visit.aside = None;
    visit.trip = None;
    visit.routine.wake(Instant::now());
    let step = visit.drop.set_panel(&visit.screens.world, open, reduced);
    pet.cancel_plan();
    pet.update(&app, &win, step);
}
