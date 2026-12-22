// What Ciel says when an agent finishes or asks (src-tauri/src/speakup.rs):
// the chat's title, and on Stop the agent's last sentence, taken here before
// the transcript's path is dropped and the last message cut to its first
// characters.

use std::io::{Read, Seek, SeekFrom};

use serde_json::{Map, Value};

/// How much of the transcript's end is read for its title: Claude Code writes
/// it again every few lines.
const TAIL: u64 = 256 * 1024;
const MAX_TITLE: usize = 80;
/// A longer sentence is not read aloud.
const MAX_SENTENCE: usize = 200;

/// Adds `ciel_title`, and on Stop `ciel_last_sentence`, where found.
pub fn add(map: &mut Map<String, Value>, stop: bool) {
    let title = map.get("transcript_path").and_then(Value::as_str).and_then(|path| title(&tail(path)?));
    let last = ["last_assistant_message", "message"]
        .iter()
        .filter(|_| stop)
        .find_map(|key| map.get(*key).and_then(Value::as_str).filter(|s| !s.trim().is_empty()))
        .and_then(last_sentence);
    if let Some(title) = title {
        map.insert("ciel_title".into(), Value::String(title));
    }
    if let Some(last) = last {
        map.insert("ciel_last_sentence".into(), Value::String(last));
    }
}

fn tail(path: &str) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(TAIL))).ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// The chat's title in a transcript's lines: the one the user gave it
/// (`/rename`), else the latest Claude Code made up.
fn title(transcript: &str) -> Option<String> {
    let (mut custom, mut made) = (None, None);
    for line in transcript.lines().filter(|l| l.contains("-title\"")) {
        let Ok(entry) = serde_json::from_str::<Value>(line) else { continue };
        let found = |key: &str| entry[key].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        match entry["type"].as_str() {
            Some("custom-title") => custom = found("customTitle").or(custom),
            Some("ai-title") => made = found("aiTitle").or(made),
            _ => {}
        }
    }
    let title = custom.or(made)?;
    Some(title.chars().take(MAX_TITLE).collect())
}

/// The last sentence of what the agent said, as words to read aloud: none
/// when it ends on code, a table, a path or a long sentence.
fn last_sentence(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).rfind(|l| !l.is_empty())?;
    if line.starts_with('|') || line.starts_with("```") {
        return None;
    }
    let line = line.trim_start_matches(['#', '>', '-', '+', ' ']).replace("**", "").replace("__", "");
    let line = line.trim();
    // Where the last sentence begins: after the last end of one before the end.
    let body = line.trim_end_matches(['.', '!', '?', ':', ' ']);
    let ends = |(i, c): &(usize, char)| matches!(c, '.' | '!' | '?') && body[i + 1..].starts_with(char::is_whitespace);
    let start = body.char_indices().filter(ends).last().map_or(0, |(i, _)| i + 1);
    let sentence = line[start..].trim();
    let words = sentence.split_whitespace().count();
    let unreadable = sentence.contains(['`', '/', '\\', '|', '{', '<']) || sentence.chars().count() > MAX_SENTENCE;
    (words >= 2 && !unreadable).then(|| sentence.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_title_is_the_users_own_else_the_latest_made_up() {
        let made = r#"{"type":"user","message":"x"}
{"type":"ai-title","aiTitle":"First idea","sessionId":"s"}
{"type":"ai-title","aiTitle":"Helpdesk duties","sessionId":"s"}"#;
        assert_eq!(title(made).as_deref(), Some("Helpdesk duties"));
        let renamed = format!("{made}\n{{\"type\":\"custom-title\",\"customTitle\":\"Release\"}}\n{{\"type\":\"ai-title\",\"aiTitle\":\"Later\"}}");
        assert_eq!(title(&renamed).as_deref(), Some("Release"));
        // A line cut at the start of the tail, or none at all.
        assert_eq!(title("tle\":\"half\"}\n{\"type\":\"user\"}"), None);
    }

    #[test]
    fn the_last_sentence_is_read_only_when_it_reads_well() {
        assert_eq!(
            last_sentence("I fixed it.\n\nThe export now runs in 4 seconds. Nothing is committed.").as_deref(),
            Some("Nothing is committed.")
        );
        assert_eq!(last_sentence("Done!\n- **Tests pass** with the feature on.\n\n").as_deref(), Some("Tests pass with the feature on."));
        assert_eq!(last_sentence("Want me to push it?").as_deref(), Some("Want me to push it?"));
        assert_eq!(last_sentence("Done. Exports take 4.5 seconds now.").as_deref(), Some("Exports take 4.5 seconds now."));
        // Code, a table, a path, a long line, a single word: nothing.
        assert_eq!(last_sentence("Run this:\n```\nnpm test\n```"), None);
        assert_eq!(last_sentence("| a | b |"), None);
        assert_eq!(last_sentence("It is in src/speakup.rs."), None);
        assert_eq!(last_sentence("Use `cargo test` now."), None);
        assert_eq!(last_sentence(&"word ".repeat(60)), None);
        assert_eq!(last_sentence("Done."), None);
    }
}
