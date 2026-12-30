// Small, resolution-independent illustrations shared by the widget faces.
import { OUTLINE, OUTLINE_STEPS } from "../cloud/shape";
import { rng } from "../sky/noise";

export type Ctx = CanvasRenderingContext2D;
export type Paint = string | CanvasGradient;
export const tau = 2 * Math.PI;
export const white = "#fffaf0";
export const navy = "#102532";
export const apricot = "#ffb27b";
export const mint = "#92e4cf";
export interface Colors {
  fg: string;
  muted: string;
  accent: string;
  bright: boolean;
  compact: boolean;
}

export function wash(c: Ctx, x: number, y: number, w: number, h: number, ...colors: string[]) {
  const g = c.createLinearGradient(x, y, x + w, y + h);
  colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
  return g;
}

export function circle(c: Ctx, x: number, y: number, r: number, color: Paint) {
  c.beginPath();
  c.arc(x, y, r, 0, tau);
  c.fillStyle = color;
  c.fill();
}

export function glow(c: Ctx, x: number, y: number, r: number, color: string) {
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color);
  // Canvas interpolates RGB even at zero alpha. Fading to transparent
  // black leaves a dark band around lights on a bright background.
  g.addColorStop(1, color.slice(0, 7) + "00");
  circle(c, x, y, r, g);
}

export function pill(c: Ctx, x: number, y: number, w: number, h: number, r: number, color: Paint) {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fillStyle = color;
  c.fill();
}

export function stroke(c: Ctx, paint: Paint, thickness: number) {
  c.strokeStyle = paint;
  c.lineWidth = thickness;
  c.stroke();
}

export function line(c: Ctx, paint: Paint, thickness: number, ...points: number[]) {
  c.beginPath();
  c.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]);
  stroke(c, paint, thickness);
}

export function shape(c: Ctx, paint: Paint, ...points: number[]) {
  c.beginPath();
  c.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]);
  c.closePath();
  c.fillStyle = paint;
  c.fill();
}

// Two offset arcs meet at the tips. The unlit part stays transparent.
export function crescent(c: Ctx, x: number, y: number, r: number, color: Paint) {
  c.beginPath();
  c.arc(x, y, r, .16, 4.55);
  c.bezierCurveTo(x - r * .71, y - .18 * r, x + .18 * r, y + .71 * r, x + r * Math.cos(.16), y + r * Math.sin(.16));
  c.fillStyle = color;
  c.fill();
}

export function ring(c: Ctx, x: number, y: number, r: number, color: Paint, width: number, a = 0, b = tau) {
  c.beginPath();
  c.arc(x, y, r, a, b);
  stroke(c, color, width);
}

export function star(c: Ctx, x: number, y: number, r: number, color: string) {
  c.beginPath();
  c.moveTo(x, y - r);
  c.quadraticCurveTo(x + .1 * r, y - .1 * r, x + .82 * r, y);
  c.quadraticCurveTo(x + .1 * r, y + .1 * r, x, y + r);
  c.quadraticCurveTo(x - .1 * r, y + .1 * r, x - .82 * r, y);
  c.quadraticCurveTo(x - .1 * r, y - .1 * r, x, y - r);
  c.fillStyle = color;
  c.fill();
}

export function dust(c: Ctx, w: number, h: number, count: number) {
  const random = rng(186);
  for (let i = 0; i < count; i++) {
    circle(c, random() * w, random() * h, .35 + random() ** 3, i % 4 ? "#ffffff64" : "#fff9");
  }
}

// Reuse the silhouette while Ciel floats and blinks.
let silhouette: Path2D | undefined;
function cloudOutline() {
  const path = new Path2D();
  OUTLINE.forEach((radius, i) => {
    const a = i * tau / OUTLINE_STEPS;
    path.lineTo(40 * radius * Math.cos(a), 40 * radius * Math.sin(a));
  });
  return path;
}

/** Ciel's own silhouette, with a much smaller face for the desktop. */
export function cloud(c: Ctx, x: number, y: number, r: number, ink: string, asleep: boolean, seconds = 0) {
  const breath = Math.sin(seconds * 1.24);
  c.save();
  c.shadowBlur = 0;
  c.shadowColor = "transparent";
  c.translate(x, y - r * .066 * breath);
  c.scale(r / 40, r / 40 * (1 + breath * .028));
  c.rotate(asleep ? -.12 : .08);
  silhouette ??= cloudOutline();
  c.fillStyle = wash(c, -12, -30, 14, 63, "#fffdf1", "#fff1d9", "#c5e1e2");
  c.fill(silhouette);
  c.clip(silhouette);
  glow(c, 26, 28, 39, ink + "96");
  const blink = Math.max(0, 1 - Math.abs(seconds % 5.7 - 3.8) / .16);
  for (const side of [-1, 1]) {
    const ex = side * 12 - 3;
    circle(c, ex + side * 7, 11, 4, "#ee987bb3");
    if (asleep) ring(c, ex, 2, 5, "#16323e", 3, .4, Math.PI - .4);
    else pill(c, ex - 3, -3 + 5 * blink, 6, 12 - 10 * blink, 3, "#16323e");
  }
  c.restore();
}

export function sun(c: Ctx, x: number, y: number, r: number, bright = false) {
  for (let i = 0; i < 8; i++) {
    const dx = Math.cos(i * tau / 8) * r, dy = Math.sin(i * tau / 8) * r;
    line(c, bright ? "#903f12" : "#ffda8c", r * .28, x + 1.33 * dx, y + 1.33 * dy, x + 1.66 * dx, y + 1.66 * dy);
  }
  circle(c, x, y, r, bright ? "#903f12" : "#ffcd76");
}

/** Project the day/night boundary of a sphere as a half ellipse. */
export function moon(c: Ctx, x: number, y: number, r: number, phase: number) {
  const f = Math.cos(phase * tau), left = phase > .5;
  circle(c, x, y, r, "#254352");
  c.save();
  c.shadowColor = "transparent";
  c.beginPath();
  c.arc(x, y, r, -tau / 4, tau / 4, left);
  c.ellipse(x, y, r * Math.abs(f), r, 0, tau / 4, -tau / 4, left === (f < 0));
  c.closePath();
  c.fillStyle = wash(c, x - r * .4, y - r, r, r * 2, "#fffcec", "#ffe4b9");
  c.fill();
  c.clip();
  if (r > 18) {
    const random = rng(246);
    for (let i = 0; i < 52; i++) {
      const a = random() * tau, d = Math.sqrt(random()) * r;
      const cx = x + d * Math.cos(a), cy = y + d * Math.sin(a), size = (.009 + .13 * random() ** 6) * r;
      circle(c, cx, cy, size, "#b5714326");
    }
  }
  c.restore();
  ring(c, x, y, r, "#c1d6de69", 1);
}

export const font = '"Nunito Variable","Segoe UI",sans-serif';
export const pad = (n: number) => String(n).padStart(2, "0");
export const hm = (d: Date) => pad(d.getHours()) + ":" + pad(d.getMinutes());

export function text(c: Ctx, str: string, x: number, y: number, size: number, weight = 600, color: Paint = "white",
  width = 290, align: CanvasTextAlign = "left") {
  c.font = `${weight} ${size}px ${font}`;
  c.fillStyle = color;
  c.textAlign = align;
  c.textBaseline = "middle";
  if (c.measureText(str).width > width * 1.12) {
    const chars = Array.from(str);
    while (chars.length && c.measureText(chars.join("") + "…").width > width) chars.pop();
    str = chars.join("") + "…";
  }
  c.fillText(str, x, y, width);
}

// Optical sizing for large numerals. Keep all digits, even for long
// countdowns, negative temperatures and locales with wider characters.
export function display(c: Ctx, str: string, x: number, y: number, size: number, weight: number,
  color: Paint, width: number, align: CanvasTextAlign = "left") {
  c.save();
  c.font = `${weight} ${size}px ${font}`;
  c.letterSpacing = -size * .052 + "px";
  c.textAlign = align;
  c.textBaseline = "middle";
  c.fillStyle = color;
  c.fillText(str, x, y, width);
  const advance = Math.min(width, c.measureText(str).width);
  c.restore();
  return advance;
}
