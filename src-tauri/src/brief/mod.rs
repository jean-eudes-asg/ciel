// The voice brief: the day's brief as one recording, made before the user
// leaves for work and sent to them on Discord (or played here), to listen
// to on the way. About five minutes: their day first, then the news.
//
// It is the day's brief (speakup.rs) on the days it is for: Ciel doesn't
// also say a brief aloud at the desk then. On the other days, the spoken
// brief is as it was.
//
// Set in `voice-brief.json`, in Ciel's config folder, which only this reads
// (the settings window never saves over it). Off when the file isn't there.
//
// - The day comes from Eudes, the user's plan app (plan.rs), and the money
//   from their Finance app (finance.rs): plain files, read only. The one
//   write is a line appended to Eudes' feed.jsonl, as its AGENTS.md asks.
// - The news comes from the RSS feeds in the config file (news.rs), written
//   for the ear by the user's own Claude Code, or Ciel's usual brain, from
//   the items alone; without one, the English headlines as they are.
// - Kokoro says it (voice/kokoro.rs), Windows makes it an MP3 (audio.rs),
//   and the user's own bot sends it (discord.rs).
//
// Nothing fails without a word: a part that can't be read is said in the
// brief, a voice that fails sends the text, and every run leaves a line in
// Ciel's log and one in the feed. The last 14 days are kept in `Brief`.
//
// Ciel looks at the clock every ten minutes at most, and does nothing else
// until the time comes.

pub mod audio;
mod compose;
pub mod news;
pub mod plan;
pub mod words;

use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use chrono::{Datelike, Local, NaiveDate, NaiveDateTime, NaiveTime, SecondsFormat, Utc, Weekday};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::finance::{Expense, FinanceSettings};
use crate::settings::Settings;

pub const FILE: &str = "voice-brief.json";
/// A brief Ciel couldn't make on time is still made until then.
const CATCH_UP_UNTIL: &str = "10:00";
const REST: Duration = Duration::from_secs(600);
/// What Discord takes, with room to spare.
const MAX_AUDIO: u64 = 8 * 1024 * 1024;
/// Delivery is tried again this far apart until a few minutes past `sendBy`.
const RETRY: Duration = Duration::from_secs(45);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub on: bool,
    /// "discord": the user's bot sends it; "local": played on this computer.
    pub delivery: String,
    /// When it is made, "HH:MM" on the computer's clock.
    pub at: String,
    /// When it should have been sent: later, it says it is late.
    pub send_by: String,
    /// Saturdays and Sundays too.
    pub weekends: bool,
    /// "en". The day is written in English; the news follows this.
    pub language: String,
    /// A Kokoro voice (voice/kokoro.rs).
    pub voice: String,
    /// The Eudes folder (with `data/plan.json` in it).
    pub eudes: String,
    /// The Finance folder (with `data/expenses.csv` in it).
    pub finance: String,
    pub keep_days: u32,
    /// A sentence about the listener, for whoever writes the news.
    pub listener: String,
    pub feeds: Vec<news::Feed>,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            on: false,
            delivery: "discord".into(),
            at: "06:40".into(),
            send_by: "06:55".into(),
            weekends: false,
            language: "en".into(),
            voice: crate::voice::kokoro::VOICES[0].0.into(),
            eudes: String::new(),
            finance: String::new(),
            keep_days: 14,
            listener: String::new(),
            feeds: Vec::new(),
        }
    }
}

pub fn config_path() -> PathBuf {
    crate::settings::config_dir().join(FILE)
}

/// The config file; none when there isn't one.
pub fn load() -> Result<Option<Config>, String> {
    match std::fs::read(config_path()) {
        Ok(bytes) => {
            let bytes = bytes.strip_prefix("\u{feff}".as_bytes()).unwrap_or(&bytes);
            serde_json::from_slice(bytes).map(Some).map_err(|e| e.to_string())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn time_of(hm: &str, default: &str) -> NaiveTime {
    NaiveTime::parse_from_str(hm.trim(), "%H:%M").unwrap_or_else(|_| NaiveTime::parse_from_str(default, "%H:%M").unwrap_or_default())
}

fn for_day(config: &Config, date: NaiveDate) -> bool {
    config.on && (config.weekends || !matches!(date.weekday(), Weekday::Sat | Weekday::Sun))
}

/// The voice brief is the day's brief on `date`: the spoken one isn't said too.
pub fn covers(date: NaiveDate) -> bool {
    matches!(load(), Ok(Some(c)) if for_day(&c, date))
}

/// Where the briefs are kept: `<Ciel's local folder>/Brief`.
pub fn folder() -> PathBuf {
    crate::settings::local_dir().join("Brief")
}

fn ymd(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

fn record_path(date: NaiveDate) -> PathBuf {
    folder().join(format!("{}.json", ymd(date)))
}

/// That day's brief was sent, given up on, or missed.
fn done(date: NaiveDate) -> bool {
    record_path(date).is_file()
}

// ── When ──────────────────────────────────────────────────────────────────────

#[derive(Debug, PartialEq)]
enum Step {
    /// Make it now; `late` once past `sendBy`.
    Run { late: bool },
    /// Too late today: say it wasn't made.
    Missed,
    Wait { until: NaiveDateTime },
}

fn step(config: &Config, now: NaiveDateTime, done_today: bool) -> Step {
    let at = time_of(&config.at, "06:40");
    let send_by = time_of(&config.send_by, "06:55").max(at);
    let catch_up = time_of(CATCH_UP_UNTIL, "10:00").max(send_by);
    let today = now.date();
    let due_today = for_day(config, today) && !done_today;
    if due_today && now.time() >= at {
        return if now.time() < catch_up { Step::Run { late: now.time() > send_by } } else { Step::Missed };
    }
    let mut day = if due_today { today } else { today + chrono::Duration::days(1) };
    for _ in 0..8 {
        if for_day(config, day) {
            return Step::Wait { until: day.and_time(at) };
        }
        day += chrono::Duration::days(1);
    }
    Step::Wait { until: now + chrono::Duration::days(1) }
}

// ── What a run needs ──────────────────────────────────────────────────────────

pub struct Context {
    pub settings: Settings,
    /// The user's own Claude Code may write the news.
    pub agent: bool,
    /// To play it here.
    pub app: Option<AppHandle>,
}

impl Context {
    /// In the running app. Blocking: finding Claude Code may run it.
    fn of_app(app: &AppHandle) -> Context {
        let settings = app.try_state::<crate::Shared>().map(|s| s.settings.lock().unwrap().clone()).unwrap_or_default();
        Context { settings, agent: crate::agent::wanted(app), app: Some(app.clone()) }
    }

    /// From the files, for `ciel --voice-brief`.
    fn of_disk() -> Context {
        let prefs: Value = std::fs::read(crate::settings::local_dir().join("Flow").join("prefs.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or(Value::Null);
        let voice_agent = prefs["voiceAgent"].as_bool().unwrap_or(false);
        Context { settings: crate::settings::load(), agent: crate::agent::usable(voice_agent), app: None }
    }
}

pub struct Options {
    pub date: NaiveDate,
    /// The time of day the plan is seen from, "HH:MM".
    pub at: String,
    /// Deliver it, keep it, and say so in the log and the feed.
    pub send: bool,
    pub news: bool,
    pub audio: bool,
    /// Where a try's files go (not `send`).
    pub out: Option<PathBuf>,
    /// Made after `sendBy`, at that time.
    pub late: Option<String>,
}

#[derive(Debug, Default)]
pub struct Report {
    pub transcript: String,
    pub transcript_path: Option<PathBuf>,
    pub seconds: Option<f64>,
    pub audio_path: Option<PathBuf>,
    pub audio_bytes: Option<u64>,
    pub encoder: Option<&'static str>,
    pub voice_error: Option<String>,
    /// Who wrote the news, or why there is none.
    pub news_by: String,
    pub stories: usize,
    pub feeds_failed: Vec<String>,
    /// Files of Eudes or Finance that couldn't be read.
    pub unread: Vec<String>,
    /// Where it went, or why it didn't; none when it wasn't to be sent.
    pub delivered: Option<Result<String, String>>,
    /// Discord's answer for the message with the file.
    pub attachment: Option<Value>,
    pub took: Duration,
}

// ── The run ───────────────────────────────────────────────────────────────────

fn finance_data(config: &Config) -> Result<(FinanceSettings, Vec<Expense>), String> {
    let folder = config.finance.trim();
    if folder.is_empty() {
        return Err("no Finance folder in voice-brief.json".into());
    }
    let folder = Path::new(folder);
    let data = if folder.join("data").join(crate::finance::EXPENSES_FILE).is_file() { folder.join("data") } else { folder.to_path_buf() };
    if !data.join(crate::finance::EXPENSES_FILE).is_file() {
        return Err(format!("{} is missing", crate::finance::EXPENSES_FILE));
    }
    // The Finance pill makes do with defaults for a settings.json that isn't
    // there; the brief would then speak of no budget as if it were the truth.
    let settings: Option<Value> = std::fs::read(data.join(crate::finance::SETTINGS_FILE)).ok().and_then(|bytes| {
        let bytes = bytes.strip_prefix("\u{feff}".as_bytes()).unwrap_or(&bytes).to_vec();
        serde_json::from_slice(&bytes).ok()
    });
    if !settings.is_some_and(|s| s.is_object()) {
        return Err(format!("{} is missing or can't be read", crate::finance::SETTINGS_FILE));
    }
    crate::finance::read_all(&data).map_err(|e| e.to_string())
}

/// One answer for the news: the user's Claude Code first, then Ciel's usual
/// brain (a Claude key, a local model). The text and who wrote it.
fn write_news(ctx: &Context, system: &str, prompt: &str) -> Result<(String, &'static str), String> {
    if ctx.agent {
        if let Some(text) = crate::agent::complete_with(system, prompt, crate::agent::MODEL, Duration::from_secs(150), "the voice brief") {
            return Ok((text, "written by your Claude"));
        }
    }
    match crate::ai::engine_for(&ctx.settings) {
        Some(crate::ai::Engine::Claude) => {
            let model = Some(ctx.settings.model.trim()).filter(|m| !m.is_empty()).unwrap_or("claude-haiku-4-5");
            tauri::async_runtime::block_on(crate::claude::complete(model, system, prompt, 2000, Duration::from_secs(120))).map(|t| (t, "written by Claude"))
        }
        Some(crate::ai::Engine::Local(local)) => {
            let how = crate::ai::Ask { max_tokens: 2000, json: false, context: crate::ai::context_for(system.len() + prompt.len(), 2000), timeout: Duration::from_secs(240) };
            tauri::async_runtime::block_on(crate::ai::complete(&local, system, prompt, how)).map(|t| (crate::ai::visible_text(&t), "written by the local model"))
        }
        None if ctx.agent => Err("Claude Code gave no answer".into()),
        None => Err("no brain is set up".into()),
    }
}

/// The news section, and what the report says of it.
fn news_section(ctx: &Context, config: &Config, opts: &Options, report: &mut Report) -> Vec<String> {
    if !opts.news {
        report.news_by = "left out".into();
        return vec!["The news was left out of this run.".into()];
    }
    if config.feeds.is_empty() {
        report.news_by = "no feeds".into();
        return vec!["No news feeds are set for the brief, so there's no news today.".into()];
    }
    let gathered = tauri::async_runtime::block_on(news::gather(&config.feeds));
    report.feeds_failed = gathered.failed.iter().map(|(_, name, why)| format!("{name} ({why})")).collect();
    if gathered.answered.is_empty() {
        report.news_by = "the feeds didn't answer".into();
        return vec!["The news feeds didn't answer this morning, so there's no news today.".into()];
    }
    let monday = opts.date.weekday() == Weekday::Mon;
    let now = Utc::now();
    let items = news::fresh(gathered.items.clone(), now, news::max_age(monday), 6, 24);
    let written = if items.is_empty() {
        None
    } else {
        match write_news(ctx, &news::system(&config.listener), &news::prompt(&items, now)) {
            Ok((text, by)) => match news::read_answer(&text) {
                Some(sections) => Some((sections, by)),
                None => {
                    crate::log::line("voice brief: the news came back in a shape that couldn't be read");
                    None
                }
            },
            Err(why) => {
                crate::log::line(format!("voice brief: no one wrote the news ({why})"));
                None
            }
        }
    };
    let mut lines = vec!["Now the news.".to_string()];
    let has = |section: &str| items.iter().any(|i| i.section == section);
    match written {
        Some((sections, by)) => {
            report.news_by = by.into();
            for ((section, lead), (_, stories)) in news::SECTIONS.iter().zip(sections) {
                if !stories.is_empty() {
                    report.stories += stories.len();
                    lines.push(lead.to_string());
                    lines.extend(stories);
                } else if has(section) {
                    lines.push(format!("No {} story stood out today.", news::section_name(section)));
                } else {
                    lines.push(news::nothing_line(&gathered, section, monday));
                }
            }
        }
        None => {
            report.news_by = if items.is_empty() { "nothing fresh".into() } else { "headlines only".into() };
            if !items.is_empty() {
                lines.push("No one could write the news up this morning, so here are the headlines.".into());
            }
            for (section, lead) in news::SECTIONS {
                let heads = news::headlines(&items, section, 3);
                if !heads.is_empty() {
                    report.stories += heads.len();
                    lines.push(lead.to_string());
                    lines.extend(heads);
                } else if has(section) {
                    lines.push(format!("The {} headlines are only in French today.", news::section_name(section)));
                } else {
                    lines.push(news::nothing_line(&gathered, section, monday));
                }
            }
        }
    }
    lines
}

/// Every line said, each with the pause after it: longer between sections.
fn pieces(sections: &[Vec<String>]) -> Vec<(String, f32)> {
    let mut out = Vec::new();
    for section in sections {
        for (i, line) in section.iter().enumerate() {
            out.push((words::for_voice(line), if i + 1 == section.len() { 0.8 } else { 0.3 }));
        }
    }
    out
}

fn make_audio(config: &Config, sections: &[Vec<String>], path: &Path) -> Result<(f64, u64, &'static str), String> {
    let (samples, rate) = crate::voice::kokoro::render(&pieces(sections), &config.voice, config.language == "fr")?;
    let seconds = samples.len() as f64 / rate as f64;
    let by = audio::mp3(&samples, rate, path).map_err(|e| format!("no MP3 could be made ({e})"))?;
    let bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if bytes == 0 || bytes > MAX_AUDIO {
        return Err(format!("the MP3 came out at {:.1} MB", bytes as f64 / 1e6));
    }
    Ok((seconds, bytes, by))
}

/// The transcript's first lines, for the message that carries the recording.
fn head(transcript: &str, n: usize) -> String {
    transcript.lines().map(str::trim).filter(|l| !l.is_empty()).take(n).collect::<Vec<_>>().join("\n")
}

fn deliver(ctx: &Context, config: &Config, opts: &Options, report: &mut Report, audio: Option<&[u8]>) -> Result<String, String> {
    let late = opts.late.as_deref().map(|at| format!("\n(Made late, at {at}.)")).unwrap_or_default();
    if config.delivery == "local" {
        if let (Some(app), Some(bytes)) = (&ctx.app, audio) {
            crate::voice::play_recording(app, bytes, "audio/mpeg", report.seconds.unwrap_or(300.0), "Morning brief");
            return Ok("played on this computer".into());
        }
        if audio.is_some() {
            return Err("playing it here needs Ciel running".into());
        }
        // No voice: the text goes to Discord, if Ciel can write there.
    }
    let user = ctx.settings.speak_up.discord_user.clone();
    if !crate::discord::can_write(&user) {
        return Err("Ciel has no Discord bot token or user ID: add them in the Ciel window, Chat, Speak up".into());
    }
    let name = format!("ciel-brief-{}.mp3", ymd(opts.date));
    let posts: Vec<crate::discord::Post> = match (audio, &report.voice_error) {
        (Some(bytes), _) => vec![crate::discord::Post { text: format!("{}{late}", head(&report.transcript, 3)), file: Some((name.as_str(), "audio/mpeg", bytes)) }],
        (None, why) => {
            let why = why.clone().unwrap_or_else(|| "no audio".into());
            crate::discord::split(&format!("Voice failed: {}.{late}\n\n{}", why.trim_end_matches('.'), report.transcript))
                .into_iter()
                .map(|text| crate::discord::Post { text, file: None })
                .collect()
        }
    };
    let send_by = opts.date.and_time(time_of(&config.send_by, "06:55")) + chrono::Duration::minutes(5);
    let mut tries = 0;
    loop {
        tries += 1;
        match tauri::async_runtime::block_on(crate::discord::deliver(&user, &posts)) {
            Ok(answer) => {
                report.attachment = answer.get("attachments").and_then(|a| a.get(0)).cloned();
                return Ok(if audio.is_some() { "sent on Discord".into() } else { "sent on Discord as text".into() });
            }
            // A refusal won't change by waiting.
            Err(why) if why.contains("token") || why.contains("can't write") || why.contains("too big") => return Err(why),
            Err(why) if tries >= 3 && Local::now().naive_local() > send_by => return Err(why),
            Err(why) => {
                crate::log::line(format!("voice brief: Discord, try {tries}: {why}"));
                std::thread::sleep(RETRY);
            }
        }
    }
}

/// Makes the brief for `opts.date`: the words, the voice, and, with
/// `opts.send`, the delivery, the files kept, the log and the feed lines.
pub fn run(ctx: &Context, config: &Config, opts: &Options) -> Report {
    let started = Instant::now();
    let mut report = Report::default();
    let eudes = Some(config.eudes.trim()).filter(|e| !e.is_empty()).map(|e| plan::data_dir(Path::new(e)));
    let no_eudes = || "no Eudes folder in voice-brief.json".to_string();
    let the_plan = eudes.as_deref().map_or_else(|| Err(no_eudes()), plan::read_plan);
    let scores = eudes.as_deref().map_or_else(|| Err(no_eudes()), plan::read_scores);
    if let Err(e) = &the_plan {
        report.unread.push(format!("plan.json ({e})"));
    }
    if let Err(e) = &scores {
        report.unread.push(format!("summary.json ({e})"));
    }
    let mut sections: Vec<Vec<String>> = vec![compose::opening(opts.date, the_plan.as_ref().ok(), scores.as_ref().map_err(String::as_str))];
    let mut decides = None;
    match (&the_plan, &eudes) {
        (Ok(p), Some(data)) => {
            let days = plan::DayFiles::new(data);
            let today = compose::today(opts.date, &opts.at, p, &days, scores.as_ref().ok());
            decides = today.decides;
            sections.push(today.lines);
        }
        _ => sections.push(vec!["I couldn't read your plan in Eudes this morning, so there's no task list.".into()]),
    }
    let finance = finance_data(config);
    if let Err(e) = &finance {
        report.unread.push(format!("Finance ({e})"));
    }
    sections.push(compose::money(opts.date, finance.as_ref().map_err(String::as_str)));
    sections.push(news_section(ctx, config, opts, &mut report));
    if let Some(line) = decides {
        sections.push(vec![line]);
    }
    sections.retain(|s| !s.is_empty());
    report.transcript = sections.iter().map(|s| s.join("\n")).collect::<Vec<_>>().join("\n\n");

    let dir = opts.out.clone().unwrap_or_else(folder);
    let _ = crate::platform::ensure_private_dir(&dir);
    let txt = dir.join(format!("{}.txt", ymd(opts.date)));
    if std::fs::write(&txt, format!("{}\n", report.transcript)).is_ok() {
        report.transcript_path = Some(txt);
    }
    let mp3 = dir.join(format!("{}.mp3", ymd(opts.date)));
    let audio = if opts.audio { make_audio(config, &sections, &mp3) } else { Err("left out of this run".into()) };
    match audio {
        Ok((seconds, bytes, by)) => {
            report.seconds = Some(seconds);
            report.audio_bytes = Some(bytes);
            report.encoder = Some(by);
            report.audio_path = Some(mp3.clone());
        }
        Err(why) => {
            let _ = std::fs::remove_file(&mp3);
            report.voice_error = Some(why);
        }
    }
    if opts.send {
        let bytes = report.audio_path.as_ref().and_then(|p| std::fs::read(p).ok());
        report.delivered = Some(deliver(ctx, config, opts, &mut report, bytes.as_deref()));
        report.took = started.elapsed();
        after(config, opts, &report);
        prune(&dir, config.keep_days, opts.date);
    } else {
        report.took = started.elapsed();
    }
    report
}

// ── After a run ───────────────────────────────────────────────────────────────

fn minutes_and_seconds(seconds: f64) -> String {
    let s = seconds.round() as u64;
    format!("{} min {} s", s / 60, s % 60)
}

/// The record of the day, the log line and the feed line.
fn after(config: &Config, opts: &Options, report: &Report) {
    let delivered = report.delivered.clone().unwrap_or(Err("not sent".into()));
    let status = match (&delivered, &report.voice_error) {
        (Ok(_), None) => "sent",
        (Ok(_), Some(_)) => "sent as text",
        (Err(_), _) => "failed",
    };
    let mut details: Vec<String> = Vec::new();
    if let Some(seconds) = report.seconds {
        details.push(minutes_and_seconds(seconds));
    }
    details.push(format!("{} news stories, {}", report.stories, report.news_by));
    if !report.feeds_failed.is_empty() {
        details.push(format!("{} of {} feeds didn't answer", report.feeds_failed.len(), config.feeds.len()));
    }
    if !report.unread.is_empty() {
        details.push(format!("couldn't read {}", report.unread.join(", ")));
    }
    if let Some(at) = &opts.late {
        details.push(format!("late, made at {at}"));
    }
    let record = json!({
        "date": ymd(opts.date),
        "status": status,
        "delivered": delivered.as_ref().ok(),
        "reason": delivered.as_ref().err().cloned().or_else(|| report.voice_error.clone()),
        "seconds": report.seconds.map(|s| s.round()),
        "bytes": report.audio_bytes,
        "news": report.news_by,
        "stories": report.stories,
        "feedsFailed": report.feeds_failed,
        "unread": report.unread,
        "at": Local::now().to_rfc3339_opts(SecondsFormat::Secs, false),
    });
    let _ = std::fs::write(record_path(opts.date), serde_json::to_string_pretty(&record).unwrap_or_default());
    // What it was about, never what it said.
    crate::log::line(match &delivered {
        Ok(how) => format!("voice brief: {how} ({}{})", details.join(", "), report.voice_error.as_ref().map(|v| format!(", voice failed: {v}")).unwrap_or_default()),
        Err(why) => format!("voice brief: failed ({why}; {})", details.join(", ")),
    });
    let text = match (&delivered, &report.voice_error) {
        (Ok(how), None) => format!("Voice brief {how}: {}.", details.join(", ")),
        (Ok(how), Some(voice)) => format!("Voice brief {how}: the voice failed ({voice}). {}.", details.join(", ")),
        (Err(why), _) => format!("Voice brief failed: {why}. {}.", details.join(", ")),
    };
    feed(config, &text);
}

/// One line appended to Eudes' feed.jsonl (AGENTS.md: agent "ciel", pillar
/// "mind"), retried while OneDrive holds the file. Logged if it can't be.
fn feed(config: &Config, text: &str) {
    let Some(eudes) = Some(config.eudes.trim()).filter(|e| !e.is_empty()) else { return };
    let data = plan::data_dir(Path::new(eudes));
    if !data.is_dir() {
        crate::log::line("voice brief: no feed line, the Eudes folder isn't there");
        return;
    }
    let line = json!({ "ts": Local::now().to_rfc3339_opts(SecondsFormat::Secs, false), "agent": "ciel", "pillar": "mind", "text": text }).to_string();
    let path = data.join("feed.jsonl");
    for attempt in 1..=5 {
        match append_line(&path, &line) {
            Ok(()) => return,
            Err(e) if attempt == 5 => crate::log::line(format!("voice brief: the feed line wasn't written ({e})")),
            Err(_) => std::thread::sleep(Duration::from_secs(1)),
        }
    }
}

/// `line` at the end of `path`, after a line break if the file lacks one.
fn append_line(path: &Path, line: &str) -> std::io::Result<()> {
    let needs_break = match std::fs::File::open(path) {
        Ok(mut file) => {
            let len = file.metadata()?.len();
            len > 0 && {
                file.seek(SeekFrom::End(-1))?;
                let mut last = [0u8; 1];
                file.read_exact(&mut last)?;
                last[0] != b'\n'
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Err(e) => return Err(e),
    };
    let mut file = std::fs::OpenOptions::new().append(true).create(true).open(path)?;
    let text = if needs_break { format!("\n{line}\n") } else { format!("{line}\n") };
    file.write_all(text.as_bytes())
}

/// The files of days `keep_days` or more ago go.
fn prune(dir: &Path, keep_days: u32, today: NaiveDate) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(date) = name.get(..10).and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()) else { continue };
        if (today - date).num_days() >= keep_days.max(1) as i64 {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// The day went by without a brief: Ciel wasn't running in time. Said in the
/// log, the feed and, if it can, on Discord.
fn missed(ctx: &Context, config: &Config, date: NaiveDate, why: &str) {
    let _ = crate::platform::ensure_private_dir(&folder());
    let record = json!({ "date": ymd(date), "status": "missed", "reason": why, "at": Local::now().to_rfc3339_opts(SecondsFormat::Secs, false) });
    let _ = std::fs::write(record_path(date), serde_json::to_string_pretty(&record).unwrap_or_default());
    crate::log::line(format!("voice brief: not made ({why})"));
    feed(config, &format!("Voice brief not sent: {why}."));
    let user = ctx.settings.speak_up.discord_user.clone();
    if crate::discord::can_write(&user) {
        let post = crate::discord::Post { text: format!("This morning's brief wasn't made: {why}."), file: None };
        if let Err(e) = tauri::async_runtime::block_on(crate::discord::deliver(&user, &[post])) {
            crate::log::line(format!("voice brief: the notice wasn't sent either ({e})"));
        }
    }
}

// ── The schedule ──────────────────────────────────────────────────────────────

/// One look at the clock, and how long until the next.
async fn tick(app: &AppHandle, said: &mut String) -> Duration {
    let loaded = tauri::async_runtime::spawn_blocking(load).await.unwrap_or(Ok(None));
    let now = Local::now().naive_local();
    let mut say = |line: String| {
        if *said != line {
            crate::log::line(&line);
            *said = line;
        }
    };
    let config = match loaded {
        Ok(Some(config)) if config.on => config,
        Ok(_) => return REST,
        Err(e) => {
            say(format!("voice brief: {FILE} can't be read ({e})"));
            // The brief would have been made now: the user hears why it isn't.
            let assumed = Config { on: true, ..Config::default() };
            if matches!(step(&assumed, now, done(now.date())), Step::Run { .. }) {
                let app = app.clone();
                let _ = tauri::async_runtime::spawn_blocking(move || missed(&Context::of_app(&app), &assumed, now.date(), &format!("{FILE} can't be read"))).await;
            }
            return REST;
        }
    };
    match step(&config, now, done(now.date())) {
        Step::Run { late } => {
            say(format!("voice brief: making today's{}", if late { ", late" } else { "" }));
            let app = app.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let ctx = Context::of_app(&app);
                let opts = Options {
                    date: now.date(),
                    at: now.format("%H:%M").to_string(),
                    send: true,
                    news: true,
                    audio: true,
                    out: None,
                    late: late.then(|| now.format("%H:%M").to_string()),
                };
                run(&ctx, &config, &opts);
            })
            .await;
            Duration::from_secs(60)
        }
        Step::Missed => {
            let app = app.clone();
            let why = format!("Ciel wasn't running between {} and {CATCH_UP_UNTIL}", config.at);
            let _ = tauri::async_runtime::spawn_blocking(move || missed(&Context::of_app(&app), &config, now.date(), &why)).await;
            Duration::from_secs(60)
        }
        Step::Wait { until } => {
            say(format!("voice brief: next on {} at {}", until.format("%A %Y-%m-%d"), until.format("%H:%M")));
            (until - now).to_std().unwrap_or(REST).min(REST) + Duration::from_secs(1)
        }
    }
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(40)).await;
        let mut said = String::new();
        loop {
            let wait = tick(&app, &mut said).await;
            tokio::time::sleep(wait).await;
        }
    });
}

// ── By hand ───────────────────────────────────────────────────────────────────

fn print_report(report: &Report) {
    println!("{}\n", report.transcript);
    println!("---");
    let words = report.transcript.split_whitespace().count();
    println!("words: {words}");
    match (report.seconds, &report.voice_error) {
        (Some(s), _) => println!(
            "audio: {:.0} s ({}), {:.2} MB, by {}, {}",
            s,
            minutes_and_seconds(s),
            report.audio_bytes.unwrap_or(0) as f64 / 1e6,
            report.encoder.unwrap_or("?"),
            report.audio_path.as_ref().map(|p| p.display().to_string()).unwrap_or_default()
        ),
        (None, Some(why)) => println!("audio: none ({why})"),
        _ => println!("audio: none"),
    }
    println!("news: {} stories, {}", report.stories, report.news_by);
    for failed in &report.feeds_failed {
        println!("feed failed: {failed}");
    }
    for unread in &report.unread {
        println!("not read: {unread}");
    }
    if let Some(path) = &report.transcript_path {
        println!("transcript: {}", path.display());
    }
    match &report.delivered {
        Some(Ok(how)) => println!("delivered: {how}"),
        Some(Err(why)) => println!("not delivered: {why}"),
        None => println!("delivered: no (a try: nothing sent, no feed line)"),
    }
    if let Some(a) = &report.attachment {
        println!("discord attachment: {} {} bytes {}", a["content_type"].as_str().unwrap_or("?"), a["size"], a["url"].as_str().unwrap_or(""));
    }
    println!("took: {:.0} s", report.took.as_secs_f64());
}

/// `ciel --voice-brief [--date YYYY-MM-DD] [--at HH:MM] [--no-news]
/// [--no-audio] [--out DIR] [--send] [--when]`: one brief made by hand,
/// without the app (whose single instance it doesn't touch). A try sends
/// nothing and writes nothing in Eudes; `--send` does what the morning does.
/// The exit code, when the arguments ask for it.
pub fn cli(args: &[String]) -> Option<i32> {
    let at = args.iter().position(|a| a == "--voice-brief")?;
    let rest = &args[at + 1..];
    let flag = |name: &str| rest.iter().any(|a| a == name);
    let value = |name: &str| rest.iter().position(|a| a == name).and_then(|i| rest.get(i + 1)).cloned();
    let config = match load() {
        Ok(Some(config)) => config,
        Ok(None) => {
            eprintln!("no {} (see CHANGELOG): {}", FILE, config_path().display());
            return Some(2);
        }
        Err(e) => {
            eprintln!("{FILE} can't be read: {e}");
            return Some(2);
        }
    };
    let now = Local::now().naive_local();
    if flag("--when") {
        println!("config: {}", config_path().display());
        match (config.on, step(&config, now, done(now.date()))) {
            (false, _) => println!("off (\"on\": false)"),
            (true, Step::Wait { until }) => println!("next: {} at {}", until.format("%A %Y-%m-%d"), until.format("%H:%M")),
            (true, Step::Run { late }) => println!("due now{}", if late { ", late" } else { "" }),
            (true, Step::Missed) => println!("missed today"),
        }
        return Some(0);
    }
    let date = match value("--date") {
        Some(d) => match NaiveDate::parse_from_str(&d, "%Y-%m-%d") {
            Ok(d) => d,
            Err(_) => {
                eprintln!("--date takes YYYY-MM-DD");
                return Some(2);
            }
        },
        None => now.date(),
    };
    let send = flag("--send");
    let at = value("--at").unwrap_or_else(|| if date == now.date() { now.format("%H:%M").to_string() } else { config.at.clone() });
    let out = if send { None } else { Some(value("--out").map(PathBuf::from).unwrap_or_else(|| folder().join("tries"))) };
    let ctx = Context::of_disk();
    let opts = Options { date, at, send, news: !flag("--no-news"), audio: !flag("--no-audio"), out, late: None };
    let report = run(&ctx, &config, &opts);
    print_report(&report);
    let ok = report.delivered.as_ref().is_none_or(|d| d.is_ok());
    Some(if ok { 0 } else { 1 })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(day: u32, h: u32, m: u32) -> NaiveDateTime {
        // November 2026: the 30th is a Monday, the 28th a Saturday.
        let (month, day) = if day > 30 { (12, day - 30) } else { (11, day) };
        NaiveDate::from_ymd_opt(2026, month, day).unwrap().and_hms_opt(h, m, 0).unwrap()
    }

    #[test]
    fn the_brief_is_made_on_weekdays_at_its_time_late_until_ten_then_missed() {
        let config = Config { on: true, ..Config::default() };
        // Monday before the time: wait for it.
        assert_eq!(step(&config, at(30, 6, 0), false), Step::Wait { until: at(30, 6, 40) });
        assert_eq!(step(&config, at(30, 6, 40), false), Step::Run { late: false });
        assert_eq!(step(&config, at(30, 6, 55), false), Step::Run { late: false });
        assert_eq!(step(&config, at(30, 7, 30), false), Step::Run { late: true });
        assert_eq!(step(&config, at(30, 10, 0), false), Step::Missed);
        // Made: the next is Tuesday's.
        assert_eq!(step(&config, at(30, 6, 50), true), Step::Wait { until: at(31, 6, 40) });
        // Friday evening and the weekend: Monday's.
        assert_eq!(step(&config, at(27, 20, 0), true), Step::Wait { until: at(30, 6, 40) });
        assert_eq!(step(&config, at(28, 6, 40), false), Step::Wait { until: at(30, 6, 40) });
        // Weekends on: Saturday's too.
        let weekends = Config { weekends: true, ..config.clone() };
        assert_eq!(step(&weekends, at(28, 6, 41), false), Step::Run { late: false });
        // A time that can't be read is the default one.
        let odd = Config { at: "soon".into(), ..config.clone() };
        assert_eq!(step(&odd, at(30, 6, 0), false), Step::Wait { until: at(30, 6, 40) });
        // Off: no day is for it.
        assert!(!for_day(&Config::default(), at(30, 6, 0).date()));
        assert!(for_day(&config, at(30, 6, 0).date()) && !for_day(&config, at(29, 6, 0).date()));
    }

    #[test]
    fn a_feed_line_is_appended_on_a_line_of_its_own() {
        let dir = std::env::temp_dir().join(format!("ciel-brief-feed-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("feed.jsonl");
        std::fs::write(&path, "{\"a\":1}").unwrap();
        append_line(&path, "{\"b\":2}").unwrap();
        append_line(&path, "{\"c\":3}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"a\":1}\n{\"b\":2}\n{\"c\":3}\n");
        // Old days' files go, the last fourteen stay.
        for name in ["2026-11-01.mp3", "2026-11-16.txt", "2026-11-17.json", "notes.txt"] {
            std::fs::write(dir.join(name), "x").unwrap();
        }
        prune(&dir, 14, NaiveDate::from_ymd_opt(2026, 11, 30).unwrap());
        let mut left: Vec<String> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        left.sort();
        assert_eq!(left, ["2026-11-17.json", "feed.jsonl", "notes.txt"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_config_file_has_defaults_for_what_it_leaves_out() {
        let config: Config = serde_json::from_str(r#"{ "on": true, "eudes": "C:\\Eudes" }"#).unwrap();
        assert_eq!((config.delivery.as_str(), config.at.as_str(), config.send_by.as_str(), config.keep_days), ("discord", "06:40", "06:55", 14));
        assert_eq!(config.voice, "af_heart");
        assert!(!config.weekends && config.feeds.is_empty());
        assert_eq!(head("a\n\nb\nc\nd", 3), "a\nb\nc");
        let sections = vec![vec!["Spent 12,400 lira.".to_string(), "Two.".to_string()], vec!["Three.".to_string()]];
        assert_eq!(pieces(&sections), [("Spent twelve thousand four hundred lira.".to_string(), 0.3), ("Two.".to_string(), 0.8), ("Three.".to_string(), 0.8)]);
    }
}
