import { css, hex, mix, type Light, type RGB } from "../sky/palette";
import { BALANCE_MS, LEG_LENGTH, relative, smooth, stepFoot, unit, zero, type Gait, type Contact, type Frame, type Motion, type Point } from "./motion";
import { finish, type Personality } from "./personality";

type Brush = CanvasRenderingContext2D;
const ice: RGB = [206, 250, 255];
const blue: RGB = [38, 135, 221];
const tau = Math.PI * 2;

function oval(c: Brush, x: number, y: number, rx: number, ry: number, color: string, angle = 0) {
  c.fillStyle = color;
  c.beginPath();
  c.ellipse(x, y, rx, ry, angle, 0, tau);
  c.fill();
}

// The end of one quadratic and the start of the next share a tangent.
function outline(points: Point[]) {
  const path = new Path2D();
  let [x, y] = points[points.length - 1];
  path.moveTo((x + points[0][0]) / 2, (y + points[0][1]) / 2);
  for (let i = 0; i < points.length; i++) {
    [x, y] = points[i];
    const [a, b] = points[(i + 1) % points.length];
    path.quadraticCurveTo(x, y, (x + a) / 2, (y + b) / 2);
  }
  path.closePath();
  return path;
}

// Light reflected under the surface. Only the moving drop needs these arcs.
function caustics(c: Brush, rx: number, ry: number, time: number, strength: number) {
  c.save();
  c.scale(rx, ry);
  c.globalAlpha = strength;
  for (let i = 0; i < 4; i++) {
    const t = time * 0.004 + i * 2.6;
    const y = 0.64 + Math.sin(t) * 0.18;
    c.beginPath();
    c.moveTo(-1.2, y - 0.35);
    c.bezierCurveTo(-0.65, y + 0.68, Math.cos(t) * 0.6, y - 0.5, 1.2, y + 0.23);
    c.bezierCurveTo(Math.cos(t) * 0.6, y - 0.39, -0.65, y + 0.63, -1.2, y - 0.35);
    c.fillStyle = "#cffaff45";
    c.fill();
  }
  c.restore();
}

function body(c: Brush, points: Point[], rx: number, ry: number, light: Light, time: number, speed: number) {
  const path = outline(points);
  const sky = mix(light.mid, blue, 0.23);
  const glow = mix(light.horizon, light.glow, light.glowAmt * 0.55);
  const fill = c.createLinearGradient(-rx * 0.3, -ry, rx * 0.3, ry);
  fill.addColorStop(0, css(mix(light.upper, ice, 0.64 - light.dark * 0.55), 0.71));
  fill.addColorStop(0.43, css(mix(sky, glow, 0.47), 0.39));
  fill.addColorStop(0.79, css(mix(light.zenith, blue, 0.52), 0.55));
  fill.addColorStop(1, css(mix(sky, ice, 0.6), 0.88));
  c.fillStyle = fill;
  c.fill(path);
  c.save();
  c.clip(path);
  const pool = c.createRadialGradient(0, ry, 0, 0, ry, rx * 1.16);
  pool.addColorStop(0, "#aaffffae");
  pool.addColorStop(0.45, "#58daff5a");
  pool.addColorStop(1, "#90dbff00");
  c.fillStyle = pool;
  c.fill(path);
  if (speed) caustics(c, rx, ry, time, unit(speed / 620));

  // A deep blue meniscus, a bright inner crescent and a hairline of sky.
  const rim = c.createLinearGradient(rx * 0.45, -ry, -rx * 0.45, ry);
  rim.addColorStop(0, "#ffffffba");
  rim.addColorStop(0.27, "#ddfaff20");
  rim.addColorStop(0.6, "#3684c539");
  rim.addColorStop(0.9, css(mix(ice, glow, 0.28), 0.85));
  rim.addColorStop(1, "#f2ffffce");
  const r = Math.min(rx, ry);
  c.strokeStyle = css(mix(sky, blue, 0.46), 0.14);
  for (const width of [0.47, 0.34, 0.24, 0.16]) {
    c.lineWidth = r * width;
    c.stroke(path);
  }
  c.strokeStyle = rim;
  c.lineWidth = Math.min(10, r * 0.16);
  c.stroke(path);

  // Follow the moving shoulder of the spline with a tapered reflection.
  const [a, ay] = points[10];
  const [bx, b] = points[11];
  const ax = a - r * 0.04, by = b - r * 0.04;
  c.beginPath();
  c.moveTo(ax * 0.93, ay * 0.55);
  c.quadraticCurveTo(ax * 0.91, by * 0.94, bx * 0.48, by * 0.89);
  c.quadraticCurveTo(ax * 0.77, by * 0.77, ax * 0.93, ay * 0.55);
  c.fillStyle = "#ffffffea";
  c.fill();
  oval(c, ax * 0.93, ay * 0.38, r * 0.027, r * 0.042, "#ffffffdb", 0.18);
  const [x, y] = points[4];
  oval(c, x * 0.86, y * 0.83, r * 0.024, r * 0.07, "#d1fcff94", 0.56);
  c.restore();
  c.strokeStyle = "#eaffffc7";
  c.lineWidth = Math.min(1.75, r * 0.06);
  c.stroke(path);
}

function bead(c: Brush, x: number, y: number, r: number, tint: RGB) {
  oval(c, x, y, r, r, css(tint, 0.94));
  c.strokeStyle = "#dcffffce";
  c.lineWidth = 1;
  c.stroke();
  oval(c, x - r * 0.3, y - r * 0.42, r * 0.32, r * 0.16, "white", -0.56);
}

function trail(c: Brush, points: Point[], flick: NonNullable<Motion["flick"]>, time: number, tint: RGB, f: Frame) {
  const farX = f.size[0] / 2 + f.pad, farY = f.size[1] / 2 + f.pad;
  const [nx, ny] = flick.direction;
  // Follow the tail through its changing curvature, even after a bounce.
  const [x, y] = points.reduce((best, p) => (p[0] - best[0]) * nx + (p[1] - best[1]) * ny < 0 ? p : best);
  for (let i = 0; i < 3; i++) {
    const t = unit((time - flick.at - i * 34) / 395);
    const arc = Math.sin(Math.PI * t);
    if (arc <= 0.01) continue;
    const room = Math.min(farX - Math.abs(x), farY - Math.abs(y));
    const d = Math.min(34 + i * 12, room + 3) * arc - 13;
    const roll = arc * (i - 1) * 21 + t * 24;
    bead(c, x - d * nx - roll * ny, y - d * ny + roll * nx, (7 - i * 1.5) * Math.sqrt(arc), tint);
  }
}

// In these coordinates the wall is always below the feet. A remembered
// contact stays on the glass as the window moves past it.
function contact(f: Frame, mark: Contact) {
  const [x, y] = mark.normal;
  const dx = (mark.centre[0] - f.centre[0]) / f.scale;
  const dy = (mark.centre[1] - f.centre[1]) / f.scale;
  return { along: dx * y - dy * x, depth: dx * x + dy * y + f.size[x ? 0 : 1] / 2 };
}

// The two flared ends can separate until only a filament joins them.
function leg(c: Brush, x: number, y: number, foot: number, sole: number, r: number, tint: RGB, sticky = false, sock?: string) {
  if (r < 0.2) return;
  const end = sole - r * 0.78;
  const mid = (y + end) / 2;
  const distance = Math.hypot(foot - x, sole - y);
  const waist = sticky ? Math.max(0.65, r * 0.65 * (1 - smooth((distance - 16) / 55))) : r * 0.68;
  const joint = (x + foot) / 2;
  const fill = c.createLinearGradient(x, y, foot, sole);
  fill.addColorStop(0, css(mix(tint, ice, 0.22), 0.86));
  fill.addColorStop(sock ? 0.42 : 0.61, css(mix(tint, blue, 0.3), 0.93));
  if (sock) {
    fill.addColorStop(0.43, sock);
    fill.addColorStop(1, sock);
  } else fill.addColorStop(1, css(mix(tint, ice, 0.7)));
  c.fillStyle = fill;
  c.strokeStyle = "#e1ffffbc";
  c.lineWidth = 1.15;
  c.beginPath();
  c.moveTo(x - r, y);
  c.quadraticCurveTo(x - waist, y + r, joint - waist, mid);
  c.quadraticCurveTo(foot - waist, end - r, foot - r, end);
  c.bezierCurveTo(foot - r * 1.2, sole + r * 0.26, foot + r * 1.2, sole + r * 0.26, foot + r, end);
  c.quadraticCurveTo(foot + waist, end - r, joint + waist, mid);
  c.quadraticCurveTo(x + waist, y + r, x + r, y);
  c.fill();
  c.stroke();
  c.strokeStyle = "#ecffff99";
  c.lineWidth = Math.max(0.8, r * 0.15);
  c.beginPath();
  c.moveTo(joint - waist * 0.53, mid);
  c.quadraticCurveTo(foot - waist * 0.53, end - r, foot - r * 0.7, end);
  c.stroke();
  oval(c, foot - r * 0.38, end + r * 0.11, r * 0.29, r * 0.15, "#ffffffea", -0.5);
}

function feet(c: Brush, f: Frame, m: Motion, points: Point[], time: number, tint: RGB, scale: number, socks: (string | undefined)[]) {
  const mark = m.sticky ?? m.brake;
  const [nx, ny] = mark?.normal ?? [0, 1];
  const age = mark ? time - mark.at : 0;
  const wall = mark && contact(f, mark);
  const gap = (f.size[0] === 340 ? 39 : 24) * scale;
  c.save();
  c.rotate(Math.atan2(-nx, ny));
  const rim = points[ny === 1 ? 6 : ny === -1 ? 0 : nx === 1 ? 3 : 9];
  const belly = rim[0] * nx + rim[1] * ny;
  const shift = rim[0] * ny - rim[1] * nx;
  for (const side of [-1, 1]) {
    const root = side * gap + shift;
    const r = 10 * scale;
    if (m.sticky && wall) {
      const snap = smooth((age - 150) / 85);
      const foot = wall.along + side * gap;
      leg(c, root, belly - r, foot + snap * (root - foot), wall.depth + snap * (belly - wall.depth), r * (1 - snap), tint, true, socks[side < 0 ? 0 : 1]);
    } else if (m.brake && wall) {
      const { direction, hard } = m.brake;
      const slide = 37 * scale * direction;
      const start = 160 + (side === direction ? 0 : 122);
      const step = hard ? smooth((age - start) / 122) : 0;
      const skid = smooth(age / 156);
      const foot = side * gap + slide * (skid - step);
      // A smear under each skid and a separate print where each step lands.
      const alpha = 0.82 * (1 - smooth(age / 990));
      oval(c, wall.along + side * gap + slide * skid / 2, wall.depth - 3, r + Math.abs(slide * skid) / 2, r * 0.33, css(ice, alpha));
      if (step === 1) oval(c, wall.along + side * gap, wall.depth - 5, r, r * 0.4, css(ice, alpha));
      const retract = smooth((age - (hard ? 440 : 180)) / 180);
      const planted = (1 - retract) * smooth(age / 48);
      const sole = belly + (wall.depth - belly) * planted - Math.sin(step * Math.PI) * r * 1.45;
      leg(c, root, belly - r * 1.4, foot + wall.along * planted, sole, r * (1 - retract), tint, false, socks[side < 0 ? 0 : 1]);
    } else {
      const reach = unit(m.reach.value);
      const swing = m.legs[side === -1 ? 0 : 1].angle;
      const length = Math.min(reach * LEG_LENGTH * scale, Math.max(0, f.size[1] / 2 + f.pad - belly - 3));
      leg(c, root, belly - r * 2, root + Math.sin(swing) * length, belly + Math.cos(swing) * length, r * reach, tint, false, socks[side < 0 ? 0 : 1]);
    }
  }
  c.restore();
}

// Keep the face upright while the feet turn onto another wall.
function facing(c: Brush, normal: Point) {
  c.rotate(Math.atan2(-normal[0], normal[1]));
}

function steps(c: Brush, f: Frame, m: Motion, tint: RGB, inset: Point, socks: (string | undefined)[]) {
  const g = f.gait!;
  const p = g.progress;
  if (g.kind === "paddle") {
    for (const side of [-1, 1]) {
      const kick = g.phase * tau + (side === 1 ? Math.PI : 0);
      const x = side * 11, bottom = f.size[1] / 2;
      leg(c, x, bottom - 13, x + Math.cos(kick) * 7, bottom + 5 + Math.sin(kick) * 4, 4.5, tint, false, socks[side < 0 ? 0 : 1]);
    }
    return;
  }
  for (const side of [-1, 1]) {
    const normal = side > 0 && g.kind === "turn" ? g.next : g.edge;
    const axis = normal[0] ? 0 : 1;
    const floor = f.size[axis] / 2;
    const belly = floor - Math.abs(inset[axis]);
    const x = side * 11;
    c.save();
    facing(c, normal);
    if (g.kind === "turn") {
      const reach = side < 0 ? 1 - smooth((p - 0.54) / 0.46) : smooth(p / 0.46);
      const other = side < 0 ? g.next : g.edge;
      const direction = other[0] * normal[1] - other[1] * normal[0];
      const root = direction * (10 + reach * 4);
      leg(c, root, belly - 13, root + direction * 4, floor, reach * 4.5, tint, false, socks[side < 0 ? 0 : 1]);
    } else if (g.kind === "walk") {
      const foot = stepFoot(g, side);
      const plant = m.planted[side < 0 ? 0 : 1];
      const along = plant ? relative(f, plant, normal)[0] : foot.along;
      leg(c, x, belly - 10, along, floor - foot.lift, g.tiptoe ? 3.7 : 4.5, tint, false, socks[side < 0 ? 0 : 1]);
    } else {
      const grab = g.kind === "up" && side === g.direction && g.ledge
        ? smooth((p - 0.25) / 0.14) * (1 - smooth((p - 0.51) / 0.22)) : 0;
      const [along, depth] = g.ledge ? relative(f, g.ledge, normal) : zero;
      const rim = f.size[1 - axis] / 2;
      const root = x + grab * side * 5;
      const air = Math.sin(Math.PI * unit((p - 0.16) / 0.84));
      const toe = x + side * air * 6;
      const reach = unit((depth + 40) / 30) * grab;
      leg(c, root, belly - 13, toe + (along - side * (rim - 3) - toe) * reach,
        floor + depth * reach - air * 3 * (1 - reach), 4.5, tint, false, socks[side < 0 ? 0 : 1]);
    }
    c.restore();
  }
}

function marks(c: Brush, f: Frame, m: Motion, time: number, tint: RGB) {
  for (const mark of m.prints) {
    const [x, y] = relative(f, mark.point, mark.normal);
    c.save();
    facing(c, mark.normal);
    const opacity = 1 - smooth((time - mark.at) / 810);
    oval(c, x, y - 2, 4.5, 1.8, css(ice, opacity * 0.82));
    oval(c, x + 6, y - 1, 1, 0.8, css(ice, opacity * 0.65));
    c.restore();
  }
  if (m.splash) {
    const p = unit((time - m.splash.at) / 370);
    const [x, y] = relative(f, m.splash.point, m.splash.normal);
    c.save();
    facing(c, m.splash.normal);
    c.globalAlpha = 1 - p;
    c.beginPath();
    c.ellipse(x, y - 4, 9 + p * 42, 2 + p * 5, 0, 0, tau);
    c.strokeStyle = css(ice);
    c.lineWidth = 3 - p * 2;
    c.stroke();
    for (const side of [-1, 1]) {
      bead(c, x + side * (8 + 38 * p), y - 7 - Math.sin(p * Math.PI) * 28, 4.4, tint);
      bead(c, x + side * (14 + 56 * p), y - 5 - Math.sin(p * Math.PI) * 17, 2.5, tint);
    }
    c.restore();
  }
}

function gaitInset(g: Gait): Point {
  const p = g.progress;
  const length = g.tiptoe ? 7 : 5;
  if (g.kind === "turn") {
    return [0, 1].map(i => length * (g.edge[i] * (1 - smooth((p - 0.54) / 0.46)) +
      g.next[i] * smooth(p / 0.46))) as Point;
  }
  const crouch = g.kind === "up" ? 5 * Math.sin(Math.PI * unit(p / 0.19)) : 0;
  return [g.edge[0] * (length - crouch), g.edge[1] * (length - crouch)];
}

// The island's underside is 32 px above the centre of the small window.
function neck(c: Brush, radius: number, y: number, tint: RGB) {
  if (radius <= 0) return;
  c.beginPath();
  c.moveTo(-radius * 1.8, -33);
  c.bezierCurveTo(-radius * 0.6, -28, -radius * 0.55, y - 13, -radius * 1.8, y);
  c.lineTo(radius * 1.8, y);
  c.bezierCurveTo(radius * 0.55, y - 13, radius * 0.6, -28, radius * 1.8, -33);
  c.fillStyle = css(tint);
  c.fill();
  c.strokeStyle = "#efffffbc";
  c.lineWidth = 1;
  c.stroke();
}

// Lean, stance width, leg length and raised foot, in panel pixels.
// Both sizes share the same joints through the swell.
const poses = {
  stand: [0, 34, 19, 0],
  attention: [0, 18, 28, 0],
  lean: [10, 41, 21, 5],
  balance: [-6, 49, 27, 16],
  sit: [0, 58, 8, 0],
  sleep: [0, 19, 1, 0],
};

function posture(p: Personality, now: number, reduced: boolean) {
  const t = reduced ? 1 : p.blend(now);
  const [lean, gap, height, lift] = poses[p.stance].map((v, i) => v * t + poses[p.previous][i] * (1 - t));
  const step = reduced ? null : p.step(now);
  const beat = step ? Math.sin(step.phase * Math.PI) : 0;
  const swing = step ? step.side * beat : 0;
  const kick = step?.move === "kick";
  const hop = step?.move === "hop" ? beat * 10 : 0;
  const slide = step?.move === "shuffle" ? swing * 17 : 0;
  const sway = step?.move === "sway" ? swing * 9 : -swing * 4;
  const frozen = reduced || p.stance === "attention" ? 0 : 1 - smooth((now - p.pause - 490) / 1010);
  const tap = reduced || !p.request ? 0 : Math.sin(Math.PI * 3 * unit((now - p.tap) / 990)) ** 2;
  const load = reduced ? 1 : unit((now - p.luggage) / 940);
  const buckle = Math.sin(Math.PI * unit(load / 0.39));
  const stomp = Math.sin(Math.PI * unit((load - 0.39) / 0.37));
  const rebound = Math.sin(Math.PI * unit((load - 0.76) / 0.24));
  return {
    lean: lean + sway + frozen * 4 + (p.summary.music.playing && p.stance === "stand" ? -4 : 0),
    height: Math.max(1, height - 15 * buckle + 9 * stomp - 6 * rebound + hop),
    foot(side: number) {
      const raised = side === step?.side ? beat : 0;
      const up = side === 1 ? Math.max(lift, tap * 10, frozen * 18, stomp * 17) : 0;
      return {
        x: side * (gap + buckle * 13 + raised * (kick ? 26 : 5)) + slide + (side === 1 ? frozen * 14 : 0),
        y: hop + Math.max(up, raised * (kick ? 21 : 10)),
        swing: swing * (kick ? 12 : 8) * side,
      };
    },
  };
}

function star(c: Brush, x: number, y: number, radius: number, color: string) {
  c.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 ? radius * 0.36 : radius;
    c.lineTo(x + Math.sin(i * tau / 8) * r, y + Math.cos(i * tau / 8) * r);
  }
  c.closePath();
  c.fillStyle = color;
  c.fill();
  c.lineWidth = 1;
  c.strokeStyle = "white";
  c.stroke();
}

function restingFeet(c: Brush, p: Personality, stance: ReturnType<typeof posture>, now: number, reduced: boolean,
  tint: RGB, bottom: number, growth: number, sitting: boolean, tilt: number) {
  const scale = 0.34 + 0.66 * growth;
  for (const side of [-1, 1]) {
    const index = side < 0 ? 0 : 1;
    const foot = stance.foot(side);
    const root = side * 31 * scale;
    const seat = sitting ? Math.min(LEG_LENGTH, stance.height + 10) : 0;
    const swing = foot.swing + tilt * 110 + (foot.x - side * 31) * 0.4;
    const x = sitting ? root + Math.max(-13, Math.min(13, swing)) * scale
      : (foot.x + stance.lean * 0.45) * scale;
    const y = bottom + (seat - foot.y - side * tilt * 66) * scale;
    const hip = bottom - (sitting ? 5 : stance.height * scale + 6) - 8 * (1 - growth);
    const radius = (4.6 + 5.4 * growth) * (0.72 + 0.28 * unit(stance.height / 10));
    leg(c, root, hip, x, y, radius, tint, false, p.sock(index, now));
    const spark = p.stars.get(index);
    const pop = !reduced && spark && finish(now - spark.at);
    if (spark && pop) {
      const a = pop.climb;
      const bx = x + (root - x) * a;
      const by = y - radius + (Math.max(hip, bottom - (11 + 13 * growth)) - y + radius) * a;
      if (a < 1) bead(c, bx, by, radius * (1 - a * 0.55), hex(spark.color));
      else star(c, bx, by, radius * pop.star * 1.25, spark.color);
    }
  }
}

function headset(c: Brush, p: Personality, now: number, reduced: boolean, rx: number, ry: number, small: boolean) {
  const { music, dictating, recording } = p.summary;
  const mic = dictating || recording;
  if (!music.trackId && !mic) return;
  const accent = music.accent ? hex(music.accent) : blue;
  const off = !music.trackId || music.playing ? 0 : reduced ? 1 : smooth((now - p.listening) / 540);
  const span = rx - (small ? 0 : 9);
  const top = -ry + (small ? -1 : 7);
  const ear = small ? 1 : -ry * 0.46;
  if (!small && music.trackId && !music.playing) {
    // The two little reflections turn toward the viewer as the foot comes down.
    const turn = reduced ? 1 : smooth((now - p.listening) / 1150);
    const y = -ry + 21;
    for (const side of [-1, 1]) {
      const x = (side * 6 + (1 - turn) * 5) * 1.4;
      oval(c, x, y, 2.8, 4.5, "#163c67");
      oval(c, x - 0.45, y - 0.8, 1.1, 1.5, "#fff");
    }
  }
  const slide = off * (small ? 7 : 38);
  const r = small ? 3.6 : 8.8;
  c.save();
  c.lineCap = "round";
  c.beginPath();
  c.moveTo(-span, ear);
  c.bezierCurveTo(-span, top, -span * 0.63, top, 0, top);
  c.bezierCurveTo(span * 0.63, top, span, top, span, ear + slide);
  c.lineWidth = r * 1.15;
  c.strokeStyle = css(mix(accent, blue, 0.28));
  c.stroke();
  c.lineWidth = r * 0.44;
  c.strokeStyle = css(mix(accent, ice, 0.68));
  c.stroke();
  if (mic) {
    const end = small ? -5 : -span + 2;
    const low = small ? 9 : ear + 61;
    c.beginPath();
    c.moveTo(-span, ear);
    c.quadraticCurveTo(-span - (small ? 0 : 12), low, end, low);
    c.strokeStyle = css(mix(accent, blue, 0.45));
    c.lineWidth = small ? 1.8 : 5;
    c.stroke();
    bead(c, end, low, r * 0.79, recording ? [248, 71, 99] : [24, 210, 161]);
  }
  for (const side of [-1, 1]) {
    if (!music.trackId && side === 1) continue;
    const x = span * side, y = ear + (side > 0 ? slide : 0);
    const angle = side > 0 ? -off * 0.52 : 0;
    const h = small ? 5.7 : 21;
    oval(c, x, y, r, h, css(mix(accent, blue, 0.22)), angle);
    c.strokeStyle = "#ecffffcf";
    c.lineWidth = 1;
    c.stroke();
    oval(c, x, y - h * 0.15, r * 0.72, h * 0.74, css(mix(accent, ice, 0.32)), angle);
    oval(c, x - r * 0.23, y - h * 0.49, r * 0.44, h * 0.16, "#efffffca", -0.48);
  }
  c.restore();
}

function signals(c: Brush, p: Personality, now: number, reduced: boolean, r: number) {
  const rise = reduced ? 1 : unit((now - p.bubbles) / 2000);
  const count = p.workers.length;
  const columns = Math.min(5, count);
  p.workers.forEach(({ color }, i) => {
    const col = i % columns - (Math.min(columns, count - Math.floor(i / columns) * columns) - 1) / 2;
    const x = col * (count < 4 ? 7 : 5);
    const y = 11 - Math.floor(i / columns) * 5;
    const size = count < 4 ? 3.1 : 2;
    if (rise < 1) {
      for (let j = 0; j < 3; j++) {
        const z = (rise * 2 + i * 0.24 + j / 3) % 1;
        c.globalAlpha = Math.sin(Math.PI * z) * (1 - smooth((rise - 0.8) * 5));
        bead(c, x + Math.sin(z * tau) * 1.25, r * (0.63 - 1.32 * z), size * (0.56 + z * 0.35), hex(color));
      }
    }
    c.globalAlpha = smooth((rise - 0.76) / 0.24);
    bead(c, x, y, size, hex(color));
    c.globalAlpha = 1;
  });
  if (reduced) return;
  for (let i = 0; i < 3; i++) {
    const z = unit((now - p.ripple - 120 * i) / 810);
    if (z === 0 || z === 1) continue;
    c.strokeStyle = css(ice, 1 - z);
    c.lineWidth = 1.5;
    c.beginPath();
    c.ellipse(0, 0, z * r, z * r * 0.58, 0, 0, tau);
    c.stroke();
  }
  const fall = unit((now - p.drip) / 640);
  if (fall < 1) bead(c, 0, -26 + fall * fall * 43, Math.sin(Math.PI * fall) * 3, ice);
}

function eyes(c: Brush, p: Personality, now: number, reduced: boolean) {
  const gaze = p.eyes(now, reduced);
  const ink = "#102748";
  const y = gaze.y - 5;
  const yawn = reduced ? 0 : p.yawn(now);
  if (yawn > 0.01) oval(c, 0, 4, 2.4 * yawn, 3.6 * yawn, ink);
  for (const side of [-1, 1]) {
    const x = side * 7.6 + gaze.x;
    if (gaze.open < 0.2) {
      c.beginPath();
      c.moveTo(x - 2.8, y);
      c.quadraticCurveTo(x, y + 2.6, x + 2.8, y);
      c.lineCap = "round";
      c.lineWidth = 1.8;
      c.strokeStyle = ink;
      c.stroke();
    } else {
      oval(c, x, y, 3.2, 4.4 * gaze.open, ink);
      if (gaze.open > 0.6) {
        oval(c, x - 1, y - 1.7 * gaze.open, 1.1, 1.1, "#fff");
        oval(c, x + 1, y + 1.6 * gaze.open, 0.53, 0.53, "#c5f7ff");
      }
    }
  }
}

export function draw(c: Brush, f: Frame, m: Motion, light: Light, now: number, reduced: boolean, p: Personality) {
  const { size: [w, h], part, progress: t } = f;
  const tint = mix(light.mid, [104, 197, 251], 0.58);
  const small = w === 64;
  const resizing = part === "expand" || part === "shrink";
  const pulse = reduced ? 1 : unit((now - p.heart) / 820);
  const beat = Math.sin(Math.PI * pulse * 2) ** 4 * (1 - pulse);
  const radius = p.request ? 28 + beat * 2.6 : 26;
  let opened = w === h ? 0 : 1;
  let rx = small ? radius : w / 2 - 1, ry = small ? radius : h / 2 - 1;
  if (resizing) {
    // Rust grows the window once. Draw the first and last drop directly
    // over its saved spot, even if the panel had to grow away from a wall.
    opened = smooth(t);
    const [x, y] = f.anchor ?? zero;
    c.translate(x * (1 - opened), y * (1 - opened));
    rx = radius + (rx - radius) * opened;
    ry = radius + (ry - radius) * opened;
  } else if (part === "bud") {
    const k = smooth(t / 0.83);
    rx = ry = 24 * k;
    const y = -32 + 34 * smooth(t);
    neck(c, (5 + k * 7) * (1 - smooth((t - 0.54) / 0.46)), y, tint);
    c.translate(0, y);
  } else if (part === "sip") {
    // Leave both feet behind for a beat, then take them one at a time.
    c.beginPath();
    c.rect(-70, -32, 140, 132);
    c.clip();
    const up = smooth(t / 0.52);
    for (const side of [-1, 1]) {
      const rest = 1 - smooth((t - (side < 0 ? 0.61 : 0.8)) / 0.2);
      leg(c, side * 8, 10 - smooth(t / 0.24) * 44, side * (8 + Math.sin(t * 13) * 3), -32 + rest * (70 - 35 * up), 5.3 * rest, tint);
    }
    if (up === 1) return;
    neck(c, 11 * (1 - up), -up * 32, tint);
    rx = 24 * (1 - smooth(t / 0.39)) + 1.4 * (1 - up);
    ry = 24 * (1 - up ** 4);
    c.translate(0, -up * 32);
  } else if (part === "pull" || part === "fall") {
    rx = ry = 24;
  } else if (part === "open" || part === "fold") {
    const grow = part === "open" ? smooth((t - 0.19) / 0.8) : 1 - smooth(t);
    opened *= grow;
    rx = 24 + (rx - 24) * grow;
    ry = 24 + (ry - 24) * grow;
    if (part === "open" && t < 0.62) {
      const p = t / 0.62;
      c.beginPath();
      c.ellipse(0, 22 + p * 10, 19 + 51 * p, 4 + 12 * p, 0, 0, tau);
      c.lineWidth = 4 - 3 * p;
      c.strokeStyle = css(ice, 1 - p);
      c.stroke();
      for (const side of [-1, 1]) bead(c, side * (20 + 49 * p), 18 - 42 * Math.sin(p * Math.PI), 5 - p * 4, tint);
    }
  }
  if (rx < 0.1) return;
  const sitting = f.state === "sitting";
  const resting = (sitting || f.state === "rest" || part === "open" || reduced) && !m.brake && !m.sticky;
  const stance = posture(p, now, reduced);
  const socks = [p.sock(0, now), p.sock(1, now)];
  const waiting = p.summary.sessions.find((s) => s.state === "approval");
  if (small || resizing) c.translate(0, opened - 1);
  if (small && resting && !reduced) {
    // Stay inside the 64 px hit region, even against a screen edge.
    const lift = p.jump(now);
    c.translate(0, -7 * lift);
    c.scale(1 + lift * 0.04, 1 - lift * 0.16);
  }
  const scale = Math.min(1, rx / 57);
  const edge = part && opened < 0.95 ? zero : f.edge;
  const inset: Point = f.gait && !reduced ? gaitInset(f.gait) : [0, 0];
  const mark = m.brake ?? m.sticky;
  if (mark) {
    const age = now - mark.at;
    const out = m.brake ? smooth(age / 48) * (1 - smooth((age - (mark.hard ? 440 : 180)) / 180)) : 1 - smooth(age / 150);
    for (let i = 0; i < 2; i++) inset[i] = mark.normal[i] * LEG_LENGTH * scale * out;
  }
  // When sliding along the floor, give the hanging legs room above it.
  if (!mark && !f.gait && edge[1] === 1) inset[1] = LEG_LENGTH * scale * unit(m.reach.value);
  if (resting && !sitting) inset[1] = stance.height * (0.21 + opened * 0.67);
  const points = m.water.outline(rx, ry, opened, edge, inset);
  if (resting) {
    const shift = stance.lean * (0.3 + opened * 0.7);
    for (const point of points) point[0] -= shift * point[1] / ry;
  }
  const balance = m.wobble === undefined ? 0 : unit((now - m.wobble) / BALANCE_MS);
  const tilt = Math.sin(balance * Math.PI * 3) * Math.sin(balance * Math.PI) * 0.085;
  if (!reduced) {
    if (m.flick) trail(c, points, m.flick, now, tint, f);
    if (f.gait) steps(c, f, m, tint, inset, socks);
    else if (!resting && part !== "sip" && part !== "bud") feet(c, f, m, points, now, tint, scale, socks);
  }
  c.save();
  if (!reduced && f.gait?.kind === "walk") {
    const bob = Math.sin(2 * tau * f.gait.phase) * (f.gait.tiptoe ? 0.7 : 1.2);
    c.translate(f.gait.edge[0] * bob, f.gait.edge[1] * bob);
  }
  if (tilt) {
    c.translate(0, ry);
    c.rotate(tilt);
    c.translate(0, -ry);
  }
  body(c, points, rx, ry, light, now, Math.hypot(...m.velocity));
  if (small) {
    if (p.request) {
      const color = hex(waiting?.color ?? "#ed953b");
      c.fillStyle = css(color, 0.45);
      c.strokeStyle = css(color);
      c.lineWidth = 2;
      const rim = outline(points);
      c.fill(rim);
      c.stroke(rim);
    }
    signals(c, p, now, reduced, ry);
  }
  if (small || (resizing && opened < 0.3)) {
    c.globalAlpha = 1 - smooth(opened / 0.3);
    eyes(c, p, now, reduced);
    c.globalAlpha = 1;
  }
  if (!part) headset(c, p, now, reduced, rx, ry, small);
  c.restore();
  if (resting) restingFeet(c, p, stance, now, reduced, tint, 31 + (h / 2 - 32) * opened, opened, sitting, tilt);
  if (!reduced) marks(c, f, m, now, tint);
}
