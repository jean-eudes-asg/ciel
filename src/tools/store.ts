// What the Tools know, kept up to date from Rust's events: the clipboard
// history, the shelf, timers, controls and the weather. Views read it; a
// change marks the island dirty (State.notify), nothing polls.

import { Bridge, onEvent } from "../core/bridge";
import { State } from "../core/state";
import type { ClipState, Controls, LauncherApp, ShelfFile, TimerItem, ToolId, Weather } from "../core/tools";
import { DEFAULT_TOOL_PREFS, type ToolPrefs } from "../core/tools";

/** A multi-file drop produces one event per completed copy in both windows. */
export function onShelfChanged(refresh: () => void) {
  let timer = 0;
  return onEvent("shelf-changed", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(refresh, 100);
  });
}

class ToolStore {
  clip: ClipState = { on: false, watching: false, items: [] };
  shelf: ShelfFile[] = [];
  timers: TimerItem[] = [];
  controls: Controls | null = null;
  /** The user's own apps, beside the controls; read once, again when the controls come back. */
  apps: LauncherApp[] = [];
  weather: Weather | null = null;
  /** The tab the Tools view opens on: the last one used. */
  tab: ToolId = "timers";
  /** A tool asked from elsewhere (the Today card, a shortcut) to open on. */
  wanted: ToolId | null = null;
  /** A file is being dragged out of the shelf: the island must not swallow it back. */
  draggingOut = false;

  /** A timer or reminder rang (the island makes Ciel look up and chime). */
  onRang: ((t: TimerItem) => void) | null = null;

  private started = false;
  private reads = { timers: 0, clip: 0, shelf: 0, apps: 0, controls: 0, weather: 0 };
  private location = "";
  weatherFailed = false;

  get prefs(): ToolPrefs {
    return { ...DEFAULT_TOOL_PREFS, ...(State.settings.tools ?? {}) };
  }

  /** Saves a change to the tools' settings (Rust follows: clipboard watch, weather place…). */
  setPrefs(change: Partial<ToolPrefs>) {
    const before = this.prefs;
    const next = { ...before, ...change };
    State.settings.tools = next;
    if (next.weatherPlace !== before.weatherPlace || next.weatherLat !== before.weatherLat || next.weatherLon !== before.weatherLon) {
      this.weather = null;
      this.weatherFailed = false;
      this.reads.weather++;
      this.location = "";
    }
    void Bridge.saveSettings(State.settings);
    State.notify();
  }

  start() {
    if (this.started) return;
    this.started = true;
    // Today also shows the latest file, even before the first visit to Shelf.
    void onShelfChanged(() => void this.refreshShelf());
    void this.refreshShelf();
    void onEvent<ClipState>("clipboard", (s) => {
      this.reads.clip++;
      this.clip = s;
      State.notify();
    });
    void onEvent<TimerItem[]>("timers", (list) => {
      this.reads.timers++;
      this.timers = list;
      State.notify();
    });
    void onEvent<TimerItem>("timer-rang", (t) => this.onRang?.(t));
    void onEvent<Controls>("controls", (c) => {
      this.reads.controls++;
      this.controls = c;
      State.notify();
    });
    void onEvent<Weather>("weather", w => this.acceptWeather(w));
    void this.refreshTimers();
    void this.refreshClipboard();
    this.syncWeather();
    // The microphones' state matters at once (the folded island says "Mic off").
    void this.refreshControls(true);
  }

  // A newer read or a pushed event supersedes the snapshot still in flight.
  async refreshTimers() {
    const read = ++this.reads.timers;
    const list = await Bridge.timersList();
    if (list && read === this.reads.timers) {
      this.timers = list;
      State.notify();
    }
  }

  async refreshClipboard() {
    const read = ++this.reads.clip;
    const clip = await Bridge.clipboardState();
    if (clip && read === this.reads.clip) {
      this.clip = clip;
      State.notify();
    }
  }

  /** `light`: the sound and the microphones only, not the slow screens and radios. */
  async refreshControls(light = false) {
    const read = ++this.reads.controls;
    const c = await Bridge.controlsState(light);
    if (c && read === this.reads.controls) {
      this.controls = c;
      State.notify();
    }
  }

  async refreshApps() {
    const read = ++this.reads.apps;
    const apps = await Bridge.launcherApps();
    if (apps && read === this.reads.apps) {
      this.apps = apps;
      State.notify();
    }
  }

  async refreshShelf() {
    const read = ++this.reads.shelf;
    const list = await Bridge.shelfList();
    if (list && read === this.reads.shelf) {
      this.shelf = list;
      State.notify();
    }
  }

  /** Only fetch after Rust confirms a new place, including changes in Settings. */
  syncWeather(saved?: ToolPrefs) {
    const { weatherPlace, weatherLat, weatherLon } = this.prefs;
    if (saved && (saved.weatherPlace !== weatherPlace || saved.weatherLat !== weatherLat || saved.weatherLon !== weatherLon)) return;
    const key = JSON.stringify([weatherPlace, weatherLat, weatherLon]);
    if (key === this.location) return;
    this.location = key;
    this.reads.weather++;
    this.weather = null;
    this.weatherFailed = false;
    if (weatherPlace) void this.refreshWeather(false);
    State.notify();
  }

  private acceptWeather(w: Weather) {
    const { weatherPlace, weatherLat, weatherLon } = this.prefs;
    if (!weatherPlace || w.place !== weatherPlace || w.lat !== weatherLat || w.lon !== weatherLon) return;
    if (this.weather && this.weather.at >= w.at) return;
    this.reads.weather++;
    this.weather = w;
    this.weatherFailed = false;
    State.notify();
  }

  async refreshWeather(force: boolean) {
    if (!this.prefs.weatherPlace) return;
    const read = ++this.reads.weather;
    if (this.weatherFailed) {
      this.weatherFailed = false;
      State.notify();
    }
    const w = await Bridge.weatherNow(force);
    if (read !== this.reads.weather) return;
    if (w) this.acceptWeather(w);
    else if (!this.weather) {
      this.weatherFailed = true;
      State.notify();
    }
  }

  /** Opens the Tools view on `tool` (the island's own setView does the rest). */
  want(tool: ToolId) {
    this.wanted = tool;
    this.tab = tool;
  }
}

export const Tools = new ToolStore();
