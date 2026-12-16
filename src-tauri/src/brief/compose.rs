// The voice brief's words, section by section: written for the ear, in
// short sentences, from what the files say and nothing else. The news is
// written elsewhere (news.rs); these are the opening, the day, the money and
// the close.

use chrono::{Datelike, Duration, NaiveDate};

use super::plan::{self, Days, Due, Plan, Scores};
use super::words;
use crate::finance::{Expense, FinanceSettings};

/// "deep work, build at a quarter to six".
fn with_time(item: &plan::Item) -> String {
    let title = words::title(&item.title);
    match item.time.as_deref().and_then(words::at) {
        Some(at) => format!("{title} {at}"),
        None => title,
    }
}

/// A sentence whose first letter is a capital.
fn sentence(text: String) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => text,
    }
}

fn minutes_of(hm: &str) -> Option<i64> {
    let (h, m) = hm.split_once(':')?;
    Some(h.parse::<i64>().ok()? * 60 + m.parse::<i64>().ok()?)
}

// ── The opening ───────────────────────────────────────────────────────────────

/// Two sentences: the date and the plan's day, then the streak. Before them,
/// plainly, a post-mortem owed or yesterday missed.
pub fn opening(date: NaiveDate, plan: Option<&Plan>, scores: Result<&Scores, &str>) -> Vec<String> {
    let mut lines = Vec::new();
    let yesterday = date - Duration::days(1);
    if let Ok(s) = scores {
        if let Some(owed) = s.post_mortem_owed_for {
            lines.push(format!("You owe a post-mortem for {}, and FIFA stays locked until it's written.", words::past_day(owed, date)));
        } else if s.day(yesterday).is_some_and(|d| d.status == "missed") {
            lines.push("Yesterday was not kept.".into());
        }
    }
    let start = plan.and_then(|p| p.count_from);
    let day = match start {
        Some(start) if date >= start => format!(", day {} of the plan", (date - start).num_days() + 1),
        Some(start) if date + Duration::days(1) == start => ", and the plan starts tomorrow".into(),
        Some(start) => format!(", and the plan starts {}", words::day_near(start, date)),
        None => String::new(),
    };
    lines.push(format!("Good morning, it's {}{day}.", words::date(date)));
    match scores {
        _ if start.is_some_and(|s| date < s) => lines.push("Nothing is scored before then.".into()),
        Ok(s) => {
            let kept = s.day(yesterday).is_some_and(|d| d.status == "kept");
            lines.push(match s.streak {
                None => "The streak isn't in Eudes' summary.".to_string(),
                Some(n) => {
                    let streak = if n == 0 { "your streak is at zero".to_string() } else { format!("your streak is {}", words::count(n, "day", "days")) };
                    if kept { format!("Yesterday was kept, and {streak}.") } else { sentence(format!("{streak}.")) }
                }
            });
            if !s.fresh(date) {
                lines.push(match s.as_of {
                    Some(as_of) => format!("Eudes last scored {}, so these numbers are stale.", words::past_day(as_of, date)),
                    None => "Eudes hasn't dated its scores, so they may be stale.".into(),
                });
            }
        }
        Err(_) => lines.push("I couldn't read the scores in Eudes this morning.".into()),
    }
    lines
}

// ── Today ─────────────────────────────────────────────────────────────────────

pub struct Today {
    pub lines: Vec<String>,
    /// The one core item that decides the day.
    pub decides: Option<String>,
}

/// The core item that decides today, seen at `now` ("HH:MM"): of those not
/// over yet, the one with the most time still ahead of it; the earliest of
/// equals. Closing the day, ten minutes, only wins when nothing else is left.
fn deciding(items: &[plan::Item], now: &str) -> Option<String> {
    let now = minutes_of(now).unwrap_or(0);
    let left = |i: &plan::Item| match i.time.as_deref().and_then(minutes_of) {
        Some(start) if start >= now => i.minutes as i64,
        Some(start) => (start + i.minutes as i64 - now).max(0),
        None => i.minutes as i64,
    };
    let core: Vec<&plan::Item> = items.iter().filter(|i| i.core).collect();
    let best = core.iter().filter(|i| left(i) > 0).max_by(|a, b| left(a).cmp(&left(b)).then(b.time.cmp(&a.time))).or_else(|| core.last())?;
    Some(sentence(format!("what decides today: {}.", with_time(best))))
}

/// About a minute: the core items with their times, the first thing off the
/// bus, the rest in a sentence, FIFA, and the milestones near or overdue.
pub fn today(date: NaiveDate, now: &str, plan: &Plan, days: &dyn Days, scores: Option<&Scores>) -> Today {
    let mut lines = Vec::new();
    if let Some((_, title)) = plan.holidays.iter().find(|(d, _)| *d == date) {
        let name = if title.is_empty() { String::new() } else { format!(", {title}") };
        lines.push(format!("It's a holiday{name}, so only the holiday list runs."));
    }
    if let Some(note) = days.exception(date) {
        lines.push(format!("Today is excused: {}.", note.trim_end_matches('.')));
    }
    let items = plan::items_for(plan, date, days);
    if items.is_empty() {
        lines.push("Nothing is on today's list.".into());
    }
    let core: Vec<String> = items.iter().filter(|i| i.core).map(with_time).collect();
    if !core.is_empty() {
        lines.push(format!("Core today: {}.", words::list(&core)));
    } else if !items.is_empty() {
        lines.push("Nothing on today's list is core.".into());
    }
    let blocks = plan::blocks_for(plan, date);
    let bus = plan::off_the_bus(&blocks).and_then(|end| {
        let first = items.iter().find(|i| i.time.as_deref().is_some_and(|t| t >= end.as_str()))?;
        Some((end, first.title.clone()))
    });
    if let Some((end, title)) = &bus {
        if let Some(time) = words::time(end) {
            lines.push(format!("First thing off the bus, at {time}: {}.", words::title(title)));
        }
    }
    let rest: Vec<String> = items
        .iter()
        .filter(|i| !i.core && i.due.is_none() && bus.as_ref().is_none_or(|(_, t)| *t != i.title))
        .map(|i| words::title(&i.title))
        .collect();
    if !rest.is_empty() {
        let named = if rest.len() > 8 {
            let mut named = rest[..7].to_vec();
            named.push(format!("{} more", words::number((rest.len() - 7) as u64)));
            named
        } else {
            rest
        };
        lines.push(format!("Also on the list: {}.", words::list(&named)));
    }
    for item in items.iter().filter(|i| i.due.is_some()) {
        let title = sentence(words::title(&item.title));
        lines.push(match &item.due {
            Some(Due::Today) => format!("{title} is due today."),
            Some(Due::By(end)) => format!("{title} is due by {}.", words::day_near(*end, date).trim_start_matches("on ")),
            Some(Due::LeftThisWeek(left)) => format!("{title}: {} left this week.", words::number(*left as u64)),
            None => continue,
        });
    }
    let fifa: Vec<String> = blocks.iter().filter(|b| b.kind == "reset").map(|b| b.start.clone()).collect();
    if !fifa.is_empty() {
        let when = words::at_times(&fifa);
        lines.push(match scores.and_then(|s| plan::fifa_earned(s, plan, date)) {
            Some(true) => format!("FIFA {when} is earned."),
            Some(false) if scores.is_some_and(|s| s.post_mortem_owed_for.is_some()) => format!("FIFA {when} is locked until the post-mortem is written."),
            Some(false) => format!("FIFA {when} is locked: yesterday wasn't kept."),
            None => format!("Eudes hasn't scored yesterday yet, so FIFA {when} isn't earned until it does."),
        });
    }
    let soon: Vec<String> = plan
        .milestones
        .iter()
        .filter(|m| m.due >= date && m.due <= date + Duration::days(7))
        .map(|m| format!("{}, {}", words::title(&m.title), words::day_near(m.due, date)))
        .collect();
    match soon.as_slice() {
        [] => {}
        [one] => lines.push(format!("Milestone due this week: {one}.")),
        many => lines.push(format!("Milestones due this week: {}.", many.join("; "))),
    }
    let late: Vec<String> = plan.milestones.iter().filter(|m| m.due < date).map(|m| words::title(&m.title)).collect();
    match late.len() {
        0 => {}
        1 => lines.push(format!("Overdue: {}.", late[0])),
        n if n <= 3 => lines.push(format!("Overdue: {}.", words::list(&late))),
        n => lines.push(format!("Overdue: {}, and {} more.", late[..3].join(", "), words::number((n - 3) as u64))),
    }
    Today { lines, decides: deciding(&items, now) }
}

// ── Money ─────────────────────────────────────────────────────────────────────

fn date_of(e: &Expense) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(&e.date, "%Y-%m-%d").ok()
}

fn last_day(date: NaiveDate) -> NaiveDate {
    let (y, m) = if date.month() == 12 { (date.year() + 1, 1) } else { (date.year(), date.month() + 1) };
    NaiveDate::from_ymd_opt(y, m, 1).and_then(|d| d.pred_opt()).unwrap_or(date)
}

/// Two sentences: this month against the budget and what is left a day, then
/// whether yesterday was logged. Nothing before `tracking_from` counts.
pub fn money(date: NaiveDate, finance: Result<&(FinanceSettings, Vec<Expense>), &str>) -> Vec<String> {
    let Ok((settings, expenses)) = finance else {
        return vec!["I couldn't read the Finance app's files this morning.".into()];
    };
    let cur = words::currency(&settings.base_currency);
    let budget = (settings.monthly_budget > 0.0).then_some(settings.monthly_budget);
    let tracking = settings.tracking_from.as_deref().and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok());
    if let Some(from) = tracking.filter(|from| *from > date) {
        let against = budget.map(|b| format!(", against a budget of {} {cur} a month", words::amount(b))).unwrap_or_default();
        return vec![format!("Spending tracking starts {}{against}.", words::day_near(from, date)), "Nothing before then is counted.".into()];
    }
    let month_start = NaiveDate::from_ymd_opt(date.year(), date.month(), 1).unwrap_or(date);
    let from = tracking.map_or(month_start, |t| t.max(month_start));
    let spent: f64 = expenses
        .iter()
        .filter(|e| date_of(e).is_some_and(|d| d >= from && d <= date))
        .filter_map(|e| settings.rate(&e.currency).map(|r| e.amount * r))
        .sum();
    let days_left = (last_day(date) - date).num_days() + 1;
    let mut lines = vec![match budget {
        Some(b) if spent <= 0.0 => format!(
            "Nothing is spent yet this month against your {} {cur} budget: about {} a day for the {} left.",
            words::amount(b),
            words::amount(b / days_left as f64),
            words::count(days_left as u64, "day", "days")
        ),
        Some(b) if spent <= b => format!(
            "This month you've spent {} {cur} of your {} budget, which leaves about {} a day for the {} left.",
            words::amount(spent),
            words::amount(b),
            words::amount((b - spent) / days_left as f64),
            words::count(days_left as u64, "day", "days")
        ),
        Some(b) => format!("This month you've spent {} {cur}, {} over your {} budget.", words::amount(spent), words::amount(spent - b), words::amount(b)),
        None => format!("This month you've spent {} {cur}.", words::amount(spent)),
    }];
    let yesterday = date - Duration::days(1);
    if tracking.is_some_and(|t| yesterday < t) {
        lines.push("Tracking started today, so yesterday isn't counted.".into());
    } else {
        let logged = expenses.iter().filter(|e| date_of(e) == Some(yesterday)).count();
        lines.push(match logged {
            0 => "Nothing logged yesterday.".into(),
            n => format!("Yesterday has {} in Finance.", words::count(n as u64, "entry", "entries")),
        });
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::brief::plan::parse_plan;
    use serde_json::json;

    struct NoTicks;
    impl Days for NoTicks {
        fn progress(&self, _: NaiveDate, _: &str) -> f64 {
            0.0
        }
        fn exception(&self, _: NaiveDate) -> Option<String> {
            None
        }
    }

    fn d(y: i32, m: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, day).unwrap()
    }

    fn plan() -> Plan {
        parse_plan(&json!({
            "count_from": "2026-11-29",
            "pillars": [{ "id": "p", "actions": [
                { "id": "md-deep", "title": "Deep work: build", "time": "05:45", "minutes": 60, "core": true, "holiday": true, "schedule": { "type": "days", "days": [1, 3, 5] } },
                { "id": "ah-plan", "title": "Plan the day + numbers", "time": "07:40", "minutes": 20, "schedule": { "type": "days", "days": [1, 2, 3, 4, 5] } },
                { "id": "ay-pipe", "title": "One business a day", "time": "13:00", "minutes": 40, "core": true, "schedule": { "type": "days", "days": [1, 2, 3, 4, 5] } },
                { "id": "ah-mon", "title": "Team planning meeting", "time": "19:00", "minutes": 90, "core": true, "schedule": { "type": "days", "days": [1] } },
                { "id": "md-close", "title": "Close the day", "time": "22:20", "minutes": 10, "core": true, "holiday": true, "schedule": { "type": "daily" } },
                { "id": "mn-log", "title": "Log expenses", "time": "22:20", "minutes": 5, "holiday": true, "schedule": { "type": "daily" } },
                { "id": "mn-save", "title": "Save 20% of pay (~500 TL)", "schedule": { "type": "monthly", "day": 1 } }
            ]}],
            "blocks": [
                { "title": "Get ready, bus", "start": "06:45", "end": "07:40", "days": [1, 2, 3, 4, 5], "kind": "life" },
                { "title": "FIFA (earned)", "start": "20:30", "end": "21:30", "days": [4], "kind": "reset" }
            ],
            "milestones": [{ "title": "First face-to-camera video published", "due": "2026-12-06" }, { "title": "Old one", "due": "2026-11-20" }],
            "holidays": [{ "date": "2027-01-01", "title": "New Year's Day" }]
        }))
    }

    fn scores(value: serde_json::Value) -> Scores {
        plan::parse_scores(&value)
    }

    #[test]
    fn the_opening_says_a_miss_first_then_the_day_and_the_streak() {
        let plan = plan();
        let missed = scores(json!({ "as_of": "2026-12-01", "streak": 0, "days": [{ "date": "2026-11-30", "status": "missed" }] }));
        assert_eq!(
            opening(d(2026, 12, 1), Some(&plan), Ok(&missed)),
            ["Yesterday was not kept.", "Good morning, it's Tuesday the 1st of December, day 3 of the plan.", "Your streak is at zero."]
        );
        let owed = scores(json!({ "as_of": "2026-12-02", "streak": 0, "post_mortem_owed_for": "2026-11-30" }));
        assert_eq!(opening(d(2026, 12, 2), Some(&plan), Ok(&owed))[0], "You owe a post-mortem for Monday, and FIFA stays locked until it's written.");
        let kept = scores(json!({ "as_of": "2026-12-03", "streak": 3, "days": [{ "date": "2026-12-02", "status": "kept" }] }));
        assert_eq!(opening(d(2026, 12, 3), Some(&plan), Ok(&kept))[1], "Yesterday was kept, and your streak is three days.");
        // Numbers from three days ago are stale, and said so.
        assert_eq!(opening(d(2026, 12, 6), Some(&plan), Ok(&kept))[2], "Eudes last scored Thursday, so these numbers are stale.");
        // The day before the plan starts.
        assert_eq!(
            opening(d(2026, 11, 28), Some(&plan), Ok(&Scores::default())),
            ["Good morning, it's Saturday the 28th of November, and the plan starts tomorrow.", "Nothing is scored before then."]
        );
        assert_eq!(opening(d(2026, 12, 3), Some(&plan), Err("gone"))[1], "I couldn't read the scores in Eudes this morning.");
        let no_streak = scores(json!({ "as_of": "2026-12-03" }));
        assert_eq!(opening(d(2026, 12, 3), Some(&plan), Ok(&no_streak))[1], "The streak isn't in Eudes' summary.");
    }

    #[test]
    fn today_gives_the_core_items_the_bus_the_rest_fifa_and_milestones() {
        let plan = plan();
        // Monday 30 November, at 06:40.
        let monday = today(d(2026, 11, 30), "06:40", &plan, &NoTicks, Some(&Scores::default()));
        assert_eq!(
            monday.lines,
            [
                "Core today: deep work, build at a quarter to six, one business a day at one this afternoon, team planning meeting at seven tonight and close the day at twenty past ten tonight.",
                "First thing off the bus, at twenty to eight: plan the day and numbers.",
                "Also on the list: log expenses.",
                "Milestone due this week: first face-to-camera video published, on Sunday.",
                "Overdue: old one.",
            ]
        );
        assert_eq!(monday.decides.as_deref(), Some("What decides today: team planning meeting at seven tonight."));
        // Thursday 3 December: FIFA tonight, earned as Eudes says.
        let earned = scores(json!({ "as_of": "2026-12-03", "days": [{ "date": "2026-12-03", "status": "open", "fifa_earned": true }] }));
        let thursday = today(d(2026, 12, 3), "06:40", &plan, &NoTicks, Some(&earned));
        assert!(thursday.lines.contains(&"FIFA at half past eight tonight is earned.".to_string()));
        assert!(thursday.lines.contains(&"Save 20% of pay is due by Monday.".to_string()), "{:?}", thursday.lines);
        let unknown = today(d(2026, 12, 3), "06:40", &plan, &NoTicks, Some(&Scores::default()));
        assert!(unknown.lines.contains(&"Eudes hasn't scored yesterday yet, so FIFA at half past eight tonight isn't earned until it does.".to_string()));
        // New Year's Day: the holiday list, no bus.
        let holiday = today(d(2027, 1, 1), "06:40", &plan, &NoTicks, None);
        assert_eq!(holiday.lines[0], "It's a holiday, New Year's Day, so only the holiday list runs.");
        assert_eq!(holiday.lines[1], "Core today: deep work, build at a quarter to six and close the day at twenty past ten tonight.");
        assert!(!holiday.lines.iter().any(|l| l.contains("bus")));
        assert_eq!(holiday.decides.as_deref(), Some("What decides today: close the day at twenty past ten tonight."));
    }

    fn finance(budget: f64, tracking: Option<&str>, expenses: &[(&str, f64, &str)]) -> (FinanceSettings, Vec<Expense>) {
        let mut settings = crate::finance::parse_settings(json!({ "base_currency": "TRY", "monthly_budget": budget, "rates": { "USD": 50.0 } }).to_string().as_bytes());
        settings.tracking_from = tracking.map(String::from);
        let expenses = expenses
            .iter()
            .map(|(date, amount, currency)| Expense { id: String::new(), date: date.to_string(), amount: *amount, currency: currency.to_string(), category: String::new(), note: String::new(), created_at: String::new() })
            .collect();
        (settings, expenses)
    }

    #[test]
    fn money_is_this_month_against_the_budget_from_the_day_tracking_starts() {
        let before = finance(45000.0, Some("2026-12-01"), &[]);
        assert_eq!(money(d(2026, 11, 30), Ok(&before)), ["Spending tracking starts tomorrow, against a budget of 45,000 lira a month.", "Nothing before then is counted."]);
        assert_eq!(money(d(2026, 12, 1), Ok(&before)), ["Nothing is spent yet this month against your 45,000 lira budget: about 1,500 a day for the thirty-one days left.", "Tracking started today, so yesterday isn't counted."]);
        let spent = finance(45000.0, Some("2026-12-01"), &[("2026-11-30", 999.0, "TRY"), ("2026-12-02", 10000.0, "TRY"), ("2026-12-09", 40.0, "USD"), ("2026-12-11", 500.0, "TRY")]);
        // On the 10th: 12,000 spent (the 30 November one is before tracking), 22 days left.
        assert_eq!(money(d(2026, 12, 10), Ok(&spent)), ["This month you've spent 12,000 lira of your 45,000 budget, which leaves about 1,500 a day for the twenty-two days left.", "Yesterday has one entry in Finance."]);
        assert_eq!(money(d(2026, 12, 4), Ok(&spent))[1], "Nothing logged yesterday.");
        let over = finance(10000.0, None, &[("2026-12-02", 12000.0, "TRY")]);
        assert_eq!(money(d(2026, 12, 10), Ok(&over))[0], "This month you've spent 12,000 lira, 2,000 over your 10,000 budget.");
        assert_eq!(money(d(2026, 12, 10), Err("missing")), ["I couldn't read the Finance app's files this morning."]);
    }
}
