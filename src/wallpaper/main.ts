// The live wallpaper (wallpaper.html): one window per display, behind the
// desktop icons (Rust places it). It draws the island's scene with src/sky,
// animated at 15 frames a second: the clouds drift, the stars twinkle, Ciel
// breathes and blinks in his mood. Paused (a fullscreen app, the battery, a
// locked session) or hidden, it draws nothing and keeps no timer.

import "@fontsource-variable/nunito/wght.css";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { setLanguage } from "../i18n/i18n";
import { backgroundKey, refreshPeriod } from "../desktop/layout";
import { drawBackgroundSlice, drawWidgets, loadWidgetFont, wallpaperContrast } from "../desktop/paint";
import type { WidgetAnimation } from "../desktop/motion";
import { IS_TAURI, emitToWindow, onEvent } from "../core/bridge";
import { wallpaperPrefs } from "../sky/prefs";
import { chooseScene, sceneSpec, secondsOfDay, type SceneSpec } from "../sky/scenes";
import { SkyRenderer } from "../sky/render";
import { WALLPAPER_EVENTS, decodePhoto, type LiveScene } from "../sky/live";
import { makeCanvas, context, type AnyCanvas } from "../sky/canvas";

/** 15 frames a second: the clouds drift slowly and Ciel breathes, so more buys nothing on screen. */
const FRAME_MS = 1000 / 15;
/** Small accents like a twinkling star move more slowly than falling rain. */
const DETAIL_MS = 1000 / 10;
/** The sun moves: the sky is recomputed this often. */
const SKY_REFRESH_MS = 10 * 60_000;
/** A new sky fades in over this long. */
const FADE_MS = 1200;

class LiveWallpaper {
  private readonly motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  private readonly index = IS_TAURI ? Number(getCurrentWebview().label.slice("wallpaper-".length)) : 0;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private renderer = new SkyRenderer();
  private scene: LiveScene | null = null;
  private spec: SceneSpec | null = null;
  private specAt = 0;
  private photo: ImageBitmap | null = null;
  private photoPath: string | null = null;
  private pendingPhoto: string | null = null;
  private photoVersion = 0;
  private backgroundDirty = true;
  private contrast?: ReturnType<typeof wallpaperContrast>;
  private overlay: HTMLCanvasElement | null = null;
  private paused = false;
  private timer: number | null = null;
  private frame: number | null = null;
  private lastDraw = 0;
  private animateWidgets?: WidgetAnimation;
  private visibleSeconds = 0;
  private nextWidgets = 0;
  /** The previous picture, fading out over the new one. */
  private fade: { canvas: AnyCanvas; start: number } | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false }) as CanvasRenderingContext2D;
    this.resize();
  }

  async start() {
    this.motion?.addEventListener("change", () => { this.stop(); this.schedule(); });
    window.addEventListener("resize", () => this.resize());
    document.addEventListener("visibilitychange", () => (document.hidden ? this.stop() : this.schedule()));
    // { paused, reason: "locked" | "displayOff" | "fullscreen" | "covered" | "battery" | null };
    // Rust also sends each window its state once the page has loaded.
    await onEvent<{ paused: boolean; reason: string | null }>(WALLPAPER_EVENTS.pause, (p) => this.setPaused(!!p?.paused));
    await onEvent<LiveScene>(WALLPAPER_EVENTS.scene, (s) => void this.onScene(s));
    // The island may have spoken before this page listened: ask.
    await emitToWindow("island", WALLPAPER_EVENTS.ready);
    // In a plain browser (`npx vite`, /wallpaper.html?mood=…): the sky outside.
    if (!IS_TAURI) {
      const q = new URLSearchParams(location.search);
      const mood = (q.get("mood") ?? "idle") as LiveScene["mood"];
      const prefs = wallpaperPrefs({});
      const choice = chooseScene(new Date(), mood, prefs);
      void this.onScene({
        mood, theme: (q.get("theme") as LiveScene["theme"]) ?? choice.theme, phase: choice.phase,
        photoPath: null, lat: null, lon: null, ciel: { size: prefs.cielSize, x: prefs.cielX, y: prefs.cielY },
      });
    }
  }

  /** Device pixels: the window is the size of its display. */
  private resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(window.innerWidth * dpr));
    const h = Math.max(1, Math.round(window.innerHeight * dpr));
    if (this.canvas.width === w && this.canvas.height === h) return;
    this.canvas.width = w;
    this.canvas.height = h;
    this.fade = null;
    this.stop();
    this.lastDraw = 0;
    this.backgroundDirty = true;
    this.schedule();
  }

  private async onScene(scene: LiveScene) {
    const before = this.scene;
    this.scene = scene;
    const sameBackground = before?.desktop && scene.desktop && this.pendingPhoto === scene.photoPath &&
      backgroundKey(before.desktop.layout) === backgroundKey(scene.desktop.layout) &&
      JSON.stringify(before.span) === JSON.stringify(scene.span);
    if (scene.desktop && !this.primary) {
      this.overlay?.remove();
      this.overlay = null;
      // Widget updates on the other screen need neither a timer nor a repaint here.
      if (sameBackground && before.primary === scene.primary) return;
    }
    if (scene.language) {
      void setLanguage(scene.language).then(changed => {
        if (changed) { this.stop(); this.schedule(); }
      });
    }
    if (this.pendingPhoto !== scene.photoPath) {
      this.pendingPhoto = scene.photoPath;
      const version = ++this.photoVersion;
      this.photo?.close();
      this.photo = null;
      this.photoPath = null;
      if (scene.photoPath) {
        this.stop();
        const next = await decodePhoto(scene.photoPath);
        if (this.photoVersion !== version) {
          next?.close();
          return;
        }
        this.photo = next;
        if (!next) this.pendingPhoto = null;
        this.photoPath = scene.photoPath;
        scene = this.scene;
      }
    }
    this.stop();
    if (!sameBackground) this.backgroundDirty = true;
    if (scene.desktop) {
      this.fade = null;
      this.spec = null;
      if (this.primary) await loadWidgetFont();
      this.schedule();
      return;
    }
    this.overlay?.remove();
    this.overlay = null;
    const sky = !before || before.theme !== scene.theme || before.phase !== scene.phase ||
      before.photoPath !== scene.photoPath || JSON.stringify(before.ciel) !== JSON.stringify(scene.ciel) ||
      before.lat !== scene.lat || before.lon !== scene.lon;
    this.rebuild(sky && !!before);
    this.schedule();
  }

  /** The spec from the scene and the clock; `fade` keeps the old picture to fade out. */
  private rebuild(fade: boolean) {
    const scene = this.scene;
    if (!scene) return;
    if (fade && this.lastDraw > 0) {
      const copy = makeCanvas(this.canvas.width, this.canvas.height);
      context(copy).drawImage(this.canvas, 0, 0);
      this.fade = { canvas: copy, start: performance.now() };
    }
    const prefs = wallpaperPrefs({
      lat: scene.lat, lon: scene.lon, cielSize: scene.ciel.size, cielX: scene.ciel.x, cielY: scene.ciel.y,
    });
    this.spec = sceneSpec(new Date(), scene.mood, prefs, { choice: { theme: scene.theme, phase: scene.phase } });
    this.specAt = performance.now();
  }

  private setPaused(paused: boolean) {
    this.paused = paused;
    if (paused) this.stop();
    else this.schedule();
  }

  // ── Frames ──────────────────────────────────────────────────────────────────

  private get running(): boolean {
    return !this.paused && !document.hidden && this.scene != null;
  }

  private get primary(): boolean {
    return this.index === (this.scene?.primary ?? 0);
  }

  private schedule() {
    if (!this.running || this.timer != null || this.frame != null) return;
    // All details share the sky's single cancellable timer and frame request.
    // With no moving picture, wake only at the next clock or countdown tick.
    let wait = 0;
    const desktop = this.scene?.desktop;
    if (!desktop || this.animateWidgets) {
      const interval = desktop && !desktop.data.weather ? DETAIL_MS : FRAME_MS;
      wait = Math.max(0, this.lastDraw + interval - performance.now());
    } else if (this.lastDraw && !this.backgroundDirty) {
      if (!this.primary || !this.nextWidgets) return;
      wait = Math.max(0, this.nextWidgets - Date.now());
    }
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.frame = requestAnimationFrame((now) => {
        this.frame = null;
        this.draw(now);
        this.schedule();
      });
    }, wait);
  }

  /** Nothing left pending: no timer, no frame. */
  private stop() {
    if (this.timer != null) window.clearTimeout(this.timer);
    if (this.frame != null) cancelAnimationFrame(this.frame);
    this.timer = null;
    this.frame = null;
    this.animateWidgets = undefined;
    if (this.scene?.desktop) this.lastDraw = 0;
  }

  private draw(now: number) {
    if (!this.running) return;
    if (this.animateWidgets) {
      // Only count visible time, even across a suspended or delayed frame.
      this.visibleSeconds += Math.min(150, Math.max(0, now - this.lastDraw)) / 1000;
    }
    this.lastDraw = now;
    const desktop = this.scene?.desktop;
    if (desktop) {
      if (this.backgroundDirty) {
        const photo = this.photoPath === this.scene?.photoPath ? this.photo : null;
        drawBackgroundSlice(this.ctx, desktop.layout, photo, this.scene?.span, this.index);
        this.contrast = wallpaperContrast(this.ctx);
        this.backgroundDirty = false;
      }
      if (!this.primary) return;
      const time = Date.now();
      if (this.animateWidgets && (!this.nextWidgets || time < this.nextWidgets)) {
        return this.animateWidgets(this.visibleSeconds, time);
      }
      if (!this.overlay) {
        this.overlay = document.createElement("canvas");
        this.overlay.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
        this.canvas.after(this.overlay);
      }
      const overlay = this.overlay;
      if (overlay.width !== this.canvas.width) overlay.width = this.canvas.width;
      if (overlay.height !== this.canvas.height) overlay.height = this.canvas.height;
      const ctx = context(overlay);
      ctx.clearRect(0, 0, overlay.width, overlay.height);
      const live = !this.motion?.matches;
      this.animateWidgets = drawWidgets(ctx, desktop, new Date(time), undefined, live, this.contrast, this.visibleSeconds);
      const period = refreshPeriod(desktop.layout, desktop.timer, time);
      this.nextWidgets = period ? time - time % period + period + 20 : 0;
      return;
    }
    if (!this.spec) return;
    if (now - this.specAt > SKY_REFRESH_MS) this.rebuild(true);
    const t = secondsOfDay(new Date());
    this.renderer.render(this.ctx, this.spec!, t, { photo: this.photo });
    if (this.fade) {
      const p = (now - this.fade.start) / FADE_MS;
      if (p >= 1) {
        this.fade = null;
      } else {
        this.ctx.save();
        this.ctx.globalAlpha = 1 - p * p * (3 - 2 * p);
        this.ctx.drawImage(this.fade.canvas as unknown as CanvasImageSource, 0, 0);
        this.ctx.restore();
      }
    }
  }
}

const canvas = document.getElementById("sky") as HTMLCanvasElement | null;
if (canvas) void new LiveWallpaper(canvas).start();
