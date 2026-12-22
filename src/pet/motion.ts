// Coordinates in the window are CSS pixels, with positive y down. Rust owns
// the centre on the desktop. The springs can only move the water around it.
export type Point = [number, number];
export interface Gait {
  kind: "walk" | "turn" | "up" | "down" | "paddle";
  edge: Point;
  next: Point;
  direction: number;
  phase: number;
  stride: number;
  progress: number;
  tiptoe: boolean;
  ledge?: Point;
}

export type Rest = "awake" | "sit" | "look" | "yawn" | "sleep";

export interface Frame {
  rest?: Rest;
  gait?: Gait | null;
  splash?: boolean;
  mode: "window" | "poll" | "layer";
  state: "arriving" | "rest" | "carried" | "thrown" | "home" | "walking" | "paddling" | "sitting";
  part: "bud" | "fall" | "open" | "fold" | "pull" | "sip" | "expand" | "shrink" | null;
  anchor?: Point;
  progress: number;
  centre: Point;
  scale: number;
  size: Point;
  pad: number;
  offset: Point;
  bubble?: [number, number, number, number] | null;
  velocity: Point;
  edge: Point;
  hit: Point;
  impact: number;
}

export const zero: Point = [0, 0];
export const unit = (t: number) => Math.min(1, Math.max(0, t));
export function smooth(t: number) {
  t = unit(t);
  return t * t * (3 - 2 * t);
}

export function area(points: Point[]) {
  let sum = 0;
  let [x, y] = points[points.length - 1];
  for (const [a, b] of points) {
    sum += x * b - a * y;
    x = a;
    y = b;
  }
  return sum / 2;
}

const panel: Point[] = [
  [0, -1], [0.76, -0.995], [0.99, -0.75], [1, 0], [0.985, 0.67], [0.69, 0.99],
  [0, 1], [-0.69, 0.99], [-0.985, 0.67], [-1, 0], [-0.99, -0.75], [-0.76, -0.995],
];
// Midpoint splines cut a little inside the control polygon.
const round = panel.map((_, i): Point => [1.035 * Math.sin(i * Math.PI / 6), -1.035 * Math.cos(i * Math.PI / 6)]);

class Spring {
  value = 0;
  speed = 0;

  step(goal: number, seconds: number) {
    // Small substeps keep the same damping on slow and high-refresh displays.
    for (let left = Math.min(seconds, 0.05); left > 0; left -= 1 / 120) {
      const dt = Math.min(left, 1 / 120);
      this.speed += (420 * (goal - this.value) - 24 * this.speed) * dt;
      this.value += this.speed * dt;
    }
    if (Math.abs(goal - this.value) > 0.0003 || Math.abs(this.speed) > 0.004) return true;
    this.value = goal;
    this.speed = 0;
    return false;
  }
}

/** Twelve independent pairs of springs in units of the body's radii.
 * The panel can open around the same moving points as the little drop. */
export class Membrane {
  private nodes = panel.map(() => [new Spring(), new Spring()]);
  private rounding = new Spring();

  strike(hit: Point, strength: number) {
    const vertical = hit[1] || !hit[0];
    this.nodes.forEach(([x, y], i) => {
      const [a, b] = round[i];
      // The face that landed stops first. The far side follows through.
      const impulse = strength * (vertical ? 1 : -1) * 5;
      x.speed += impulse * a - hit[0] * strength * 1.4;
      y.speed -= impulse * b + hit[1] * strength * 1.4;
    });
  }

  step(velocity: Point, dt: number) {
    const speed = Math.hypot(...velocity);
    const nx = velocity[0] / (speed || 1);
    const ny = velocity[1] / (speed || 1);
    const pull = Math.min(1, speed / 1900);
    const tilt = nx * 0.045;
    let active = this.rounding.step(0.72 * pull, dt);
    this.nodes.forEach(([x, y], i) => {
      const [a, b] = round[i];
      const along = a * nx + b * ny;
      const cross = b * nx - a * ny;
      const stretch = along * (0.112 - 0.13 * along);
      const narrow = cross * (0.25 * along - 0.116);
      active = x.step(pull * (stretch * nx - narrow * ny - b * tilt), dt) || active;
      active = y.step(pull * (stretch * ny + narrow * nx + a * tilt), dt) || active;
    });
    return active;
  }

  outline(rx: number, ry: number, opened: number, edge: Point, inset: Point = zero): Point[] {
    const base = round.map(([x, y], i): Point => [
      x + opened * (panel[i][0] - x), y + opened * (panel[i][1] - y),
    ]);
    // A fast drop draws in its corners. Keep the full panel's area even
    // as the shoulders round out and the trailing tip pulls away.
    const points = base.map(([x, y], i): Point => [
      x + (round[i][0] - x) * this.rounding.value + this.nodes[i][0].value,
      y + (round[i][1] - y) * this.rounding.value + this.nodes[i][1].value,
    ]);
    // Correct the area after integrating, including during the rebound.
    const k = Math.sqrt(area(base) / area(points));
    return points.map((p, index) => {
      for (let i = 0; i < 2; i++) {
        const radius = i === 0 ? rx : ry;
        let v = p[i] * k;
        const against = base[index][i] * edge[i];
        const beside = base[index][1 - i] * edge[1 - i];
        // Spread the contact patch. At a corner both constraints apply.
        if (beside > 0.48) v *= 1 + (1 - Math.abs(v)) * 0.31;
        if (against > 0.64) v = edge[i];
        if (edge[i] * v > 1) v = edge[i];
        p[i] = v * radius - inset[i] * Math.max(0, base[index][i] * Math.sign(inset[i]));
      }
      return p;
    });
  }
}

export class Pendulum {
  angle = 0;
  speed = 0;
  private previous: Point = zero;

  step(velocity: Point, side: number, seconds: number) {
    // Integrate the hand's acceleration as an impulse. Constant velocity
    // exerts no sideways force, and a stop gives one last kick.
    const dx = velocity[0] - this.previous[0];
    const dy = velocity[1] - this.previous[1];
    this.previous = velocity;
    this.speed -= (dx * Math.cos(this.angle) - dy * Math.sin(this.angle + side * 0.18)) / 115;
    this.speed = Math.max(-17, Math.min(17, this.speed));
    for (let left = Math.min(seconds, 0.05); left > 0; left -= 1 / 120) {
      const dt = Math.min(left, 1 / 120);
      this.speed -= ((200 + side * 22) * Math.sin(this.angle) + 7.8 * this.speed) * dt;
      this.angle += this.speed * dt;
    }
    this.angle %= 2 * Math.PI;
    if (this.angle > Math.PI) this.angle -= 2 * Math.PI;
    else if (this.angle <= -Math.PI) this.angle += 2 * Math.PI;
    if (Math.abs(this.angle) > 0.002 || Math.abs(this.speed) > 0.025) return true;
    this.angle = this.speed = 0;
    return false;
  }
}

export interface Contact {
  at: number;
  centre: Point;
  normal: Point;
  hard: boolean;
  direction: number;
}

interface Print {
  at: number;
  normal: Point;
  point: Point;
}

export const BALANCE_MS = 940;
export const LEG_LENGTH = 22;

// A half cycle is a planted foot, a half cycle is its swing forward.
// Anchoring in desktop pixels keeps the foot still as stride length grows.
export function stepFoot(g: Gait, side: number) {
  const t = (g.phase + (side === 1 ? 0.5 : 0)) % 1;
  const swing = unit(t * 2 - 1);
  const along = side * 11 + g.direction * g.stride * (0.5 - Math.min(1, t * 2) + smooth(swing));
  const lift = Math.sin(swing * Math.PI) * (g.tiptoe ? 3 : 6);
  return { along, lift, planted: t < 0.5 };
}

export function relative(f: Frame, point: Point, normal: Point): Point {
  const x = (point[0] - f.centre[0]) / f.scale, y = (point[1] - f.centre[1]) / f.scale;
  return [x * normal[1] - y * normal[0], x * normal[0] + y * normal[1]];
}

export class Motion {
  prints: Print[] = [];
  planted: (Point | null)[] = [null, null];
  splash?: Print;
  wobble?: number;
  water = new Membrane();
  legs = [new Pendulum(), new Pendulum()];
  reach = new Spring();
  sticky?: Contact;
  brake?: Contact;
  flick?: { at: number; direction: Point };
  private fast = false;
  private last = 0;
  velocity: Point = zero;

  receive(f: Frame, previous: Frame | null, now: number) {
    this.last = now;
    if (f.part || (previous && previous.size[0] !== f.size[0])) {
      this.flick = this.sticky = this.brake = this.splash = undefined;
      this.prints = [];
      this.fast = false;
    }
    if (f.impact) this.water.strike(f.hit, f.impact);
    const g = f.gait;
    if (f.state !== "sitting") this.wobble = undefined;
    if (g || f.state === "sitting") this.flick = this.sticky = this.brake = undefined;
    const edge = g?.edge ?? (f.edge[1] ? [0, f.edge[1]] : f.edge) as Point;
    const [x, y] = edge;
    const depth = f.size[x ? 0 : 1] / 2;
    const onEdge = (along: number): Point => [
      f.centre[0] + (x * depth + y * along) * f.scale,
      f.centre[1] + (y * depth - x * along) * f.scale,
    ];
    if (f.splash) this.splash = { at: now, normal: x || y ? edge : [0, 1], point: onEdge(0) };
    for (let i = 0; i < 2; i++) {
      const foot = g?.kind === "walk" ? stepFoot(g, 2 * i - 1) : null;
      if (!foot?.planted) this.planted[i] = null;
      else if (!this.planted[i] || previous?.gait?.direction !== g?.direction) {
        const point = onEdge(foot.along);
        this.planted[i] = point;
        this.prints.push({ at: now, normal: edge, point });
      }
    }
    if (f.state === "carried" && previous?.state !== "carried") {
      this.brake = undefined;
      this.legs[0].speed = -5;
      this.legs[1].speed = 5;
      if (previous?.state === "rest" && previous.edge.some(Boolean)) {
        const [x, y] = previous.edge;
        this.sticky = { at: now, centre: previous.centre, normal: y ? [0, y] : [x, 0], hard: false, direction: 0 };
      }
    }
    if (!f.part && f.impact >= 0.32 && f.hit.some(Boolean)) {
      const [x, y] = f.hit;
      const normal: Point = y ? [0, y] : [x, 0];
      const along = f.velocity[0] * normal[1] - f.velocity[1] * normal[0];
      this.brake = { at: now, centre: f.centre, normal, hard: f.impact >= 0.85, direction: Math.sign(along) || 1 };
      this.sticky = undefined;
    }
    const speed = Math.hypot(...f.velocity);
    if (!this.fast && !f.part && !g && speed > 1350) {
      this.flick = { at: now, direction: [f.velocity[0] / speed, f.velocity[1] / speed] };
      this.fast = true;
    }
    if (speed < 800) this.fast = false;
  }

  step(f: Frame, now: number, dt: number) {
    if (this.prints.length) this.prints = this.prints.filter((p) => now - p.at < 810);
    if (this.splash && now - this.splash.at >= 370) this.splash = undefined;
    if (this.wobble !== undefined && now - this.wobble >= BALANCE_MS) this.wobble = undefined;
    if (this.sticky && now - this.sticky.at >= 235) this.sticky = undefined;
    if (this.brake && now - this.brake.at >= 990) this.brake = undefined;
    if (this.flick && now - this.flick.at >= 470) this.flick = undefined;
    // X11 and layer drags stop delivering samples as soon as the hand stops.
    const recent = now - this.last < 65;
    if (!recent) this.fast = false;
    const carried = f.state === "carried";
    this.velocity = recent ? f.velocity : zero;
    const [vx, vy] = this.velocity;
    let active = this.water.step(f.gait ? [vx * 0.22, vy * 0.22] : this.velocity, dt);
    const out = carried || f.state === "thrown" || f.part === "fall" || f.part === "fold" || f.part === "pull";
    active = this.reach.step(out ? 1 : 0, dt) || active;
    this.legs.forEach((leg, i) => {
      active = leg.step(carried ? this.velocity : zero, 2 * i - 1, dt) || active;
    });
    return active || this.wobble !== undefined || !!this.prints.length || !!this.splash ||
      !!(this.sticky || this.brake || this.flick) || (recent && f.velocity.some(Boolean));
  }
}
