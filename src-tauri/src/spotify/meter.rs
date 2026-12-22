// The page reports when the pet is visible. Only a playing,
// configured music pill can keep the speaker monitor open.
use crate::speech::audio::{BandMeter, Capture, Source};
use crate::{island, settings::Settings, ytmusic};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Default)]
pub struct Meter {
    enabled: bool,
    standby: bool,
    hidden: bool,
    paused: bool,
    demo: bool,
    spotify: bool,
    youtube: bool,
    spotify_on: bool,
    youtube_on: bool,
    generation: u64,
    stream: Option<Capture>,
}

impl Meter {
    fn wanted(&self) -> bool {
        self.enabled && self.standby && !self.hidden && !self.paused && !self.demo
            && ((self.spotify_on && self.spotify) || (self.youtube_on && self.youtube))
    }

    fn configure(&mut self, settings: &Settings) {
        self.enabled = settings.pet_enabled() && settings.pet_music_meter;
        self.spotify_on = settings.active_integrations.iter().any(|id| id == super::PILL_ID);
        self.youtube_on = settings.active_integrations.iter().any(|id| id == ytmusic::PILL_ID);
    }

    fn playback(&mut self, pill: &str, player: &super::PlayerState) {
        let playing = player.playing && player.track.is_some();
        if pill == ytmusic::PILL_ID {
            self.youtube = playing;
        } else {
            self.spotify = playing;
        }
    }

    fn change(&mut self, edit: impl FnOnce(&mut Self)) -> Option<u64> {
        let before = self.wanted();
        edit(self);
        if before == self.wanted() {
            return None;
        }
        self.generation += 1;
        (!before).then_some(self.generation)
    }
}

fn update(app: &AppHandle, edit: impl FnOnce(&mut Meter)) {
    let state = app.state::<Mutex<Meter>>();
    let mut current = state.lock().unwrap();
    let start = current.change(edit);
    // Dropping the capture joins its audio thread. Never hold the state lock for that.
    if !current.wanted() {
        let stream = current.stream.take();
        drop(current);
        drop(stream);
        return;
    }
    drop(current);
    let Some(generation) = start else { return };
    // Opening an audio device can take seconds. A stop must win even during startup.
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Mutex<Meter>>();
        if state.lock().unwrap().generation != generation {
            return;
        }
        let events = app.clone();
        let mut meter = BandMeter::default();
        let mut scaled = Vec::new();
        let mut last = meter.levels;
        let stream = Capture::start(Source::SystemMeter, move |samples| {
            // Mastered music is louder than speech. Only the levels leave this thread.
            scaled.clear();
            scaled.extend(samples.iter().map(|s| s * 0.02));
            if !meter.feed(&scaled) {
                return;
            }
            let levels = meter.levels.map(|v| (v * 100.0).round() / 100.0);
            if levels == last {
                return;
            }
            let state = events.state::<Mutex<Meter>>();
            if state.try_lock().is_ok_and(|m| m.generation == generation && m.stream.is_some()) {
                last = levels;
                let _ = events.emit_to(island::WINDOW_LABEL, "music-bands", levels);
            }
        }).ok();
        let mut current = state.lock().unwrap();
        if current.generation == generation {
            current.stream = stream;
        }
    });
}

pub fn settings(app: &AppHandle, settings: &Settings) {
    update(app, |m| m.configure(settings));
}

pub fn playback(app: &AppHandle, pill: &str, player: &super::PlayerState) {
    update(app, |m| m.playback(pill, player));
}

pub fn standby(app: &AppHandle, visible: bool) {
    update(app, |m| m.standby = visible);
}

pub fn hidden(app: &AppHandle, hidden: bool) {
    update(app, |m| m.hidden = hidden);
}

pub fn pause(app: &AppHandle, paused: bool) {
    update(app, |m| m.paused = paused);
}

pub fn reset(app: &AppHandle) {
    update(app, |m| {
        m.standby = false;
        m.demo = false;
    });
}

#[tauri::command]
pub fn music_meter_demo(window: WebviewWindow, demo: bool) {
    if window.label() == island::WINDOW_LABEL {
        update(window.app_handle(), |m| m.demo = demo);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spotify::{PlayerState, Track, PILL_ID};

    #[test]
    fn only_an_enabled_player_with_a_playing_track_can_hold_capture() {
        let mut settings = Settings {
            pet: "cloud".into(),
            active_integrations: vec![PILL_ID.into()],
            ..Settings::default()
        };
        let mut meter = Meter { standby: true, ..Meter::default() };
        meter.configure(&settings);
        let mut player = PlayerState { playing: true, ..PlayerState::default() };
        assert_eq!(meter.change(|m| m.playback(PILL_ID, &player)), None);
        player.track = Some(Track::default());
        assert_eq!(meter.change(|m| m.playback(ytmusic::PILL_ID, &player)), None);
        let opened = meter.change(|m| m.playback(PILL_ID, &player)).unwrap();
        player.playing = false;
        meter.change(|m| m.playback(PILL_ID, &player));
        assert!(!meter.wanted());
        assert_ne!(opened, meter.generation);

        settings.active_integrations = vec![ytmusic::PILL_ID.into()];
        assert!(meter.change(|m| m.configure(&settings)).is_some());
        settings.pet.clear();
        meter.change(|m| m.configure(&settings));
        assert!(!meter.wanted());
        assert_eq!(meter.change(|m| m.standby = true), None);
    }

    #[test]
    fn a_stale_page_cannot_keep_capture_alive_or_finish_a_late_start() {
        let mut settings = Settings {
            pet: "cloud".into(),
            active_integrations: vec![PILL_ID.into(), ytmusic::PILL_ID.into()],
            ..Settings::default()
        };
        let mut meter = Meter::default();
        meter.configure(&settings);
        assert_eq!(meter.change(|m| m.standby = true), None);
        let opening = meter.change(|m| m.spotify = true).unwrap();
        meter.change(|m| m.demo = true);
        assert_ne!(opening, meter.generation);
        assert_eq!(meter.change(|m| m.standby = true), None);
        assert!(!meter.wanted());
        assert!(meter.change(|m| m.demo = false).is_some());
        meter.change(|m| m.standby = false);
        assert!(!meter.wanted());
        assert!(meter.change(|m| m.standby = true).is_some());
        meter.change(|m| m.hidden = true);
        assert!(!meter.wanted());
        meter.change(|m| m.paused = true);
        assert_eq!(meter.change(|m| m.hidden = false), None);
        assert!(meter.change(|m| m.paused = false).is_some());
        meter.change(|m| m.spotify = false);
        assert!(!meter.wanted());
        assert!(meter.change(|m| m.youtube = true).is_some());
        settings.pet_music_meter = false;
        meter.change(|m| m.configure(&settings));
        assert!(!meter.wanted());
        settings.pet_music_meter = true;
        settings.pet.clear();
        assert_eq!(meter.change(|m| m.configure(&settings)), None);
        settings.pet = "cloud".into();
        settings.active_integrations.clear();
        assert_eq!(meter.change(|m| m.configure(&settings)), None);
    }
}
