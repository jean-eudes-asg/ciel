import { test } from "node:test";
import assert from "node:assert/strict";
import { SKY_TEXT } from "../src/core/weather.ts";
import { defaults, desktopFrame, widget } from "../src/desktop/layout.ts";
import { landscape } from "../src/desktop/landscape.ts";
import { drawWidgets } from "../src/desktop/paint.ts";
import { WALLPAPER_EVENTS } from "../src/sky/live.ts";
import { FakeCanvas, installFakeCanvas } from "./fakecanvas.mjs";
import { petDom } from "./pet-dom.mjs";
import { emit, internals } from "./tauri.mjs";

const data = {
  lat: 46, lon: 6, agenda: [], agents: [],
  weather: { place: "Chamonix", temperature: "16°C", sky: "partly", isDay: true,
    hours: [{ time: "10:00", temperature: "17°", sky: "clear", isDay: true }] },
};

test("every condition moves above the water, with stable scenery by day and night", () => {
  const paint = (sky, night, time) => {
    const ctx = new FakeCanvas().getContext();
    ctx.globalAlpha = 1;
    landscape(ctx, sky, night, false, time);
    assert.ok(ctx.calls.flat().every(v => typeof v !== "number" || Number.isFinite(v)));
    const lake = ctx.calls.findIndex(([op, x, y]) => op === "fillRect" && y === 106);
    return ctx.calls.slice(0, lake);
  };
  for (const sky of Object.keys(SKY_TEXT)) {
    for (const night of [true, false]) {
      const still = paint(sky, night);
      assert.deepEqual(paint(sky, night, 0), still);
      const moving = paint(sky, night, 2.4);
      assert.notDeepEqual(moving, still, sky);
      assert.deepEqual(paint(sky, night, 2.4), moving);
      const ridge = ops => ops.filter(([op, x, y]) => op === "lineTo" && x === 292 && y >= 48);
      assert.ok(ridge(still).length);
      assert.deepEqual(ridge(moving), ridge(still));
    }
  }
});

test("overlapping clock and weather artwork repaint in order at fractional scale and opacity", () => {
  installFakeCanvas();
  const studio = defaults();
  const now = new Date();
  for (const surface of ["ink", "glass", "clear"]) {
    const ctx = new FakeCanvas(1300, 770).getContext();
    studio.layouts[0].items = [widget("note"), { ...widget("weather"), surface, size: .75, opacity: .6 }, widget("clock")];
    const frame = desktopFrame(studio, data);
    assert.equal(drawWidgets(ctx, frame, now), undefined);
    const animate = drawWidgets(ctx, frame, now, undefined, true);
    assert.ok(ctx.calls.some(([op, s]) => op === "fillText" && s === "10:00"));
    ctx.calls.length = 0;
    animate(7, +now);
    const crops = ctx.calls.filter(([op]) => op === "drawImage");
    assert.equal(crops.length, 4);
    const cleared = ctx.calls.filter(([op]) => op === "clearRect");
    assert.equal(cleared.length, 2);
    assert.ok(ctx.calls.lastIndexOf(cleared[1]) < ctx.calls.indexOf(crops[0]));
    assert.deepEqual(crops.slice(0, 2), crops.slice(2));
    const [[, x, y, w, h], [, , , clockW, clockH]] = cleared;
    assert.ok(clockW <= 41 && clockH <= 76);
    assert.ok([x, y, w, h].every(Number.isInteger));
    assert.ok(w >= 258 && w <= 259 && h >= 105 && h <= 106);
    assert.ok(!ctx.calls.some(([op]) => op === "fillText"));
    assert.equal(ctx.calls.filter(([op]) => op === "save").length, ctx.calls.filter(([op]) => op === "restore").length);
  }
});

test("live widgets sleep with the desktop, resume in place and release the shared timer when removed", async t => {
  petDom();
  const label = "wallpaper-0";
  internals.metadata = { currentWindow: { label }, currentWebview: { label } };
  const events = new EventTarget(), motion = new EventTarget();
  window.matchMedia = () => motion;
  document.addEventListener = window.addEventListener = events.addEventListener.bind(events);
  const sky = new FakeCanvas(1300, 770);
  window.innerWidth = sky.width;
  window.innerHeight = sky.height;
  let overlay;
  sky.after = el => { overlay = el.getContext("2d"); overlay.canvas = el; };
  document.getElementById = id => id === "sky" ? sky : null;
  await import("../src/wallpaper/main.ts");
  await new Promise(resolve => setImmediate(resolve));

  // Keep the timeout and frame separate so either can be interrupted.
  let time = 10_000, timer, frame;
  t.mock.method(Date, "now", () => time);
  t.mock.method(performance, "now", () => time);
  t.mock.method(window, "setTimeout", (fn, delay) => {
    assert.ok(!timer && !frame);
    return timer = { fn, delay };
  });
  t.mock.method(window, "clearTimeout", id => { if (timer === id) timer = null; });
  window.requestAnimationFrame = fn => frame = fn;
  window.cancelAnimationFrame = id => { if (frame === id) frame = null; };
  const queueFrame = () => {
    const { delay, fn } = timer;
    timer = null;
    time += delay;
    fn();
  };
  function draw() {
    queueFrame();
    const fn = frame;
    frame = null;
    fn(++time);
    return overlay.calls.splice(0);
  }
  const studio = defaults();
  const update = async (sample = data, primary = 0) => {
    emit(WALLPAPER_EVENTS.scene, { desktop: desktopFrame(studio, sample), primary, photoPath: null });
    await Promise.resolve();
  };
  const pause = reason => emit(WALLPAPER_EVENTS.pause, { paused: !!reason, reason });
  const hide = hidden => {
    document.hidden = hidden;
    events.dispatchEvent(new Event("visibilitychange"));
  };
  const reduce = matches => {
    motion.matches = matches;
    motion.dispatchEvent(new Event("change"));
  };
  const asleep = () => assert.ok(!timer && !frame);
  const cloud = calls => calls.find(([op, , y]) => op === "translate" && y === 65)?.[1];
  await update();
  const first = cloud(draw());
  assert.ok(timer.delay > 50 && timer.delay < 70);
  const background = sky.ctx.calls.length;
  const second = cloud(draw());
  assert.ok(second < first);
  assert.equal(sky.ctx.calls.length, background);
  for (const reason of ["covered", "fullscreen", "locked", "displayOff", "battery"]) {
    pause(reason);
    asleep();
    time += 60_000;
    await update();
    asleep();
    hide(true);
    pause(null);
    asleep();
    hide(false);
    assert.equal(cloud(draw()), second);
  }
  queueFrame();
  hide(true);
  asleep();
  pause("covered");
  hide(false);
  asleep();
  pause(null);
  assert.equal(cloud(draw()), second);
  assert.ok(cloud(draw()) < second);
  // The animation must neither starve the countdown nor repaint it at 15 fps.
  studio.layouts[0].items = [widget("weather"), widget("focus")];
  studio.timer.end = time + 5000;
  await update();
  const countdown = calls => calls.find(([op, s]) => op === "fillText" && /^\d+:\d\d$/.test(s) && s !== "10:00")?.[1];
  const start = countdown(draw());
  assert.ok(start);
  assert.equal(countdown(draw()), undefined);
  time += 1100;
  const tick = countdown(draw());
  assert.ok(tick && tick !== start);
  time += 5000;
  assert.ok(draw().some(([op, s]) => op === "fillText" && s === "Done"));
  reduce(true);
  assert.equal(cloud(draw()), first);
  assert.ok(timer.delay > 1000);
  reduce(false);
  draw();
  assert.ok(timer.delay < 70);
  await update({ ...data, weather: undefined });
  assert.ok(draw().some(([op, label]) => op === "fillText" && label === "Daylight"));
  assert.ok(timer.delay > 1000);
  // With no weather, every moving detail still shares one cancellable loop.
  studio.layouts[0].items = [widget("moon"), widget("agents"), widget("focus")];
  studio.timer.end = time + 15000;
  const active = { ...data, agents: [{ name: "Codex", status: "Working", phase: "working" }] };
  await update(active);
  draw();
  assert.equal(timer.delay, 100);
  const during = draw();
  assert.ok(during.filter(([op]) => op === "clearRect").length >= 5);
  assert.ok(!during.some(([op]) => op === "fillText"));
  pause("covered");
  asleep();
  time += 20000;
  await update(active);
  asleep();
  pause(null);
  assert.ok(draw().some(([op, text]) => op === "fillText" && text === "Done"));
  queueFrame();
  hide(true);
  asleep();
  reduce(true);
  asleep();
  hide(false);
  draw();
  assert.ok(timer.delay > 1000);
  reduce(false);
  draw();
  assert.equal(timer.delay, 100);
  // The note has no clock tick. Its animation must not redraw the layout.
  studio.note = "Hello";
  studio.layouts[0].items = [widget("note")];
  await update();
  assert.ok(draw().some(([op, text]) => op === "fillText" && text === "Hello"));
  assert.ok(!draw().some(([op]) => op === "fillText"));
  assert.equal(timer.delay, 100);
  studio.layouts[0].items = [widget("tasks")];
  await update();
  draw();
  asleep();
  studio.layouts[0].items = [widget("weather"), widget("moon"), widget("agents")];
  await update(data, 1);
  draw();
  asleep();
});
