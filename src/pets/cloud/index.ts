import { iris } from "../accessories";
import { CLOUD_SHAPES, renderCloud, type CloudShape } from "../../cloud/render-cloud";
import { N_ } from "../../i18n/i18n";
import type { PetDefinition } from "../types";

export const cloud: PetDefinition = {
  id: "cloud",
  name: N_("Cloud"),
  size: { w: 176, h: 194 },
  options: [
    { key: "shape", label: N_("Cloud shape"), type: "choice", default: "classic", choices: CLOUD_SHAPES, pictures: true },
    { key: "color", label: N_("Cloud color"), type: "color", default: "#F5F6F8" },
    { key: "opacity", label: N_("Cloud opacity"), type: "range", default: 88, min: 0, max: 100, unit: "%" },
  ],
  load: () => import("./cloud"),
  preview(options) {
    const { shape, color } = options;
    const canvas = renderCloud(0, shape as CloudShape, String(color), .5);
    const ctx = canvas.getContext("2d")!;
    ctx.scale(.5, .5);
    ctx.fillStyle = iris(options) ?? "#162f58";
    ctx.strokeStyle = "#162f58";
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
    return canvas;
  },
};
