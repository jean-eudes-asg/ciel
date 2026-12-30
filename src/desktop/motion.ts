import { context, makeCanvas } from "../sky/canvas";
import type { Ctx } from "./art";

/** Decorative motion uses visible time. A clock must still tell real time. */
export type WidgetAnimation = (seconds: number, wallTime: number) => void;
export type Detail = (x: number, y: number, w: number, h: number, draw: WidgetAnimation) => void;
export const still: Detail = (_x, _y, _w, _h, draw) => draw(0, 0);

// Each illustration reserves a small rectangle in widget coordinates. The
// pixels underneath are saved immediately, then the rest of the layout is
// painted into the gap. This keeps lettering, shadows and overlapping cards
// in their original order without having to draw them on animation frames.
export function motionLayers(c: Ctx) {
  const layers: { x: number; y: number; w: number; h: number; paint: WidgetAnimation }[] = [];

  function take(x: number, y: number, w: number, h: number) {
    const crop = makeCanvas(w, h);
    context(crop).drawImage(c.canvas, x, y, w, h, 0, 0, w, h);
    c.save();
    c.resetTransform();
    c.clearRect(x, y, w, h);
    c.restore();
    return crop;
  }

  function widget(left: number, top: number, scale: number, opacity: number): Detail {
    return (dx, dy, width, height, draw) => {
      // Round outwards in device pixels. Partially cleared edges accumulate
      // alpha over repeated frames, especially on transparent surfaces.
      const x = Math.floor(left + dx * scale), y = Math.floor(top + dy * scale);
      const w = Math.ceil(left + (dx + width) * scale) - x;
      const h = Math.ceil(top + (dy + height) * scale) - y;
      const below = take(x, y, w, h);
      const { shadowColor, shadowBlur } = c;
      const paint: WidgetAnimation = (seconds, wallTime) => {
        c.drawImage(below, x, y);
        c.save();
        c.beginPath();
        c.rect(x, y, w, h);
        c.clip();
        c.translate(left, top);
        c.scale(scale, scale);
        c.globalAlpha = opacity;
        c.shadowColor = shadowColor;
        c.shadowBlur = shadowBlur;
        c.lineCap = c.lineJoin = "round";
        draw(seconds, wallTime);
        c.restore();
      };
      layers.push({ x, y, w, h, paint });
    };
  }

  function finish(): WidgetAnimation | undefined {
    if (!layers.length) return;
    // Taking each crop clears it. Where two moving details overlap, the
    // second crop therefore contains only the pixels not already captured.
    const foreground = layers.map(({ x, y, w, h }) => take(x, y, w, h));
    return (seconds, wallTime) => {
      c.save();
      c.resetTransform();
      for (const { x, y, w, h } of layers) c.clearRect(x, y, w, h);
      for (const layer of layers) layer.paint(seconds, wallTime);
      layers.forEach(({ x, y }, i) => c.drawImage(foreground[i], x, y));
      c.restore();
    };
  }
  return { widget, finish };
}
