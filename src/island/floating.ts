import { clamp, Ease, lerp } from "../core/anim";
import { PANEL_H, PANEL_W } from "../core/layout";
import { DRAG_THRESHOLD } from "../cloud/desktop-logic";

export type Point = { x: number; y: number };
type Rect = Point & { width: number; height: number };
export type Area = Rect & { work?: Rect };
export const CLOUD_W = 176, CLOUD_H = 194;
const PAD = 12;
const DRIFT_SPEED = 28; // logical pixels per second
const STORAGE = "floating-island-center";

function fit(p: Point, screen: Area, w: number, h: number): Point {
  const area = screen.work ?? screen;
  const dx = Math.min(w / 2 + PAD, area.width / 2);
  const dy = Math.min(h / 2 + PAD, area.height / 2);
  return {
    x: clamp(p.x, area.x + dx, area.x + area.width - dx),
    y: clamp(p.y, area.y + dy, area.y + area.height - dy),
  };
}

function nearest(p: Point, areas: Area[]): Area {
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

function destination(p: Point, v: Point, areas: Area[]) {
  const speed = Math.hypot(v.x, v.y);
  if (speed < 90) return { to: fit(p, nearest(p, areas), CLOUD_W, CLOUD_H), hit: false };
  const dir = { x: v.x / speed, y: v.y / speed };
  const edge = reach(p, dir, areas);
  const range = speed * 0.17 + Math.max(0, speed - 550) * 1.35;
  const distance = lerp(Math.min(range, edge), edge, clamp((speed - 2600) / 700, 0, 1));
  const end = { x: p.x + distance * dir.x, y: p.y + distance * dir.y };
  const to = fit(end, nearest(end, areas), CLOUD_W, CLOUD_H);
  return { to, hit: speed >= 900 && distance >= edge - CLOUD_W / 2 };
}

export function landing(p: Point, v: Point, areas: Area[]): Point {
  return destination(p, v, areas).to;
}

// A shared edge wide enough for the entire cloud, clear of inside corners.
function crossing(a: Area, b: Area): Point | null {
  const x = Math.max(a.x, b.x), right = Math.min(a.x + a.width, b.x + b.width);
  const y = Math.max(a.y, b.y), bottom = Math.min(a.y + a.height, b.y + b.height);
  if ((Math.abs(x - right) <= 1 && bottom - y >= CLOUD_H + 2 * PAD) ||
      (Math.abs(y - bottom) <= 1 && right - x >= CLOUD_W + 2 * PAD)) {
    return { x: (x + right) / 2, y: (y + bottom) / 2 };
  }
  return null;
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
function tour(start: Area, areas: Area[]) {
  const path: Point[] = [];
  const visited = new Set<Area>();
  function waypoint(a: Area, side?: Point) {
    const box = a.work ?? a;
    const x = side?.x || Math.random() - .5, y = side?.y || Math.random() - .5;
    return fit({
      x: box.x + box.width * (.5 + .55 * x),
      y: box.y + box.height * (.5 + .55 * y),
    }, a, CLOUD_W, CLOUD_H);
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

// Let the cloud straddle a shared edge. The open panel stays on one screen.
export function placement(p: Point, areas: Area[], w: number, h: number, panelH: number, span = w === CLOUD_W && h === CLOUD_H) {
  const a = nearest(p, areas);
  const center = fit(p, a, w, h);
  let left = Math.round(clamp(p.x - PANEL_W / 2, a.x, a.x + a.width - PANEL_W));
  let top = Math.round(clamp(p.y - panelH / 2, a.y, a.y + a.height - panelH));
  if (span) {
    for (const b of areas) {
      if (b === a || !crossing(a, b)) continue;
      if (Math.abs(p.x - clamp(p.x, b.x, b.x + b.width)) <= PANEL_W / 2 &&
          p.y >= b.y + h / 2 && p.y <= b.y + b.height - h / 2) {
        center.x = p.x;
        left = Math.round(p.x - PANEL_W / 2);
      }
      if (Math.abs(p.y - clamp(p.y, b.y, b.y + b.height)) <= panelH / 2 &&
          p.x >= b.x + w / 2 && p.x <= b.x + b.width - w / 2) {
        center.y = p.y;
        top = Math.round(p.y - panelH / 2);
      }
    }
  }
  return { left, top, x: center.x - left, y: center.y - top - h / 2 };
}

export class FloatingIsland {
  areas: Area[] = [];
  spot: Point = { x: 0, y: 0 };
  private press: { id: number; start: Point; spot: Point; last: Point; at: number; v: Point } | null = null;
  private flight: { from: Point; to: Point; at: number; duration: number; rebound: number; lift: number; hit: boolean } | null = null;
  private drift: { path: Point[]; from: Point; elapsed: number; last: number; phase: number; first: boolean } | null = null;
  dragging = false;
  pinned = false;
  velocity: Point = { x: 0, y: 0 };

  get flying() { return !!this.flight && !this.flight.hit; }

  get active() { return !!this.press || !!this.flight; }

  stopMotion() {
    this.stopDrift();
    this.flight = null;
    this.velocity = { x: 0, y: 0 };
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
    // Keep pins on shared edges, but bring them back if a monitor disappears.
    const pos = placement(this.spot, this.areas, CLOUD_W, CLOUD_H, PANEL_H, this.pinned);
    this.spot = { x: pos.left + pos.x, y: pos.top + pos.y + CLOUD_H / 2 };
  }

  cardBelow(extra: number) {
    const a = nearest(this.spot, this.areas);
    const area = a.work ?? a;
    return this.spot.y - CLOUD_H / 2 - extra < area.y + PAD;
  }

  screens(areas: Area[], home: Area, reset: boolean) {
    this.stopMotion();
    this.areas = areas;
    if (reset) {
      this.pinned = false;
      this.spot = { x: home.x + home.width / 2, y: home.y + CLOUD_H / 2 + PAD };
      try {
        const saved = JSON.parse(localStorage.getItem(STORAGE) ?? "null");
        if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) {
          this.spot = { x: saved.x, y: saved.y };
          this.pinned = saved.pinned === true;
        }
      } catch { /* Storage may be unavailable. */ }
    }
    this.keepVisible();
  }

  private stopDrift() {
    if (this.drift) this.velocity = { x: 0, y: 0 };
    this.drift = null;
  }

  get drifting() { return this.drift !== null; }

  private breeze(now: number) {
    const d = this.drift ??= {
      first: true, path: [] as Point[], from: this.spot, elapsed: 0, last: now, phase: Math.random() * 2 * Math.PI,
    };
    if (!d.path.length) d.path = tour(nearest(this.spot, this.areas), this.areas);
    const to = d.path[0];
    const dx = to.x - d.from.x, dy = to.y - d.from.y;
    const distance = Math.hypot(dx, dy);
    // Do not fast-forward after screen lock or sleep.
    const dt = clamp(now - d.last, 0, 100);
    d.elapsed += dt;
    d.last = now;
    const t = Math.min(1, d.elapsed * DRIFT_SPEED / (1000 * Math.max(1, distance)));
    // Set off at cruising speed, then ease through subsequent turns.
    const u = d.first ? t + t * t * (1 - t) : t * t * (3 - 2 * t);
    // Crosswinds fade at either end so a turn never overshoots the edge.
    const wind = Math.sin(d.phase + d.elapsed / 3800) + .32 * Math.sin(d.elapsed / 1800);
    const sway = Math.sin(Math.PI * u) * wind * Math.min(.09, 24 / Math.max(1, distance));
    const prev = this.spot;
    this.spot = { x: d.from.x + dx * u - dy * sway, y: d.from.y + dy * u + dx * sway };
    if (dt) this.velocity = { x: (this.spot.x - prev.x) * 1000 / dt, y: (this.spot.y - prev.y) * 1000 / dt };
    if (t === 1) {
      d.first = false;
      d.from = to;
      d.elapsed = 0;
      d.path.shift();
      d.phase = Math.random() * 2 * Math.PI;
    }
  }

  start(e: PointerEvent, expanded = false) {
    this.stopMotion();
    const start = { x: e.screenX, y: e.screenY };
    this.press = { id: e.pointerId, start, last: start, spot: expanded ? start : this.spot, at: e.timeStamp, v: { x: 0, y: 0 } };
  }

  move(e: PointerEvent) {
    const p = this.press;
    if (!p || e.pointerId !== p.id) return;
    const dx = e.screenX - p.start.x, dy = e.screenY - p.start.y;
    if (!this.dragging && Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
    if (this.pinned) {
      this.press = null;
      return;
    }
    this.dragging = true;
    this.spot = { x: p.spot.x + dx, y: p.spot.y + dy };
    const dt = Math.max(8, e.timeStamp - p.at);
    const weight = Math.min(1, dt / 48);
    p.v.x = lerp(p.v.x, (e.screenX - p.last.x) * 1000 / dt, weight);
    p.v.y = lerp(p.v.y, (e.screenY - p.last.y) * 1000 / dt, weight);
    this.velocity = p.v;
    p.last = { x: e.screenX, y: e.screenY };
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
    const { to, hit } = destination(this.spot, v, this.areas);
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

  step(now: number, standby = false) {
    if (!standby || this.pinned || this.active || !this.areas.length) this.stopDrift();
    else this.breeze(now);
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
