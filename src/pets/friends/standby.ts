import { h } from "../../views/dom";
import { petWidgets } from "../widgets";
import type { Pet, PetFrame } from "../types";
import { portrait } from "./portrait";
import { oval, ramp } from "./surface";
import "./friends.css";

type Portrait = ReturnType<typeof portrait>;

function decorate(ui: ReturnType<typeof petWidgets>, art: Portrait) {
  const { style, draw } = art.bubbles!;
  function bubble(clock: boolean) {
    const width = clock ? 146 : 78;
    const canvas = h("canvas", { width: width * 2, height: 120 });
    const c = canvas.getContext("2d")!;
    c.setTransform(2, 0, 0, 2, width, 60);
    const x = clock ? style.dotX ?? 7 : 6,
      y = clock ? -23 : 22;
    const [r, g, b] = style.tone.middle;
    oval(c, x, y, 4, 4, ramp(c, x, y - 4, x, y + 4, "#fff", `rgb(${r},${g},${b})`));
    draw(c, clock);
    // Read the actual surface under the digits once, even when a pet has
    // a contrasting belly or screen instead of its primary coat.
    const [red, green, blue] = c.getImageData(width, 60, 1, 1).data;
    const dark = red * 299 + green * 587 + blue * 114 < 140000;
    const ink = clock ? style.ink : style.count;
    const lightInk = parseInt(ink.slice(1, 3), 16) > 127 && parseInt(ink.slice(3, 5), 16) > 160;
    const label = clock ? ui.time : ui.badge;
    label.style.color = dark === lightInk ? ink : dark ? "#fff9e9" : "#182345";
    label.style.textShadow = dark ? "0 0 2px #162449, 0 1px 1px #162449, 0 0 2px #162449" : "0 1px 1px #ffffffab";
    return canvas;
  }
  ui.decorate(bubble(false), bubble(true));
  ui.badge.style.top = style.ny + "px";
  ui.time.style.setProperty("--digits-y", style.cy + "px");
}

// Movement and audio samples already wake the host. After a change play
// one short reaction and return the frame loop to the island.
export function standby(id: string): Pet {
  const ui = petWidgets("friend");
  const canvas = h("canvas", { class: "friend-body", "aria-hidden": "true" });
  const scene = h("div", { "data-pet": "friends" }, ui.sky, canvas, ui.thought, ui.time, ui.status);
  const el = h("div", {}, scene);
  let art: Portrait,
    settings = "",
    last = "",
    elapsed = 0,
    remaining = 0,
    landing = 0;
  const react = () => {
    remaining = 2.6;
  };

  function step(dt: number, frame: PetFrame) {
    const { options, attention, playing, weather, look, velocity, reduced } = frame;
    const key = [options.color, options.opacity, options.personality, options.accessory, options.markings, options.eyes].join();
    if (settings !== key) {
      settings = key;
      art = portrait(id, options);
      decorate(ui, art);
      scene.style.setProperty("--pet-opacity", String(Number(options.opacity) / 100));
      react();
    }
    ui.sync(scene, frame, react);
    const event = [
      attention,
      playing,
      frame.hovered,
      frame.dragging,
      frame.strolling,
      frame.flying,
      frame.notifying,
    ].join();
    if (event !== last) {
      react();
      last = event;
    }
    if (frame.landed) landing = 0.4;
    if (reduced) remaining = landing = 0;
    const tick = Math.min(0.06, dt);
    if (!reduced) elapsed += tick;
    remaining = Math.max(0, remaining - tick);
    landing = Math.max(0, landing - tick);
    const dpr = Math.min(2, frame.devicePixelRatio || 1);
    if (canvas.width !== Math.round(208 * dpr)) {
      canvas.width = Math.round(208 * dpr);
      canvas.height = Math.round(168 * dpr);
    }
    const c = canvas.getContext("2d")!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, 208, 168);
    c.save();
    const label = !!frame.status || frame.timer;
    c.translate(104, label ? 76 : 85);
    const size = label ? 0.58 : 0.71;
    c.scale(size, size);
    art.draw(c, {
      t: elapsed,
      moment: frame.moment,
      blink: remaining > 0 ? undefined : 0,
      reduced,
      attention,
      music: playing,
      hover: frame.hovered,
      growth: frame.growth,
      beat: frame.bands.length ? frame.bands[0] * 2 - 1 : undefined,
      night: weather ? !weather.isDay : frame.now.getHours() < 6 || frame.now.getHours() >= 19,
      walking: frame.strolling,
      flying: frame.flying,
      speed: velocity.x,
      held: frame.dragging,
      landed: Math.sin((landing * Math.PI) / 0.4),
      x: look.x,
      y: -look.y,
    });
    c.restore();
    return remaining > 0 || landing > 0;
  }
  return { el, step, dispose: ui.dispose };
}
