import { smooth, unit, type Rest } from "./motion";
import { quiet, type Mood, type PetSnapshot, type PetSummary } from "./snapshot";

export type Pose = "attention" | "lean" | "balance" | "sit" | "sleep" | "stand";
const working = (state: Mood) => state === "working" || state === "thinking";

export function pose(states: Mood[]): Pose {
  if (states.includes("approval")) return "attention";
  if (states.includes("asking")) return "lean";
  if (states.some(working)) return "balance";
  if (states.includes("ratelimit")) return "sit";
  return states.every((s) => s === "idle") ? "sleep" : "stand";
}

const moves = ["shuffle", "sway", "hop", "kick"] as const;
export function dance(track: string) {
  let seed = 2166136261;
  for (const ch of track) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
  return Array.from({ length: 16 }, () => {
    seed = Math.imul(seed, 1664525) + 1013904223;
    return moves[seed >>> 30];
  });
}

export function finish(age: number) {
  if (age < 0 || age >= 980) return null;
  return { climb: smooth(age / 490), star: Math.sin(Math.PI * unit((age - 490) / 490)) };
}

const never = -Infinity;
const DANCE_MS = 8000;
export const PAINT_MS = 3500;

// All times are on the animation clock. Only transitions have a duration.
// A new snapshot with the same state must never restart an animation.
export class Personality {
  summary = quiet;
  workers: PetSummary["sessions"] = [];
  pearls = new Set<string>();
  stance: Pose = "stand";
  previous: Pose = "stand";
  private base: Pose = "stand";
  private rest?: Rest;
  private paused = never;
  hop = never;
  changed = never;
  request?: string;
  heart = never;
  bubbles = never;
  ripple = never;
  drip = never;
  tap = never;
  luggage = never;
  pause = never;
  listening = never;
  private glance = never;
  private dx = 0;
  private dy = 0;
  private start = never;
  private moves = dance("");
  private paint?: { color: string; until: number };
  readonly stars = new Map<number, { color: string; at: number }>();

  update({ summary, approval }: PetSnapshot, now: number) {
    const { sessions, music } = summary;
    const before = this.summary;
    const states = sessions.map((s) => s.state);
    if (approval) states.push(approval.questions ? "asking" : "approval");
    const next = pose(states);
    this.base = next === "sleep" && (music.trackId || summary.dictating || summary.recording) ? "stand" : next;
    this.choosePose(now);
    const request = approval && !approval.questions ? approval.requestId :
      sessions.find((s) => s.state === "approval")?.key;
    if (this.request !== request) {
      this.tap = never;
      this.heart = request ? now : never;
      this.request = request;
    }

    const old = new Map(before.sessions.map((s) => [s.key, s.state]));
    for (const { key, state } of sessions) {
      if (state !== "done" || !old.has(key) || old.get(key) === "done") continue;
      this.pearls.add(key);
      const foot = this.workers.findIndex((s) => s.key === key);
      if (foot === 0 || foot === 1) this.stars.set(foot, { color: this.workers[foot].color, at: now });
    }
    for (const key of this.pearls) {
      if (!sessions.some((s) => s.key === key)) this.pearls.delete(key);
    }
    this.workers = sessions.filter((s) => working(s.state));
    if (this.workers.some((s) => !working(old.get(s.key) ?? "idle"))) this.bubbles = now;

    const song = music.trackId !== before.music.trackId;
    if (song || music.playing !== before.music.playing) {
      this.listening = music.trackId && !music.playing ? now : never;
      this.pause = !song && !music.playing && now - this.start < DANCE_MS ? now : never;
      this.start = never;
      this.ripple = never;
      if (music.playing && music.trackId) {
        this.moves = dance(music.trackId);
        this.ripple = this.start = now;
      }
    }
    this.summary = summary;
  }

  private choosePose(now: number) {
    // With a native clock an empty session list is quiet, not yet asleep.
    let stance = this.rest && this.base === "sleep" ? "stand" : this.base;
    if (this.rest === "sleep") stance = "sleep";
    if (this.rest === "sit" && stance === "stand") stance = "sit";
    if (stance === this.stance) return;
    this.previous = this.stance;
    this.stance = stance;
    this.changed = now;
  }

  settle(rest: Rest | undefined, now: number) {
    if (this.rest === rest) return;
    this.rest = rest;
    this.paused = now;
    this.choosePose(now);
  }

  yawn(now: number) {
    if (this.rest !== "yawn") return 0;
    const t = unit((now - this.paused) / 1500);
    return Math.sin(Math.PI * t) ** 2;
  }

  jump(now: number) {
    const t = unit((now - this.hop) / 520);
    const flight = unit((t - 0.17) / 0.65);
    return 4 * flight * (1 - flight);
  }

  visit(key: string) {
    return this.pearls.delete(key);
  }

  // Sample once on landing or entry, then relax without tracking the mouse.
  look(x: number, y: number, now: number) {
    const distance = Math.max(28, Math.hypot(x, y));
    this.dx = x / distance;
    this.dy = y / distance;
    this.glance = now;
  }

  eyes(now: number, reduced: boolean) {
    const age = now - this.glance;
    const glance = reduced ? 0 : smooth(age / 110) * (1 - smooth((age - 540) / 260));
    const blink = reduced ? 0 : Math.sin(Math.PI * unit((now - this.changed) / 165)) ** 2;
    const sleep = this.stance === "sleep" ? (reduced ? 1 : this.blend(now)) : 0;
    const scan = this.rest === "look" && !reduced ? Math.sin(2 * Math.PI * unit((now - this.paused) / 1480)) : 0;
    const shut = reduced ? sleep : Math.max(sleep, this.yawn(now));
    return {
      x: this.dx * 3 * glance + 2.8 * scan * (1 - glance), y: this.dy * 2.4 * glance,
      open: (1 - blink) * (1 - shut * (1 - glance)),
    };
  }

  hover(now: number) {
    if (this.rest === "sleep" || !this.summary.music.playing) return;
    this.start = now;
  }

  copy(now: number, color?: string) {
    if (now - this.drip >= 2000) this.drip = now;
    if (color) this.paint = { color, until: now + PAINT_MS };
  }

  clearPaint() {
    this.paint = undefined;
  }

  toes(now: number) {
    return this.paint && now < this.paint.until ? this.paint.color : undefined;
  }

  sock(foot: number, now: number) {
    return this.toes(now) ?? this.workers[foot]?.color;
  }

  blend(now: number) {
    return smooth((now - this.changed) / (this.stance === "sleep" ? 3600 : 340));
  }

  step(now: number) {
    const beat = Math.max(0, (now - this.start) / 500);
    if (!this.summary.music.playing || beat >= this.moves.length || this.stance === "attention") return null;
    const i = Math.floor(beat);
    return { move: this.moves[i], side: i % 2 ? 1 : -1, phase: beat - i };
  }

  active(now: number, small: boolean) {
    return this.blend(now) < 1 || !!this.step(now) || now - this.pause < 1500 || now - this.listening < 1150 ||
      now - this.tap < 990 || now - this.luggage < 940 ||
      [...this.stars.values()].some((s) => now - s.at < 980) ||
      (small && (now - this.hop < 520 || ((this.rest === "look" || this.rest === "yawn") && now - this.paused < 1500) ||
        now - this.glance < 800 || now - this.heart < 820 || now - this.ripple < 1050 ||
        now - this.drip < 640 || now - this.bubbles < 2000));
  }
}
