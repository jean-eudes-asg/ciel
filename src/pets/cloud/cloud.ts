import { gesture, particles } from "../moments";
import { adorn, iris, wearsPhones } from "../accessories";
import { petWidgets } from "../widgets";
import "./cloud.css";
import type { Pet, PetFrame } from "../types";
import { renderCloud, type CloudShape } from "../../cloud/render-cloud";
import { clamp, Spring } from "../../core/anim";
import { h } from "../../views/dom";
import { Wind } from "./wind";

export function create(): Pet {
  return new StandbyCloud();
}

class StandbyCloud implements Pet {
  private poses = new Map<number, HTMLCanvasElement>();
  private poseScale = 0;
  private turn = new Spring(0, 0.44, 0.68);
  private nod = new Spring(0, 0.38, 0.72);
  private lift = new Spring(0, 0.35, 0.65);
  private reduced = false;
  private wind = new Wind();
  private shadow = h("canvas", { class: "cloud-shadow", width: 248, height: 160, "aria-hidden": "true" });
  private body = h("div", { class: "cloud-body" });
  private widgets = petWidgets("cloud");
  dispose = this.widgets.dispose;
  private sky = this.widgets.sky;
  private face = h("div", { class: "cloud-face" }, h("i"), h("b"), h("i"));
  private playing = false;
  private strolling = false;
  private levels: readonly number[] = [];
  private bars = Array.from({ length: 9 }, () => h("i"));
  private headphones = h("div", { class: "cloud-headphones" }, h("i"), h("i"));
  private equalizer = h("div", { class: "cloud-eq" }, ...this.bars);
  private accessory = h("canvas", { class: "cloud-accessory", width: 448, height: 272 });
  private outfit = "";
  private effects = h("canvas", { class: "cloud-accessory", width: 448, height: 272 });
  private moving = false;
  private pet = h("div", { class: "cloud-pet" }, this.shadow, this.body, this.sky, this.headphones, this.face, this.equalizer, this.accessory, this.effects);
  private shape: CloudShape = "classic";
  private color = "";
  readonly el = h("div", {},
    this.wind.el, this.pet, this.widgets.thought, this.widgets.time, this.widgets.status);

  constructor() {
    this.body.addEventListener("animationend", () => this.el.classList.remove("reacting"));
  }

  // The longest animation clears the class. Changes during a breath share it.
  private react() {
    if (!this.reduced) this.el.classList.add("reacting");
  }

  private music({ playing, bands }: PetFrame) {
    if (playing !== this.playing) {
      this.react();
      this.playing = playing;
      this.pet.classList.toggle("listening", playing);
    }
    if (bands === this.levels) return;
    this.levels = bands;
    const metered = bands.length === this.bars.length;
    this.pet.classList.toggle("metered", metered);
    if (metered) {
      this.bars.forEach((bar, i) => bar.style.scale = `1 ${.14 + .86 * bands[i]}`);
      this.pet.style.setProperty("--bass", String(Math.max(bands[0], bands[1]) ** 2));
    } else {
      this.pet.style.removeProperty("--bass");
      for (const bar of this.bars) bar.style.removeProperty("scale");
    }
  }

  private sync(frame: PetFrame) {
    const { options } = frame;
    const outfit = String(options.accessory) + frame.playing + String(options.eyes);
    if (this.outfit !== outfit) {
      this.outfit = outfit;
      this.pet.classList.toggle("phones", wearsPhones(options));
      this.face.style.setProperty("--iris", iris(options) ?? "#42619d");
      const c = this.accessory.getContext("2d")!;
      c.setTransform(2, 0, 0, 2, 224, 136);
      c.clearRect(-112, -68, 224, 136);
      adorn(c, options, false, 72, 15, frame.playing);
    }
    const color = String(options.color);
    const shape = options.shape as CloudShape;
    if (this.shape !== shape || this.color !== color) {
      this.react();
      this.shape = shape;
      this.el.dataset.silhouette = shape;
      this.color = color;
      this.poses.clear();

      this.el.style.setProperty("--cloud-tint", color);
      const small = renderCloud(0, shape, color, 1);
      const clockBody = h("canvas", { width: small.width, height: small.height });
      clockBody.getContext("2d")!.drawImage(small, 0, 0);
      this.widgets.decorate(small, clockBody);

      // Draw only the shadow, once for this silhouette.
      const ctx = this.shadow.getContext("2d")!;
      ctx.clearRect(0, 0, this.shadow.width, this.shadow.height);
      ctx.shadowColor = "#12295142";
      ctx.shadowBlur = 10;
      ctx.shadowOffsetX = this.shadow.width;
      ctx.shadowOffsetY = 5;
      ctx.drawImage(small, 12 - this.shadow.width, 12);
    }
    this.el.style.setProperty("--cloud-opacity", String(Number(options.opacity) / 100));
    this.widgets.sync(this.el, frame, () => this.react());
  }

  private animateMoment(moment: PetFrame["moment"]) {
    if (!moment && !this.moving) return;
    this.moving = !!moment;
    const c = this.effects.getContext("2d")!;
    c.setTransform(2, 0, 0, 2, 224, 136);
    c.clearRect(-112, -68, 224, 136);
    const pose = moment && gesture("cloud", moment);
    this.pet.style.transform = pose
      ? `translate(${pose.x}px, ${pose.y}px) rotate(${pose.roll}rad) scale(${1 - pose.stretch * 0.6}, ${1 + pose.stretch})`
      : "";
    this.face.style.setProperty("--blink", String(1 - (pose?.blink ?? 0) * 0.9));
    if (moment) particles(c, "cloud", moment);
    return pose?.joy;
  }

  private land() {
    const across = Math.abs(this.turn.value) > Math.abs(this.nod.value);
    const squash = across ? ["0.91 1.07", "1.035 0.97"] : ["1.07 0.91", "0.97 1.035"];
    this.el.animate({ scale: ["1", ...squash, "1"] }, { duration: 330, easing: "ease-out" });
  }

  step(dt: number, frame: PetFrame) {
    this.reduced = frame.reduced;
    if (frame.reduced) this.el.classList.remove("reacting");
    if (frame.landed && !frame.reduced) this.land();
    if (frame.strolling && !this.strolling) this.react();
    this.strolling = frame.strolling;
    this.sync(frame);
    this.music(frame);
    const { look: { x, y }, attention, velocity, strolling, dragging, flying } = frame;
    const happy = this.animateMoment(this.reduced ? undefined : frame.moment);
    const look = attention === "approval" || attention === "question" ? attention
      : frame.notifying ? "surprised" : dragging ? "held" : flying ? "flying"
      : happy || frame.playing ? "music" : frame.hovered && !frame.reduced ? "curious" : frame.count ? "unread"
      : strolling ? "gliding" : "calm";
    if (this.face.dataset.look !== look) {
      this.face.dataset.look = look;
      this.react();
    }
    if (this.reduced) {
      this.turn.set(0);
      this.nod.set(0);
      this.lift.set(0);
    } else {
      const energy = frame.options.personality === "playful" ? 1.4 : frame.options.personality === "calm" ? .55 : 1;
      this.turn.target = clamp(x * 12 * energy + velocity.x / (strolling ? 5 : 110), -12, 12);
      this.nod.target = clamp(y * 8 * energy - velocity.y / (strolling ? 6 : 175), -8, 8);
      this.lift.target = dragging || flying ? 1 : 0;
    }
    this.wind.step(dt, velocity, this.color, this.reduced);
    this.turn.step(dt);
    this.nod.step(dt);
    this.lift.step(dt);
    // Cache the small set of yaw angles. Idle breathing never reruns the shader.
    const scale = frame.devicePixelRatio > 1 ? 2 : 1.5;
    if (scale !== this.poseScale) {
      this.poses.clear();
      this.poseScale = scale;
    }
    const angle = clamp(Math.round(this.turn.value), -12, 12);
    let pose = this.poses.get(angle);
    if (!pose) this.poses.set(angle, pose = renderCloud(angle * Math.PI / 180, this.shape, this.color, scale));
    if (this.body.firstChild !== pose) this.body.replaceChildren(pose);
    this.face.style.transform = `translate(${this.turn.value * 0.93}px,${-this.nod.value}px)`;
    const lift = this.lift.settled ? this.lift.target : this.lift.value;
    const roll = this.turn.value * lift;
    const pitch = this.nod.value * lift;
    this.widgets.thought.style.transform = `translate(${-roll * .9}px,${pitch}px)`;
    this.widgets.time.style.transform = `translate(${-roll * .55}px,${pitch * .65}px)`;
    this.sky.style.transform = `translate(${-roll * 0.55}px,${pitch * 0.6}px)`;
    this.el.style.transform = !lift ? "" : `translateY(${-5 * lift}px)
      perspective(550px) rotateZ(${roll * 0.75}deg) rotateX(${pitch * 1.9}deg) rotateY(${roll}deg)
      scale(${1 + lift * 0.055 + Math.abs(roll) * 0.005}, ${1 + lift * 0.055 + Math.abs(pitch) * 0.009})`;
    return this.wind.active || !this.turn.settled || !this.nod.settled || !this.lift.settled;
  }
}
