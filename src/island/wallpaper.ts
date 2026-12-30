// Ciel's wallpapers, island side. The island knows his mood, so it decides
// when the pictures change: a new phase of the day, a mood that has settled
// (the lock screen at most every few minutes), every `refreshMinutes`, and
// when the session locks or unlocks. It hands still pictures to Rust or,
// in live mode, tells the live windows what to draw. The lock
// screen may follow the layout background alone or show the flip clock: drawn when
// the session locks, then every minute while it stays locked, never while it
// isn't. With the desktop and the lock screen both off it does nothing at
// all: no timer, no rendering, no call.

import {
  backgroundKey, desktopFrame, desktopSpan, primaryIndex, refreshPeriod, type DesktopFrame, type DesktopSpan, type Layout,
} from "../desktop/layout";
import { language } from "../i18n/i18n";
import { desktopData } from "./desktop-data";
import { Bridge, emitToWindow, onEvent, broadcast, type WallpaperMonitor, type WallpaperPhoto } from "../core/bridge";
import { State } from "../core/state";
import { HOST_OS } from "../core/pills";
import type { BotStateName } from "../core/layout";
import type { AnyCanvas } from "../sky/canvas";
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

interface DesktopPicture {
  layout: Layout;
  widgets?: DesktopFrame;
  span?: DesktopSpan;
  index: number;
  perMonitor: boolean;
}

/** Everything the controller reaches outside itself (the tests replace it). */
export interface WallpaperDeps {
  now(): Date;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
  sessionLocked(): Promise<boolean | null>;
  monitors(): Promise<WallpaperMonitor[] | null>;
  perMonitor: boolean;
  setDesktop(monitorId: string, png: Uint8Array): Promise<void>;
  setLockScreen(png: Uint8Array): Promise<void>;
  lockError?(message: string): void;
  /** False when this desktop can't run live windows. */
  live(enabled: boolean): Promise<boolean>;
  emitScene(scene: LiveScene): void;
  photos(theme: Theme): Promise<WallpaperPhoto[] | null>;
  loadPhoto(path: string): Promise<ImageBitmap | null>;
  render(spec: SceneSpec, width: number, height: number, t: number, photo: ImageBitmap | null, desktop?: DesktopPicture): Promise<Uint8Array>;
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
  /** A clock changes only the primary display. Remember the backgrounds Windows has applied. */
  private backgrounds = new Map<string, string>();
  private layoutScreens = "";
  private lockScreens = "";
  private lockFailure = "";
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

  /** Opt-in background only. Never build a DesktopFrame for the lock screen. */
  private get lockLayout(): Layout | undefined {
    const { lockScreen, lockStyle, studio } = this.prefs;
    return lockScreen && lockStyle === "desktop" && studio?.enabled ? studio.layouts[studio.active] : undefined;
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
          if (!this.timers.has("prefs")) this.refresh("desktop", true);
        }
      });
    }
    if (!prefs.desktop || !prefs.studio?.enabled || this.liveOn) this.backgrounds.clear();
    if (prefsChanged) {
      this.cancel("desktop-minute");
      if (!prefs.lockScreen) {
        this.shown.lock.key = "";
        this.lockFailure = "";
      }
      this.scheduleDesktop();
      // New settings show at once (a slider saves when it is let go).
      this.later("prefs", 400, () => this.refreshAll(false));
      return;
    }
    if (moodChanged) {
      if (this.liveOn) this.later("live", TIMING.liveDebounceMs, () => void this.pushLive());
      if (prefs.desktop && !this.liveOn && !prefs.studio?.enabled) this.later("desktop", TIMING.stillDebounceMs, () => this.refresh("desktop", false));
      if (prefs.lockScreen && !this.clockOnLock && !this.lockLayout) this.later("lock", TIMING.stillDebounceMs, () => this.refresh("lock", false));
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

  // Static layouts have no minute tick to pick up a new display. A panel
  // moving can send the same event without changing any of the screens.
  screensChanged() {
    if ((!this.prefs.desktop || !this.prefs.studio?.enabled) && !this.lockLayout) return;
    const version = this.sceneVersion;
    this.later("screens", 400, async () => {
      if (version !== this.sceneVersion) return;
      if (this.liveOn) void this.pushLive();
      if (this.liveOn && !this.lockLayout) return;
      const screens = JSON.stringify(await this.deps.monitors());
      if (version !== this.sceneVersion) return;
      if (this.lockLayout && screens !== this.lockScreens) this.refresh("lock", true);
      if (screens !== this.layoutScreens) this.refresh("desktop", true);
    });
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
    this.backgrounds.clear();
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

  private refreshAll(manual: boolean) {
    if (this.liveOn) {
      this.liveKey = "";
      void this.pushLive();
    }
    if (this.prefs.desktop && !this.liveOn) this.refresh("desktop", true);
    // Widget edits don't affect the lock image. "Apply now" still reloads
    // it, e.g. after downloading a missing background.
    if (this.prefs.lockScreen) this.refresh("lock", manual || !this.lockLayout, true);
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
      const due = now - this.shown[target].at >= refresh;
      // The flip clock keeps its own minutes while locked. A static
      // background only needs another attempt after a failed write.
      if (target === "lock" && (this.clockOnLock || this.lockLayout)) {
        if (this.lockFailure && due) this.refresh("lock", true);
        continue;
      }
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
    if (target === "lock" && this.lockLayout) return "background|" + backgroundKey(this.lockLayout);
    return this.sceneKey();
  }

  private photoTurn(): number {
    return Math.floor(this.deps.now().getTime() / TIMING.photoTurnMs);
  }

  /** The photo to show for a theme, if its source is photos and there are some. */
  private async photoFor(theme: Theme, layout?: Layout): Promise<string | null> {
    if (layout) return layout.image ? "desktop:" + layout.image : null;
    if (this.prefs.sources[theme] !== "photos") return null;
    const list = (await this.deps.photos(theme)) ?? [];
    if (list.length === 0) return null;
    return list[this.photoTurn() % list.length].path;
  }

  private async renderLock(now: Date, monitors: WallpaperMonitor[]) {
    const index = primaryIndex(monitors);
    const primary = monitors[index];
    const w = primary?.width ?? 1920, h = primary?.height ?? 1080;
    if (this.clockOnLock) return this.deps.renderClock(w, h, now);
    const layout = this.lockLayout;
    const spec = sceneSpec(now, this.mood, this.prefs, { lockScreen: true });
    const path = await this.photoFor(spec.theme, layout);
    const photo = path ? await this.deps.loadPhoto(path) : null;
    // Always use a clean primary crop, never the desktop PNG or a frame
    // containing personal data (even on a single monitor).
    const picture = layout && {
      layout: { ...layout, items: [] }, index, perMonitor: true,
      span: layout.span ? desktopSpan(monitors) : undefined,
    };
    return this.deps.render(spec, w, h, secondsOfDay(now), photo, picture);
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
      const monitors = (await this.deps.monitors()) ?? [];
      if (version !== this.sceneVersion) return;
      if (target === "lock") {
        const png = await this.renderLock(now, monitors);
        if (version !== this.sceneVersion) return;
        this.shown.lock.key = "";
        await this.deps.setLockScreen(png);
        if (version !== this.sceneVersion) return;
        this.lockScreens = JSON.stringify(monitors);
        if (this.lockFailure) this.deps.lockError?.("");
        this.lockFailure = "";
        this.shown[target] = { key, at: this.deps.now().getTime() };
        return;
      }
      const desktop = this.desktop(now);
      const primary = monitors[primaryIndex(monitors)];
      const choice = chooseScene(now, this.mood, this.prefs);
      const path = await this.photoFor(choice.theme, desktop?.layout);
      const photo = path ? await this.deps.loadPhoto(path) : null;
      if (version !== this.sceneVersion) return;
      const t = secondsOfDay(now);
      if (desktop) this.layoutScreens = JSON.stringify(monitors);
      for (const id of this.backgrounds.keys()) {
        if (!monitors.some(m => m.id === id && m !== primary)) this.backgrounds.delete(id);
      }
      if (!primary) throw new Error("no monitors");
      const spec = sceneSpec(now, this.mood, this.prefs, { choice });
      const { perMonitor } = this.deps;
      // GNOME takes a single PNG even when each screen gets its own copy.
      const span = desktop && (perMonitor ? desktop.layout.span : primary.canSpan) ? desktopSpan(monitors) : undefined;
      for (const [index, m] of monitors.entries()) {
        if (!perMonitor && m !== primary) continue;
        const background = desktop && m !== primary
          ? JSON.stringify([backgroundKey(desktop.layout), !!photo,
            span ? [span.width, span.height, span.screens[index]] : [m.width, m.height]]) : null;
        if (background && this.backgrounds.get(m.id) === background) continue;
        const picture = desktop && { layout: desktop.layout, widgets: m === primary ? desktop : undefined, span, index, perMonitor };
        const { width, height } = perMonitor ? m : span ?? m;
        const png = await this.deps.render(spec, width, height, t, photo, picture);
        if (version !== this.sceneVersion || this.liveOn) return;
        this.backgrounds.delete(m.id);
        await this.deps.setDesktop(m.id, png);
        if (version !== this.sceneVersion) return;
        if (background) this.backgrounds.set(m.id, background);
      }
      if (version !== this.sceneVersion) return;
      this.shown[target] = { key, at: this.deps.now().getTime() };
      if (desktop && !refreshPeriod(desktop.layout, desktop.timer, now.getTime())) this.cancel("desktop-minute");
    } catch (err) {
      if (version !== this.sceneVersion) return;
      this.deps.log(`wallpaper: the ${target} picture failed: ${String(err)}`);
      if (target === "lock") {
        this.shown.lock.key = "";
        this.lockFailure = String(err);
        this.deps.lockError?.(this.lockFailure);
      }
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
    const photoPath = await this.photoFor(choice.theme, desktop?.layout);
    const monitors = desktop ? (await this.deps.monitors()) ?? [] : [];
    if (!this.liveOn || version !== this.liveVersion) return;
    const scene: LiveScene = {
      ...(desktop ? { desktop, language: language(), primary: primaryIndex(monitors),
        span: desktop.layout.span ? desktopSpan(monitors) : undefined } : {}),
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
  let spanned: { key: string; canvas: AnyCanvas; clean?: AnyCanvas; drop: number } | undefined;
  return {
    now: () => new Date(),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id),
    setInterval: (fn, ms) => window.setInterval(fn, ms),
    clearInterval: (id) => window.clearInterval(id),
    sessionLocked: Bridge.wallpaperSessionLocked,
    monitors: Bridge.wallpaperMonitors,
    perMonitor: HOST_OS === "windows",
    setDesktop: (id, png) => Bridge.wallpaperSetDesktop(id, png),
    setLockScreen: (png) => Bridge.wallpaperSetLockScreen(png),
    lockError: message => void emitToWindow("settings", WALLPAPER_EVENTS.lockError, message),
    live: (enabled) => Bridge.wallpaperLive(enabled),
    emitScene: (scene) => void broadcast(WALLPAPER_EVENTS.scene, scene),
    photos: (theme) => Bridge.wallpaperPhotos(theme),
    loadPhoto: keptPhoto,
    render: async (spec, width, height, t, bitmap, desktop) => {
      if (desktop) {
        const { drawBackground, drawWidgets, loadWidgetFont } = await import("../desktop/paint");
        const { makeCanvas, context, toPng } = await import("../sky/canvas");
        const { layout, widgets, span, index, perMonitor } = desktop;
        if (widgets) await loadWidgetFont();
        const paint = (w: number, h: number, frame?: DesktopFrame) => {
          const canvas = makeCanvas(w, h);
          const ctx = context(canvas);
          drawBackground(ctx, layout, bitmap);
          if (frame) drawWidgets(ctx, frame, new Date());
          return canvas;
        };
        if (!span) return toPng(paint(width, height, widgets));

        const key = JSON.stringify([backgroundKey(layout), !!bitmap, perMonitor ? [span.width, span.height] : [span, index]]);
        const cached = spanned?.key === key ? spanned : undefined;
        const canvas = cached?.canvas ?? makeCanvas(span.width, span.height);
        const ctx = context(canvas);
        let clean = cached?.clean;
        let output = canvas;
        if (layout.span) {
          if (!cached) drawBackground(ctx, layout, bitmap);
          const m = span.screens[index];
          const slice = () => {
            const part = makeCanvas(m.width, m.height);
            context(part).drawImage(canvas, m.x, m.y, m.width, m.height, 0, 0, m.width, m.height);
            return part;
          };
          if (perMonitor) {
            output = slice();
            if (widgets) drawWidgets(context(output), widgets, new Date());
          } else {
            // Restore only the primary before drawing the next clock. The
            // rest of GNOME's PNG stays intact between ticks.
            if (clean) ctx.drawImage(clean, m.x, m.y);
            else clean = slice();
            if (widgets) drawWidgets(ctx, widgets, new Date(), m);
          }
        } else {
          // A separate canvas keeps even a zoomed photo inside its screen.
          for (const [i, m] of span.screens.entries()) {
            if (cached && i !== index) continue;
            ctx.drawImage(paint(m.width, m.height, i === index ? widgets : undefined), m.x, m.y);
          }
        }
        window.clearTimeout(spanned?.drop);
        spanned = { key, canvas, clean, drop: window.setTimeout(() => { spanned = undefined; }, 3 * 60_000) };
        return toPng(output);
      }
      const { renderPng } = await import("../sky/render");
      return await renderPng(spec, width, height, t, bitmap);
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
 * The photo last drawn, decoded once: a desktop with a clock is redrawn every
 * minute, and decoding a large photo again each time held the island for
 * half a second. Let go a few minutes after its last use.
 */
let kept: { path: string; bitmap: Promise<ImageBitmap | null>; drop: number } | null = null;
function keptPhoto(path: string): Promise<ImageBitmap | null> {
  if (kept?.path !== path) {
    const bitmap = decodePhoto(path);
    kept = { path, bitmap, drop: 0 };
    void bitmap.then((b) => {
      if (!b && kept?.bitmap === bitmap) kept = null;
    });
  }
  const mine = kept;
  window.clearTimeout(mine.drop);
  mine.drop = window.setTimeout(() => {
    if (kept === mine) kept = null;
  }, 3 * 60_000);
  return mine.bitmap;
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
  await onEvent<null>("screen-changed", () => controller.screensChanged());
  await onEvent<null>("work-area-changed", () => controller.screensChanged());
  await onEvent<null>(WALLPAPER_EVENTS.preview, () => {
    void emitToWindow("settings", WALLPAPER_EVENTS.data, desktopData(wallpaperPrefs(State.settings.wallpaper), new Date()));
  });
  return controller;
}
