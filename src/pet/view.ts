import { onLanguageChange } from "../i18n/i18n";
import { PetLife } from "../core/pet-life";
import { lightFor, type Light } from "../sky/palette";
import { DEFAULT_WALLPAPER, type WallpaperPrefs } from "../sky/prefs";
import { sceneSpec } from "../sky/scenes";
import { PAINT_MS, Personality } from "./personality";
import type { PetSnapshot } from "./snapshot";
import { dailySwitch } from "../core/pet-options";
import { Companion } from "./draw";
import type { Settings } from "../core/state";
import { BALANCE_MS, Motion, type Frame } from "./motion";
import "./pet.css";

export type { Frame, Point } from "./motion";

/** The canvas can stretch into the clear margin. The content always has
 * the panel's own box and never gets a transform. */
export class PetView {
  readonly root = document.getElementById("pet")!;
  readonly reduced = matchMedia("(prefers-reduced-motion: reduce)");
  private canvas = document.createElement("canvas");
  readonly content = document.createElement("section");
  private motion = new Motion();
  private companion = new Companion();
  private life = new PetLife(() => this.wake());
  private settings?: Settings;
  private daily = dailySwitch(() => {
    if (this.settings) this.configure(this.settings);
  });

  configure(settings: Settings) {
    this.settings = settings;
    this.daily(settings.pet === "daily");
    if (this.companion.configure(settings)) this.life.stop();
    this.root.setAttribute("aria-label", this.companion.name);
    this.wake();
  }
  mood = new Personality();
  private tapTimer = 0;
  private paintLife?: Animation;
  private prefs = DEFAULT_WALLPAPER;
  private minute = -1;
  private light!: Light;
  private balanceTimer = 0;
  private pending = 0;
  onPhew?: () => void;
  private last = 0;
  frame: Frame | null = null;

  get small() {
    return this.frame?.size[0] === 64 && !this.frame.part;
  }

  get panel() {
    return this.frame?.size[0] === 340;
  }

  look(x: number, y: number) {
    if (this.reduced.matches) return;
    this.mood.look(x, y, performance.now());
    this.wake();
  }

  constructor() {
    this.root.append(this.canvas, this.content);
    onLanguageChange(() => this.root.setAttribute("aria-label", this.companion.name));
    this.root.addEventListener("pointerenter", (event) => {
      if (this.reduced.matches) return;
      if (this.small) {
        const rect = this.root.getBoundingClientRect();
        this.look(event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
      }
      if (!this.mood.summary.music.playing) return;
      this.mood.hover(performance.now());
      this.wake();
    });
    this.root.addEventListener("pointermove", (event) => {
      if (this.canPlay() && !event.buttons) this.life.stroke(event.clientX, event.timeStamp, 8);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.reset();
      else { this.scheduleTap(); this.scheduleBalance(); this.wake(); }
    });
    window.addEventListener("resize", () => this.wake());
    this.reduced.addEventListener("change", () => {
      this.reset();
      this.scheduleTap();
      this.scheduleBalance();
      this.wake();
    });
  }

  wallpaper(prefs: WallpaperPrefs) {
    this.prefs = prefs;
    this.minute = -1;
    this.wake();
  }

  update(snapshot: PetSnapshot) {
    const previous = this.mood.request;
    this.mood.update(snapshot, performance.now());
    if (previous !== this.mood.request) {
      clearTimeout(this.tapTimer);
      this.tapTimer = 0;
      this.scheduleTap();
    }
    this.wake();
  }

  private scheduleTap() {
    if (document.hidden || !this.frame || this.frame.rest === "sleep" || this.tapTimer || this.reduced.matches || !this.mood.request) return;
    this.tapTimer = window.setTimeout(() => {
      this.tapTimer = 0;
      this.tap();
      this.scheduleTap();
    }, 30000);
  }

  hop() {
    if (!this.small || this.reduced.matches) return;
    this.mood.hop = performance.now();
    this.wake();
  }

  tap() {
    this.mood.tap = performance.now();
    this.wake();
  }

  copy(color?: string) {
    if (!this.frame) return;
    this.mood.copy(performance.now(), color);
    if (color) {
      // A static coat needs just two paints, even in reduced motion.
      this.paintLife?.cancel();
      this.paintLife = this.canvas.animate([], PAINT_MS);
      this.paintLife.onfinish = (event) => {
        if (this.paintLife !== event.target) return;
        this.mood.clearPaint();
        this.wake();
      };
    }
    if (color || this.small) this.wake();
  }

  // Schedule the next wobble only after landing.
  private scheduleBalance() {
    if (document.hidden || this.reduced.matches || this.frame?.state !== "sitting" || this.frame.rest || this.balanceTimer) return;
    this.balanceTimer = window.setTimeout(() => {
      this.balanceTimer = 0;
      this.balance();
    }, 20000 + Math.random() * 20000);
  }

  balance() {
    if (this.frame?.state !== "sitting" || this.reduced.matches) return;
    clearTimeout(this.balanceTimer);
    this.balanceTimer = 0;
    this.motion.wobble = performance.now();
    this.wake();
  }

  swallow(count = 1) {
    if (!this.frame || this.reduced.matches) return;
    if (count >= 3) this.mood.luggage = performance.now();
    this.motion.water.strike([0, 1], 1.25);
    this.wake();
    if (count >= 3) return;
    this.canvas.animate([
      { transform: "scale(1)" },
      { transform: "scale(1.09, .83)", offset: 0.3 },
      { transform: "scale(.96, 1.06)", offset: 0.6 },
      { transform: "scale(1)" },
    ], { duration: 480, easing: "ease-out" });
  }

  private canPlay() {
    const { summary, stance } = this.mood;
    return this.small && !this.reduced.matches && !summary.busy && !summary.music.playing && !summary.recording &&
      !summary.dictating && !summary.error && (stance === "stand" || stance === "sit") &&
      (this.frame?.state === "rest" || this.frame?.state === "sitting");
  }

  tickle() {
    if (!this.canPlay()) return false;
    this.life.react("tickle", performance.now());
    return true;
  }

  private reset() {
    this.life.stop();
    clearTimeout(this.tapTimer);
    this.tapTimer = 0;
    clearTimeout(this.balanceTimer);
    this.balanceTimer = 0;
    cancelAnimationFrame(this.pending);
    this.last = this.pending = 0;
    this.motion = new Motion();
  }

  show(frame: Frame | null) {
    const previous = this.frame;
    this.frame = frame;
    this.root.hidden = !frame;
    if (!frame) {
      this.mood = new Personality();
      this.paintLife?.cancel();
      return this.reset();
    }
    this.mood.settle(frame.rest, performance.now());
    if (frame.rest === "sleep" && this.tapTimer) {
      clearTimeout(this.tapTimer);
      this.tapTimer = 0;
    }
    if (frame.state === "sitting" && frame.rest === "look" && previous?.rest !== "look") this.balance();
    if (previous?.state !== frame.state) {
      clearTimeout(this.balanceTimer);
      this.balanceTimer = 0;
      this.scheduleBalance();
    }
    const { pad, size: [w, h], offset: [x, y], part } = frame;
    if (part === "bud" && previous?.part !== part) this.reset();
    this.scheduleTap();
    this.content.hidden = !this.panel || !!part;
    this.root.classList.toggle("small", this.small);
    this.root.style.pointerEvents = part ? "none" : "";
    Object.assign(this.root.style, {
      left: `${x + pad}px`, top: `${y + pad}px`, width: `${w}px`, height: `${h}px`,
    });
    if (!this.reduced.matches) this.motion.receive(frame, previous, performance.now());
    this.wake();
  }

  private wake() {
    if (!this.frame || this.pending || document.hidden) return;
    if (this.reduced.matches) this.paint(performance.now());
    else this.pending = requestAnimationFrame(this.paint);
  }

  private paint = (time: number) => {
    this.pending = 0;
    const frame = this.frame;
    if (!frame) return;
    const { pad, size: [w, h] } = frame;
    const dpr = window.devicePixelRatio || 1;
    const width = w + 2 * pad, height = h + 2 * pad;
    const canvas = this.canvas;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      Object.assign(canvas.style, {
        width: `${width}px`, height: `${height}px`, left: `${-pad}px`, top: `${-pad}px`,
      });
    }

    // Sample the sky on wake. No wall-clock timer to keep a parked pet alive.
    const minute = Math.floor(Date.now() / 60000);
    if (minute !== this.minute) {
      this.minute = minute;
      const sky = sceneSpec(new Date(), "idle", this.prefs);
      this.light = lightFor(sky.theme, sky.sun.elevation, sky.afterglow);
      this.content.classList.toggle("night", this.light.dark > 0.38);
    }
    const reduced = this.reduced.matches;
    const dt = this.last ? Math.max(0, time - this.last) / 1000 : 1 / 60;
    const play = this.canPlay();
    if (!play) this.life.stop();
    const moment = play ? this.life.sample(time, this.companion.options, this.mood.summary.weather ?? null) : undefined;
    const caught = this.motion.wobble !== undefined && time - this.motion.wobble >= BALANCE_MS;
    const active = !reduced && (this.motion.step(frame, time, dt) || this.mood.active(time, this.small));
    if (caught) {
      this.onPhew?.();
      this.scheduleBalance();
    }
    const ctx = canvas.getContext("2d")!;
    ctx.resetTransform();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, canvas.width / 2, canvas.height / 2);
    ctx.save();
    this.companion.draw(ctx, frame, this.motion, this.light.dark > .38, time, reduced, this.mood, moment);
    ctx.restore();
    this.last = active ? time : 0;
    if (active || moment) this.wake();
  };
}
