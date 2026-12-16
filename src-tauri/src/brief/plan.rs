// What the day holds in Eudes, the user's plan app, read from its plain files.
//
// Eudes owns them, and its AGENTS.md is the contract: Ciel reads plan.json,
// summary.json and the day files, and never writes any of them. Its scores
// are read from summary.json, never worked out here. The one file Ciel adds
// to is feed.jsonl (mod.rs), a line per brief. data/settings.json holds a
// private token: it is never opened, and every file here is opened by name.
//
// Which actions are on a day follows the app's own rules (app/ui/app.js,
// `entryFor`): the schedule, the action's from/until, a holiday's reduced
// list, a monthly window that closes once ticked, a weekly count. A schedule
// this doesn't know is left off the list rather than guessed.

use std::path::{Path, PathBuf};

use chrono::{Datelike, Duration, NaiveDate};
use serde_json::Value;

/// The folder that holds plan.json: `<Eudes>/data`, or the folder itself.
pub fn data_dir(folder: &Path) -> PathBuf {
    let data = folder.join("data");
    if data.join("plan.json").is_file() || !folder.join("plan.json").is_file() {
        data
    } else {
        folder.to_path_buf()
    }
}

fn read_json(path: &Path) -> Result<Value, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let bytes = bytes.strip_prefix("\u{feff}".as_bytes()).unwrap_or(&bytes);
    serde_json::from_slice(bytes).map_err(|e| e.to_string())
}

fn date_of(value: &Value) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(value.as_str()?.trim(), "%Y-%m-%d").ok()
}

fn text(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string()
}

fn ymd(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

/// ISO weekday: Monday 1 … Sunday 7.
pub fn iso_dow(date: NaiveDate) -> u32 {
    date.weekday().number_from_monday()
}

// ── The day files ─────────────────────────────────────────────────────────────

/// What Ciel reads of the day files: how often each action was ticked, and
/// an exception Claude approved.
pub trait Days {
    fn progress(&self, date: NaiveDate, id: &str) -> f64;
    fn exception(&self, date: NaiveDate) -> Option<String>;
}

/// The day files in `data/days`, read as they are asked for.
pub struct DayFiles {
    dir: PathBuf,
    cache: std::cell::RefCell<std::collections::HashMap<NaiveDate, Option<Value>>>,
}

impl DayFiles {
    pub fn new(data: &Path) -> Self {
        DayFiles { dir: data.join("days"), cache: Default::default() }
    }

    fn file(&self, date: NaiveDate) -> Option<Value> {
        self.cache
            .borrow_mut()
            .entry(date)
            .or_insert_with(|| read_json(&self.dir.join(format!("{}.json", ymd(date)))).ok())
            .clone()
    }
}

impl Days for DayFiles {
    fn progress(&self, date: NaiveDate, id: &str) -> f64 {
        let Some(file) = self.file(date) else { return 0.0 };
        match file.get("progress").and_then(|p| p.get(id)) {
            Some(Value::Bool(true)) => 1.0,
            Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
            Some(Value::String(s)) => s.trim().parse().unwrap_or(0.0),
            _ => 0.0,
        }
    }

    fn exception(&self, date: NaiveDate) -> Option<String> {
        let file = self.file(date)?;
        let e = file.get("exception")?;
        // Only one Claude approved counts (AGENTS.md).
        if text(e, "approved_by").is_empty() {
            return None;
        }
        let note = text(e, "note");
        Some(if note.is_empty() { text(e, "type") } else { note })
    }
}

// ── plan.json ─────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub enum Schedule {
    Daily,
    Days(Vec<u32>),
    Nth { week: u32, dow: u32 },
    Monthly { day: u32 },
    Once(Option<NaiveDate>),
    Weekly { count: f64 },
    /// A rule, never on the list; or a type this doesn't know.
    Never,
}

impl Schedule {
    fn of(value: Option<&Value>) -> Schedule {
        let Some(s) = value else { return Schedule::Never };
        let n = |key: &str| s.get(key).and_then(Value::as_f64);
        match s.get("type").and_then(Value::as_str).unwrap_or("none") {
            "daily" => Schedule::Daily,
            "days" => Schedule::Days(s.get("days").and_then(Value::as_array).map(|d| d.iter().filter_map(Value::as_u64).map(|d| d as u32).collect()).unwrap_or_default()),
            "nth" => match (n("week"), n("dow")) {
                (Some(week), Some(dow)) => Schedule::Nth { week: week as u32, dow: dow as u32 },
                _ => Schedule::Never,
            },
            "monthly" => Schedule::Monthly { day: n("day").unwrap_or(1.0).clamp(1.0, 31.0) as u32 },
            "once" => Schedule::Once(s.get("date").and_then(date_of)),
            "weekly" => Schedule::Weekly { count: n("count").unwrap_or(1.0).max(1.0) },
            _ => Schedule::Never,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Action {
    pub id: String,
    pub title: String,
    /// "HH:MM", or none for "any time".
    pub time: Option<String>,
    pub minutes: u32,
    /// The day is missed without it.
    pub core: bool,
    /// On the reduced list of a holiday.
    pub holiday: bool,
    pub from: Option<NaiveDate>,
    pub until: Option<NaiveDate>,
    pub schedule: Schedule,
    /// How many ticks make it done on a day (the app's `target`).
    pub target: f64,
}

#[derive(Debug, Clone)]
pub struct Block {
    pub title: String,
    pub detail: String,
    pub start: String,
    pub end: String,
    pub days: Vec<u32>,
    pub kind: String,
    pub from: Option<NaiveDate>,
    pub until: Option<NaiveDate>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Milestone {
    pub title: String,
    pub due: NaiveDate,
}

#[derive(Debug, Clone, Default)]
pub struct Plan {
    /// Day 1 of the plan.
    pub count_from: Option<NaiveDate>,
    /// The first day Eudes scores (the rehearsal began before count_from).
    pub scored_from: Option<NaiveDate>,
    pub actions: Vec<Action>,
    pub blocks: Vec<Block>,
    /// Not done yet.
    pub milestones: Vec<Milestone>,
    pub holidays: Vec<(NaiveDate, String)>,
}

pub fn parse_plan(root: &Value) -> Plan {
    let list = |key: &str| root.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    let time = |v: &Value, key: &str| {
        let t = text(v, key);
        (t.len() == 5 && t.as_bytes()[2] == b':').then_some(t)
    };
    let mut actions = Vec::new();
    for pillar in list("pillars") {
        for a in pillar.get("actions").and_then(Value::as_array).into_iter().flatten() {
            let title = text(a, "title");
            if title.is_empty() {
                continue;
            }
            actions.push(Action {
                id: text(a, "id"),
                title,
                time: time(a, "time"),
                minutes: a.get("minutes").and_then(Value::as_u64).unwrap_or(0) as u32,
                core: a.get("core").and_then(Value::as_bool).unwrap_or(false),
                holiday: a.get("holiday").and_then(Value::as_bool).unwrap_or(false),
                from: a.get("from").and_then(date_of),
                until: a.get("until").and_then(date_of),
                schedule: Schedule::of(a.get("schedule")),
                target: a.get("target").and_then(Value::as_f64).filter(|t| *t >= 1.0).unwrap_or(1.0),
            });
        }
    }
    let blocks = list("blocks")
        .iter()
        .filter_map(|b| {
            Some(Block {
                title: text(b, "title"),
                detail: text(b, "detail"),
                start: time(b, "start")?,
                end: time(b, "end")?,
                days: b.get("days").and_then(Value::as_array).map(|d| d.iter().filter_map(Value::as_u64).map(|d| d as u32).collect()).unwrap_or_default(),
                kind: text(b, "kind"),
                from: b.get("from").and_then(date_of),
                until: b.get("until").and_then(date_of),
            })
        })
        .collect();
    let milestones = list("milestones")
        .iter()
        .filter(|m| m.get("done").is_none_or(|d| d.is_null() || d == &Value::Bool(false)))
        .filter_map(|m| Some(Milestone { title: text(m, "title"), due: m.get("due").and_then(date_of)? }))
        .filter(|m| !m.title.is_empty())
        .collect();
    let holidays = list("holidays").iter().filter_map(|h| Some((h.get("date").and_then(date_of)?, text(h, "title")))).collect();
    let count_from = root.get("count_from").and_then(date_of);
    Plan {
        count_from,
        scored_from: root.get("rehearsal_from").and_then(date_of).or(count_from),
        actions,
        blocks,
        milestones,
        holidays,
    }
}

pub fn read_plan(data: &Path) -> Result<Plan, String> {
    read_json(&data.join("plan.json")).map(|v| parse_plan(&v))
}

// ── Which actions are on a day ────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct Item {
    pub title: String,
    pub time: Option<String>,
    pub minutes: u32,
    pub core: bool,
    /// For a monthly or weekly one: until when, or how many are left.
    pub due: Option<Due>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Due {
    /// The last day of a monthly window.
    Today,
    /// A monthly window that closes on that day.
    By(NaiveDate),
    /// A weekly count: this many left.
    LeftThisWeek(f64),
}

fn inside(a: &Action, day: NaiveDate) -> bool {
    a.from.is_none_or(|f| day >= f) && a.until.is_none_or(|u| day <= u)
}

/// The app's `appliesFixed`: the schedules tied to a date.
fn fixed(a: &Action, day: NaiveDate) -> bool {
    match &a.schedule {
        Schedule::Daily => true,
        Schedule::Days(days) => days.contains(&iso_dow(day)),
        // The Nth such weekday: week = floor((day - 1) / 7) + 1.
        Schedule::Nth { week, dow } => iso_dow(day) == *dow && (day.day() - 1) / 7 + 1 == *week,
        Schedule::Once(date) => *date == Some(day),
        _ => false,
    }
}

fn done_on(a: &Action, day: NaiveDate, days: &dyn Days) -> bool {
    days.progress(day, &a.id) >= a.target
}

fn last_day_of_month(year: i32, month: u32) -> u32 {
    let (y, m) = if month == 12 { (year + 1, 1) } else { (year, month + 1) };
    NaiveDate::from_ymd_opt(y, m, 1).and_then(|d| d.pred_opt()).map_or(28, |d| d.day())
}

/// The monthly window that holds `day`: seven days from day N of the month
/// (or the month's last day, for a short one); none when `day` is outside.
fn monthly_window(n: u32, day: NaiveDate) -> Option<(NaiveDate, NaiveDate)> {
    let start_for = |year: i32, month: u32| NaiveDate::from_ymd_opt(year, month, n.min(last_day_of_month(year, month)));
    let mut start = start_for(day.year(), day.month())?;
    if day < start {
        let (y, m) = if day.month() == 1 { (day.year() - 1, 12) } else { (day.year(), day.month() - 1) };
        start = start_for(y, m)?;
    }
    let end = start + Duration::days(6);
    (day <= end).then_some((start, end))
}

/// The day's list, by time, as the app shows it.
pub fn items_for(plan: &Plan, day: NaiveDate, days: &dyn Days) -> Vec<Item> {
    let holiday = plan.holidays.iter().any(|(d, _)| *d == day);
    let mut out: Vec<Item> = Vec::new();
    for a in &plan.actions {
        if !inside(a, day) || (holiday && !a.holiday) {
            continue;
        }
        let due = match &a.schedule {
            Schedule::Monthly { day: n } => {
                let Some((start, end)) = monthly_window(*n, day) else { continue };
                // Ticked earlier in its window: off the list until next month.
                let mut x = start;
                let mut before = false;
                while x < day {
                    before |= done_on(a, x, days);
                    x += Duration::days(1);
                }
                if before {
                    continue;
                }
                Some(if day == end { Due::Today } else { Due::By(end) })
            }
            Schedule::Weekly { count } => {
                let monday = day - Duration::days(iso_dow(day) as i64 - 1);
                let mut before = 0.0;
                let mut x = monday;
                while x < day {
                    before += days.progress(x, &a.id);
                    x += Duration::days(1);
                }
                let left = (count - before).max(0.0);
                if left <= 0.0 && days.progress(day, &a.id) <= 0.0 {
                    continue;
                }
                Some(Due::LeftThisWeek(left))
            }
            _ if fixed(a, day) => None,
            _ => continue,
        };
        out.push(Item { title: a.title.clone(), time: a.time.clone(), minutes: a.minutes, core: a.core, due });
    }
    // Untimed ones last, as the app sorts them ("99").
    out.sort_by(|x, y| x.time.as_deref().unwrap_or("99").cmp(y.time.as_deref().unwrap_or("99")));
    out
}

/// The fixed blocks of the day: on a holiday only sleep and FIFA stay.
pub fn blocks_for(plan: &Plan, day: NaiveDate) -> Vec<Block> {
    let holiday = plan.holidays.iter().any(|(d, _)| *d == day);
    let dow = iso_dow(day);
    let mut out: Vec<Block> = plan
        .blocks
        .iter()
        .filter(|b| !(holiday && !matches!(b.kind.as_str(), "sleep" | "reset")))
        .filter(|b| b.days.contains(&dow) && b.from.is_none_or(|f| day >= f) && b.until.is_none_or(|u| day <= u))
        .cloned()
        .collect();
    out.sort_by(|a, b| a.start.cmp(&b.start));
    out
}

/// When the user gets off the morning bus: the end of the first block before
/// noon that speaks of a bus.
pub fn off_the_bus(blocks: &[Block]) -> Option<String> {
    blocks
        .iter()
        .find(|b| b.start.as_str() < "12:00" && (b.title.to_lowercase().contains("bus") || b.detail.to_lowercase().contains("bus")))
        .map(|b| b.end.clone())
}

// ── summary.json ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct DayScore {
    pub date: NaiveDate,
    /// "kept", "missed", "excused", "open", "out", "future"…
    pub status: String,
    pub fifa_earned: Option<bool>,
}

#[derive(Debug, Clone, Default)]
pub struct Scores {
    pub as_of: Option<NaiveDate>,
    pub streak: Option<u64>,
    pub post_mortem_owed_for: Option<NaiveDate>,
    pub days: Vec<DayScore>,
}

impl Scores {
    pub fn day(&self, date: NaiveDate) -> Option<&DayScore> {
        self.days.iter().find(|d| d.date == date)
    }

    /// The numbers were written today or yesterday.
    pub fn fresh(&self, today: NaiveDate) -> bool {
        self.as_of.is_some_and(|d| d == today || d == today - Duration::days(1))
    }
}

pub fn parse_scores(root: &Value) -> Scores {
    Scores {
        as_of: root.get("as_of").and_then(date_of),
        streak: root.get("streak").and_then(Value::as_u64),
        post_mortem_owed_for: root.get("post_mortem_owed_for").and_then(date_of),
        days: root
            .get("days")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|d| {
                Some(DayScore { date: d.get("date").and_then(date_of)?, status: text(d, "status"), fifa_earned: d.get("fifa_earned").and_then(Value::as_bool) })
            })
            .collect(),
    }
}

pub fn read_scores(data: &Path) -> Result<Scores, String> {
    read_json(&data.join("summary.json")).map(|v| parse_scores(&v))
}

/// Whether FIFA is earned today, as Eudes says it: today's own line when
/// Eudes wrote one; otherwise from how it scored yesterday (kept or excused,
/// and no post-mortem owed). None when Eudes hasn't said.
pub fn fifa_earned(scores: &Scores, plan: &Plan, today: NaiveDate) -> Option<bool> {
    if let Some(earned) = scores.day(today).and_then(|d| d.fifa_earned) {
        return Some(earned);
    }
    let yesterday = today - Duration::days(1);
    if plan.scored_from.is_some_and(|from| yesterday < from) {
        // Nothing before the plan to keep.
        return Some(true);
    }
    match scores.day(yesterday).map(|d| d.status.as_str()) {
        Some("kept" | "excused") => Some(scores.post_mortem_owed_for.is_none()),
        Some("missed") => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::HashMap;

    #[derive(Default)]
    struct Ticks(HashMap<(NaiveDate, String), f64>, HashMap<NaiveDate, String>);

    impl Days for Ticks {
        fn progress(&self, date: NaiveDate, id: &str) -> f64 {
            self.0.get(&(date, id.to_string())).copied().unwrap_or(0.0)
        }
        fn exception(&self, date: NaiveDate) -> Option<String> {
            self.1.get(&date).cloned()
        }
    }

    fn d(y: i32, m: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, day).unwrap()
    }

    fn plan() -> Plan {
        parse_plan(&json!({
            "count_from": "2026-11-29",
            "rehearsal_from": "2026-11-29",
            "centre": { "title": "STABLE" },
            "pillars": [
                { "id": "mind", "actions": [
                    { "id": "md-deep", "title": "Deep work: build", "time": "05:45", "minutes": 60, "core": true, "holiday": true, "schedule": { "type": "days", "days": [1, 3, 5] } },
                    { "id": "md-close", "title": "Close the day", "time": "22:20", "minutes": 10, "core": true, "holiday": true, "schedule": { "type": "daily" } },
                    { "id": "md-p1", "title": "A rule", "schedule": { "type": "none" } },
                    { "id": "md-odd", "title": "Something new", "schedule": { "type": "fortnightly" } }
                ]},
                { "id": "ah", "actions": [
                    { "id": "ah-plan", "title": "Plan the day + numbers", "time": "07:40", "minutes": 20, "schedule": { "type": "days", "days": [1, 2, 3, 4, 5] } },
                    { "id": "ah-sunday", "title": "Sunday build block", "time": "10:30", "schedule": { "type": "days", "days": [7] } }
                ]},
                { "id": "money", "actions": [
                    { "id": "mn-save", "title": "Save 20% of pay", "minutes": 5, "schedule": { "type": "monthly", "day": 1 } },
                    { "id": "mn-cap", "title": "Set the cost cap", "time": "15:10", "schedule": { "type": "once", "date": "2026-12-06" } },
                    { "id": "mn-month", "title": "Money review", "time": "14:40", "schedule": { "type": "nth", "week": 1, "dow": 7 } }
                ]},
                { "id": "skills", "actions": [
                    { "id": "sk-class", "title": "Evening class", "time": "17:00", "until": "2027-01-15", "schedule": { "type": "days", "days": [1, 2] } },
                    { "id": "sk-exam", "title": "Exam revision", "time": "15:30", "from": "2027-01-04", "until": "2027-01-15", "schedule": { "type": "days", "days": [1, 2, 5] } },
                    { "id": "bd-runs", "title": "Runs", "schedule": { "type": "weekly", "count": 3 } }
                ]}
            ],
            "blocks": [
                { "id": "b-ready", "title": "Get ready, bus", "start": "06:45", "end": "07:40", "days": [1, 2, 3, 4, 5], "kind": "life" },
                { "id": "b-work", "title": "Office", "start": "08:00", "end": "17:00", "days": [1, 2, 3, 4, 5], "kind": "work" },
                { "id": "b-fifa-thu", "title": "FIFA (earned)", "start": "20:30", "end": "21:30", "days": [4], "kind": "reset" },
                { "id": "b-fifa-fri", "title": "FIFA (earned)", "start": "20:30", "end": "21:30", "days": [5], "kind": "reset" }
            ],
            "milestones": [
                { "title": "First video", "due": "2026-12-06", "done": null },
                { "title": "Shoes", "due": "2026-12-31", "done": null },
                { "title": "Done one", "due": "2026-12-01", "done": "2026-11-30" }
            ],
            "holidays": [{ "date": "2027-01-01", "title": "New Year's Day" }]
        }))
    }

    fn titles(items: &[Item]) -> Vec<&str> {
        items.iter().map(|i| i.title.as_str()).collect()
    }

    #[test]
    fn a_weekday_list_follows_the_schedules_by_time() {
        let plan = plan();
        let ticks = Ticks::default();
        // Monday 30 November 2026.
        let monday = items_for(&plan, d(2026, 11, 30), &ticks);
        assert_eq!(titles(&monday), ["Deep work: build", "Plan the day + numbers", "Evening class", "Close the day", "Runs"]);
        assert!(monday[0].core && !monday[1].core);
        // Tuesday 1 December: the monthly window opens; no deep work.
        let tuesday = items_for(&plan, d(2026, 12, 1), &ticks);
        assert_eq!(titles(&tuesday), ["Plan the day + numbers", "Evening class", "Close the day", "Save 20% of pay", "Runs"]);
        assert_eq!(tuesday[3].due, Some(Due::By(d(2026, 12, 7))));
        // Rules and schedules this doesn't know are never on a list.
        assert!(!titles(&monday).contains(&"A rule") && !titles(&monday).contains(&"Something new"));
    }

    #[test]
    fn a_sunday_and_a_holiday_have_their_own_lists() {
        let plan = plan();
        let ticks = Ticks::default();
        // Sunday 6 December: the first Sunday, and the once-only item.
        let sunday = items_for(&plan, d(2026, 12, 6), &ticks);
        assert_eq!(titles(&sunday), ["Sunday build block", "Money review", "Set the cost cap", "Close the day", "Save 20% of pay", "Runs"]);
        assert_eq!(sunday[4].due, Some(Due::By(d(2026, 12, 7))));
        // Sunday 13 December: the second; the monthly window has closed.
        assert_eq!(titles(&items_for(&plan, d(2026, 12, 13), &ticks)), ["Sunday build block", "Close the day", "Runs"]);
        // New Year's Day, a Friday: only the holiday list, and no bus or work.
        let holiday = items_for(&plan, d(2027, 1, 1), &ticks);
        assert_eq!(titles(&holiday), ["Deep work: build", "Close the day"]);
        let blocks = blocks_for(&plan, d(2027, 1, 1));
        assert_eq!(blocks.iter().map(|b| b.kind.as_str()).collect::<Vec<_>>(), ["reset"]);
        assert_eq!(off_the_bus(&blocks), None);
        assert_eq!(off_the_bus(&blocks_for(&plan, d(2027, 1, 4))).as_deref(), Some("07:40"));
    }

    #[test]
    fn from_and_until_bound_an_action() {
        let plan = plan();
        let ticks = Ticks::default();
        let jan_4 = titles(&items_for(&plan, d(2027, 1, 4), &ticks)).join("|");
        assert!(jan_4.contains("Exam revision") && jan_4.contains("Evening class"));
        let jan_18 = titles(&items_for(&plan, d(2027, 1, 18), &ticks)).join("|");
        assert!(!jan_18.contains("Exam revision") && !jan_18.contains("Evening class"));
    }

    #[test]
    fn a_monthly_action_ticked_in_its_window_leaves_the_list_and_a_weekly_one_counts_down() {
        let plan = plan();
        let mut ticks = Ticks::default();
        ticks.0.insert((d(2026, 12, 2), "mn-save".into()), 1.0);
        assert!(titles(&items_for(&plan, d(2026, 12, 2), &ticks)).contains(&"Save 20% of pay"), "ticked today: still shown");
        assert!(!titles(&items_for(&plan, d(2026, 12, 3), &ticks)).contains(&"Save 20% of pay"));
        // On its last day it is due today.
        let last = items_for(&plan, d(2026, 12, 7), &Ticks::default());
        assert_eq!(last.iter().find(|i| i.title.starts_with("Save")).and_then(|i| i.due.clone()), Some(Due::Today));
        // A short month: the window opens on its last day.
        assert_eq!(monthly_window(31, d(2027, 2, 28)), Some((d(2027, 2, 28), d(2027, 3, 6))));
        // Weekly: three a week, two done by Wednesday.
        ticks.0.insert((d(2026, 11, 30), "bd-runs".into()), 1.0);
        ticks.0.insert((d(2026, 12, 1), "bd-runs".into()), 1.0);
        let wednesday = items_for(&plan, d(2026, 12, 2), &ticks);
        assert_eq!(wednesday.iter().find(|i| i.title == "Runs").and_then(|i| i.due.clone()), Some(Due::LeftThisWeek(1.0)));
        ticks.0.insert((d(2026, 12, 2), "bd-runs".into()), 1.0);
        assert!(!titles(&items_for(&plan, d(2026, 12, 3), &ticks)).contains(&"Runs"));
    }

    #[test]
    fn milestones_and_the_start_of_the_plan_are_read() {
        let plan = plan();
        assert_eq!(plan.count_from, Some(d(2026, 11, 29)));
        assert_eq!(plan.milestones.iter().map(|m| m.title.as_str()).collect::<Vec<_>>(), ["First video", "Shoes"]);
    }

    #[test]
    fn fifa_is_earned_as_eudes_scores_it() {
        let plan = plan();
        let scores = parse_scores(&json!({
            "as_of": "2026-12-03",
            "post_mortem_owed_for": null,
            "streak": 2,
            "days": [
                { "date": "2026-12-01", "status": "missed", "fifa_earned": true },
                { "date": "2026-12-02", "status": "kept", "fifa_earned": false },
                { "date": "2026-12-03", "status": "open", "fifa_earned": true }
            ]
        }));
        assert_eq!(scores.streak, Some(2));
        // Today's own line wins.
        assert_eq!(fifa_earned(&scores, &plan, d(2026, 12, 3)), Some(true));
        // No line for today: from yesterday's status.
        assert_eq!(fifa_earned(&scores, &plan, d(2026, 12, 2)), Some(false), "Tuesday 1st was missed");
        let mut owed = scores.clone();
        owed.days.retain(|d| d.date != NaiveDate::from_ymd_opt(2026, 12, 3).unwrap());
        assert_eq!(fifa_earned(&owed, &plan, d(2026, 12, 3)), Some(true), "Wednesday was kept");
        owed.post_mortem_owed_for = Some(d(2026, 12, 1));
        assert_eq!(fifa_earned(&owed, &plan, d(2026, 12, 3)), Some(false), "a post-mortem is owed");
        // Yesterday not scored at all: Eudes hasn't said.
        assert_eq!(fifa_earned(&Scores::default(), &plan, d(2026, 12, 10)), None);
        // Before the plan, nothing to keep.
        assert_eq!(fifa_earned(&Scores::default(), &plan, d(2026, 11, 29)), Some(true));
        assert!(scores.fresh(d(2026, 12, 4)) && scores.fresh(d(2026, 12, 3)) && !scores.fresh(d(2026, 12, 5)));
    }
}
