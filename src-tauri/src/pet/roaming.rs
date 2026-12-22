// A visit owns its clock. Only the main thread changes the route, and a
// late pointer reply is discarded after a pickup, a new request or home.
use std::sync::Mutex;
use std::time::Instant;

use ring::rand::{SecureRandom, SystemRandom};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use super::{Pet, Point, Reason, Rect, Rest, Screens, Visit, LABEL};
use crate::platform;

fn roll() -> u32 {
    let mut bytes = [0; 4];
    let _ = SystemRandom::new().fill(&mut bytes);
    u32::from_ne_bytes(bytes)
}

impl Visit {
    pub(super) fn idle(&self) -> bool {
        self.drag.is_none() && self.aside.is_none() && !self.drop.expanded() && !self.drop.moving()
    }

    pub(super) fn stop_outing(&mut self) {
        if self.trip.take().is_some() { self.drop.stop(); }
    }

    pub(super) fn finish_outing(&mut self) -> Option<Point> {
        let trip = self.trip.take()?;
        let world = &self.screens.world;
        self.drop.pos = self.drop.floor_point(world);
        if let Some(label) = trip.seat.filter(|_| !crate::dock::pet_auto_hide()) {
            if let Some(bar) = crate::dock::pet_bars().iter().find(|b| b.label == label
                && (b.left..b.right).contains(&self.drop.pos[0]))
            {
                self.drop.sit(world, bar);
                self.perched = true;
            }
        }
        if trip.reason == Reason::Stroll { self.routine.pause(roll()); }
        Some(trip.pointer)
    }
}

impl Pet {
    pub(super) fn cancel_plan(&mut self) {
        if let Some((_, timer)) = self.alarm.take() { timer.abort(); }
        self.pending = None;
        self.request += 1;
    }

    pub(super) fn plan(&mut self, app: &AppHandle) {
        let Some(v) = self.visit.as_mut() else { return };
        let idle = v.idle() && self.pending.is_none();
        if idle && self.roaming && v.routine.seek {
            v.routine.seek = false;
            return self.sample(app, Reason::Approval);
        }
        let next = v.routine.deadline(Instant::now(), idle, self.roaming && !self.reduced, roll);
        if self.alarm.as_ref().map(|a| a.0) == next { return; }
        if let Some((_, timer)) = self.alarm.take() { timer.abort(); }
        let Some(at) = next else { return };
        let handle = app.clone();
        let timer = tauri::async_runtime::spawn(async move {
            tokio::time::sleep_until(at.into()).await;
            let app = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                let state = app.state::<Mutex<Pet>>();
                let mut pet = state.lock().unwrap();
                if pet.alarm.as_ref().map(|a| a.0) != Some(at) { return; }
                pet.alarm = None;
                let mode = pet.mode;
                let Some(v) = pet.visit.as_mut().filter(|v| v.idle()) else { return };
                if v.routine.ring(Instant::now()) {
                    pet.sample(&app, Reason::Stroll);
                } else if let Some(win) = app.get_webview_window(LABEL) {
                    let _ = win.emit_to(LABEL, "pet-frame", v.frame(mode));
                }
            });
        });
        self.alarm = Some((at, timer));
    }

    fn sample(&mut self, app: &AppHandle, reason: Reason) {
        self.cancel_plan();
        let Some(visit) = self.visit.as_mut() else { return };
        let Some(win) = app.get_webview_window(LABEL) else { return };
        if let Some(screens) = Screens::read(app, &win, self.mode) { visit.screens = screens; }
        let displays = visit.screens.world.displays.clone();
        let request = self.request;
        self.pending = Some((reason, Vec::new()));
        let handle = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let blocked = crate::dock::pet_fullscreen(&displays);
            let app = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                let state = app.state::<Mutex<Pet>>();
                let mut pet = state.lock().unwrap();
                if pet.request != request { return; }
                pet.pending = Some((reason, blocked));
                drop(pet);
                platform::pet_pointer_once(app, request);
            });
        });
    }

    pub(super) fn start_outing(&mut self, app: &AppHandle, win: &WebviewWindow,
        reason: Reason, pointer: Option<Point>, blocked: &[Rect])
    {
        let Some(v) = self.visit.as_mut() else { return };
        if self.roaming && v.idle() && !self.hovered {
            let world = &mut v.screens.world;
            world.bars = crate::dock::pet_bars();
            let route = pointer.and_then(|p| v.drop.outing(world, reason, p, blocked,
                crate::dock::pet_auto_hide(), self.reduced, roll()));
            if let Some((trip, step)) = route {
                v.perched = false;
                v.trip = Some(trip);
                return self.update(app, win, step);
            }
            if reason == Reason::Stroll && !self.reduced {
                v.routine.pause(roll());
                let _ = win.emit_to(LABEL, "pet-frame", v.frame(self.mode));
            }
        }
        self.plan(app);
    }
}

pub fn settings_saved(app: &AppHandle, enabled: bool) {
    let state = app.state::<Mutex<Pet>>();
    let mut pet = state.lock().unwrap();
    if enabled == pet.roaming { return; }
    pet.roaming = enabled;
    if pet.pending.is_some() { pet.cancel_plan(); }
    let mode = pet.mode;
    if let Some(v) = pet.visit.as_mut() {
        v.stop_outing();
        v.routine.seek = false;
        if let Some(win) = app.get_webview_window(LABEL) { v.place(&win, mode); }
    }
    pet.plan(app);
}

#[tauri::command]
pub fn pet_activity(app: AppHandle, finished: bool, waiting: Option<String>) {
    let Some(win) = app.get_webview_window(LABEL) else { return };
    let state = app.state::<Mutex<Pet>>();
    let mut pet = state.lock().unwrap();
    let (mode, reduced) = (pet.mode, pet.reduced);
    let Some(v) = pet.visit.as_mut() else { return };
    let changed = waiting != v.routine.waiting;
    let rested = v.routine.rest != Rest::Awake;
    v.routine.activity(Instant::now(), waiting);
    let interrupt = finished && v.trip.as_ref().is_some_and(|t| t.reason == Reason::Stroll);
    if changed || interrupt { v.stop_outing(); }
    if changed || rested || interrupt { v.place(&win, mode); }
    if finished && !reduced && v.idle() {
        let _ = win.emit_to(LABEL, "pet-hop", ());
    }
    if changed && pet.pending.is_some() { pet.cancel_plan(); }
    pet.plan(&app);
}
