import assert from "node:assert/strict";
import { test } from "node:test";
import {
  box, defaults, desktopFrame, photoBox, refreshPeriod, studioPrefs, timeLeft, widget, widgets,
} from "../src/desktop/layout.ts";
import { wallpaperPrefs } from "../src/sky/prefs.ts";

test("a desktop stays opt-in, and edited layouts survive a settings round trip", () => {
  assert.equal(wallpaperPrefs({}).studio, undefined);
  assert.equal(defaults().enabled, false);
  const s = defaults();
  s.enabled = true;
  s.active = s.layouts.push({ ...s.layouts[2], name: "Writing", image: "user-011-photo.png" }) - 1;
  s.tasks.push({ text: "Draft", done: true });
  const loaded = wallpaperPrefs(JSON.parse(JSON.stringify({ studio: s })));
  assert.equal(loaded.desktop, false);
  assert.deepEqual(loaded.studio, s);
  loaded.studio.layouts[4].items[0].x = 1;
  assert.equal(loaded.studio.layouts[2].items[0].x, 0);
});

test("damaged preferences cannot add files, CSS, unknown widgets or invalid time zones", () => {
  const s = studioPrefs({
    active: 999, zone: "Nowhere", enabled: "yes", layouts: [{ image: "../file.jpg", zoom: Infinity,
      items: [null, { kind: "constructor" }, { kind: "clock" },
        { kind: "clock", x: -10, y: 9, size: 100, opacity: -3, accent: "url(x)" }] }],
    tasks: Array(12).fill({ text: "a".repeat(200), done: "no" }),
  });
  assert.equal(s.active, 3);
  assert.equal(s.enabled, false);
  assert.equal(s.zone, "");
  assert.equal(s.layouts[0].image, "");
  assert.equal(s.layouts[0].zoom, 1);
  assert.deepEqual(s.layouts[0].items, [{ ...widget("clock", 0, 1), size: 2.2, opacity: .3 }]);
  assert.equal(s.tasks.length, 5);
  assert.deepEqual(s.tasks[0], { text: "a".repeat(72), done: false });
});

test("widget anchors stay inside monitor margins, even on portrait and ultrawide displays", () => {
  for (const [w, h] of [[1920, 1080], [5120, 1440], [1080, 1920]]) {
    for (const kind of Object.keys(widgets)) {
      const r = box({ ...widget(kind, 1, 1), size: 2.2 }, w, h);
      assert.ok(r.x >= .045 * w - .001 && r.y >= .085 * h - .001, kind);
      assert.ok(Math.abs(r.x + r.w - .955 * w) < .001, kind);
      assert.ok(Math.abs(r.y + r.h - .915 * h) < .001, kind);
    }
  }
});

test("photo framing preserves aspect ratio and pan never exposes a gap in fill mode", () => {
  assert.deepEqual(photoBox({ zoom: 0 }, 1920, 1080, 4000, 4000), { x: 420, y: 0, w: 1080, h: 1080 });
  assert.deepEqual(photoBox({ zoom: 2, x: 1, y: 0 }, 1920, 1080, 4000, 4000),
    { x: -1920, y: 0, w: 3840, h: 3840 });
});

test("focus uses elapsed time, stops on expiry and leaves static cards asleep", () => {
  const s = defaults();
  const focus = s.layouts[1];
  const timer = { minutes: 1, end: 62000, remaining: 60 };
  assert.equal(refreshPeriod(s.layouts[0], timer, 1000), 60_000);
  assert.equal(refreshPeriod(focus, timer, 1000), 1000);
  assert.equal(timeLeft(timer, 1000), 60);
  assert.equal(timeLeft(timer, 61005), 1);
  assert.equal(timeLeft(timer, 65000), 0);
  assert.equal(refreshPeriod(focus, timer, 65000), 0);
  assert.equal(timeLeft({ ...timer, remaining: 8, end: 0 }, 99999), 8);
});

test("only widgets in the active layout receive private content", () => {
  const s = defaults();
  s.note = "Private";
  s.tasks.push({ text: "Draft", done: true });
  const data = { agenda: [{ time: "10:00", title: "Call" }], agents: [{ name: "Codex", status: "Working" }],
    lat: 0, lon: 0, weather: { place: "London", temperature: "9°C" } };
  const work = desktopFrame(s, data);
  assert.deepEqual(work.data, data);
  assert.equal(work.note, "");
  assert.deepEqual(work.tasks, []);
  s.active = 3;
  const night = desktopFrame(s, data);
  assert.equal(night.note, "Private");
  assert.deepEqual(night.tasks, s.tasks);
  assert.deepEqual(night.data.agenda, []);
  assert.deepEqual(night.data.agents, []);
  assert.equal(night.data.weather, undefined);
});
