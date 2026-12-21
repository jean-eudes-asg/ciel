import "./cloud.css";
import type { Pet, PetFrame } from "../types";
import { weatherIcon } from "../../tools/weather-icon";
import { renderCloud, type CloudShape } from "../../cloud/render-cloud";
import { clamp, Spring } from "../../core/anim";
import { buildFlipClock } from "../../views/flipclock";
import { tl } from "../../i18n/i18n";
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
  private sky = h("div", { class: "cloud-sky" });
  private face = h("div", { class: "cloud-face" }, h("i"), h("b"), h("i"));
  private minute: Date | undefined;
  private playing = false;
  private strolling = false;
  private levels: readonly number[] = [];
  private bars = Array.from({ length: 9 }, () => h("i"));
  private headphones = h("div", { class: "cloud-headphones" }, h("i"), h("i"));
  private equalizer = h("div", { class: "cloud-eq" }, ...this.bars);
  private pet = h("div", { class: "cloud-pet" }, this.shadow, this.body, this.sky, this.headphones, this.face, this.equalizer);
  private shape: CloudShape = "classic";
  private color = "";
  private clock = buildFlipClock("cloud-clock");
  private count = h("span", { class: "cloud-badge", "aria-label": tl("Notifications") });
  private thought = h("div", { class: "cloud-drop cloud-thought" }, this.count);
  private time = h("div", { class: "cloud-drop cloud-time", dir: "ltr" }, this.clock.el);
  private status = h("span", { class: "cloud-status" });
  readonly el = h("div", {},
    this.wind.el, this.pet, this.thought, this.time, this.status);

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

  private sync({ now, options, count, weather, status, timer }: PetFrame) {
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
      this.thought.replaceChildren(small, this.count);
      const clockBody = h("canvas", { width: small.width, height: small.height });
      clockBody.getContext("2d")!.drawImage(small, 0, 0);
      this.time.replaceChildren(clockBody, this.clock.el);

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
    this.syncSky(weather);
    if (now !== this.minute) {
      this.minute = now;
      this.clock.set(now);
    }
    if (this.status.textContent !== status) this.status.textContent = status;
    this.el.classList.toggle("has-label", !!status || timer);
    if (this.count.textContent !== String(count)) {
      this.react();
      if (count && this.count.textContent && !this.reduced) {
        this.count.animate({ transform: ["scale(1)", "scale(1.18)", "scale(1)"] }, 380);
      }
      this.count.textContent = String(count);
      this.count.classList.toggle("waiting", count > 0);
    }
  }

  private syncSky(now: PetFrame["weather"]) {
    const sky = now?.sky ?? "";
    const night = now && !now.isDay ? "yes" : "no";
    if (sky === this.el.dataset.sky && night === this.el.dataset.night) return;
    this.react();
    this.el.dataset.sky = sky;
    this.el.dataset.night = night;
    this.sky.replaceChildren();
    if (!sky || !now) return;
    this.sky.append(weatherIcon(sky, now.isDay, 74));
    const drops = sky === "drizzle" ? 3 : ["rain", "snow", "storm"].includes(sky) ? 6 : 0;
    for (let i = 0; i < drops; i++) {
      this.sky.append(h("i", { style: `left:${25 + i * 9}px;animation-delay:-${i * 0.37}s` }));
    }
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
    const look = attention === "approval" || attention === "question" ? attention
      : frame.notifying ? "surprised" : dragging ? "held" : flying ? "flying"
      : frame.playing ? "music" : frame.hovered && !frame.reduced ? "curious" : frame.count ? "unread"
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
      this.turn.target = clamp(x * 12 + velocity.x / (strolling ? 5 : 110), -12, 12);
      this.nod.target = clamp(y * 8 - velocity.y / (strolling ? 6 : 175), -8, 8);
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
    this.thought.style.transform = `translate(${-roll * .9}px,${pitch}px)`;
    this.time.style.transform = `translate(${-roll * .55}px,${pitch * .65}px)`;
    this.sky.style.transform = `translate(${-roll * 0.55}px,${pitch * 0.6}px)`;
    this.el.style.transform = !lift ? "" : `translateY(${-5 * lift}px)
      perspective(550px) rotateZ(${roll * 0.75}deg) rotateX(${pitch * 1.9}deg) rotateY(${roll}deg)
      scale(${1 + lift * 0.055 + Math.abs(roll) * 0.005}, ${1 + lift * 0.055 + Math.abs(pitch) * 0.009})`;
    return this.wind.active || !this.turn.settled || !this.nod.settled || !this.lift.settled;
  }
}
