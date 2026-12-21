import { test } from "node:test";
import assert from "node:assert/strict";
import { CLOUD_W, CLOUD_H, FloatingIsland, landing, placement } from "../src/island/floating.ts";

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
  const before = placement(p, areas, CLOUD_W, CLOUD_H, 320);
  const panel = placement(p, areas, 640, 348, 380);
  assert.equal(panel.left + panel.x + 320, 1908);
  assert.equal(panel.top + panel.y + 348, 1068);
  assert.deepEqual(placement(p, areas, CLOUD_W, CLOUD_H, 320), before);
  assert.equal(before.left + before.x, p.x);
  assert.equal(before.top + before.y + CLOUD_H / 2, p.y);
});

test("clicks do not drag, holding after a drag cancels momentum", () => {
  const f = new FloatingIsland();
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
  const f = new FloatingIsland();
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
  const f = new FloatingIsland();
  f.spot = { x: 1880, y: 40 };
  f.screens(areas, areas[0], false);
  assert.equal(f.spot.x + CLOUD_W / 2, 1908);
  assert.equal(f.spot.y - CLOUD_H / 2, 12);
});

test("a flick lifts, impacts once, and settles with no residual motion", () => {
  const f = new FloatingIsland();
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
  const f = new FloatingIsland();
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
  { x: 0, y: 1080, width: 1920, height: 1080, work: { x: 0, y: 1080, width: 1864, height: 1080 } },
  { x: 3840, y: 1080, width: 1920, height: 1080 },
  { x: 1920, y: 0, width: 1920, height: 1080 },
];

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
  assert.equal(landing(start, { x: 4000, y: 0 }, [tee[1],tee[2]]).x, (1864 - padX));
});

test("standby moves immediately, visits the four monitors smoothly and pauses on interaction", (t) => {
  let seed = 362050;
  t.mock.method(Math, "random", () => (seed = seed * 16807 % 2147483647) / 2147483647);
  const f = new FloatingIsland();
  f.screens(tee, tee[2], true);
  const start = f.spot;
  f.step(0, true);
  assert.ok(f.drifting);
  f.step(100, true);
  assert.notDeepEqual(f.spot, start);
  assert.ok(Math.hypot(f.velocity.x, f.velocity.y) > 10);
  const visited = new Set();
  let prev = f.spot;
  for (let ms = 200; ms < 800000; ms += 100) {
    f.step(ms, true);
    const pos = placement(f.spot, tee, CLOUD_W, CLOUD_H, 320);
    const x = pos.left + pos.x, y = pos.top + pos.y + CLOUD_H / 2;
    assert.ok(Math.hypot(x-prev.x, y-prev.y) < 6, 'no jump across the seam');
    const i = tee.findIndex(a => x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height);
    assert.notEqual(i, -1);
    visited.add(i);
    prev = { x, y };
  }
  assert.equal(visited.size, 4);
  const here = f.spot;
  f.step(800000, false);
  f.step(800100, false);
  assert.equal(f.drifting, false);
  assert.deepEqual(f.velocity, {x: 0, y: 0});
  assert.deepEqual(f.spot, here);
  f.step(800200, true);
  f.step(800300, true);
  assert.notDeepEqual(f.spot, here);
  assert.ok(f.drifting);
  f.start({pointerId: 1, screenX: here.x, screenY: here.y, timeStamp: 800302});
  assert.equal(f.drifting, false);
});

test("monitor removal interrupts a throw and restores a usable position", () => {
  const f = new FloatingIsland();
  f.screens(tee, tee[0], true);
  const p = { pointerId: 1, screenX: 2880, screenY: 1620, timeStamp: 0 };
  f.start(p);
  f.move({ ...p, screenX: 3480, timeStamp: 100 });
  f.release({ ...p, timeStamp: 110 }, false);
  assert.ok(f.flying);
  f.screens([tee[1]], tee[1], false);
  f.step(100000);
  assert.equal(f.active, false);
  assert.equal(f.spot.x, (1864 - padX));
});

test("the whole cluster reaches each outside edge and comes back on a single display", (t) => {
  let seed = 97;
  t.mock.method(Math, "random", () => (seed = seed * 16807 % 2147483647) / 2147483647);
  const f = new FloatingIsland();
  f.screens([areas[0]], areas[0], true);
  f.spot = { x: 960, y: 540 };
  f.step(0, true);
  const edges = new Set();
  const turns = [];
  for (let ms = 0; ms < 850000; ms += 100) {
    f.step(ms, true);
    const pos = placement(f.spot, f.areas, CLOUD_W, CLOUD_H, 320);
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


test("a notification travels with the cloud across the seam", () => {
  for (let x = 1760; x < 2090; x += 3) {
    const pos = placement({ x, y: 1500 }, tee, 300, 334, 384, true);
    assert.equal(pos.left + pos.x, x);
    assert.equal(pos.top + pos.y + 167, 1500);
  }
});

test("pin stops drift, ignores drags, preserves clicks and survives a restart", (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let saved = JSON.stringify({ x: 500, y: 440 });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem() { return saved; },
    setItem(_, value) { saved = value; },
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });
  const f = new FloatingIsland();
  f.screens(areas, areas[0], true);
  assert.equal(f.pinned, false);
  assert.deepEqual(f.spot, { x: 500, y: 440 });
  f.step(0, true);
  f.step(90, true);
  assert.ok(f.drifting);
  const here = { ...f.spot };
  f.togglePin();
  assert.ok(!f.drifting && f.pinned);
  assert.deepEqual(f.velocity, { x: 0, y: 0 });
  const p = { pointerId: 1, screenX: 500, screenY: 440, timeStamp: 100 };
  f.start(p);
  f.move({ ...p, screenX: 800, timeStamp: 160 });
  assert.equal(f.release(p, false), false);
  assert.equal(f.dragging, false);
  f.start(p);
  assert.equal(f.release(p, false), true);
  f.step(3000, true);
  assert.deepEqual(f.spot, here);
  const next = new FloatingIsland();
  next.screens(areas, areas[0], true);
  assert.ok(next.pinned);
  assert.deepEqual(next.spot, here);
  next.togglePin();
  next.step(3100, true);
  next.step(3200, true);
  assert.ok(next.drifting);
  assert.notDeepEqual(next.spot, here);
  f.screens(areas, areas[0], true);
  assert.equal(f.pinned, false);
});

test("pin catches a flick, stays on a seam and moves to safety if the monitor disappears", () => {
  const f = new FloatingIsland();
  f.screens(areas, areas[0], true);
  const p = { pointerId: 1, screenX: 960, screenY: padY, timeStamp: 0 };
  f.start(p);
  f.move({ ...p, screenX: 1300, screenY: 310, timeStamp: 90 });
  f.release({ ...p, timeStamp: 100 }, false);
  f.step(performance.now() + 50);
  assert.ok(f.flying);
  const caught = { ...f.spot };
  f.togglePin();
  f.step(performance.now() + 3000, true);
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
