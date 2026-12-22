import { skyOf, stale } from "./weather";
import type { Weather } from "./tools";
import type { PetFrame, PetMoment, PetOptions } from "../pets/types";

export function petWeather(weather: Weather | null | undefined, now: number): PetFrame["weather"] {
  if (!weather || stale(weather, now)) return null;
  const { code, isDay, feels } = weather.now;
  return { sky: skyOf(code), isDay, feels };
}

function climate(weather: PetFrame["weather"]): PetMoment["kind"] | undefined {
  if (!weather) return;
  if (weather.sky === "snow") return "snow";
  if (["rain", "drizzle", "storm"].includes(weather.sky)) return "rain";
  if (weather.feels != null && weather.feels < 5) return "cold";
  if (weather.feels != null && weather.feels >= 30) return "hot";
}

// A stroke reverses direction over the pet. Passing through it once or
// trembling in place should not count. Never capture a press or delay a click.
export class StrokeDetector {
  private tip = 0;
  private moved = -1000;
  private direction = 0;
  private turns = 0;
  private lastStroke = -2000;

  reset() {
    this.moved = -1000;
    this.lastStroke = -2000;
  }

  sample(x: number, now: number, distance: number) {
    if (now - this.moved > 420) {
      this.direction = this.turns = 0;
      this.tip = x;
    }
    this.moved = now;
    if (now - this.lastStroke < 1600) return;
    const dx = x - this.tip;
    if (Math.abs(dx) < distance) return;
    this.tip = x;
    if (this.direction && Math.sign(dx) !== this.direction) this.turns++;
    this.direction = Math.sign(dx);
    if (this.turns === 2) {
      this.turns = 0;
      this.lastStroke = now;
      return true;
    }
  }
}

export class PetLife {
  private strokes = new StrokeDetector();
  private alarm = 0;
  private personality?: PetOptions[string];
  private active?: { kind: PetMoment["kind"]; start: number; duration: number };
  private day?: boolean;
  private sky?: PetMoment["kind"];
  private alternate = false;

  private wake: () => void;

  constructor(wake: () => void) {
    this.wake = wake;
  }

  stroke(x: number, now: number, distance: number) {
    if (!this.strokes.sample(x, now, distance)) return false;
    this.react("pet", now);
    return true;
  }

  react(kind: PetMoment["kind"], now: number) {
    this.active = { kind, start: now, duration: kind === "tickle" ? 1050 : 1850 };
    this.wake();
  }

  stop() {
    if (this.alarm) window.clearTimeout(this.alarm);
    this.alarm = 0;
    this.strokes.reset();
    this.active = undefined;
    this.day = this.sky = undefined;
  }

  // One timeout when settled. The owner cancels it on hide, sleep or
  // interruption. No animation frames run between these brief visits.
  sample(now: number, options: PetOptions, weather: PetFrame["weather"]): PetMoment | undefined {
    if (options.habits === false || this.personality !== options.personality) {
      if (this.alarm) window.clearTimeout(this.alarm);
      this.alarm = 0;
      this.personality = options.personality;
      if (options.habits === false && this.active?.kind !== "pet" && this.active?.kind !== "tickle") {
        this.active = undefined;
      }
    }
    const sky = climate(weather);
    if (options.habits !== false && !this.active && this.day !== undefined && weather) {
      if (this.day !== weather.isDay) this.react(weather.isDay ? "dawn" : "dusk", now);
      else if (sky && sky !== this.sky) this.react(sky, now);
    }
    this.day = weather?.isDay;
    this.sky = sky;
    if (this.active) {
      if (this.alarm) window.clearTimeout(this.alarm);
      this.alarm = 0;
      const progress = Math.max(0, (now - this.active.start) / this.active.duration);
      if (progress < 1) return { kind: this.active.kind, progress };
      this.active = undefined;
    }
    if (!this.alarm && options.habits !== false) {
      const delay = options.personality === "calm" ? 75 : options.personality === "playful" ? 22 : 44;
      this.alarm = window.setTimeout(() => {
        this.alarm = 0;
        this.alternate = !this.alternate;
        this.react(this.alternate ? "habit" : this.sky ?? "glance", performance.now());
      }, delay * (850 + 400 * Math.random()));
    }
  }
}
