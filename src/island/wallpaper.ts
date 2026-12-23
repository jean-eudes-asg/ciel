// Ciel's wallpapers, island side. The island knows his mood, so it decides
// when the pictures change: a new phase of the day, a mood that has settled
// (the lock screen at most every few minutes), every `refreshMinutes`, and
// when the session locks or unlocks. It renders one PNG per display and hands
// it to Rust, or, in live mode, tells the live windows what to draw. The lock
// screen may show the screensaver's flip clock instead of the sky: drawn when
// the session locks, then every minute while it stays locked, never while it
// isn't. With the desktop and the lock screen both off it does nothing at
// all: no timer, no rendering, no call.

import { desktopFrame, refreshPeriod, type DesktopFrame } from "../desktop/layout";
import { language } from "../i18n/i18n";
import { desktopData } from "./desktop-data";
import { Bridge, emitToWindow, onEvent, broadcast, type WallpaperMonitor, type WallpaperPhoto } from "../core/bridge";
import { State } from "../core/state";
import { HOST_OS } from "../core/pills";
import type { BotStateName } from "../core/layout";
import { wallpaperPrefs, type Theme, type WallpaperPrefs } from "../sky/prefs";
import { chooseScene, sceneSpec, secondsOfDay, type SceneSpec } from "../sky/scenes";
import { WALLPAPER_EVENTS, decodePhoto, type LiveScene } from "../sky/live";
import { Tools } from "../tools/store";
import { themeForWeather } from "../core/weather";

export { WALLPAPER_EVENTS, type LiveScene } from "../sky/live";

export const TIMING = {
  /** How often the phase of the day and the refresh are checked while on. */
  tickMs: 60_000,
  /** A new mood reaches the live windows after this. */
  liveDebounceMs: 1_500,
  /** A mood must hold this long before still pictures are redrawn for it. */
  stillDebounceMs: 20_000,
  /** Desktop stills: at most this often, unless asked. */
  stillMinGapMs: 60_000,
  /** The lock screen: at most this often, unless asked. */
  lockMinGapMs: 3 * 60_000,
  /** Photos take turns, one per hour. */
  photoTurnMs: 3_600_000,
} as const;

/** Everything the controller reaches outside itself (the tests replace it). */
export interface WallpaperDeps {
  now(): Date;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
  sessionLocked(): Promise<boolean | null>;
  monitors(): Promise<WallpaperMonitor[] | null>;
  setDesktop(monitorId: string, png: Uint8Array): Promise<void>;
  setLockScreen(png: Uint8Array): Promise<void>;
  /** False when this desktop can't run live windows. */
  live(enabled: boolean): Promise<boolean>;
  emitScene(scene: LiveScene): void;
  photos(theme: Theme): Promise<WallpaperPhoto[] | null>;
  /** A PNG of `spec` at `width`×`height`; `photo` is a cached photo's path. */
  render(spec: SceneSpec, width: number, height: number, t: number, photo: string | null, desktop?: DesktopFrame): Promise<Uint8Array>;
  /** A PNG of the screensaver's flip clock showing `now`, for the lock screen. */
  renderClock(width: number, height: number, now: Date): Promise<Uint8Array>;
  log(message: string): void;
}

type Target = "desktop" | "lock";

export class WallpaperController {
  private deps: WallpaperDeps;
  private prefs: WallpaperPrefs = wallpaperPrefs({});
  private prefsKey = "";
  private rawPrefs: unknown = undefined;
  private mood: BotStateName = "idle";
  private liveOn = false;
  /** Live mode as the settings ask for it; liveOn is what actually runs. */
  private liveWanted = false;
  private ticker: number | null = null;
  private timers = new Map<string, number>();
  /** What each still shows and when it was last drawn. */
  private shown: Record<Target, { key: string; at: number }> = {
    desktop: { key: "", at: -Infinity },
    lock: { key: "", at: -Infinity },
  };
  private liveKey = "";
  private sceneVersion = 0;
  private liveVersion = 0;

  private desktop(now: Date): DesktopFrame | undefined {
    const studio = this.prefs.studio;
    return this.prefs.desktop && studio?.enabled ? desktopFrame(studio, desktopData(this.prefs, now)) : undefined;
  }
  private running: Record<Target, boolean> = { desktop: false, lock: false };
  private again: Record<Target, boolean> = { desktop: false, lock: false };
  /** The session, as the last lock or unlock said. */
  private locked = false;

  constructor(deps: WallpaperDeps) {
    this.deps = deps;
  }

  get enabled(): boolean {
    return this.prefs.desktop || this.prefs.lockScreen;
  }

  /** The lock screen shows the flip clock, not the sky. */
  private get clockOnLock(): boolean {
    return this.prefs.lockScreen && this.prefs.lockStyle === "clock";
  }

  get isLive(): boolean {
    return this.liveOn;
  }

  /** Settings or mood may have changed. Cheap when nothing did (State notifies often). */
  update(raw: unknown, mood: BotStateName) {
    if (raw === this.rawPrefs && mood === this.mood) return;
    this.rawPrefs = raw;
    const prefs = wallpaperPrefs(raw);
    const key = JSON.stringify(prefs);
    const prefsChanged = key !== this.prefsKey;
    if (prefsChanged) {
      this.sceneVersion++;
      this.liveVersion++;
    }
    const moodChanged = mood !== this.mood;
    this.prefs = prefs;
    this.prefsKey = key;
    this.mood = mood;
    if (!this.enabled) {
      this.stop();
      return;
    }
    if (this.ticker == null) this.ticker = this.deps.setInterval(() => this.tick(), TIMING.tickMs);
    const wantLive = prefs.desktop && prefs.live;
    if (wantLive !== this.liveWanted) {
      this.liveWanted = wantLive;
      this.liveOn = wantLive;
      this.liveKey = "";
      void this.deps.live(wantLive).then((ok) => {
        // No live windows on this desktop: the still picture stands in.
        if (ok === false && wantLive && this.liveWanted) {
          this.deps.log("wallpaper: live unavailable, using a still picture");
          this.liveOn = false;
          this.scheduleDesktop();
          this.refresh("desktop", true);
        }
      });
    }
    if (prefsChanged) {
      this.cancel("desktop-minute");
      this.scheduleDesktop();
      // New settings show at once (a slider saves when it is let go).
      this.later("prefs", 400, () => this.refreshAll(true));
      return;
    }
    if (moodChanged) {
      if (this.liveOn) this.later("live", TIMING.liveDebounceMs, () => void this.pushLive());
      if (prefs.desktop && !this.liveOn && !prefs.studio?.enabled) this.later("desktop", TIMING.stillDebounceMs, () => this.refresh("desktop", false));
      if (prefs.lockScreen && !this.clockOnLock) this.later("lock", TIMING.stillDebounceMs, () => this.refresh("lock", false));
    }
  }

  // A still desktop has no clock of its own. Align updates with the minute
  // boundary. Live windows keep time locally and pause with the display.
  private scheduleDesktop(retryIn = 0) {
    if (this.liveOn || !this.prefs.desktop || !this.prefs.studio?.enabled) return;
    const { layouts, active, timer } = this.prefs.studio;
    const now = this.deps.now().getTime();
    const period = refreshPeriod(layouts[active], timer, now);
    if (!period && !retryIn) return;
    const minute = 60_000 - now % 60_000;
    const delay = (period === 1000 ? Math.min(minute, timer.end - now) : minute) + 100;
    const version = this.sceneVersion;
    this.later("desktop-minute", period ? delay : retryIn, async () => {
      const locked = await this.deps.sessionLocked();
      if (version !== this.sceneVersion) return;
      if (locked === true || (this.prefs.lockScreen && this.locked)) {
        // A countdown can finish while locked. Check again even if it was the last timer.
        this.scheduleDesktop(TIMING.tickMs);
        return;
      }
      this.scheduleDesktop();
      this.refresh("desktop", false, true);
    });
  }

  /** "Apply now": everything, at once. */
  applyNow() {
    if (!this.enabled) return;
    this.refreshAll(true);
  }

  /**
   * The session was locked or unlocked: the lock screen catches up with the
   * mood, now. The flip clock is drawn as it locks, and not as it unlocks.
   */
  session(locked: boolean) {
    this.locked = locked;
    if (!locked && this.prefs.studio?.enabled) this.refresh("desktop", false, true);
    if (!this.prefs.lockScreen) return;
    if (this.clockOnLock) {
      if (locked) this.clockMinute();
      else this.cancel("clock");
      return;
    }
    this.refresh("lock", false, true);
  }

  /**
   * The flip clock as it is now, and again at each new minute while the
   * session stays locked. Rust says "locked" again at each minute too
   * (wallpaper/session.rs), for when a hidden page's timers are held back.
   */
  private clockMinute() {
    this.refresh("lock", false, true);
    const intoMinute = this.deps.now().getTime() % 60_000;
    this.later("clock", 60_000 - intoMinute + 500, () => {
      if (this.locked && this.clockOnLock) this.clockMinute();
    });
  }

  /** A live window (re)loaded: tell it what to draw. */
  liveReady() {
    if (!this.liveOn) return;
    this.liveKey = "";
    void this.pushLive();
  }

  /** Everything off: timers gone, live windows closed. */
  stop() {
    this.sceneVersion++;
    if (this.ticker != null) this.deps.clearInterval(this.ticker);
    this.ticker = null;
    for (const id of this.timers.values()) this.deps.clearTimeout(id);
    this.timers.clear();
    if (this.liveWanted) {
      this.liveWanted = false;
      this.liveOn = false;
      void this.deps.live(false);
    }
    this.liveKey = "";
    this.shown.desktop.key = "";
    this.shown.lock.key = "";
  }

  // ── Scheduling ──────────────────────────────────────────────────────────────

  private later(name: string, ms: number, fn: () => void) {
    this.cancel(name);
    this.timers.set(name, this.deps.setTimeout(() => {
      this.timers.delete(name);
      fn();
    }, ms));
  }

  private cancel(name: string) {
    const id = this.timers.get(name);
    if (id != null) this.deps.clearTimeout(id);
    this.timers.delete(name);
  }

  private refreshAll(force: boolean) {
    if (this.liveOn) {
      this.liveKey = "";
      void this.pushLive();
    }
    if (this.prefs.desktop && !this.liveOn) this.refresh("desktop", force);
    if (this.prefs.lockScreen) this.refresh("lock", force);
  }

  /** Every minute while on: a new phase or theme, or time for a fresh picture. */
  private tick() {
    if (!this.enabled) return;
    const now = this.deps.now().getTime();
    if (this.liveOn) void this.pushLive();
    const refresh = this.prefs.refreshMinutes * 60_000;
    for (const target of ["desktop", "lock"] as const) {
      if (target === "desktop" && (!this.prefs.desktop || this.liveOn || this.prefs.studio?.enabled)) continue;
      if (target === "lock" && !this.prefs.lockScreen) continue;
      // The flip clock keeps its own minutes, while locked (clockMinute).
      if (target === "lock" && this.clockOnLock) continue;
      const due = now - this.shown[target].at >= refresh;
      const changed = this.sceneKey() !== this.shown[target].key;
      if (due || changed) this.refresh(target, due);
    }
  }

  /**
   * Redraws a still if what it shows changed (or `force`), no sooner than its
   * minimum gap (unless `now`): a request inside the gap waits for its end.
   */
  private refresh(target: Target, force: boolean, now = false) {
    // Live mode draws the desktop itself: no still under it.
    if (target === "desktop" && (!this.prefs.desktop || this.liveOn)) return;
    if (target === "lock" && !this.prefs.lockScreen) return;
    if (!force && this.keyFor(target) === this.shown[target].key) return;
    const gap = target === "lock" ? TIMING.lockMinGapMs : TIMING.stillMinGapMs;
    const wait = this.shown[target].at + gap - this.deps.now().getTime();
    if (!force && !now && wait > 0) {
      if (!this.timers.has(`${target}-gap`)) {
        this.later(`${target}-gap`, wait, () => this.refresh(target, false));
      }
      return;
    }
    void this.draw(target);
  }

  // ── Drawing ─────────────────────────────────────────────────────────────────

  /** Theme, phase, mood and photo: what a picture shows. */
  private sceneKey(): string {
    const { theme, phase } = chooseScene(this.deps.now(), this.mood, this.prefs);
    // Photos take turns; a drawn sky doesn't change with the hour.
    const turn = this.prefs.sources[theme] === "photos" ? this.photoTurn() : "-";
    return `${theme}|${phase}|${this.mood}|${turn}|${this.prefsKey}`;
  }

  /** What a target's picture shows: the scene, or for the flip clock its minute. */
  private keyFor(target: Target): string {
    if (target === "desktop" && this.prefs.studio?.enabled) {
      const now = this.deps.now().getTime();
      return `layout|${Math.floor(now / 60_000)}|${this.prefs.studio.timer.end > now}|${this.prefsKey}`;
    }
    if (target === "lock" && this.clockOnLock) {
      return `clock|${Math.floor(this.deps.now().getTime() / 60_000)}|${this.prefsKey}`;
    }
    return this.sceneKey();
  }

  private photoTurn(): number {
    return Math.floor(this.deps.now().getTime() / TIMING.photoTurnMs);
  }

  /** The photo to show for a theme, if its source is photos and there are some. */
  private async photoFor(theme: Theme): Promise<string | null> {
    if (this.prefs.sources[theme] !== "photos") return null;
    const list = (await this.deps.photos(theme)) ?? [];
    if (list.length === 0) return null;
    return list[this.photoTurn() % list.length].path;
  }

  /** One run at a time per target; a request during a run makes one more after it. */
  private async draw(target: Target) {
    if (this.running[target]) {
      this.again[target] = true;
      return;
    }
    this.running[target] = true;
    const version = this.sceneVersion;
    try {
      const now = this.deps.now();
      const key = this.keyFor(target);
      const desktop = target === "desktop" ? this.desktop(now) : undefined;
      const monitors = (await this.deps.monitors()) ?? [];
      if (target === "lock" && this.clockOnLock) {
        const primary = monitors.find((m) => m.primary) ?? monitors[0];
        await this.deps.setLockScreen(await this.deps.renderClock(primary?.width ?? 1920, primary?.height ?? 1080, now));
        this.shown[target] = { key, at: this.deps.now().getTime() };
        return;
      }
      const choice = chooseScene(now, this.mood, this.prefs);
      const photo = desktop ? (desktop.layout.image ? "desktop:" + desktop.layout.image : null)
        : await this.photoFor(choice.theme);
      if (version !== this.sceneVersion) return;
      const t = secondsOfDay(now);
      if (target === "lock") {
        const primary = monitors.find((m) => m.primary) ?? monitors[0];
        const w = primary?.width ?? 1920;
        const h = primary?.height ?? 1080;
        const spec = sceneSpec(now, this.mood, this.prefs, { choice, lockScreen: true });
        await this.deps.setLockScreen(await this.deps.render(spec, w, h, t, photo));
      } else {
        if (!monitors.length) throw new Error("no monitors");
        const spec = sceneSpec(now, this.mood, this.prefs, { choice });
        for (const m of monitors) {
          const png = await this.deps.render(spec, m.width, m.height, t, photo, desktop);
          if (version !== this.sceneVersion || this.liveOn) return;
          await this.deps.setDesktop(m.id, png);
        }
      }
      if (version !== this.sceneVersion) return;
      this.shown[target] = { key, at: this.deps.now().getTime() };
      if (desktop && !refreshPeriod(desktop.layout, desktop.timer, now.getTime())) this.cancel("desktop-minute");
    } catch (err) {
      if (version !== this.sceneVersion) return;
      this.deps.log(`wallpaper: the ${target} picture failed: ${String(err)}`);
      if (target === "desktop" && this.prefs.studio?.enabled) {
        this.shown.desktop.key = "";
        this.scheduleDesktop(this.prefs.refreshMinutes * 60_000);
      }
      this.shown[target].at = this.deps.now().getTime();
    } finally {
      this.running[target] = false;
      if (this.again[target]) {
        this.again[target] = false;
        this.refresh(target, false, !!this.prefs.studio?.enabled);
      }
    }
  }

  /** Tells the live windows what to draw, when it changed. */
  private async pushLive() {
    if (!this.liveOn) return;
    const version = ++this.liveVersion;
    const now = this.deps.now();
    const choice = chooseScene(now, this.mood, this.prefs);
    const desktop = this.desktop(now);
    const photoPath = desktop ? (desktop.layout.image ? "desktop:" + desktop.layout.image : null)
      : await this.photoFor(choice.theme);
    if (!this.liveOn || version !== this.liveVersion) return;
    const scene: LiveScene = {
      ...(desktop ? { desktop, language: language() } : {}),
      mood: this.mood,
      theme: choice.theme,
      phase: choice.phase,
      photoPath,
      lat: this.prefs.lat,
      lon: this.prefs.lon,
      ciel: { size: this.prefs.cielSize, x: this.prefs.cielX, y: this.prefs.cielY },
    };
    const key = JSON.stringify(scene);
    if (key === this.liveKey) return;
    this.liveKey = key;
    this.deps.emitScene(scene);
  }
}

// ── In the island ─────────────────────────────────────────────────────────────

/** The real world: Tauri, the clock, the renderer (loaded only once needed). */
export function islandDeps(): WallpaperDeps {
  return {
    now: () => new Date(),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id),
    setInterval: (fn, ms) => window.setInterval(fn, ms),
    clearInterval: (id) => window.clearInterval(id),
    sessionLocked: Bridge.wallpaperSessionLocked,
    monitors: async () => {
      const list = await Bridge.wallpaperMonitors();
      // On Linux one picture covers every display: Rust applies the primary
      // one's only, so the others aren't drawn.
      if (!list || HOST_OS === "windows") return list;
      const primary = list.find((m) => m.primary) ?? list[0];
      return primary ? [primary] : [];
    },
    setDesktop: (id, png) => Bridge.wallpaperSetDesktop(id, png),
    setLockScreen: (png) => Bridge.wallpaperSetLockScreen(png),
    live: (enabled) => Bridge.wallpaperLive(enabled),
    emitScene: (scene) => void broadcast(WALLPAPER_EVENTS.scene, scene),
    photos: (theme) => Bridge.wallpaperPhotos(theme),
    render: async (spec, width, height, t, photo, desktop) => {
      const { renderPng } = await import("../sky/render");
      const bitmap = photo ? await decodePhoto(photo) : null;
      try {
        if (desktop) {
          const { drawBackground, drawWidgets } = await import("../desktop/paint");
          const { makeCanvas, context, toPng } = await import("../sky/canvas");
          const canvas = makeCanvas(width, height);
          const ctx = context(canvas);
          drawBackground(ctx, desktop.layout, bitmap);
          drawWidgets(ctx, desktop, new Date());
          return await toPng(canvas);
        }
        return await renderPng(spec, width, height, t, bitmap);
      } finally {
        bitmap?.close();
      }
    },
    renderClock: async (width, height, now) => {
      const { clockPng } = await import("../views/flipclock-picture");
      const s = State.settings;
      const lang = document.documentElement.lang || undefined;
      return clockPng(width, height, now, { format: s.clockFormat, size: s.screensaverSize, date: s.screensaverDate, lang });
    },
    log: (message) => void Bridge.log(message),
  };
}

/**
 * The wallpaper's settings as the sky should wear them: with "Sky" on in the
 * Weather tool, the weather outside (when it isn't clear) stands in for the
 * theme of Ciel's mood. The same object comes back while nothing changed,
 * so the controller's own check stays cheap.
 */
let worn: { raw: unknown; theme: string | null; mood: string; prefs: unknown } | null = null;
function wornPrefs(raw: unknown, mood: BotStateName): unknown {
  const w = Tools.weather;
  const theme = Tools.prefs.skyWeather && w && Date.now() - w.at < 3 * 3_600_000 ? themeForWeather(w.now.code) : null;
  if (worn && worn.raw === raw && worn.theme === theme && worn.mood === mood) return worn.prefs;
  const prefs = theme && raw && typeof raw === "object"
    ? { ...(raw as Record<string, unknown>), moods: { ...((raw as { moods?: object }).moods ?? {}), [mood]: theme } }
    : raw;
  worn = { raw, theme, mood, prefs };
  return prefs;
}

/** Starts the wallpapers' controller in the island. */
export async function registerWallpaper() {
  const controller = new WallpaperController(islandDeps());
  const sync = () => controller.update(wornPrefs(State.settings.wallpaper, State.effectiveState), State.effectiveState);
  State.subscribe(sync);
  sync();
  await onEvent<{ locked: boolean }>(WALLPAPER_EVENTS.session, (e) => controller.session(!!e?.locked));
  await onEvent<null>(WALLPAPER_EVENTS.ready, () => controller.liveReady());
  await onEvent<null>(WALLPAPER_EVENTS.apply, () => controller.applyNow());
  await onEvent<null>(WALLPAPER_EVENTS.preview, () => {
    void emitToWindow("settings", WALLPAPER_EVENTS.data, desktopData(wallpaperPrefs(State.settings.wallpaper), new Date()));
  });
  return controller;
}
