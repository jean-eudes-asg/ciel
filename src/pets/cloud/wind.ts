import { h } from "../../views/dom";
import type { PetFrame } from "../types";

/** A soft wake in the pet's local coordinates, behind its direction of travel. */
export class Wind {
  // The mist has no sharp edges. Draw at half resolution and let CSS scale it.
  readonly el = h("canvas", { class: "cloud-wind", width: 164, height: 164, "aria-hidden": "true" });
  private x = 0;
  private y = 0;
  private phase = 0;

  get active() { return Math.hypot(this.x, this.y) > .01; }

  step(dt: number, velocity: PetFrame["velocity"], color: string, reduced: boolean) {
    const speed = Math.hypot(velocity.x, velocity.y);
    if (!this.active && (reduced || speed < 1)) return;
    // Smooth the vector, not its angle, so a reversal folds the wake in first.
    const strength = Math.min(1, speed / 42) * .7 + Math.min(.3, speed / 2800);
    const gain = strength / Math.max(1, speed);
    const k = 1 - Math.exp(-dt * (speed > 80 ? 14 : 7));
    this.x = reduced ? 0 : this.x - (this.x + velocity.x * gain) * k;
    this.y = reduced ? 0 : this.y - (this.y + velocity.y * gain) * k;
    const ctx = this.el.getContext("2d")!;
    ctx.clearRect(0, 0, this.el.width, this.el.height);
    if (!this.active) return;
    const amount = Math.hypot(this.x, this.y);
    this.phase += dt * (.32 + amount * .46);
    ctx.save();
    ctx.setTransform(.5, 0, 0, .5, 82, 82);
    ctx.rotate(Math.atan2(this.y, this.x));
    const start = 38 + 26 * Math.abs(this.x) / amount;
    const reach = 16 + 39 * amount;
    const mist = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    mist.addColorStop(0, "#ffffffb0");
    mist.addColorStop(.48, color + "66");
    mist.addColorStop(1, color + "00");
    ctx.fillStyle = mist;
    for (let i = 0; i < 15; i++) {
      const t = (this.phase * .65 + i / 15) % 1;
      const wave = 9 * Math.sin(i * 2.51 + t * 2) + 4 * Math.cos(t * 5 + this.phase) - 6 * t;
      ctx.save();
      ctx.translate(start + reach * t, wave);
      ctx.scale(13 + 11 * t, 8 + 12 * t);
      ctx.globalAlpha = amount * .32 * (1 - t) * Math.sin(t * Math.PI);
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
    ctx.restore();
  }
}
