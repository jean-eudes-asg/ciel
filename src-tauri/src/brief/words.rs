// The voice brief in words a voice reads well: dates, times and amounts the
// way people say them. Kokoro's English lexicon holds no digits, so what is
// said aloud has every number spelt out (`for_voice`); the transcript keeps
// the digits, which read better.

use chrono::{Datelike, NaiveDate, Weekday};

const MONTHS: [&str; 12] = [
    "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
];
const ONES: [&str; 20] = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen",
    "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
];
const TENS: [&str; 10] = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

pub fn weekday(date: NaiveDate) -> &'static str {
    match date.weekday() {
        Weekday::Mon => "Monday",
        Weekday::Tue => "Tuesday",
        Weekday::Wed => "Wednesday",
        Weekday::Thu => "Thursday",
        Weekday::Fri => "Friday",
        Weekday::Sat => "Saturday",
        Weekday::Sun => "Sunday",
    }
}

/// 1st, 2nd, 3rd, 4th … 11th, 12th, 13th … 21st.
pub fn ordinal(n: u32) -> String {
    let suffix = match (n % 10, n % 100) {
        (_, 11..=13) => "th",
        (1, _) => "st",
        (2, _) => "nd",
        (3, _) => "rd",
        _ => "th",
    };
    format!("{n}{suffix}")
}

/// "Monday the 30th of November".
pub fn date(date: NaiveDate) -> String {
    format!("{} the {} of {}", weekday(date), ordinal(date.day()), MONTHS[date.month0() as usize])
}

/// A day seen from `today`: "today", "tomorrow", "yesterday", "on Friday"
/// within the week either side, else "on Friday the 4th of December".
pub fn day_near(day: NaiveDate, today: NaiveDate) -> String {
    match (day - today).num_days() {
        0 => "today".into(),
        1 => "tomorrow".into(),
        -1 => "yesterday".into(),
        2..=6 => format!("on {}", weekday(day)),
        -6..=-2 => format!("last {}", weekday(day)),
        _ => format!("on {}", date(day)),
    }
}

/// A day gone by, as it is named: "today", "yesterday", "Monday" within the
/// week, else "Monday the 23rd of November".
pub fn past_day(day: NaiveDate, today: NaiveDate) -> String {
    match (today - day).num_days() {
        0 => "today".into(),
        1 => "yesterday".into(),
        2..=6 => weekday(day).into(),
        _ => date(day),
    }
}

/// 0 to 999 in words.
fn hundreds(n: u64) -> String {
    let (h, rest) = (n / 100, n % 100);
    let tail = match rest {
        0 => String::new(),
        1..=19 => ONES[rest as usize].to_string(),
        _ if rest % 10 == 0 => TENS[(rest / 10) as usize].to_string(),
        _ => format!("{}-{}", TENS[(rest / 10) as usize], ONES[(rest % 10) as usize]),
    };
    match (h, tail.is_empty()) {
        (0, true) => "zero".into(),
        (0, false) => tail,
        (_, true) => format!("{} hundred", ONES[h as usize]),
        (_, false) => format!("{} hundred and {tail}", ONES[h as usize]),
    }
}

/// A whole number in words: "twelve thousand four hundred".
pub fn number(n: u64) -> String {
    if n == 0 {
        return "zero".into();
    }
    let mut parts = Vec::new();
    for (scale, name) in [(1_000_000_000_000u64, "trillion"), (1_000_000_000, "billion"), (1_000_000, "million"), (1_000, "thousand"), (1, "")] {
        let group = n / scale % 1000;
        if group == 0 {
            continue;
        }
        let words = hundreds(group);
        parts.push(if name.is_empty() { words } else { format!("{words} {name}") });
    }
    parts.join(" ")
}

/// A year as it is said: "twenty twenty-six", "two thousand and nine".
fn year(n: u64) -> String {
    let (high, low) = (n / 100, n % 100);
    match low {
        0 if n % 1000 == 0 => number(n),
        0 => format!("{} hundred", number(high)),
        1..=9 if high % 10 == 0 => format!("{} and {}", number(n - low), number(low)),
        1..=9 => format!("{} oh {}", number(high), number(low)),
        _ => format!("{} {}", number(high), number(low)),
    }
}

/// An amount rounded for the ear, with its thousands marked: 12,400; 1,900; 60.
pub fn amount(x: f64) -> String {
    let x = x.abs();
    let step = match x {
        x if x < 100.0 => 1.0,
        x if x < 1_000.0 => 10.0,
        x if x < 100_000.0 => 100.0,
        _ => 1_000.0,
    };
    grouped(((x / step).round() * step) as u64)
}

/// 12400 → "12,400".
pub fn grouped(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// What a currency code is called.
pub fn currency(code: &str) -> String {
    match code {
        "TRY" => "lira".into(),
        "USD" => "dollars".into(),
        "EUR" => "euros".into(),
        "GBP" => "pounds".into(),
        "XOF" | "XAF" => "CFA francs".into(),
        other => other.to_string(),
    }
}

/// "HH:MM" said the way people say it: "a quarter to six", "twenty past
/// ten", "half past seven", "seven", "eight oh five", "noon", "midnight".
pub fn time(hm: &str) -> Option<String> {
    let (h, m) = hm.trim().split_once(':')?;
    let (h, m): (u32, u32) = (h.parse().ok()?, m.parse().ok()?);
    if h > 23 || m > 59 {
        return None;
    }
    let twelve = |h: u32| number(match h % 12 { 0 => 12, x => x } as u64);
    Some(match m {
        0 if h == 0 => "midnight".into(),
        0 if h == 12 => "noon".into(),
        0 => twelve(h),
        15 => format!("a quarter past {}", twelve(h)),
        30 => format!("half past {}", twelve(h)),
        45 => format!("a quarter to {}", twelve(h + 1)),
        m if m % 5 == 0 && m < 30 => format!("{} past {}", number(m as u64), twelve(h)),
        m if m % 5 == 0 => format!("{} to {}", number(60 - m as u64), twelve(h + 1)),
        m if m < 10 => format!("{} oh {}", twelve(h), number(m as u64)),
        m => format!("{} {}", twelve(h), number(m as u64)),
    })
}

/// "at a quarter to six", "at one this afternoon", "at seven tonight": the
/// morning needs no word in a morning brief.
pub fn at(hm: &str) -> Option<String> {
    let said = time(hm)?;
    let hour: u32 = hm.trim().split(':').next()?.parse().ok()?;
    let part = match hour {
        _ if said == "noon" || said == "midnight" => "",
        12..=17 => " this afternoon",
        18..=23 => " tonight",
        _ => "",
    };
    Some(format!("at {said}{part}"))
}

/// "a, b and c".
pub fn list(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [init @ .., last] => format!("{} and {last}", init.join(", ")),
    }
}

/// "1 day", "3 days" in words: "one day", "three days".
pub fn count(n: u64, one: &str, many: &str) -> String {
    format!("{} {}", number(n), if n == 1 { one } else { many })
}

/// A title from the plan, ready to sit inside a sentence: "+" and "&" as
/// "and", brackets and their content dropped, a colon as a comma, and the
/// first letter small unless the word is an acronym.
pub fn title(text: &str) -> String {
    let text = times_said(text);
    let mut out = String::new();
    let mut depth = 0;
    for c in text.chars() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = (depth - 1).max(0),
            _ if depth > 0 => {}
            '+' | '&' => out.push_str(" and "),
            ':' | ';' => out.push(','),
            '~' => out.push_str("about "),
            _ => out.push(c),
        }
    }
    let out = out.split_whitespace().collect::<Vec<_>>().join(" ").replace(" ,", ",");
    let out = out.trim_matches([' ', ',', '.']).to_string();
    let first_word: String = out.chars().take_while(|c| c.is_alphabetic()).collect();
    let named = MONTHS.contains(&first_word.as_str()) || ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].contains(&first_word.as_str());
    let mut chars = out.chars();
    match (chars.next(), chars.next()) {
        (Some(first), Some(second)) if first.is_uppercase() && !second.is_uppercase() && !named => {
            first.to_lowercase().chain(out.chars().skip(1)).collect()
        }
        _ => out,
    }
}

/// The times written in `text` ("Asleep 23:00, up 05:30") said, with "at"
/// before them unless a word like "by" or "from" is there already: "Asleep
/// at eleven, up at half past five".
fn times_said(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let digit = |at: usize| chars.get(at).is_some_and(char::is_ascii_digit);
        let starts = digit(i) && (i == 0 || !chars[i - 1].is_alphanumeric());
        let len = if starts && digit(i + 1) && chars.get(i + 2) == Some(&':') { 2 } else if starts && chars.get(i + 1) == Some(&':') { 1 } else { 0 };
        if len > 0 && digit(i + len + 1) && digit(i + len + 2) && !digit(i + len + 3) {
            let hm: String = chars[i..i + len + 3].iter().collect();
            if let Some(said) = time(&format!("{hm:0>5}")) {
                let before = out.trim_end().rsplit(' ').next().unwrap_or_default().to_lowercase();
                if !matches!(before.as_str(), "at" | "by" | "from" | "to" | "until" | "till" | "before" | "after" | "around" | "since") {
                    out.push_str("at ");
                }
                out.push_str(&said);
                i += len + 3;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// Several "HH:MM" of the same day: "at two and at four this afternoon" put
/// as "at two and four this afternoon" when they share the part of the day.
pub fn at_times(times: &[String]) -> String {
    let said: Vec<String> = times.iter().filter_map(|t| at(t)).collect();
    let parts: Vec<&str> = said.iter().map(|s| [" this afternoon", " tonight"].into_iter().find(|p| s.ends_with(p)).unwrap_or("")).collect();
    if said.len() > 1 && parts.iter().all(|p| *p == parts[0]) {
        let bare: Vec<String> = said.iter().map(|s| s.trim_start_matches("at ").trim_end_matches(parts[0]).to_string()).collect();
        return format!("at {}{}", list(&bare), parts[0]);
    }
    list(&said)
}

/// Every number in `text` spelt out, for the voice: "30%" → "thirty percent",
/// "$2,000" → "two thousand dollars", "1.5" → "one point five", "2026" as a
/// year. Letters and punctuation stay as they are.
pub fn for_voice(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len() + 32);
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let money = match c {
            '$' => Some("dollars"),
            '€' => Some("euros"),
            '£' => Some("pounds"),
            _ => None,
        };
        let starts = |at: usize| chars.get(at).is_some_and(|d| d.is_ascii_digit());
        if money.is_some() && starts(i + 1) {
            let (said, next) = read_number(&chars, i + 1);
            out.push_str(&said);
            out.push(' ');
            out.push_str(money.unwrap_or_default());
            i = next;
            continue;
        }
        if c.is_ascii_digit() && !(i > 0 && chars[i - 1].is_alphanumeric()) {
            let (said, next) = read_number(&chars, i);
            out.push_str(&said);
            i = next;
            if chars.get(i) == Some(&'%') {
                out.push_str(" percent");
                i += 1;
            }
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}

/// The number starting at `from`: its words and where it ends. Commas
/// between groups of three are thousands; a point followed by digits is a
/// decimal; a lone four-digit number from 1100 to 2099 is a year.
fn read_number(chars: &[char], from: usize) -> (String, usize) {
    let mut i = from;
    let mut whole = String::new();
    let mut grouped = false;
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_digit() {
            whole.push(c);
            i += 1;
        } else if c == ',' && chars.get(i + 1..i + 4).is_some_and(|g| g.iter().all(char::is_ascii_digit)) && !chars.get(i + 4).is_some_and(char::is_ascii_digit) {
            grouped = true;
            i += 1;
        } else {
            break;
        }
    }
    let mut fraction = String::new();
    if chars.get(i) == Some(&'.') && chars.get(i + 1).is_some_and(char::is_ascii_digit) {
        i += 1;
        while let Some(d) = chars.get(i).filter(|d| d.is_ascii_digit()) {
            fraction.push(*d);
            i += 1;
        }
    }
    let Ok(n) = whole.parse::<u64>() else { return (whole, i) };
    let mut said = if !grouped && fraction.is_empty() && whole.len() == 4 && (1100..2100).contains(&n) { year(n) } else { number(n) };
    if !fraction.is_empty() {
        said.push_str(" point");
        for d in fraction.chars() {
            said.push(' ');
            said.push_str(ONES[d.to_digit(10).unwrap_or(0) as usize]);
        }
    }
    (said, i)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(y: i32, m: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, day).unwrap()
    }

    #[test]
    fn dates_are_said_with_their_weekday_and_ordinal() {
        assert_eq!(date(d(2026, 11, 30)), "Monday the 30th of November");
        assert_eq!(date(d(2027, 1, 1)), "Friday the 1st of January");
        assert_eq!(ordinal(2), "2nd");
        assert_eq!(ordinal(3), "3rd");
        assert_eq!(ordinal(11), "11th");
        assert_eq!(ordinal(12), "12th");
        assert_eq!(ordinal(22), "22nd");
        let today = d(2026, 11, 30);
        assert_eq!(day_near(d(2026, 12, 1), today), "tomorrow");
        assert_eq!(day_near(d(2026, 12, 4), today), "on Friday");
        assert_eq!(day_near(d(2026, 11, 27), today), "last Friday");
        assert_eq!(day_near(d(2026, 12, 25), today), "on Friday the 25th of December");
        assert_eq!(past_day(d(2026, 11, 29), today), "yesterday");
        assert_eq!(past_day(d(2026, 11, 26), today), "Thursday");
        assert_eq!(past_day(d(2026, 11, 2), today), "Monday the 2nd of November");
    }

    #[test]
    fn times_are_said_the_way_people_say_them() {
        for (hm, said) in [
            ("05:45", "a quarter to six"),
            ("07:40", "twenty to eight"),
            ("13:00", "one"),
            ("21:15", "a quarter past nine"),
            ("22:20", "twenty past ten"),
            ("19:30", "half past seven"),
            ("05:35", "twenty-five to six"),
            ("08:05", "five past eight"),
            ("08:07", "eight oh seven"),
            ("16:48", "four forty-eight"),
            ("12:00", "noon"),
            ("00:00", "midnight"),
            ("23:45", "a quarter to twelve"),
            ("11:50", "ten to twelve"),
        ] {
            assert_eq!(time(hm).as_deref(), Some(said), "{hm}");
        }
        assert_eq!(time("25:00"), None);
        assert_eq!(time("soon"), None);
        assert_eq!(at("05:45").as_deref(), Some("at a quarter to six"));
        assert_eq!(at("13:00").as_deref(), Some("at one this afternoon"));
        assert_eq!(at("21:15").as_deref(), Some("at a quarter past nine tonight"));
        assert_eq!(at("12:00").as_deref(), Some("at noon"));
    }

    #[test]
    fn numbers_are_spelt_out_for_the_voice_only() {
        assert_eq!(number(0), "zero");
        assert_eq!(number(21), "twenty-one");
        assert_eq!(number(100), "one hundred");
        assert_eq!(number(12_400), "twelve thousand four hundred");
        assert_eq!(number(60_000), "sixty thousand");
        assert_eq!(number(1_000_105), "one million one hundred and five");
        assert_eq!(for_voice("Spent 12,400 lira of 45,000."), "Spent twelve thousand four hundred lira of forty-five thousand.");
        assert_eq!(for_voice("Save 20% of pay"), "Save twenty percent of pay");
        assert_eq!(for_voice("$2,000 a month by 2029"), "two thousand dollars a month by twenty twenty-nine");
        assert_eq!(for_voice("a 1.5 point rise"), "a one point five point rise");
        assert_eq!(for_voice("in 2009 and 2000"), "in two thousand and nine and two thousand");
        assert_eq!(for_voice("3 days, 10 km"), "three days, ten km");
        // Inside a word, a digit stays: names and models.
        assert_eq!(for_voice("GPT-5 and B2B"), "GPT-five and B2B");
        assert_eq!(for_voice("1,2,3"), "one,two,three");
    }

    #[test]
    fn amounts_are_rounded_and_grouped() {
        assert_eq!(amount(12_437.5), "12,400");
        assert_eq!(amount(1_936.0), "1,900");
        assert_eq!(amount(45_000.0), "45,000");
        assert_eq!(amount(57.4), "57");
        assert_eq!(amount(463.0), "460");
        assert_eq!(amount(250_400.0), "250,000");
        assert_eq!(currency("TRY"), "lira");
        assert_eq!(currency("ABC"), "ABC");
    }

    #[test]
    fn plan_titles_read_inside_a_sentence() {
        assert_eq!(title("Run + strength"), "run and strength");
        assert_eq!(title("Deep work: build"), "deep work, build");
        assert_eq!(title("Save 20% of pay (~500 TL)"), "save 20% of pay");
        assert_eq!(title("API review: study + record"), "API review, study and record");
        assert_eq!(title("Week's KPI wins"), "week's KPI wins");
        assert_eq!(title("Sunday build block"), "Sunday build block");
        assert_eq!(title("Asleep 23:00, up 05:30"), "asleep at eleven, up at half past five");
        assert_eq!(title("Chats only at 8:00, until 13:00"), "chats only at eight, until one");
        assert_eq!(title("Ratio 3:2 and 10:300"), "ratio 3,2 and 10,300");
        assert_eq!(at_times(&["14:00".into(), "16:00".into()]), "at two and four this afternoon");
        assert_eq!(at_times(&["06:00".into(), "20:30".into()]), "at six and at half past eight tonight");
        assert_eq!(at_times(&["20:30".into()]), "at half past eight tonight");
        assert_eq!(list(&["a".into(), "b".into(), "c".into()]), "a, b and c");
        assert_eq!(list(&["a".into()]), "a");
        assert_eq!(count(1, "day", "days"), "one day");
        assert_eq!(count(3, "day", "days"), "three days");
    }
}
