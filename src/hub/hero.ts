// Ciel in the window's pages: one cloud alone, alive (the Games' opponent),
// asleep on an empty page, and the plain card a page shows a feature in. No
// colour of their own: Ciel is white on the black window, a light grey on
// the white one.
//
// One animation loop draws every live canvas; it stops when none is on screen
// or the window is hidden, so a hidden window costs nothing.

import { BotEngine, hexToRGB } from "../cloud/engine";
import type { BotStateName } from "../core/layout";

interface Animated {
  el: HTMLCanvasElement;
  draw(dt: number): void;
  look(e: PointerEvent): void;
}

const live = new Set<Animated>();
const drawings = new WeakMap<Element, Animated>();
let frame = 0;
let last = 0;
let motion: MediaQueryList;
let viewport: IntersectionObserver;
let sizes: ResizeObserver;

function loop(now: number) {
  frame = 0;
  if (document.hidden) return;
  const dt = Math.min(.05, Math.max(0, now - last) / 1000);
  last = now;
  for (const a of live) {
    if (!a.el.isConnected) live.delete(a);
    else a.draw(motion.matches ? 0 : dt);
  }
  if (live.size && !motion.matches) frame = requestAnimationFrame(loop);
}

function wake() {
  if (document.hidden || !live.size) {
    cancelAnimationFrame(frame);
    frame = 0;
  } else if (!frame) {
    last = performance.now();
    frame = requestAnimationFrame(loop);
  }
}

function add(a: Animated) {
  if (!viewport) {
    motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    motion.addEventListener("change", wake);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pointermove", e => {
      if (!motion.matches && !document.hidden) for (const item of live) item.look(e);
    });
    viewport = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const item = drawings.get(entry.target);
        if (!item) continue;
        if (entry.isIntersecting && item.el.isConnected) live.add(item);
        else live.delete(item);
      }
      wake();
    });
    sizes = new ResizeObserver(entries => {
      for (const { target } of entries) {
        if (target.isConnected) continue;
        viewport.unobserve(target);
        sizes.unobserve(target);
        const item = drawings.get(target);
        if (item) live.delete(item);
        drawings.delete(target);
      }
      wake();
    });
  }
  drawings.set(a.el, a);
  viewport.observe(a.el);
  sizes.observe(a.el);
}

function fit(canvas: HTMLCanvasElement): { w: number; h: number; ctx: CanvasRenderingContext2D | null } {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { w, h, ctx };
}

/** Ciel's body on the window's background: white on black, light grey on white. */
export function cloudColor(): string {
  return document.documentElement.dataset.theme === "white" ? "#D9D9D9" : "#F5F6F8";
}

/** One Ciel alone (the Games' opponent, an empty page). */
export function liveCloud(canvas: HTMLCanvasElement, color = cloudColor(), state: BotStateName = "idle") {
  const engine = new BotEngine();
  engine.bodyColor = hexToRGB(color);
  engine.setState(state, true);
  canvas.addEventListener("click", () => { if (!motion.matches) engine.slap(); });
  let mouse: { x: number; y: number } | null = null;
  const pointerMoved = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    mouse = { x: e.clientX - (r.left + r.width / 2), y: e.clientY - (r.top + r.height / 2) };
  };
  add({
    el: canvas,
    look: pointerMoved,
    draw(dt) {
      const { w, h, ctx } = fit(canvas);
      if (!ctx || w === 0) return;
      if (mouse) {
        // The page's y grows downwards; lookY points up.
        engine.lookX = Math.max(-1, Math.min(1, mouse.x / 300));
        engine.lookY = Math.max(-1, Math.min(1, -mouse.y / 300));
      }
      engine.update(dt);
      ctx.clearRect(0, 0, w, h);
      engine.draw(ctx, w, h);
    },
  });
  return engine;
}

/** A plain card that puts one feature forward (the Notetaker, dictation to set up). */
export function featureCard(...content: (HTMLElement | string)[]): HTMLElement {
  const el = document.createElement("div");
  el.className = "hub-card feature";
  el.append(...content);
  return el;
}

/** An empty page: a Ciel asleep, and a line. */
export function emptyState(text: string, state: BotStateName = "sleeping"): HTMLElement {
  const el = document.createElement("div");
  el.className = "hub-empty";
  const canvas = document.createElement("canvas");
  const p = document.createElement("div");
  p.textContent = text;
  el.append(canvas, p);
  liveCloud(canvas, cloudColor(), state);
  return el;
}
