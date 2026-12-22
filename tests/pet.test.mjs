import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BotEngine } from "../src/cloud/engine.ts";
import { SOUND_NAMES } from "../src/core/sound.ts";
import { area, Membrane, Motion, Pendulum, zero } from "../src/pet/motion.ts";

const frame = {
  state: "rest", part: null, progress: 0, velocity: zero, centre: [170, 300],
  impact: 0, edge: [-1, 0], hit: zero, size: [64, 64], mode: "window",
  pad: 80, scale: 1, offset: zero,
};

test("the Windows dock forwards display changes to the detached pet on the main thread", () => {
  const win = readFileSync(new URL("../src-tauri/src/dock/win.rs", import.meta.url), "utf8");
  const change = win.slice(win.indexOf("WM_DISPLAYCHANGE =>"), win.indexOf("WM_SETTINGCHANGE if"));
  assert.match(change, /gate\.detached\.load/);
  assert.match(change, /run_on_main_thread\(move \|\| crate::pet::screens_changed\(app\)\)/);
});

test("the GNOME Alt signal drives the pet directly and only X11 starts a hover timer", () => {
  const linux = readFileSync(new URL("../src-tauri/src/platform/linux.rs", import.meta.url), "utf8");
  const signal = linux.slice(linux.indexOf('Some("Alt")'), linux.indexOf("let shell = Rc::new(ShellPointer"));
  assert.match(signal, /pet::alt_sample/);
  const watch = linux.split("pub fn watch_pet_alt")[1].split("\n}")[0];
  assert.match(watch, /if !sees_whole_screen\(\)[\s\S]+return;[\s\S]+timeout_add_local/);
  assert.doesNotMatch(watch.split("timeout_add_local")[1], /shell\./);
});

test("a fast circular drag can spin the legs a full turn and still stop the frame loop", () => {
  const motion = new Motion();
  let previous = frame;
  const circle = i => {
    const angle = 2 * Math.PI * 1.2 * i / 60;
    return [Math.round(460 * Math.sin(angle)), -Math.round(460 * Math.cos(angle))];
  };
  for (let i = 0; i <= 75; i++) {
    const centre = circle(i), start = Math.max(0, i - 5), first = circle(start);
    const velocity = centre.map((v, j) => (v - first[j]) * 60 / Math.max(1, i - start));
    const held = { ...frame, state: "carried", centre, velocity, edge: zero };
    motion.receive(held, previous, i * 1000 / 60);
    motion.step(held, i * 1000 / 60, 1 / 60);
    previous = held;
  }
  for (let i = 76; i <= 83; i++) motion.step(previous, i * 1000 / 60, 1 / 60);
  motion.receive(frame, previous, 1400);
  let active = true;
  for (let i = 0; i < 300 && active; i++) active = motion.step(frame, 1400 + i * 1000 / 60, 1 / 60);
  assert.equal(active, false);
});

test("the twelve springs conserve area through a flick and a bounce, then park exactly", () => {
  for (const [rx, ry, opened] of [[169, 209, 1], [26, 26, 0]]) {
    const water = new Membrane();
    const outline = () => water.outline(rx, ry, opened, zero);
    const still = outline();
    assert.equal(still.length, 12);
    const tick = (velocity) => {
      const active = water.step(velocity, 1 / 60);
      assert.ok(Math.abs(area(outline()) / area(still) - 1) < 0.01);
      return active;
    };
    for (let i = 0; i < 15; i++) tick([2100, 0]);
    assert.ok(outline()[9][0] < -1.15 * rx, "tail trails a rightward flick");
    for (let i = 0; i < 15; i++) tick([-800, 1310]);
    water.strike([0, 1], 1);
    for (let i = 0; i < 5; i++) tick(zero);
    assert.ok(outline()[6][1] - outline()[0][1] < 1.94 * ry, "squash on landing");
    assert.ok(outline()[3][0] > rx, "spread across the landing");
    for (let i = 0; i < 100; i++) tick(zero);
    assert.equal(tick(zero), false);
    assert.deepEqual(outline(), still);
  }
});

test("a wall wets one face, a corner wets both, with no control point through either wall", () => {
  const water = new Membrane();
  const against = water.outline(169, 209, 1, [1, 0]);
  const corner = water.outline(169, 209, 1, [1, 1]);
  assert.equal(against[2][0], 169);
  assert.equal(against[4][0], 169);
  assert.ok(against[4][1] > 0.67 * 209);
  assert.ok(corner.every(([x, y]) => x <= 169 && y <= 209));
  assert.deepEqual(corner[4], [169, 209]);
});

test("the pendulum lags a start, kicks on stopping, and settles with the hand still", () => {
  for (const side of [-1, 1]) {
    const leg = new Pendulum();
    leg.step([1050, 220], side, 0.016);
    assert.ok(leg.angle < 0);
    for (let i = 0; i < 160; i++) leg.step([1050, 220], side, 0.016);
    assert.equal(leg.angle, 0);
    assert.equal(leg.step(zero, side, 0.016), true);
    assert.ok(leg.angle > 0);
    for (let i = 0; i < 160; i++) leg.step(zero, side, 0.016);
    assert.equal(leg.step(zero, side, 0.016), false);
    assert.equal(leg.angle, 0);
    assert.equal(leg.speed, 0);
  }
});

test("sticky feet remember the wall, droplets return, and stale drag samples let the clock stop", () => {
  const m = new Motion();
  const carried = { ...frame, state: "carried", centre: [205, 310], edge: zero, velocity: [1800, 420] };
  m.receive(carried, frame, 0);
  const step = (ms) => m.step(carried, ms, 0.016);
  assert.equal(step(16), true);
  step(144);
  assert.deepEqual(m.sticky.centre, frame.centre);
  step(240);
  assert.equal(m.sticky, undefined);
  assert.ok(m.flick);
  step(480);
  assert.equal(m.flick, undefined);
  for (let ms = 496; ms < 3000; ms += 16) step(ms);
  assert.equal(step(3000), false);
  assert.deepEqual(m.velocity, zero);
  assert.equal(m.reach.value, 1);
});

test("a hard hit keeps the brake marks for under a second and leaves no running springs", () => {
  const m = new Motion();
  const hit = { ...frame, hit: [-1, 0], impact: 1 };
  m.receive(hit, { ...frame, state: "thrown" }, 0);
  assert.equal(m.brake.hard, true);
  for (let ms = 0; ms < 960; ms += 16) assert.ok(m.step(hit, ms, 0.016));
  assert.equal(m.step(hit, 1000, 0.016), false);
  assert.equal(m.brake, undefined);
  assert.equal(m.reach.value, 0);
});

test("each pet cue has a generated, nonempty mono WAV in the player's sound list", () => {
  assert.equal(new Set(SOUND_NAMES).size, SOUND_NAMES.length);
  for (const name of ["plip", "splash", "slurp", "patter"]) {
    assert.ok(SOUND_NAMES.includes(name));
    const wav = readFileSync(new URL(`../sounds/${name}.wav`, import.meta.url));
    assert.equal(wav.toString("ascii", 0, 4), "RIFF");
    assert.equal(wav.toString("ascii", 8, 12), "WAVE");
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    assert.ok(wav.subarray(44).some(Boolean));
  }
});

test("Ciel's squint releases the eyes when the drop pinches off", (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const engine = new BotEngine();
  engine.triggerEmote("squint", 0.34);
  for (; now <= 320; now += 16) engine.update(0.016);
  assert.equal(engine.eyeOverride, "flat");
  now = 360;
  engine.update(0.016);
  assert.equal(engine.eyeOverride, null);
});

const walk = {
  kind: "walk", edge: [0, 1], next: [0, 1], direction: 1, stride: 28, phase: 0, progress: 0, tiptoe: false,
};

test("expanding clears the old track and a throw out of the panel starts a fresh trail", () => {
  const m = new Motion();
  const large = { ...frame, size: [340, 420], part: "expand", anchor: [-138, 0] };
  m.receive({ ...frame, state: "walking", gait: walk }, frame, 0);
  assert.ok(m.prints.length);
  m.receive(large, frame, 10);
  assert.equal(m.prints.length, 0);
  const carried = { ...large, part: null, state: "carried", velocity: [1500, 0] };
  m.receive(carried, large, 300);
  m.receive({ ...frame, state: "thrown", velocity: [1800, 0] }, carried, 320);
  assert.equal(m.flick.at, 320);
  assert.equal(m.sticky, undefined);
});

test("one foot plants while the other swings and the foot stays put as the stride lengthens", () => {
  const motion = new Motion();
  const a = { ...frame, centre: [900, 500], scale: 2, state: "walking", edge: walk.edge, gait: walk };
  motion.receive(a, frame, 0);
  const plant = motion.planted[0];
  assert.ok(plant);
  assert.equal(plant[1], 500 + 2 * frame.size[1] / 2);
  const b = { ...a, centre: [944, 500], gait: { ...walk, phase: 0.16, stride: 31 } };
  motion.receive(b, a, 48);
  assert.deepEqual(motion.planted, [plant, null]);
  const c = { ...b, centre: [1070, 500], gait: { ...walk, phase: 0.51, stride: 34 } };
  motion.receive(c, b, 240);
  assert.equal(motion.planted[0], null);
  assert.ok(motion.planted[1]);
  assert.equal(motion.prints.length, 2);
  const landed = { ...frame, splash: true };
  motion.receive(landed, c, 300);
  assert.ok(motion.step(landed, 555, 0.016));
  assert.ok(motion.splash);
  assert.equal(motion.step(landed, 1100, 0.016), false);
  assert.equal(motion.prints.length, 0);
  assert.equal(motion.splash, undefined);
});

test("paddling leaves no steps and a hop makes a splash without shedding flick droplets", () => {
  const motion = new Motion();
  const paddle = { ...frame, state: "paddling", gait: { ...walk, kind: "paddle", edge: zero } };
  motion.receive(paddle, frame, 0);
  const hop = { ...frame, state: "walking", gait: { ...walk, kind: "down" }, velocity: [0, 2050] };
  motion.receive(hop, paddle, 100);
  assert.deepEqual(motion.prints, []);
  assert.equal(motion.flick, undefined);
  motion.receive({ ...frame, splash: true }, hop, 300);
  assert.ok(motion.splash);
});

test("a dock catch runs once, settles and can be interrupted by a pickup", () => {
  const motion = new Motion();
  const seat = { ...frame, state: "sitting", edge: zero };
  motion.receive(seat, frame, 0);
  assert.equal(motion.step(seat, 10, 0.016), false);
  motion.wobble = 21000;
  assert.equal(motion.step(seat, 21600, 0.016), true);
  assert.equal(motion.step(seat, 22000, 0.016), false);
  motion.wobble = 50000;
  motion.receive({ ...frame, state: "carried" }, seat, 50100);
  assert.equal(motion.wobble, undefined);
});
