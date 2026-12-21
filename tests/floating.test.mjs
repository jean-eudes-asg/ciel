import { test } from "node:test";
import assert from "node:assert/strict";
import { cloud } from "../src/pets/cloud/index.ts";
import { FloatingIsland, landing as land, placement } from "../src/island/floating.ts";
import { Tracked } from "../src/core/anim.ts";

const { w: CLOUD_W, h: CLOUD_H } = cloud.size;
const landing = (p, v, screens) => land(p, v, screens, cloud.size);
const padX = CLOUD_W / 2 + 12;
const padY = CLOUD_H / 2 + 12;
const areas = [
  { x: 0, y: 0, width: 1920, height: 1080 },
  { x: -1920, y: 0, width: 1920, height: 1080 },
  { x: 0, y: -1080, width: 1920, height: 1080 },
];

test("slow drops stay put, gentle throws glide and fast throws dock across screens", () => {
  const p = { x: 450, y: 450 };
  assert.deepEqual(landing(p, { x: 40, y: 10 }, areas), p);
  assert.deepEqual(landing(p, { x: 500, y: 0 }, areas), { x: 535, y: 450 });
  assert.deepEqual(landing(p, { x: 1400, y: 0 }, areas), { x: (1920 - padX), y: 450 });
  assert.deepEqual(landing(p, { x: -2000, y: 0 }, areas), { x: -(1920 - padX), y: 450 });
  assert.deepEqual(landing(p, { x: 0, y: -2000 }, areas), { x: 450, y: -1080 + padY });
});

test("corner expansion fits the work area and returns exactly to standby", () => {
  const p = { x: (1920 - padX), y: 1080 - padY };
  const before = placement(p, areas, CLOUD_W, CLOUD_H, 320, true);
  const panel = placement(p, areas, 640, 348, 380, false);
  assert.equal(panel.left + panel.x + 320, 1908);
  assert.equal(panel.top + panel.y + 348, 1068);
  assert.deepEqual(placement(p, areas, CLOUD_W, CLOUD_H, 320, true), before);
  assert.equal(before.left + before.x, p.x);
  assert.equal(before.top + before.y + CLOUD_H / 2, p.y);
});

test("clicks do not drag, holding after a drag cancels momentum", () => {
  const f = new FloatingIsland(cloud.size);
  f.screens(areas, areas[0], true);
  const press = { pointerId: 1, screenX: 960, screenY: padY, timeStamp: 0 };
  f.start(press);
  assert.equal(f.release(press, false), true);
  f.start(press);
  f.move({ ...press, screenX: 1250, timeStamp: 50 });
  assert.equal(f.release({ ...press, timeStamp: 400 }, false), false);
  f.step(performance.now() + 1000);
  assert.deepEqual(f.spot, { x: 1250, y: padY });
  assert.equal(f.active, false);
});

test("a flick rebounds inside the screen and ends at the edge", () => {
  const f = new FloatingIsland(cloud.size);
  f.screens(areas, areas[0], true);
  const press = { pointerId: 1, screenX: 960, screenY: padY, timeStamp: 0 };
  f.start(press);
  f.move({ ...press, screenX: 1360, timeStamp: 100 });
  f.release({ ...press, timeStamp: 115 }, false);
  const now = performance.now();
  const trail = [];
  for (let ms = 0; ms <= 1200; ms += 10) {
    f.step(now + ms);
    trail.push(f.spot.x);
  }
  assert.ok(trail.every(x => x <= (1920 - padX)));
  assert.ok(trail.some((x, i) => i && x < trail[i-1]));
  assert.equal(f.spot.x, (1920 - padX));
  assert.equal(f.active, false);
});

test("an old small cloud position is moved fully inside the screen", () => {
  const f = new FloatingIsland(cloud.size);
  f.spot = { x: 1880, y: 40 };
  f.screens(areas, areas[0], false);
  assert.equal(f.spot.x + CLOUD_W / 2, 1908);
  assert.equal(f.spot.y - CLOUD_H / 2, 12);
});

test("a flick lifts, impacts once, and settles with no residual motion", () => {
  const f = new FloatingIsland(cloud.size);
  f.screens(areas, areas[0], true);
  f.spot = { x: 600, y: 450 };
  const start = { pointerId: 1, screenX: 600, screenY: 450, timeStamp: 0 };
  f.start(start);
  f.move({ ...start, screenX: 900, timeStamp: 100 });
  f.release({ ...start, screenX: 900, timeStamp: 110 }, false);
  const release = performance.now();
  f.step(release + 150);
  assert.ok(f.flying && f.spot.y < 440 && f.velocity.x > 0);
  f.step(release + 450);
  assert.ok(!f.flying && f.active);
  f.step(release + 1000);
  assert.deepEqual(f.spot, { x: (1920 - padX), y: 450 });
  assert.deepEqual(f.velocity, { x: 0, y: 0 });
  assert.equal(f.active, false);
});

test("grabbing a flying cloud cancels its trajectory and a held drag levels out", () => {
  const f = new FloatingIsland(cloud.size);
  f.screens(areas, areas[0], true);
  const p = { pointerId: 1, screenX: 960, screenY: padY, timeStamp: 0 };
  f.start(p);
  f.move({ ...p, screenY: 300, timeStamp: 100 });
  assert.ok(f.velocity.y > 0);
  f.release({ ...p, timeStamp: 102 }, false);
  f.step(performance.now() + 100);
  const caught = f.spot;
  f.start({ ...p, screenY: caught.y, timeStamp: 210 });
  f.move({ ...p, screenY: caught.y + 20, timeStamp: 230 });
  f.step(400);
  assert.equal(f.flying, false);
  assert.equal(f.spot.y, caught.y + 20);
  assert.deepEqual(f.velocity, { x: 0, y: 0 });
});

const tee = [
  { x: 1920, y: 1080, width: 1920, height: 1080 },
  { x: 0, y: 1080, width: 1920, height: 1080 },
  { x: 3840, y: 1080, width: 1920, height: 1080 },
  { x: 1920, y: 0, width: 1920, height: 1080 },
];

const withTaskbar = { ...tee[1], work: { ...tee[1], width: 1864 } };

test("throw power scales from a small glide through two seams to the far edge", () => {
  const start = { x: 900, y: 1620 };
  const xs = [20, 500, 1000, 1500, 2000, 2500, 2900, 3200, 3500]
    .map(x => landing(start, { x, y: 0 }, tee).x);
  assert.ok(xs.every((x,i) => !i || x >= xs[i-1]));
  assert.equal(xs[0], 900);
  assert.ok(xs[2] < 1920 && xs[3] > 1920 && xs[4] < 3840);
  assert.equal(xs.at(-1), (5760 - padX));
  assert.deepEqual(landing({ x: 5020, y: 1620 }, { x: -4000, y: 0 }, tee), { x: padX, y: 1620 });
  assert.deepEqual(landing({ x: 2880, y: 1600 }, { x: 0, y: -3700 }, tee), { x: 2880, y: padY });
  assert.deepEqual(landing(start, { x: 0, y: -3700 }, tee), { x: 900, y: 1080 + padY });
  assert.equal(landing(start, { x: 4000, y: 0 }, [withTaskbar, tee[2]]).x, (1864 - padX));
});

test("a stroll follows the crosswind to the next waypoint, then rests on one timer", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(Math, "random", () => 0.5);
  const f = new FloatingIsland(cloud.size);
  f.screens(areas, areas[0], true);
  f.spot = { x: 960, y: 120 };
  const start = f.spot;
  const wake = t.mock.fn();
  f.step(0, wake);
  t.mock.timers.tick(20_000);
  f.step(20_000, wake);
  t.mock.timers.tick(19_999);
  assert.equal(wake.mock.callCount(), 0);
  assert.deepEqual(f.spot, start);
  assert.equal(f.drifting, false);
  t.mock.timers.tick(1);
  assert.equal(wake.mock.callCount(), 1);
  // With random() = .5 the first waypoint is the centre, 420 px at 28 px/s.
  for (let ms = 0; ms <= 7500; ms += 100) f.step(40_000 + ms, wake);
  assert.ok(f.drifting);
  assert.notEqual(f.spot.x, start.x);
  assert.equal(f.spot.y, 330);
  for (let ms = 7600; ms <= 15_000; ms += 100) f.step(40_000 + ms, wake);
  assert.deepEqual(f.spot, { x: 960, y: 540 });
  assert.equal(f.drifting, false);
  assert.deepEqual(f.velocity, { x: 0, y: 0 });
  t.mock.timers.tick(39_999);
  assert.equal(wake.mock.callCount(), 1);
  t.mock.timers.tick(1);
  assert.equal(wake.mock.callCount(), 2);
  f.step(95_000);
  assert.equal(f.drifting, false);
  f.step(95_100, wake);
  f.step(95_200);
  t.mock.timers.tick(60_000);
  assert.equal(wake.mock.callCount(), 2);
});

test("the pause ranges from 20 to 60 seconds and a blocked start waits without polling", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = new FloatingIsland(cloud.size);
  f.screens(areas, areas[0], true);
  const wake = t.mock.fn();
  const random = t.mock.method(Math, "random", () => 0);
  f.step(0, wake);
  t.mock.timers.tick(19_999);
  assert.equal(wake.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(wake.mock.callCount(), 1);
  f.step(20_000);
  random.mock.mockImplementation(() => .99999);
  f.step(20_000, wake);
  t.mock.timers.tick(10_000);
  f.step(30_000, wake, true);
  t.mock.timers.tick(49_998);
  assert.equal(wake.mock.callCount(), 1);
  t.mock.timers.tick(2);
  assert.equal(wake.mock.callCount(), 2);
  f.step(80_000, wake, true);
  assert.ok(!f.drifting);
  t.mock.timers.tick(120_000);
  assert.equal(wake.mock.callCount(), 2);
  f.step(200_000, wake);
  assert.ok(f.drifting);
});

test("a long leg takes 30 seconds of movement, excluding time held mid-stroll", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(Math, "random", () => .5);
  const f = new FloatingIsland(cloud.size);
  const wide = { ...areas[0], width: 3840 };
  f.screens([wide], wide, true);
  f.spot = { x: 120, y: 540 };
  const wake = t.mock.fn();
  f.step(0, wake);
  t.mock.timers.tick(40_000);
  for (let ms = 0; ms <= 10_000; ms += 100) f.step(40_000 + ms, wake);
  const here = f.spot;
  f.step(50_100, wake, true);
  assert.ok(!f.drifting);
  assert.deepEqual(f.velocity, { x: 0, y: 0 });
  t.mock.timers.tick(100_000);
  assert.equal(wake.mock.callCount(), 1);
  f.step(150_000, wake);
  assert.deepEqual(f.spot, here);
  for (let ms = 100; ms < 20_000; ms += 100) f.step(150_000 + ms, wake);
  assert.ok(f.drifting);
  f.step(170_000, wake);
  assert.ok(!f.drifting);
  assert.deepEqual(f.spot, { x: 1920, y: 540 });
});

test("strolls visit the four monitors smoothly and pause on interaction", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const wake = () => {};
  let seed = 362050;
  t.mock.method(Math, "random", () => (seed = seed * 16807 % 2147483647) / 2147483647);
  const f = new FloatingIsland(cloud.size);
  f.screens(tee, tee[2], true);
  const start = f.spot;
  f.step(0, wake);
  t.mock.timers.tick(60_000);
  f.step(0, wake);
  assert.ok(f.drifting);
  f.step(500, wake);
  assert.notDeepEqual(f.spot, start);
  assert.ok(Math.hypot(f.velocity.x, f.velocity.y) > 0);
  const visited = new Set();
  let prev = f.spot;
  for (let ms = 520; ms < 800000; ms += 20) {
    if (!f.drifting) t.mock.timers.tick(60_000);
    f.step(ms, wake);
    const pos = placement(f.spot, tee, CLOUD_W, CLOUD_H, 320, true);
    const x = pos.left + pos.x, y = pos.top + pos.y + CLOUD_H / 2;
    assert.ok(Math.hypot(x-prev.x, y-prev.y) < 6, 'no jump across the seam');
    const i = tee.findIndex(a => x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height);
    assert.notEqual(i, -1);
    visited.add(i);
    prev = { x, y };
  }
  assert.equal(visited.size, 4);
  const here = f.spot;
  f.step(800000);
  f.step(800100);
  assert.equal(f.drifting, false);
  assert.deepEqual(f.velocity, {x: 0, y: 0});
  assert.deepEqual(f.spot, here);
  f.step(800100, wake);
  t.mock.timers.tick(60_000);
  f.step(800200, wake);
  f.step(800300, wake);
  assert.notDeepEqual(f.spot, here);
  assert.ok(f.drifting);
  f.start({pointerId: 1, screenX: here.x, screenY: here.y, timeStamp: 800302});
  assert.equal(f.drifting, false);
});

test("monitor removal interrupts a throw and restores a usable position", () => {
  const f = new FloatingIsland(cloud.size);
  f.screens(tee, tee[0], true);
  const p = { pointerId: 1, screenX: 2880, screenY: 1620, timeStamp: 0 };
  f.start(p);
  f.move({ ...p, screenX: 3480, timeStamp: 100 });
  f.release({ ...p, timeStamp: 110 }, false);
  assert.ok(f.flying);
  f.screens([withTaskbar], withTaskbar, false);
  f.step(100000);
  assert.equal(f.active, false);
  assert.equal(f.spot.x, (1864 - padX));
});

test("the whole cluster reaches each outside edge and comes back on a single display", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const wake = () => {};
  let seed = 97;
  t.mock.method(Math, "random", () => (seed = seed * 16807 % 2147483647) / 2147483647);
  const f = new FloatingIsland(cloud.size);
  f.screens([areas[0]], areas[0], true);
  f.spot = { x: 960, y: 540 };
  f.step(0, wake);
  const edges = new Set();
  const turns = [];
  for (let ms = 0; ms < 850000; ms += 100) {
    if (!f.drifting) t.mock.timers.tick(60_000);
    f.step(ms, wake);
    const pos = placement(f.spot, f.areas, CLOUD_W, CLOUD_H, 320, true);
    const x = pos.left + pos.x, y = pos.top + pos.y + CLOUD_H / 2;
    assert.ok(x >= padX && x <= (1920 - padX) && y >= padY && y <= 1080 - padY);
    const side = x === padX ? "left" : x === (1920 - padX) ? "right" : y === padY ? "top" : y === 1080 - padY ? "bottom" : null;
    if (side) {
      edges.add(side);
      if (turns.at(-1)?.side !== side) turns.push({side, x, y});
    }
  }
  assert.equal(edges.size, 4);
  assert.ok(turns.length > 5);
  assert.notDeepEqual(turns.slice(0, 4), turns.slice(4, 8));
});


test("a logical saved spot converts once, preferring the selected screen in an overlap", (t) => {
  const old = Object.getOwnPropertyDescriptor(window, "localStorage");
  const data = new Map([["floating-island-center", JSON.stringify({ x: 1500, y: 400 })]]);
  Object.defineProperty(window, "localStorage", { configurable: true, value: {
    getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value),
  } });
  t.after(() => {
    if (old) Object.defineProperty(window, "localStorage", old);
    else delete window.localStorage;
  });
  const f = new FloatingIsland(cloud.size);
  const high = { x: 1920, y: 0, width: 3840, height: 2160, scale: 2 };
  f.screens([areas[0], high], high, true);
  assert.deepEqual(f.spot, { x: 3000, y: 800 });
  f.screens([areas[0], high], areas[0], true);
  assert.deepEqual(f.spot, { x: 3000, y: 800 });
});

test("a 100% and 200% display share one physical edge in both directions", () => {
  const pair = [
    { ...areas[0], scale: 1 },
    { x: 1920, y: 0, width: 3840, height: 2160, scale: 2 },
  ];
  for (const x of [1919, 1920, 1921, 5560]) {
    const scale = x < 1920 ? 1 : 2;
    const pos = placement({ x, y: 540 }, pair, CLOUD_W, CLOUD_H, 320, true);
    assert.equal(pos.scale, scale);
    assert.equal(pos.left + 360 * scale >= 1920, scale === 2);
    assert.equal(pos.left + pos.x * scale, x);
    assert.equal(pos.top + (pos.y + CLOUD_H / 2) * scale, 540);
  }
  assert.equal(landing({ x: 960, y: 540 }, { x: 4000, y: 0 }, pair).x, 5760 - 2 * padX);
  assert.equal(landing({ x: 4200, y: 540 }, { x: -8000, y: 0 }, pair).x, padX);
});

test("a notification travels with the cloud across the seam", () => {
  for (let x = 1760; x < 2090; x += 3) {
    const pos = placement({ x, y: 1500 }, tee, 300, 334, 384, true);
    assert.equal(pos.left + pos.x, x);
    assert.equal(pos.top + pos.y + 167, 1500);
  }
});

test("pin stops drift, ignores drags, preserves clicks and survives a restart", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(Math, "random", () => .5);
  const wake = t.mock.fn();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const key = "floating-island-center-physical";
  const data = new Map([[key, JSON.stringify({ x: 500, y: 440 })]]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });
  const f = new FloatingIsland(cloud.size);
  f.screens(areas, areas[0], true);
  assert.equal(f.pinned, false);
  assert.deepEqual(f.spot, { x: 500, y: 440 });
  f.step(0, wake);
  t.mock.timers.tick(40_000);
  f.step(0, wake);
  f.step(90, wake);
  assert.ok(f.drifting);
  const here = { ...f.spot };
  f.togglePin();
  assert.ok(!f.drifting && f.pinned);
  assert.deepEqual(JSON.parse(data.get(key)), { ...here, pinned: true });
  assert.deepEqual(f.velocity, { x: 0, y: 0 });
  const p = { pointerId: 1, screenX: 500, screenY: 440, timeStamp: 100 };
  f.start(p);
  f.move({ ...p, screenX: 800, timeStamp: 160 });
  assert.equal(f.release(p, false), false);
  assert.equal(f.dragging, false);
  assert.equal(f.flying, false);
  f.start(p);
  assert.equal(f.release(p, false), true);
  f.step(3000, wake);
  t.mock.timers.tick(60_000);
  assert.equal(wake.mock.callCount(), 1);
  assert.equal(f.timer, null);
  assert.deepEqual(f.spot, here);
  const next = new FloatingIsland(cloud.size);
  next.screens(areas, areas[0], true);
  assert.ok(next.pinned);
  assert.deepEqual(next.spot, here);
  next.togglePin();
  next.step(3100, wake);
  t.mock.timers.tick(40_000);
  next.step(3100, wake);
  next.step(3200, wake);
  assert.ok(next.drifting);
  assert.notDeepEqual(next.spot, here);
  f.screens(areas, areas[0], true);
  assert.equal(f.pinned, false);
});

test("pin catches a flick, stays on a seam and moves to safety if the monitor disappears", () => {
  const f = new FloatingIsland(cloud.size);
  f.screens(areas, areas[0], true);
  const p = { pointerId: 1, screenX: 960, screenY: padY, timeStamp: 0 };
  f.start(p);
  f.move({ ...p, screenX: 1300, screenY: 310, timeStamp: 90 });
  f.release({ ...p, timeStamp: 100 }, false);
  f.step(performance.now() + 50);
  assert.ok(f.flying);
  const caught = { ...f.spot };
  f.togglePin();
  f.step(performance.now() + 3000, () => assert.fail("pinned pet woke up"));
  assert.ok(!f.active && !f.drifting);
  assert.deepEqual(f.spot, caught);
  f.spot = { x: -4, y: 500 };
  f.screens(areas, areas[0], false);
  assert.equal(f.spot.x, -4);
  assert.equal(f.cardBelow(120), false);
  f.screens([areas[0]], areas[0], false);
  assert.equal(f.spot.x, padX);
  f.spot.y = padY;
  assert.equal(f.cardBelow(120), true);
  assert.ok(f.pinned);
});

test("a taskbar between displays is outside the work area on both sides", () => {
  const pair = [withTaskbar, tee[0]];
  for (const x of [1800, 1919, 1920, 1950]) {
    const pos = placement({ x, y: 1500 }, pair, CLOUD_W, CLOUD_H, 320, true);
    if (x < 1920) assert.equal(pos.left + 720, 1864);
    else assert.equal(pos.left, 1920);
    assert.ok(pos.x >= padX && pos.x <= 720 - padX);
  }
});

test("a panel crossing an offset seam fits the shared work area even at fractional DPI", () => {
  const pair = [
    { ...areas[0], scale: 1.25, work: { ...areas[0], height: 1040 } },
    { x: 1920, y: 160, width: 3840, height: 2160, scale: 2 },
  ];
  const pos = placement({ x: 1919, y: 320 }, pair, CLOUD_W, CLOUD_H, 321, true);
  assert.equal(pos.left, 1469);
  assert.equal(pos.top, 160);
  assert.equal(pos.left + pos.x * pos.scale, 1919);
  const low = placement({ x: 1921, y: 820 }, pair, CLOUD_W, CLOUD_H, 320, true);
  assert.equal(low.left, 1201);
  assert.equal(low.top, 400);
  assert.equal(low.top + (low.y + CLOUD_H / 2) * low.scale, 820);
  const outside = placement({ x: 1920, y: 1500 }, pair, CLOUD_W, CLOUD_H, 320, true);
  assert.equal(outside.left, 1920);
  assert.equal(outside.x, padX);
  const edge = placement({ x: 860, y: 999 }, pair, CLOUD_W, CLOUD_H, 323, true);
  assert.equal(edge.top + Math.round(323 * 1.25), 1040);
});

test("a notification above a cloud crossing a vertical seam stays inside the window", () => {
  for (const scale of [1, 2]) {
    const pair = [areas[0], { x: 0, y: 1080, width: 1920 * scale, height: 1080 * scale, scale }];
    for (let y = 1000; y < 1280; y++) {
      const pos = placement({ x: 960, y }, pair, 300, 354, 386, true, 160);
      assert.ok(pos.y >= 0 && pos.y + 354 <= 386);
      if (scale === 1) assert.equal(pos.top + pos.y + 160 + CLOUD_H / 2, y);
    }
  }
});

test("the chosen pet's size governs the initial spot, refits and throws", () => {
  const size = { w: 84, h: 120 };
  const f = new FloatingIsland(size);
  const screen = { x: 0, y: 0, width: 1800, height: 1000, scale: 2 };
  f.screens([screen], screen, true);
  assert.deepEqual(f.spot, { x: 900, y: 144 });
  f.spot = { x: 0, y: 1000 };
  f.screens([screen], screen, false);
  assert.deepEqual(f.spot, { x: 108, y: 856 });
  assert.deepEqual(land(f.spot, { x: 8000, y: 0 }, [screen], size), { x: 1692, y: 856 });
});

test("a closing island lands on the pet's exact size, so the pet can still straddle a seam", () => {
  // island.ts only lets the pet straddle when its size equals the pet's own.
  for (const [from, to] of [[636, 176], [355, 194], [511.9, 194]]) {
    const size = new Tracked(from);
    size.curveTowards(to, 340, 0);
    size.step(0.016, 400);
    assert.equal(size.value, to);
    assert.equal(size.animating, false);
  }
});

test("with room kept above the pet, a card coming or going leaves the window and the pet where they are", () => {
  const areas = [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1 }];
  const p = { x: 960, y: 600 };
  const bare = placement(p, areas, 176, 194, 400, true, 0, 170);
  const card = placement(p, areas, 300, 194 + 150, 400, true, 150, 170);
  assert.deepEqual([card.left, card.top], [bare.left, bare.top]);
  // island.ts puts the pet at y + above.
  assert.equal(card.y + 150, bare.y);
});

test("with room kept above the pet, its window crosses a seam above or below it without a jump", () => {
  const screen = (y) => ({ x: 0, y, width: 1920, height: 1080, scale: 1 });
  for (const step of [5, -5]) {
    let last = null;
    for (let y = step > 0 ? 500 : 1700; y >= 500 && y <= 1700; y += step) {
      const { top } = placement({ x: 960, y }, [screen(0), screen(1080)], 176, 194, 396, true, 0, 170);
      if (last !== null) assert.ok(Math.abs(top - last) <= 8, `the window jumps at y ${y}`);
      last = top;
    }
  }
});
