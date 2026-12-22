export type Context = CanvasRenderingContext2D;
export type Part = (c: Context, x?: number, y?: number) => void;
export type Material = ReturnType<typeof paint>;
type Ink = string | CanvasGradient;

// The same local units are used for the sculpted parts, expressions and joints.
export const PI = Math.PI,
  TAU = PI * 2,
  { sin, cos, sqrt, abs, max, min, pow } = Math;
export const clamp = (v: number, a = 0, b = 1) => max(a, min(b, v));
const col = (s: string) => [0, 2, 4].map((n) => parseInt(s.slice(n, n + 2), 16));
export function paint(shade: string, middle: string, light: string, edge: string, shine = 0) {
  return { shade: col(shade), middle: col(middle), light: col(light), edge: col(edge), shine };
}
function surface() {
  return document.createElement("canvas");
}
export function oval(c: Context, x: number, y: number, rx: number, ry: number, ink: Ink, angle = 0) {
  c.beginPath();
  c.ellipse(x, y, rx, ry, angle, 0, TAU);
  c.fillStyle = ink;
  c.fill();
}
export function line(c: Context, d: string, ink: Ink, width: number) {
  c.strokeStyle = ink;
  c.lineWidth = width;
  c.lineCap = c.lineJoin = "round";
  c.stroke(new Path2D(d));
}
export function shape(c: Context, d: string, ink: Ink) {
  c.fillStyle = ink;
  c.fill(new Path2D(d));
}
export function ramp(c: Context, x: number, y: number, x2: number, y2: number, ...stops: string[]) {
  let g = c.createLinearGradient(x, y, x2, y2);
  stops.forEach((s, i) => g.addColorStop(i / (stops.length - 1), s));
  return g;
}
export function glow(c: Context, x: number, y: number, rx: number, ry: number, ink: string) {
  c.save();
  c.translate(x, y);
  c.scale(rx, ry);
  let g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, ink);
  g.addColorStop(1, ink.slice(0, 7) + "00");
  oval(c, 0, 0, 1, 1, g);
  c.restore();
}
export function piece(x: number, y: number, w: number, h: number, draw: Part, res = 3) {
  const canvas = surface();
  canvas.width = Math.ceil(w * res);
  canvas.height = Math.ceil(h * res);
  const c = canvas.getContext("2d")!;
  c.scale(res, res);
  c.translate(-x, -y);
  draw(c);
  return (ctx: Context, offsetX = 0, offsetY = 0) => ctx.drawImage(canvas, x + offsetX, y + offsetY, w, h);
}

// Orthographic projection. Merge rounded volumes before computing a single
// normal field, so light wraps across their joins. Cache each movable part.
export function sculpt(material: Material, forms: number[][], blend = 0, res = 3) {
  const margin = max(blend, ...forms.map((f) => f[5] || 0));
  const padding = 3 + Math.ceil(sqrt(margin) * 0.39);
  const x0 = Math.floor(min(...forms.map(([x, , w]) => x - w)) - padding);
  const y0 = Math.floor(min(...forms.map(([, y, , h]) => y - h)) - padding);
  const w = Math.ceil(max(...forms.map(([x, , w]) => x + w)) + padding) - x0;
  const h = Math.ceil(max(...forms.map(([, y, , h]) => y + h)) + padding) - y0;
  const width = w * res,
    height = h * res;
  const field = new Float32Array(width * height).fill(-1e6);
  for (const [cx, cy, rx, ry, rz = rx, b = blend, flare = 0, lean = 0, exponent = 2] of forms) {
    const border = sqrt(1 + margin / (rz * rz));
    const mx = Math.ceil(rx * (1 + abs(flare)) * border + abs(lean) + 2);
    const first = max(0, Math.floor((cx - x0 - mx) * res)),
      last = min(width, Math.ceil((cx - x0 + mx) * res));
    for (
      let j = max(0, Math.floor((cy - y0 - ry * border - 1) * res));
      j < min(height, (cy - y0 + ry * border + 1) * res);
      j++
    ) {
      const y = ((j + 0.5) / res + y0 - cy) / ry;
      const inv = 1 / (rx * max(0.2, 1 + flare * y));
      const mid = cx + lean * y;
      for (let i = first; i < last; i++) {
        const x = ((i + 0.5) / res + x0 - mid) * inv;
        const d = (exponent === 2 ? 1 - x * x - y * y : 1 - pow(abs(x), exponent) - pow(abs(y), exponent)) * rz * rz;
        const n = i + j * width,
          old = field[n];
        const k = b - abs(d - old);
        field[n] = max(d, old) + (k > 0 ? (k * k) / (4 * b) : 0);
      }
    }
  }
  if (forms.length > 12) {
    // Smooth along each spine to keep highlights continuous around a bend.
    const tmp = new Float32Array(field.length);
    for (let i = width + 1; i < field.length - width - 1; i++) {
      tmp[i] = (field[i - 1] + 2 * field[i] + field[i + 1]) * 0.25;
    }
    for (let i = 2 * width; i < field.length - 2 * width; i++) {
      field[i] = (tmp[i - width] + 2 * tmp[i] + tmp[i + width]) * 0.25;
    }
  }
  for (let n = 0; n < field.length; n++) field[n] = sqrt(max(0, field[n]));
  const { shade, middle, light, edge, shine } = material;
  return piece(
    x0,
    y0,
    w,
    h,
    (c) => {
      const img = c.createImageData(width, height),
        pixels = img.data;
      for (let n = width + 1; n < field.length - width - 1; n++) {
        if (!field[n]) continue;
        const sx = (field[n - 1] - field[n + 1]) * res * 0.5,
          sy = (field[n - width] - field[n + width]) * res * 0.5;
        const nz = 1 / sqrt(1 + sx * sx + sy * sy),
          nx = sx * nz,
          ny = sy * nz;
        const sun = -0.43 * nx - 0.72 * ny + 0.54 * nz;
        const rim = 1 - nz;
        const offset = n * 4;
        const diff = clamp(0.39 + 0.55 * sun - 0.105 * ny);
        const gleam = shine * pow(max(0, -0.34 * nx - 0.44 * ny + 0.832 * nz), 18);
        const fresnel = 0.58 * rim * rim * rim + max(0, ny) * 0.11;
        const lightMix = diff > 0.5 ? (diff - 0.5) * 2 : diff * 2;
        const low = diff > 0.5 ? middle : shade,
          high = diff > 0.5 ? light : middle;
        for (let channel = 0; channel < 3; channel++) {
          let v = low[channel] + lightMix * (high[channel] - low[channel]);
          v += (255 - v) * gleam;
          pixels[offset + channel] = v + (edge[channel] - v) * fresnel;
        }
        pixels[offset + 3] = 255;
      }
      c.putImageData(img, 0, 0);
    },
    res
  );
}

// A quadratic spine with a smoothly tapered cross-section.
export function spine(
  [ax, ay, ar]: number[],
  [bx, by, br]: number[],
  [cx, cy, cr]: number[],
  steps = 24,
  aspect = 1,
  depth = 1
) {
  steps = max(steps, Math.ceil(3.35 * max(Math.hypot(bx - ax, by - ay), Math.hypot(cx - bx, cy - by))));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps,
      u = 1 - t;
    const r = ar * u * u + br * 2 * t * u + cr * t * t;
    return [
      ax * u * u + bx * 2 * t * u + cx * t * t,
      ay * u * u + by * 2 * t * u + cy * t * t,
      r,
      r * aspect,
      r * depth,
      0,
    ];
  });
}
export function place(c: Context, part: Part, x = 0, y = 0, angle = 0, sx = 1, sy = 1) {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.scale(sx, sy);
  part(c);
  c.restore();
}
export function pivot(c: Context, part: Part, x: number, y: number, angle: number, sx = 1, sy = 1) {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.scale(sx, sy);
  c.translate(-x, -y);
  part(c);
  c.restore();
}
export function dots(c: Context, points: number[][], ink: Ink) {
  for (const [x, y, r, h = r, rotation = 0] of points) oval(c, x, y, r, h, ink, rotation);
}
export function star(c: Context, x: number, y: number, r: number, color: string) {
  c.save();
  c.translate(x, y);
  c.scale(r / 10, r / 10);
  shape(c, "M0 -11 Q1 -1 9 0 Q1 1 0 11 Q-1 1 -9 0 Q-1 -1 0 -11", color);
  c.restore();
}

// Tint only the character's primary material. Retain the original specular
// highlights and painted secondary details (ears, bells, paws and so on).
export function tint(material: Material, hex?: string) {
  if (!hex) return material;
  const middle = col(hex.slice(1));
  if (middle.every((v, i) => v === material.middle[i])) return material;
  const mix = (value: number[], weight: number) =>
    value.map((v, i) => Math.min(255, Math.max(0, v + (middle[i] - material.middle[i]) * weight)));
  return {
    ...material,
    middle,
    shade: mix(material.shade, 0.65),
    light: mix(material.light, 0.55),
    edge: mix(material.edge, 0.35),
  };
}

export const rubber = paint("151d35", "354573", "7385ac", "b4d0ff", 0.13);
export function heart(c: Context, x: number, y: number, k: number) {
  c.save();
  c.translate(x, y);
  c.scale(k, k);
  c.rotate(0.2);
  shape(c, "M0 8 C-4 5 -13 -1 -9 -7 Q-5 -12 0 -6 Q6 -12 9 -7 C13 -1 4 5 0 8", ramp(c, 0, -9, 1, 8, "#ff86a4", "#ff446a"));
  oval(c, -5, -5, 2, 1, "#ffe2ed", -0.6);
  c.restore();
}
