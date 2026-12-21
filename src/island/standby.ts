import type { Weather, WeatherNow } from "../core/tools";
import { skyOf, stale } from "../core/weather";
import { weatherIcon } from "../tools/weather-icon";
import { renderCloud } from "../cloud/render-cloud";
import { clamp, Spring } from "../core/anim";
import { Bridge, onEvent } from "../core/bridge";
import { buildFlipClock } from "../views/flipclock";
import { normalizeHex } from "../core/pill-colors";
import type { Settings } from "../core/state";
import { t, tl } from "../i18n/i18n";
import { h, svg } from "../views/dom";
import { ICONS } from "../views/icons";
import { Wind } from "./wind";
import { CLOUD_W, CLOUD_H, type FloatingIsland } from "./floating";

export class StandbyCloud {
  private poses = new Map<number, HTMLCanvasElement>();
  private turn = new Spring(0, 0.44, 0.68);
  private nod = new Spring(0, 0.38, 0.72);
  private lift = new Spring(0, 0.35, 0.65);
  readonly reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  private wind = new Wind();
  private shadow = h("canvas", { class: "cloud-shadow", width: 248, height: 160, "aria-hidden": "true" });
  private body = h("div", { class: "cloud-body" });
  private sky = h("div", { class: "cloud-sky" });
  private face = h("div", { class: "cloud-face" }, h("i"), h("b"), h("i"));
  private attention = "calm";
  private playing = false;
  private meterOn?: boolean;
  private meterRequest = Promise.resolve();
  private bars = Array.from({ length: 9 }, () => h("i"));
  private headphones = h("div", { class: "cloud-headphones" }, h("i"), h("i"));
  private equalizer = h("div", { class: "cloud-eq" }, ...this.bars);
  readonly pin = h("button", { class: "cloud-pin", type: "button", "aria-label": tl("Pin") },
    svg(ICONS.pin, 34, { stroke: 1.8 }));
  private pet = h("div", { class: "cloud-pet" }, this.shadow, this.body, this.sky, this.headphones, this.face, this.equalizer, this.pin);
  private shape: Settings["cloudShape"] = "classic";
  private color = "";
  private clock = buildFlipClock("cloud-clock");
  private count = h("span", { class: "cloud-badge", "aria-label": tl("Notifications") });
  private thought = h("div", { class: "cloud-drop cloud-thought" }, this.count);
  private time = h("div", { class: "cloud-drop cloud-time", dir: "ltr" }, this.clock.el);
  readonly status = h("span", { id: "float-status" });
  readonly el = h("div", { id: "standby-cloud", style: `width:${CLOUD_W}px;height:${CLOUD_H}px` },
    this.wind.el, this.pet, this.thought, this.time, this.status);

  constructor() {
    void onEvent<number[]>("music-bands", levels => this.bands(levels));
    this.reduced.addEventListener("change", () => this.music(this.playing));
  }

  showPin(pinned: boolean) {
    this.pin.setAttribute("aria-pressed", String(pinned));
    this.pin.title = pinned ? t("Unpin") : t("Pin");
  }

  music(playing: boolean) {
    this.playing = playing;
    this.pet.classList.toggle("listening", playing);
    const on = playing && !this.reduced.matches;
    if (on === this.meterOn) return;
    this.meterOn = on;
    this.pet.classList.remove("metered");
    this.pet.style.removeProperty("--bass");
    for (const bar of this.bars) bar.style.removeProperty("scale");
    // A quick open/close must not leave a late speaker stream running.
    this.meterRequest = this.meterRequest.then(async () => {
      if (on === this.meterOn) await Bridge.musicMeter(on);
    });
  }

  private bands(levels: number[]) {
    if (!this.meterOn || levels.length !== this.bars.length) return;
    this.pet.classList.add("metered");
    this.bars.forEach((bar, i) => bar.style.scale = `1 ${.14 + .86 * levels[i]}`);
    this.pet.style.setProperty("--bass", String(Math.max(levels[0], levels[1]) ** 2));
  }

  sync(now: Date, settings: Settings, count: number, weather: Weather | null) {
    const color = normalizeHex(settings.pillColors?.floating_cloud) ?? "#F5F6F8";
    const shape = settings.cloudShape ?? "classic";
    if (this.shape !== shape || this.color !== color) {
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

      // Blur the silhouette once. The wind, eyes and clock need no per-frame blur.
      const ctx = this.shadow.getContext("2d")!;
      ctx.clearRect(0, 0, this.shadow.width, this.shadow.height);
      ctx.shadowColor = "#12295142";
      ctx.shadowBlur = 10;
      ctx.shadowOffsetX = this.shadow.width;
      ctx.shadowOffsetY = 5;
      ctx.drawImage(small, 12 - this.shadow.width, 12);
    }
    this.el.style.setProperty("--cloud-opacity", String(clamp(settings.cloudOpacity ?? 88, 0, 100) / 100));
    this.syncSky(weather && !stale(weather, now.getTime()) ? weather.now : null);
    this.clock.set(now);
    if (this.count.textContent !== String(count)) {
      if (count && this.count.textContent && !this.reduced.matches) {
        this.count.animate({ transform: ["scale(1)", "scale(1.18)", "scale(1)"] }, 380);
      }
      this.count.textContent = String(count);
      this.count.classList.toggle("waiting", count > 0);
    }
  }

  expression(pending: { questions?: unknown } | null, showing: boolean, count: number) {
    this.attention = pending ? (pending.questions ? "question" : "approval")
      : showing ? "surprised" : count ? "unread" : "calm";
  }

  private syncSky(now: WeatherNow | null) {
    const sky = now ? skyOf(now.code) : "";
    const night = now && !now.isDay ? "yes" : "no";
    if (sky === this.el.dataset.sky && night === this.el.dataset.night) return;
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

  get busy() { return this.wind.active || !this.turn.settled || !this.nod.settled || !this.lift.settled; }

  land() {
    if (!this.reduced.matches) {
      const across = Math.abs(this.turn.value) > Math.abs(this.nod.value);
      const squash = across ? ["0.91 1.07", "1.035 0.97"] : ["1.07 0.91", "0.97 1.035"];
      this.el.animate({ scale: ["1", ...squash, "1"] }, { duration: 330, easing: "ease-out" });
    }
  }

  step(dt: number, x: number, y: number, motion: FloatingIsland, looking = false) {
    const alert = this.attention !== "calm" && this.attention !== "unread";
    const look = alert ? this.attention : motion.dragging ? "held" : motion.flying ? "flying"
      : this.playing ? "music" : looking ? "curious" : this.attention === "unread" ? "unread"
      : motion.drifting ? "gliding" : "calm";
    if (this.face.dataset.look !== look) this.face.dataset.look = look;
    if (this.reduced.matches) {
      this.turn.set(0);
      this.nod.set(0);
      this.lift.set(0);
    } else {
      this.turn.target = clamp(x * 24 + motion.velocity.x / (motion.drifting ? 5 : 110), -12, 12);
      this.nod.target = clamp(y * 10 - motion.velocity.y / (motion.drifting ? 6 : 175), -8, 8);
      this.lift.target = motion.dragging || motion.flying ? 1 : 0;
    }
    this.wind.step(dt, motion.velocity, this.color, this.reduced.matches);
    this.turn.step(dt);
    this.nod.step(dt);
    this.lift.step(dt);
    // Cache the small set of yaw angles. Idle breathing never reruns the shader.
    const angle = clamp(Math.round(this.turn.value), -12, 12);
    let pose = this.poses.get(angle);
    if (!pose) {
      const scale = window.devicePixelRatio > 1 ? 2 : 1.5;
      this.poses.set(angle, pose = renderCloud(angle * Math.PI / 180, this.shape, this.color, scale));
    }
    if (this.body.firstChild !== pose) this.body.replaceChildren(pose);
    this.face.style.transform = `translate(${this.turn.value * 0.93}px,${-this.nod.value}px)`;
    const lift = this.lift.settled ? this.lift.target : this.lift.value;
    const roll = this.turn.value * lift;
    const pitch = this.nod.value * lift;
    this.thought.style.transform = `translate(${-roll * .9}px,${pitch}px)`;
    this.time.style.transform = `translate(${-roll * .55}px,${pitch * .65}px)`;
    this.sky.style.transform = `translate(${-roll * 0.55}px,${pitch * 0.6}px)`;
    this.el.style.transform = !lift ? "translate(-50%, -50%)" : `translate(-50%, -50%) translateY(${-5 * lift}px)
      perspective(550px) rotateZ(${roll * 0.75}deg) rotateX(${pitch * 1.9}deg) rotateY(${roll}deg)
      scale(${1 + lift * 0.055 + Math.abs(roll) * 0.005}, ${1 + lift * 0.055 + Math.abs(pitch) * 0.009})`;
  }
}
