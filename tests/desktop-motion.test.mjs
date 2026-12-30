import { test } from "node:test";
import assert from "node:assert/strict";
import { defaults, desktopFrame, widget, widgets } from "../src/desktop/layout.ts";
import { drawWidgets } from "../src/desktop/paint.ts";
import { FakeCanvas, installFakeCanvas } from "./fakecanvas.mjs";

installFakeCanvas();
const now = new Date(2026, 8, 18, 9, 41, 22);
function preview(kind, { surface = "glass", size = 1, live = true, end = +now + 570_000,
  phases = ["working", "asking"], empty = false, date = now } = {}) {
  const studio = defaults();
  studio.layouts[0].items = [{ ...widget(kind), surface, size }];
  studio.timer.end = end;
  studio.timer.remaining = 570;
  if (!empty) {
    studio.tasks = [{ text: "Plans", done: true }];
    studio.note = "Hello";
  }
  const frame = desktopFrame(studio, {
    lat: 0, lon: 0, agenda: empty ? [] : [{ time: "10:00", title: "Next" }],
    agents: empty ? [] : phases.map(phase => ({ phase, status: phase, name: "Test" })),
  });
  const ctx = new FakeCanvas(1300, 770).getContext();
  const animate = drawWidgets(ctx, frame, date, undefined, live);
  const first = ctx.calls.splice(0);
  function draw(seconds, time = +date + seconds * 1000) {
    animate(seconds, time);
    return ctx.calls.splice(0);
  }
  return { animate, first, draw };
}

test("the moving details stay local and leave text and shadows cached", () => {
  for (const kind of Object.keys(widgets).filter(kind => kind !== "weather")) {
    for (const [surface, size] of [["clear", .5], ["glass", 1], ["ink", 1.65]]) {
      const { animate, draw } = preview(kind, { surface, size });
      assert.equal(typeof animate, "function", kind);
      const frame = draw(1.2);
      assert.notDeepEqual(frame, draw(3.1), kind);
      assert.deepEqual(frame, draw(1.2), kind);
      assert.ok(!frame.some(([op]) => ["fillText", "strokeText", "getImageData"].includes(op)), kind);
      assert.equal(frame.filter(([op]) => op === "save").length, frame.filter(([op]) => op === "restore").length);
      assert.ok(frame.flat().every(v => typeof v !== "number" || Number.isFinite(v)));
      const area = frame.filter(([op]) => op === "clearRect").reduce((n, [, , , w, h]) => n + w * h, 0);
      const [, w, h] = widgets[kind];
      assert.ok(area > 0 && area < w * h * size * size * .7, kind);
    }
    assert.equal(preview(kind, { live: false }).animate, undefined);
  }
});

test("the moon phase stays still, the watch sweeps by wall time, and focus sleeps when paused or done", () => {
  const moon = preview("moon");
  assert.ok(moon.first.some(([op, s]) => op === "fillText" && s.endsWith("%")));
  assert.ok(!moon.draw(2).some(([op]) => op === "ellipse"));
  const night = preview("date", { date: new Date(2026, 8, 18, 21, 41) });
  assert.notDeepEqual(night.draw(0), night.draw(1));
  const watch = preview("watch");
  assert.deepEqual(watch.draw(1, 15000), watch.draw(35, 75000));
  assert.notDeepEqual(watch.draw(1, 15000), watch.draw(1, 15500));
  assert.equal(preview("focus", { end: 0 }).animate, undefined);
  assert.equal(preview("focus", { end: +now }).animate, undefined);
  const focus = preview("focus");
  assert.ok(focus.first.some(([op, s]) => op === "fillText" && s === "09:30"));
  assert.ok(focus.draw(1).some(([op, x, y]) => op === "translate" && x === 270 && y < 194));
});

test("working, asking and error indicators are distinct and never move the status text", () => {
  const bars = preview("agents", { phases: ["working"] });
  const strokes = t => bars.draw(t).filter(([op]) => op === "lineTo");
  assert.equal(strokes(1).length, 4);
  assert.notDeepEqual(strokes(1), strokes(2));
  const alert = phase => preview("agents", { phases: [phase] }).draw(1)
    .find(([op, , , r]) => op === "arc" && r > 10 && r < 14);
  assert.ok(alert("asking") && alert("error"));
  assert.notDeepEqual(alert("asking"), alert("error"));
  assert.equal(preview("agents", { phases: ["done"] }).animate, undefined);
  for (const kind of ["agents", "tasks", "note", "agenda"]) {
    assert.equal(preview(kind, { empty: true }).animate, undefined);
  }
});
