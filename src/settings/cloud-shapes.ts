import { CLOUD_SHAPES, renderCloud, type CloudShape } from "../cloud/render-cloud";
import { normalizeHex } from "../core/pill-colors";
import type { Settings } from "../core/state";
import { t } from "../i18n/i18n";
import { h } from "../views/dom";

export function cloudShapes(settings: () => Settings, save: () => void) {
  const el = h("div", { class: "cloud-shapes", role: "group", "aria-label": t("Cloud shape") });
  const buttons = new Map<CloudShape, HTMLButtonElement>();
  for (const shape of Object.keys(CLOUD_SHAPES) as CloudShape[]) {
    const label = t(CLOUD_SHAPES[shape]);
    const button = h("button", { type: "button", "aria-pressed": String((settings().cloudShape ?? "classic") === shape) }, label);
    button.onclick = () => {
      for (const other of buttons.values()) other.setAttribute("aria-pressed", String(other === button));
      settings().cloudShape = shape;
      save();
    };
    buttons.set(shape, button);
    el.append(button);
  }

  function repaint() {
    const color = normalizeHex(settings().pillColors?.floating_cloud) ?? "#F5F6F8";
    for (const [shape, button] of buttons) {
      const canvas = renderCloud(0, shape, color, .5);
      canvas.setAttribute("aria-hidden", "true");
      const ctx = canvas.getContext("2d")!;
      ctx.scale(.5, .5);
      ctx.fillStyle = ctx.strokeStyle = "#162f58";
      for (const x of [80, 144]) {
        ctx.beginPath();
        ctx.ellipse(x, 69, 6, 8, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(112, 71, 7, .1, Math.PI - .1);
      ctx.stroke();
      button.querySelector("canvas")?.remove();
      button.prepend(canvas);
    }
  }
  return { el, repaint };
}
