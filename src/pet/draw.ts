import type { PetDefinition, PetMoment, PetOptions } from "../pets/types";
import { petName, petOptions } from "../core/pet-options";
import type { Settings } from "../core/state";
import { hasPortrait, selectedPet, portrait, type Pose } from "../pets/index";
import { BALANCE_MS, smooth, unit, type Frame, type Motion } from "./motion";
import { finish, type Personality } from "./personality";

function panel(c: CanvasRenderingContext2D, f: Frame, motion: Motion, amount: number, night: boolean, color: string) {
  const [w, h] = f.size;
  const points = motion.water.outline(w / 2, h / 2, 1, f.edge);
  const gradient = c.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  gradient.addColorStop(0, night ? "#6e86aa" : "#ffffff");
  gradient.addColorStop(0.56, color);
  gradient.addColorStop(1, night ? "#1e3157" : "#b8d6ff");
  c.save();
  c.globalAlpha = amount;
  c.scale(amount, amount);
  c.fillStyle = gradient;
  c.shadowColor = "#07254944";
  c.shadowBlur = 12;
  c.shadowOffsetY = 5;
  c.beginPath();
  for (let i = 0; i < points.length; ++i) {
    const [x, y] = points[i],
      [a, b] = points[(i + 1) % points.length];
    if (!i) c.moveTo((x + a) / 2, (y + b) / 2);
    else c.quadraticCurveTo(x, y, (x + a) / 2, (y + b) / 2);
  }
  c.quadraticCurveTo(...points[0], (points[0][0] + points[1][0]) / 2, (points[0][1] + points[1][1]) / 2);
  c.fill();
  c.restore();
}

function attention(mood: Personality, time: number): Pose["attention"] {
  if (mood.stance === "attention") return "approval";
  if (mood.stance === "lean") return "question";
  if (mood.summary.error || mood.summary.sessions.some((s) => s.state === "error")) return "error";
  if (mood.stance === "sleep") return "sleeping";
  for (const star of mood.stars.values()) if (finish(time - star.at)) return "finished";
  return mood.workers.length ? "working" : "idle";
}

export class Companion {
  private pet?: PetDefinition;
  options: PetOptions = {};
  private color = "";
  private opacity = 1;
  private art?: ReturnType<typeof portrait>["draw"];
  private followsPointer = true;

  get name() {
    return petName(this.pet, this.options);
  }

  configure(settings: Settings) {
    const pet = selectedPet(settings.pet);
    const next = pet ? petOptions(pet, settings) : {};
    const changed = pet !== this.pet;
    if (changed || JSON.stringify(next) !== JSON.stringify(this.options)) this.art = undefined;
    this.pet = pet;
    this.options = next;
    this.followsPointer = settings.petFollowsPointer;
    return changed;
  }

  draw(
    c: CanvasRenderingContext2D,
    f: Frame,
    motion: Motion,
    night: boolean,
    time: number,
    reduced: boolean,
    mood: Personality,
    moment?: PetMoment
  ) {
    const { pet, options } = this;
    if (!pet) return;
    if (!this.art) {
      this.color = String(options.color ?? "#F5F6F8");
      this.opacity = Number(options.opacity ?? 100) / 100;
      if (hasPortrait(pet.id)) {
        this.art = portrait(pet.id, options, true).draw;
      } else {
        const image = pet.preview(options);
        const scale = 218 / Math.max(image.width, image.height);
        const w = image.width * scale, h = image.height * scale;
        this.art = ctx => ctx.drawImage(image, -w / 2, -h / 2, w, h);
      }
    }
    const [width, height] = f.size;
    const open = width === 340 ? (f.part === "expand" || f.part === "shrink" ? smooth(f.progress) : 1) : 0;
    if (open) {
      const [x, y] = f.anchor ?? [0, 0];
      c.translate((1 - open) * x, (1 - open) * y);
      panel(c, f, motion, open, night, this.color);
      c.translate(0, (-height / 2 + 13) * open);
    }
    const eyes = mood.eyes(time, reduced);
    const dance = reduced ? null : mood.step(time);
    const beat = dance ? Math.sin(dance.phase * Math.PI) * dance.side : 0;
    const tap = reduced ? 0 : Math.sin(unit((time - mood.tap) / 990) * Math.PI * 6);
    const wobble = motion.wobble === undefined ? 0 : Math.sin(unit((time - motion.wobble) / BALANCE_MS) * Math.PI * 4);
    const jump = reduced ? 0 : mood.jump(time) * 9 + Math.abs(tap) * 2;
    const landing = motion.splash ?? motion.brake;
    const hit = landing ? Math.sin(unit((time - landing.at) / 350) * Math.PI) : 0;
    const scale = Math.min(64, width) / 218;
    let appear = 1;
    if (f.part === "bud") appear = smooth(f.progress);
    if (f.part === "sip") appear = 1 - smooth(f.progress);
    if (f.part === "open") appear = 0.45 + 0.55 * smooth(f.progress);
    if (f.part === "fold") appear = 1 - 0.55 * smooth(f.progress);
    if (f.gait && !reduced) {
      const [x, y] = f.gait.edge;
      c.rotate(Math.atan2(-x, y));
    }
    const carry = motion.reach.value;
    c.translate(
      dance?.move === "shuffle" ? beat * 5 : 0,
      (f.state === "sitting" ? 9 : 0) - jump - (dance?.move === "hop" ? 5 * Math.abs(beat) : 0)
    );
    c.rotate(wobble * 0.15 + carry * motion.legs[0].angle * 0.1 + (dance?.move === "sway" ? beat * 0.19 : 0));
    c.scale(scale * appear * (1 - 0.07 * carry), scale * appear * (1 + 0.08 * carry));
    c.globalAlpha = this.opacity;
    this.art(c, {
      t: time / 1000,
      moment,
      reduced,
      night,
      music: mood.summary.music.playing,
      beat,
      dictating: mood.summary.dictating || mood.summary.recording,
      attention: attention(mood, time),
      growth: mood.summary.growth,
      walking: !!f.gait,
      flying: f.state === "thrown",
      held: f.state === "carried",
      perched: f.state === "sitting",
      landed: hit,
      speed: motion.velocity[0],
      x: this.followsPointer ? eyes.x / 3 : 0,
      y: this.followsPointer ? eyes.y / 2.4 : 0,
      blink: 1 - eyes.open,
    });
    const paint = mood.toes(time);
    if (paint || time - mood.drip < 640 || time - mood.luggage < 940) {
      c.fillStyle = paint ?? "#f8fbff";
      c.strokeStyle = "#283f71";
      c.lineWidth = 3;
      c.beginPath();
      c.roundRect(-21, 30, 42, 32, 7);
      c.fill();
      c.stroke();
    }
  }
}
