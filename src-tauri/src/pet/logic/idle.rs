use serde::Serialize;
use std::time::{Duration, Instant};

const QUIET: Duration = Duration::from_secs(10 * 60);
const PARK: Duration = Duration::from_secs(30 * 60);

#[derive(Clone, Copy, PartialEq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Rest { Awake, Sit, Look, Yawn, Sleep }

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Reason { Stroll, Approval }

/// The next wake-up is either a walk or bedtime. Activity postpones bedtime
/// without continually restarting a walk's countdown.
pub struct Routine {
    bedtime: Instant,
    parked_until: Instant,
    stroll: Option<Instant>,
    pub rest: Rest,
    pub waiting: Option<String>,
    pub seek: bool,
}

impl Routine {
    pub fn new(now: Instant) -> Self {
        Self {
            bedtime: now + QUIET, parked_until: now, stroll: None, rest: Rest::Awake,
            waiting: None, seek: false,
        }
    }

    pub fn wake(&mut self, now: Instant) {
        self.bedtime = now + QUIET;
        self.rest = Rest::Awake;
    }

    pub fn activity(&mut self, now: Instant, waiting: Option<String>) {
        self.wake(now);
        if self.waiting != waiting {
            self.seek = waiting.is_some();
            self.waiting = waiting;
        }
    }

    pub fn released(&mut self, now: Instant, velocity: super::Point, scale: f64) {
        self.wake(now);
        self.parked_until = if super::is_throw(velocity, scale) { now } else { now + PARK };
        self.stroll = None;
    }

    pub fn deadline(&mut self, now: Instant, idle: bool, strolls: bool, roll: impl FnOnce() -> u32) -> Option<Instant> {
        if !idle || !strolls || self.waiting.is_some() { self.stroll = None; }
        if !idle || self.rest == Rest::Sleep { return None; }
        if !strolls || self.waiting.is_some() { return Some(self.bedtime); }
        let next = self.stroll.get_or_insert_with(|| {
            let pause = Duration::from_secs(60 + u64::from(roll() % 181));
            (now + pause).max(self.parked_until)
        });
        Some((*next).min(self.bedtime))
    }

    pub fn ring(&mut self, now: Instant) -> bool {
        self.stroll = None;
        if now >= self.bedtime {
            self.rest = Rest::Sleep;
            return false;
        }
        now >= self.parked_until && self.waiting.is_none()
    }

    pub fn pause(&mut self, roll: u32) {
        self.rest = match roll % 3 { 0 => Rest::Sit, 1 => Rest::Look, _ => Rest::Yawn };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_deadline_until_sleep_then_nothing_until_activity() {
        let start = Instant::now();
        let mut r = Routine::new(start);
        assert_eq!(r.deadline(start, true, true, || 180), Some(start + Duration::from_secs(240)));
        let activity = start + Duration::from_secs(30);
        r.wake(activity);
        assert_eq!(r.deadline(activity, true, true, || panic!()), Some(start + Duration::from_secs(240)));
        assert!(r.ring(start + Duration::from_secs(240)));
        let late = activity + QUIET - Duration::from_secs(10);
        assert_eq!(r.deadline(late, true, true, || 0), Some(activity + QUIET));
        assert!(!r.ring(activity + QUIET));
        assert_eq!(r.rest, Rest::Sleep);
        assert_eq!(r.deadline(activity + QUIET, true, true, || panic!()), None);
        r.wake(activity + QUIET);
        assert_eq!(r.deadline(activity + QUIET, true, true, || 0), Some(activity + QUIET + Duration::from_secs(60)));
    }

    #[test]
    fn a_drop_parks_for_thirty_minutes_even_across_wakes_but_a_throw_clears_it() {
        let start = Instant::now();
        let mut r = Routine::new(start);
        r.released(start, [900.0, 0.0], 2.0);
        assert_eq!(r.deadline(start, true, true, || 0), Some(start + QUIET));
        assert!(!r.ring(start + QUIET));
        let later = start + Duration::from_secs(25 * 60);
        r.wake(later);
        assert_eq!(r.deadline(later, true, true, || 0), Some(start + PARK));
        assert!(!r.ring(start + PARK - Duration::from_millis(1)));
        assert!(r.ring(start + PARK));
        let next = start + PARK;
        r.released(next, [0.0; 2], 1.0);
        r.released(next, [900.0, 0.0], 1.0);
        assert_eq!(r.deadline(next, true, true, || 0), Some(next + Duration::from_secs(60)));
    }

    #[test]
    fn busy_disarms_and_reduced_motion_or_an_approval_only_keeps_bedtime() {
        let now = Instant::now();
        let mut r = Routine::new(now);
        assert_eq!(r.deadline(now, false, true, || panic!()), None);
        assert_eq!(r.deadline(now, true, false, || panic!()), Some(now + QUIET));
        r.activity(now, Some("A".into()));
        assert!(std::mem::take(&mut r.seek));
        r.activity(now, Some("A".into()));
        assert!(!r.seek);
        assert_eq!(r.deadline(now, true, true, || panic!()), Some(now + QUIET));
        r.activity(now, Some("B".into()));
        assert!(r.seek);
        r.activity(now, None);
        assert!(!r.seek);
    }
}
