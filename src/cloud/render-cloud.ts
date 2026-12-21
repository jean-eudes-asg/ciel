import { N_ } from "../i18n/i18n";
import { BASE, PUFFS } from "./shape";
import { hexToRGB } from "../core/pill-colors";
import { clamp } from "../core/anim";
import { h } from "../views/dom";

export const CLOUD_SHAPES = {
  classic: N_("Default"), puffy: N_("Puffy"), oval: N_("Oval"),
  cotton: N_("Cotton"), breeze: N_("Breeze"), bloom: N_("Bloom"),
  bunny: N_("Bunny"), bear: N_("Bear"), heart: N_("Heart"),
  kitten: N_("Kitten"), star: N_("Star"), butterfly: N_("Butterfly"),
  crown: N_("Crown"), whale: N_("Whale"), mushroom: N_("Mushroom"),
} as const;
export type CloudShape = keyof typeof CLOUD_SHAPES;

// Project Ciel's puffs as spheres. Blend the depths before lighting so the
// joins stay soft, even on WebKitGTK with GPU compositing disabled.
export function renderCloud(yaw: number, shape: CloudShape, color: string, scale = 2) {
  const [red, green, blue] = hexToRGB(color);
  const width = 224 * scale, height = 136 * scale;
  const canvas = h("canvas", { width, height });
  const ctx = canvas.getContext("2d")!;
  const pixels = ctx.createImageData(width, height);
  const depth = new Float32Array(width * height);
  const sx = 96 * scale, sy = 72 * scale;
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  function puff(cx: number, cy: number, rx: number, ry: number, rz: number) {
    const x0 = width / 2 + cx * cos * sx, y0 = height / 2 + cy * sy;
    const dx = rx * sx, dy = ry * sy;
    const invX = 1 / dx, invY = 1 / dy;
    for (let y = Math.ceil(y0 - dy); y < y0 + dy; y++) {
      const chord = 1 - ((y - y0) * invY) ** 2;
      for (let x = Math.ceil(x0 - dx); x < x0 + dx; x++) {
        const d = chord - ((x - x0) * invX) ** 2;
        if (d <= 0) continue;
        const z = (rz * Math.sqrt(d) - cx * sin) * sy;
        const i = y * width + x, prev = depth[i];
        const blend = prev > 0 ? Math.max(0, 15 * scale - Math.abs(prev - z)) : 0;
        depth[i] = Math.max(prev, z) + blend * blend / (60 * scale);
      }
    }
  }
  const pair = (x: number, y: number, w: number, h: number, z: number) => {
    puff(-x, y, w, h, z);
    puff(x, y, w, h, z);
  };
  switch (shape) {
    case "oval":
      puff(0, 0, 1.07, .84, .65);
      break;
    case "puffy":
      pair(.33, -.40, .46, .48, .53);
      pair(.74, .10, .36, .48, .39);
      pair(.48, .46, .42, .37, .4);
      puff(0, BASE.cy, BASE.ax, BASE.ay, .54);
      break;
    case "cotton":
      puff(0, -.46, .40, .45, .45);
      pair(.54, -.29, .35, .41, .36);
      pair(.80, .13, .30, .36, .29);
      pair(.55, .50, .32, .35, .31);
      puff(0, .52, .39, .37, .38);
      puff(0, .08, .76, .63, .64);
      break;
    case "breeze":
      puff(.26, -.22, .52, .62, .55);
      puff(.77, .13, .34, .43, .33);
      puff(-.33, -.06, .42, .38, .36);
      puff(-.70, .21, .44, .22, .24);
      puff(-.36, .47, .62, .19, .29);
      puff(.12, .28, .84, .46, .60);
      break;
    case "bloom":
      for (let i = 0; i < 7; i++) {
        const a = 2 * Math.PI * i / 7;
        puff(.73 * Math.sin(a), -.57 * Math.cos(a), .37, .35, .42);
      }
      puff(0, .02, .65, .61, .65);
      break;
    case "bunny":
      pair(.38, -.46, .20, .46, .26);
      pair(.72, .28, .34, .38, .39);
      puff(0, .20, .84, .65, .66);
      break;
    case "bear":
      pair(.67, -.48, .32, .39, .34);
      pair(.69, .29, .34, .41, .36);
      puff(0, .06, .89, .81, .72);
      break;
    case "heart":
      pair(.46, -.28, .55, .57, .48);
      pair(.34, .08, .55, .47, .52);
      puff(0, .18, .65, .55, .60);
      puff(0, .60, .29, .29, .29);
      break;
    case "kitten":
      for (let i = 0; i < 10; i++) {
        const t = i / 9;
        pair(.55 + .23 * t, -.27 - .55 * t, .35 - .28 * t, .3 - .21 * t, .29 - .2 * t);
      }
      pair(.74, .27, .28, .33, .31);
      puff(0, .10, .94, .74, .69);
      break;
    case "star":
      for (let i = 0; i < 5; i++) {
        const a = 2 * Math.PI * i / 5;
        for (let j = 0; j < 8; j++) {
          const t = j / 7;
          puff((.50 + .49 * t) * Math.sin(a), -(.41 + .39 * t) * Math.cos(a),
            .44 - .30 * t, .36 - .24 * t, .39 - .29 * t);
        }
      }
      puff(0, .04, .78, .65, .65);
      break;
    case "butterfly":
      pair(.68, -.33, .43, .54, .34);
      pair(.66, .43, .36, .43, .33);
      puff(0, .06, .70, .64, .62);
      break;
    case "crown":
      pair(.83, -.52, .21, .25, .22);
      pair(.64, -.03, .34, .52, .39);
      puff(0, -.38, .36, .54, .42);
      puff(0, .16, .94, .53, .62);
      puff(0, .53, .86, .26, .43);
      break;
    case "whale":
      puff(-.90, -.36, .23, .22, .20);
      puff(-.67, -.57, .14, .27, .20);
      puff(-.76, -.04, .18, .43, .19);
      puff(-.45, .29, .52, .30, .35);
      puff(.19, .03, .91, .75, .67);
      break;
    case "mushroom":
      puff(0, -.18, .89, .71, .50);
      pair(.71, -.04, .38, .37, .32);
      puff(0, .34, .71, .53, .63);
      break;
    default:
      for (const [x, y, r] of PUFFS) puff(x, y, r, r, r);
      puff(0, BASE.cy, BASE.ax, BASE.ay, .54);
  }
  for (let i = 0; i < depth.length; i++) {
    if (!depth[i]) continue;
    const nx = (depth[i-1] - depth[i+1]) / 2, ny = (depth[i-width] - depth[i+width]) / 2;
    const nz = 1 / Math.sqrt(1 + nx * nx + ny * ny);
    const diffuse = (-0.43 * nx - 0.72 * ny + 0.54) * nz;
    const rim = 1 - nz;
    const light = clamp(0.43 + diffuse * 0.51 + rim * rim * rim * 0.54, 0, 1);
    const k = 4 * i;
    const tint = 162 - 85 * light;
    pixels.data[k] = 134 + 130 * light - tint * (1 - red);
    pixels.data[k+1] = 164 + 99 * light - tint * (1 - green);
    pixels.data[k+2] = 225 + 50 * light - tint * (1 - blue);
    pixels.data[k+3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}
