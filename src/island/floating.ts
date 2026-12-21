import { clamp, Ease, lerp } from "../core/anim";
import { PANEL_H, PANEL_W } from "../core/layout";
import { DRAG_THRESHOLD } from "../cloud/desktop-logic";

export type Point = { x: number; y: number };
type Rect = Point & { width: number; height: number };
// Desktop coordinates are physical pixels. Only the panel and its contents use CSS pixels.
export type Area = Rect & { scale?: number; work?: Rect };
type Size = { w: number; h: number };
export const PAD = 12;
const DRIFT_SPEED = 28; // logical pixels per second
const STORAGE = "floating-island-center-physical";

// Local displacement in CSS pixels. Only a change of step should wake the island.
export function petGaze(right: number, up: number): Point {
  return {
    x: clamp(Math.round(right / 11), -12, 12) / 12,
    y: clamp(Math.round(up / 20), -8, 8) / 8,
  };
}

function fit(p: Point, screen: Area, w: number, h: number): Point {
  const area = screen.work ?? screen;
  const scale = screen.scale ?? 1;
  const dx = Math.min((w / 2 + PAD) * scale, area.width / 2);
  const dy = Math.min((h / 2 + PAD) * scale, area.height / 2);
  return {
    x: clamp(p.x, area.x + dx, area.x + area.width - dx),
    y: clamp(p.y, area.y + dy, area.y + area.height - dy),
  };
}

function nearest(p: Point, areas: Area[]): Area {
  const inside = areas.find(a => p.x >= a.x && p.x < a.x + a.width && p.y >= a.y && p.y < a.y + a.height);
  if (inside) return inside;
  function distance(a: Area) {
    return Math.hypot(p.x - clamp(p.x, a.x, a.x + a.width), p.y - clamp(p.y, a.y, a.y + a.height));
  }
  return areas.reduce((best, a) => distance(a) < distance(best) ? a : best);
}

// Intersect the throw ray with each display. Stop at the first real gap in
// the desktop, even if the ray would eventually hit another monitor.
function reach(p: Point, dir: Point, areas: Area[]) {
  const intervals: [number, number][] = [];
  for (const a of areas) {
    let enter = 0, exit = Infinity;
    for (const axis of ["x", "y"] as const) {
      const start = a[axis] - p[axis];
      const end = start + (axis === "x" ? a.width : a.height);
      const d = dir[axis];
      if (!d) {
        if (start > 0 || end < 0) exit = -1;
        continue;
      }
      enter = Math.max(enter, (d > 0 ? start : end) / d);
      exit = Math.min(exit, (d > 0 ? end : start) / d);
    }
    if (exit > enter) intervals.push([enter, exit]);
  }
  let distance = 0;
  for (const [from, to] of intervals.sort((a, b) => a[0] - b[0])) {
    if (from > distance + 1) break;
    distance = Math.max(distance, to);
  }
  return distance;
}

function destination(p: Point, v: Point, areas: Area[], size: Size) {
  const scale = nearest(p, areas).scale ?? 1;
  const speed = Math.hypot(v.x, v.y) / scale;
  if (speed < 90) return { to: fit(p, nearest(p, areas), size.w, size.h), hit: false };
  const dir = { x: v.x / (speed * scale), y: v.y / (speed * scale) };
  const edge = reach(p, dir, areas);
  const range = (speed * 0.17 + Math.max(0, speed - 550) * 1.35) * scale;
  const distance = lerp(Math.min(range, edge), edge, clamp((speed - 2600) / 700, 0, 1));
  const end = { x: p.x + distance * dir.x, y: p.y + distance * dir.y };
  const to = fit(end, nearest(end, areas), size.w, size.h);
  return { to, hit: speed >= 900 && distance >= edge - size.w * scale / 2 };
}

export function landing(p: Point, v: Point, areas: Area[], size: Size): Point {
  return destination(p, v, areas, size).to;
}

// Stroll through the middle of a seam the window can cross at either DPI.
function crossing(first: Area, second: Area): Point | null {
  const a = first.work ?? first, b = second.work ?? second;
  const x = Math.max(a.x, b.x), right = Math.min(a.x + a.width, b.x + b.width);
  const y = Math.max(a.y, b.y), bottom = Math.min(a.y + a.height, b.y + b.height);
  const scale = Math.max(first.scale ?? 1, second.scale ?? 1);
  const gate = { x: (x + right) / 2, y: (y + bottom) / 2 };
  return acrossSeam(a, b, gate, PANEL_W * scale, PANEL_H * scale) ? gate : null;
}

function shuffled<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

// Visit every connected screen in a fresh order. At the end of a branch,
// coast to an outside edge and return through the shared border.
function tour(start: Area, areas: Area[], size: Size) {
  const path: Point[] = [];
  const visited = new Set<Area>();
  function waypoint(a: Area, side?: Point) {
    const box = a.work ?? a;
    const x = side?.x || Math.random() - .5, y = side?.y || Math.random() - .5;
    return fit({
      x: box.x + box.width * (.5 + .55 * x),
      y: box.y + box.height * (.5 + .55 * y),
    }, a, size.w, size.h);
  }
  function visit(a: Area) {
    visited.add(a);
    const gates = areas.filter(b => b !== a).map(b => ({ b, gate: crossing(a, b) }));
    const sides = shuffled([{ x: -1, y: 0 }, { x: 1, y: 0 }, { x: 0, y: -1 }, { x: 0, y: 1 }])
      .filter(s => !gates.some(({ gate }) => gate &&
        (s.x ? gate.x === a.x + (s.x > 0 ? a.width : 0) : gate.y === a.y + (s.y > 0 ? a.height : 0))));
    if (!gates.some(({ b, gate }) => gate && !visited.has(b))) {
      // On one display, alternate outside edges and open space.
      if (a === start) for (const side of sides) path.push(waypoint(a), waypoint(a, side));
      else path.push(waypoint(a, sides[0]));
      return;
    }
    path.push(waypoint(a));
    for (const { b, gate } of shuffled(gates)) {
      if (!gate || visited.has(b)) continue;
      const offset = a.x + a.width / 2 !== b.x + b.width / 2 && a.y + a.height / 2 !== b.y + b.height / 2;
      if (offset) path.push(gate);
      visit(b);
      if (offset) path.push(gate);
      path.push(waypoint(a));
    }
  }
  visit(start);
  return path;
}

// To straddle a seam the whole native window must fit across the two work
// areas. A taskbar between them, or the missing corner of an L, is not usable.
function acrossSeam(a: Rect, b: Rect, p: Point, width: number, height: number): Rect | null {
  const left = Math.max(a.x, b.x), right = Math.min(a.x + a.width, b.x + b.width);
  const top = Math.max(a.y, b.y), bottom = Math.min(a.y + a.height, b.y + b.height);
  if (left === right && Math.abs(p.x - left) <= width / 2 && bottom - top >= height &&
      p.y >= top && p.y <= bottom && a.width + b.width >= width) {
    return { x: Math.min(a.x, b.x), y: top, width: a.width + b.width, height: bottom - top };
  }
  if (top === bottom && Math.abs(p.y - top) <= height / 2 && right - left >= width &&
      p.x >= left && p.x <= right && a.height + b.height >= height) {
    return { x: left, y: Math.min(a.y, b.y), width: right - left, height: a.height + b.height };
  }
  return null;
}

// Let the pet straddle a shared edge. The open panel stays on one screen.
// `reserve` (at least `above`) is the room the window keeps above the pet.
export function placement(p: Point, areas: Area[], w: number, h: number, panelH: number, span: boolean, above = 0, reserve = above, reserveBelow = 0) {
  const a = nearest(p, areas);
  const scale = a.scale ?? 1;
  const width = Math.round(PANEL_W * scale), height = Math.round(panelH * scale);
  const work = a.work ?? a;
  const anchor = { x: p.x, y: p.y - above * scale / 2 };
  // A pin near the top keeps the spare room below the pet.
  const shift = (reserve - above - reserveBelow) * scale / 2;
  const middle = { x: anchor.x, y: anchor.y - shift };
  let box = work;
  let mixed = false;
  if (span) {
    for (const b of areas) {
      if (b === a) continue;
      const shared = acrossSeam(work, b.work ?? b, middle, width, height);
      if (!shared) continue;
      // Don't pull the pet towards a seam beside an inside corner.
      const fitted = fit(anchor, a, w, h);
      const dx = (w / 2 + PAD) * scale, dy = (h / 2 + PAD) * scale;
      if (fitted.x < shared.x + dx || fitted.x > shared.x + shared.width - dx ||
          fitted.y < shared.y + dy || fitted.y > shared.y + shared.height - dy) continue;
      const different = (b.scale ?? 1) !== scale;
      if (different && (anchor.y < work.y || anchor.y >= work.y + work.height)) continue;
      box = shared;
      mixed = different;
      break;
    }
  }
  const center = fit(anchor, { ...box, scale }, w, h);
  // Keep most of the window on the pet's display. Round the size before
  // clamping, just as Rust does at fractional DPI.
  const x = mixed ? clamp(center.x, work.x + 1, work.x + work.width - 1) : center.x;
  const y = mixed ? clamp(center.y, work.y + 1, work.y + work.height - 1) : center.y;
  const left = Math.round(clamp(x - width / 2, box.x, box.x + Math.max(0, box.width - width)));
  const top = Math.round(clamp(y - shift - height / 2, box.y, box.y + Math.max(0, box.height - height)));
  return { left, top, scale, box, x: (center.x - left) / scale, y: (center.y - top) / scale - h / 2 };
}

export class FloatingIsland {
  readonly size: Size;

  constructor(size: Size) {
    this.size = size;
  }

  areas: Area[] = [];
  spot: Point = { x: 0, y: 0 };
  private press: { id: number; start: Point; spot: Point; last: Point; at: number; v: Point } | null = null;
  private flight: { from: Point; to: Point; at: number; duration: number; rebound: number; lift: number; hit: boolean } | null = null;
  private path: Point[] = [];
  private drift: { from: Point; to: Point; elapsed: number; last: number | null; phase: number; duration: number } | null = null;
  private timer: number | null = null;
  private ready = false;
  dragging = false;
  pinned = false;
  private pinBounds?: { y: number; height: number; scale: number };
  velocity: Point = { x: 0, y: 0 };

  get flying() { return !!this.flight && !this.flight.hit; }

  get active() { return !!this.press || !!this.flight; }

  stopMotion() {
    this.stopDrift();
    this.flight = null;
    this.press = null;
    this.dragging = false;
    this.velocity = { x: 0, y: 0 };
    this.path = [];
  }

  private save({ x, y }: Point) {
    try { localStorage.setItem(STORAGE, JSON.stringify({ x, y, pinned: this.pinned })); } catch { /* Keep the in-memory spot. */ }
  }

  togglePin() {
    this.stopMotion();
    this.pinned = !this.pinned;
    if (this.pinned) this.keepVisible();
    this.save(this.spot);
  }

  private keepVisible() {
    const { w, h } = this.size;
    if (!this.pinned) {
      this.spot = fit(this.spot, nearest(this.spot, this.areas), w, h);
      return;
    }
    // Keep a pin on a shared edge unless the display is gone.
    const pos = placement(this.spot, this.areas, w, h, PANEL_H, true);
    this.spot = { x: pos.left + pos.x * pos.scale, y: pos.top + (pos.y + h / 2) * pos.scale };
    this.pinBounds = { y: pos.box.y, height: pos.box.height, scale: pos.scale };
  }

  // A shared edge may be much shorter than either screen at the pet's scale.
  get pinRoom() {
    const box = this.pinBounds;
    if (!this.pinned || !box) return Infinity;
    const room = Math.max(this.spot.y - box.y, box.y + box.height - this.spot.y);
    // Leave the edge padding and the 8px added by panelHeightFor.
    return Math.max(0, Math.floor(room / box.scale - this.size.h / 2 - PAD - 8));
  }

  cardBelow(extra: number) {
    const a = nearest(this.spot, this.areas);
    const top = Math.max((a.work ?? a).y, this.pinned && this.pinBounds ? this.pinBounds.y : a.y);
    return this.spot.y - (this.size.h / 2 + extra + PAD) * (a.scale ?? 1) < top;
  }

  screens(areas: Area[], home: Area, reset: boolean) {
    this.stopMotion();
    this.areas = areas;
    if (reset) {
      this.pinned = false;
      this.spot = { x: home.x + home.width / 2, y: home.y + (this.size.h / 2 + PAD) * (home.scale ?? 1) };
      try {
        const physical = localStorage.getItem(STORAGE);
        const saved = JSON.parse(physical ?? localStorage.getItem("floating-island-center") ?? "null");
        if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) {
          this.spot = { x: saved.x, y: saved.y };
          this.pinned = saved.pinned === true;
          if (!physical) {
            // Old logical screens could overlap. Prefer the selected one in a tie.
            for (const a of [home, ...areas]) {
              const scale = a.scale ?? 1;
              const x = saved.x * scale, y = saved.y * scale;
              if (x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height) {
                this.spot = { x, y };
                break;
              }
            }
            this.save(this.spot);
          }
        }
      } catch { /* Storage may be unavailable. */ }
    }
    this.keepVisible();
  }

  private stopDrift() {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    this.ready = false;
    if (this.drift) this.velocity = { x: 0, y: 0 };
    this.drift = null;
  }

  get drifting() { return this.drift?.last != null; }

  private schedule(wake: () => void) {
    if (this.timer !== null) return;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.ready = true;
      wake();
    }, 20_000 + Math.random() * 40_000);
  }

  private breeze(now: number, wake: () => void, blocked: boolean) {
    if (!this.drift && !this.ready) return this.schedule(wake);
    // A temporary obstruction keeps the deadline or the current leg. The
    // event that clears it wakes the frame loop, even if the timer has fired.
    if (blocked) {
      if (this.drift && this.drift.last !== null) {
        this.drift.last = null;
        this.velocity = { x: 0, y: 0 };
      }
      return;
    }
    if (!this.drift) {
      this.ready = false;
      const area = nearest(this.spot, this.areas);
      if (!this.path.length) this.path = tour(area, this.areas, this.size);
      const to = this.path[0];
      const speed = DRIFT_SPEED * (area.scale ?? 1);
      const distance = Math.hypot(to.x - this.spot.x, to.y - this.spot.y);
      this.drift = { from: this.spot, to, elapsed: 0, last: now, phase: Math.random() * 2 * Math.PI,
        duration: clamp(distance * 1000 / speed, 1, 30_000) };
    }
    const d = this.drift;
    const to = d.to;
    const dx = to.x - d.from.x, dy = to.y - d.from.y;
    const distance = Math.hypot(dx, dy);
    // Do not fast-forward after screen lock or sleep.
    const dt = clamp(now - (d.last ?? now), 0, 100);
    d.elapsed += dt;
    d.last = now;
    const t = Math.min(1, d.elapsed / d.duration);
    const u = t * t * (3 - 2 * t);
    // Crosswinds fade at either end so a turn never overshoots the edge.
    const wind = Math.sin(d.phase + d.elapsed / 3800) + .32 * Math.sin(d.elapsed / 1800);
    const sway = Math.sin(Math.PI * u) * wind * Math.min(.09, 24 / Math.max(1, distance));
    const prev = this.spot;
    this.spot = { x: d.from.x + dx * u - dy * sway, y: d.from.y + dy * u + dx * sway };
    if (dt) this.velocity = { x: (this.spot.x - prev.x) * 1000 / dt, y: (this.spot.y - prev.y) * 1000 / dt };
    if (t === 1) {
      this.spot = to;
      this.path.shift();
      this.stopDrift();
      this.schedule(wake);
    }
  }

  start(e: PointerEvent, expanded = false, start = { x: e.screenX, y: e.screenY }) {
    this.stopMotion();
    this.press = { id: e.pointerId, start, last: start, spot: expanded ? start : this.spot, at: e.timeStamp, v: { x: 0, y: 0 } };
  }

  move(e: PointerEvent, point = { x: e.screenX, y: e.screenY }) {
    const p = this.press;
    if (!p || e.pointerId !== p.id) return;
    const dx = point.x - p.start.x, dy = point.y - p.start.y;
    if (!this.dragging && Math.hypot(dx, dy) <= DRAG_THRESHOLD * (nearest(p.start, this.areas).scale ?? 1)) return;
    if (this.pinned) {
      this.press = null;
      return;
    }
    this.dragging = true;
    this.spot = { x: p.spot.x + dx, y: p.spot.y + dy };
    const dt = Math.max(8, e.timeStamp - p.at);
    const weight = Math.min(1, dt / 48);
    p.v.x = lerp(p.v.x, (point.x - p.last.x) * 1000 / dt, weight);
    p.v.y = lerp(p.v.y, (point.y - p.last.y) * 1000 / dt, weight);
    this.velocity = p.v;
    p.last = point;
    p.at = e.timeStamp;
  }

  release(e: PointerEvent, cancelled: boolean) {
    const p = this.press;
    if (!p || e.pointerId !== p.id) return false;
    this.press = null;
    if (!this.dragging) return !cancelled;
    this.dragging = false;
    const fade = cancelled ? 0 : clamp((95 - (e.timeStamp - p.at)) / 65, 0, 1);
    const v = { x: p.v.x * fade, y: p.v.y * fade };
    const { to, hit } = destination(this.spot, v, this.areas, this.size);
    const distance = Math.hypot(to.x - this.spot.x, to.y - this.spot.y);
    const speed = Math.hypot(v.x, v.y);
    const rebound = hit && distance > 12 ? Math.min(0.21, (12 + Math.min(16, speed / 160)) / distance) : 0;
    const duration = clamp(distance * (rebound ? 1350 : 2400) / Math.max(400, speed), 160, 1250);
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches || !distance) {
      this.spot = to;
      this.velocity = { x: 0, y: 0 };
    } else {
      // Lift the middle of the throw without changing the direction at release.
      const lift = Math.min(62, Math.abs(to.x - this.spot.x) * 0.12);
      this.flight = { from: this.spot, to, at: performance.now(), duration, rebound, lift, hit: false };
    }
    this.save(to);
    return false;
  }

  step(now: number, wake?: () => void, blocked = false) {
    if (!wake || this.pinned || this.active || !this.areas.length) this.stopDrift();
    else this.breeze(now, wake, blocked);
    const f = this.flight;
    if (!f) {
      // Stop leaning when the pointer rests, even while still held.
      if (this.press && now - this.press.at > 85) this.velocity = { x: 0, y: 0 };
      return false;
    }
    const t = clamp((now - f.at) / f.duration, 0, 1);
    // A short, damped rebound stays inside the edge, even at a corner.
    const bounce = f.rebound ? clamp((now - f.at - f.duration) / 250, 0, 1) : 1;
    const u = f.rebound
      ? t * (1.5 - 0.5 * t) - f.rebound * 6.75 * bounce * (1 - bounce) ** 2
      : Ease.out(t);
    const arc = 16 * f.lift * t * t * (1 - t) ** 2;
    this.spot = { x: lerp(f.from.x, f.to.x, u), y: lerp(f.from.y, f.to.y, u) - arc };
    const speed = (f.rebound ? 1.5 - t : 3 * (1 - t) ** 2) * 1000 / f.duration;
    const rise = 32 * f.lift * t * (1 - t) * (1 - 2 * t) * 1000 / f.duration;
    this.velocity = t === 1 ? { x: 0, y: 0 } : {
      x: (f.to.x - f.from.x) * speed,
      y: (f.to.y - f.from.y) * speed - rise,
    };
    f.hit = t === 1;
    if (t === 1 && bounce === 1) this.flight = null;
    return true;
  }
}
