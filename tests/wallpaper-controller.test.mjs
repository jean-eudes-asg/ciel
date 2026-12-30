// The island's wallpaper controller (src/island/wallpaper.ts) on a fake clock:
// nothing at all while off; stills for every display and the lock screen;
// moods debounced, the lock screen at most every few minutes; a refresh every
// `refreshMinutes` and at a new phase of the day; live mode telling its
// windows; the session and "Apply now" forcing a redraw.

import { test } from "node:test";
import assert from "node:assert/strict";
import { box, defaults, photoBox, widget } from "../src/desktop/layout.ts";
import { islandDeps, TIMING, WallpaperController } from "../src/island/wallpaper.ts";
import { Bridge } from "../src/core/bridge.ts";
import { FakeCanvas } from "./fakecanvas.mjs";
import { calls as ipc, emit, internals } from "./tauri.mjs";

const MIN = 60_000;
const START = new Date(2024, 9, 18, 12, 30);
/** Coordinates whose solar time matches this computer's clock (so 12:30 is day). */
const HERE = { lat: 48, lon: -START.getTimezoneOffset() / 4 };

function harness() {
  let now = START.getTime();
  let nextId = 1;
  const timers = new Map();
  const calls = [];
  let photos = [];
  let failing = false;
  const deps = {
    now: () => new Date(now),
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn, every: ms });
      return id;
    },
    clearInterval: (id) => timers.delete(id),
    sessionLocked: async () => false,
    perMonitor: true,
    monitors: async () => [
      { id: "A", x: 0, y: 0, width: 3440, height: 1440, scale: 1, primary: true },
      { id: "B", x: 3440, y: 0, width: 1920, height: 1080, scale: 1.25, primary: false },
    ],
    setDesktop: async (id) => {
      if (failing) throw new Error("no wallpaper today");
      calls.push(["desktop", id]);
    },
    setLockScreen: async () => calls.push(["lock"]),
    live: async (on) => calls.push(["live", on]),
    emitScene: (scene) => calls.push(["scene", scene.theme, scene.mood, scene.photoPath]),
    photos: async () => photos,
    loadPhoto: async path => ({ path, width: 4000, height: 2000 }),
    render: async (spec, w, h, _t, photo) => {
      calls.push(["render", spec.theme, spec.mood, w, h, spec.lockScreen, photo?.path ?? null]);
      return new Uint8Array(8);
    },
    renderClock: async (w, h, at) => {
      calls.push(["clock", w, h, `${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}`]);
      return new Uint8Array(8);
    },
    log: (m) => calls.push(["log", m]),
  };
  const settle = async () => {
    for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r));
  };
  /** Runs every timer due within `ms`, in order, letting the async work finish. */
  const advance = async (ms) => {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
      if (!next) break;
      const [id, t] = next;
      now = t.at;
      if (t.every) t.at += t.every;
      else timers.delete(id);
      t.fn();
      await settle();
    }
    now = end;
    await settle();
  };
  const take = () => calls.splice(0);
  return {
    deps, calls, timers, advance, settle, take,
    setPhotos: (p) => (photos = p),
    fail: (f) => (failing = f),
  };
}

const renders = (calls) => calls.filter((c) => c[0] === "render");

test("nothing at all while the desktop and the lock screen are off", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  c.update({}, "idle");
  c.update({ live: true, cielSize: 0.3 }, "working");
  c.update({ live: true, cielSize: 0.3 }, "error");
  c.session(true);
  c.applyNow();
  c.liveReady();
  await h.advance(3 * 60 * MIN);
  assert.deepEqual(h.calls, []);
  assert.equal(h.timers.size, 0);
});

test("stills: one picture per display at its size, and the lock screen for the primary one", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  c.update({ desktop: true, lockScreen: true, live: false, ...HERE }, "idle");
  await h.advance(1000);
  const r = renders(h.calls);
  assert.deepEqual(r.map((x) => [x[3], x[4], x[5]]).sort(), [[1920, 1080, false], [3440, 1440, false], [3440, 1440, true]]);
  assert.ok(r.every((x) => x[1] === "clear" && x[2] === "idle"));
  assert.deepEqual(h.calls.filter((x) => x[0] !== "render").map((x) => x.join(":")).sort(), ["desktop:A", "desktop:B", "lock"]);
  assert.equal(h.calls.some((x) => x[0] === "live"), false);
});

test("a mood must settle before stills change; flickers in between draw nothing", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  const prefs = { desktop: true, live: false, ...HERE };
  c.update(prefs, "idle");
  await h.advance(5 * MIN);
  h.take();
  c.update(prefs, "working");
  await h.advance(5_000);
  c.update(prefs, "thinking");
  await h.advance(5_000);
  c.update(prefs, "idle");
  await h.advance(TIMING.stillDebounceMs + 1_000);
  assert.deepEqual(renders(h.take()), [], "back to what is shown: nothing to draw");
  c.update(prefs, "error");
  await h.advance(TIMING.stillDebounceMs - 1_000);
  assert.deepEqual(renders(h.take()), []);
  await h.advance(2_000);
  const r = renders(h.take());
  assert.equal(r.length, 2);
  assert.ok(r.every((x) => x[1] === "storm" && x[2] === "error"));
});

test("the lock screen changes at most every few minutes", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  const prefs = { lockScreen: true, ...HERE };
  c.update(prefs, "idle");
  await h.advance(1_000);
  assert.equal(renders(h.take()).length, 1);
  c.update(prefs, "error");
  await h.advance(TIMING.stillDebounceMs + 1_000);
  assert.deepEqual(renders(h.take()), [], "too soon after the last one");
  await h.advance(TIMING.lockMinGapMs - TIMING.stillDebounceMs);
  const r = renders(h.take());
  assert.equal(r.length, 1);
  assert.deepEqual([r[0][1], r[0][2], r[0][5]], ["storm", "error", true]);
});

test("unlocking brings the lock screen up to date at once", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  const prefs = { lockScreen: true, ...HERE };
  c.update(prefs, "idle");
  await h.advance(1_000);
  h.take();
  c.update(prefs, "finished");
  await h.advance(5_000);
  c.session(false);
  await h.settle();
  const r = renders(h.take());
  assert.equal(r.length, 1);
  assert.equal(r[0][2], "finished");
});

test("the flip clock on the lock screen: drawn as it locks, at each new minute while locked, not while unlocked", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  const prefs = { lockScreen: true, lockStyle: "clock", ...HERE };
  const clocks = () => h.take().filter((x) => x[0] === "clock" || x[0] === "render");
  c.update(prefs, "idle");
  await h.advance(1_000);
  assert.deepEqual(clocks(), [["clock", 3440, 1440, "12:30"]], "drawn once when chosen");

  // Unlocked: neither the minutes nor a mood redraw it.
  c.update(prefs, "error");
  await h.advance(5 * MIN);
  assert.deepEqual(clocks(), []);

  c.session(true);
  await h.settle();
  assert.deepEqual(clocks(), [["clock", 3440, 1440, "12:35"]], "as it locks");
  // Rust's "still locked" in the same minute draws nothing more.
  await h.advance(10_000);
  c.session(true);
  await h.settle();
  assert.deepEqual(clocks(), []);
  await h.advance(2 * MIN);
  assert.deepEqual(clocks(), [["clock", 3440, 1440, "12:36"], ["clock", 3440, 1440, "12:37"]], "each new minute");

  c.session(false);
  await h.settle();
  await h.advance(3 * MIN);
  assert.deepEqual(clocks(), [], "nothing once unlocked");
});

test("a fresh picture every refreshMinutes, and at a new phase of the day", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  c.update({ desktop: true, live: false, refreshMinutes: 15, ...HERE }, "idle");
  await h.advance(1_000);
  h.take();
  await h.advance(14 * MIN);
  assert.equal(renders(h.take()).length, 0);
  await h.advance(2 * MIN);
  assert.equal(renders(h.take()).length, 2, "both displays again after 15 minutes");

  // Rarely refreshed: only the phase changing draws, through the afternoon.
  const g = harness();
  const d = new WallpaperController(g.deps);
  d.update({ desktop: true, live: false, refreshMinutes: 24 * 60, ...HERE }, "idle");
  await g.advance(1_000);
  g.take();
  await g.advance(6 * 60 * MIN);
  const themes = renders(g.take()).map((x) => x[1]);
  assert.ok(themes.length >= 2 && themes.length <= 8, `drawn ${themes.length} times`);
  assert.ok(themes.includes("golden") || themes.includes("sunset"), themes.join(","));
});

test("live: the windows come up and hear the scene; the desktop gets no still", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  const prefs = { desktop: true, live: true, ...HERE };
  c.update(prefs, "idle");
  await h.advance(1_000);
  assert.deepEqual(h.take(), [["live", true], ["scene", "clear", "idle", null]]);
  c.update(prefs, "thinking");
  await h.advance(TIMING.liveDebounceMs - 200);
  assert.deepEqual(h.take(), []);
  await h.advance(400);
  assert.deepEqual(h.take(), [["scene", "cloudy", "thinking", null]]);
  // A window that reloads is told again.
  c.liveReady();
  await h.settle();
  assert.deepEqual(h.take(), [["scene", "cloudy", "thinking", null]]);
  await h.advance(60 * MIN);
  assert.equal(renders(h.take()).length, 0);
});

test("switching from live to still closes the windows and draws stills", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  c.update({ desktop: true, live: true, ...HERE }, "idle");
  await h.advance(1_000);
  h.take();
  c.update({ desktop: true, live: false, ...HERE }, "idle");
  await h.advance(1_000);
  const calls = h.take();
  assert.deepEqual(calls[0], ["live", false]);
  assert.equal(renders(calls).length, 2);
});

test("live where the desktop can't run it (GNOME, X11): the still picture stands in", async () => {
  const h = harness();
  h.deps.live = async (on) => {
    h.calls.push(["live", on]);
    return !on;
  };
  const c = new WallpaperController(h.deps);
  c.update({ desktop: true, live: true, ...HERE }, "idle");
  await h.advance(1_000);
  const calls = h.take();
  assert.deepEqual(calls[0], ["live", true]);
  assert.ok(calls.some((x) => x[0] === "desktop"), JSON.stringify(calls));
  // A new mood redraws the still, without asking for live windows again.
  c.update({ desktop: true, live: true, ...HERE }, "thinking");
  await h.advance(TIMING.stillMinGapMs + 1_000);
  const later = h.take();
  assert.equal(later.some((x) => x[0] === "live"), false);
  assert.ok(later.some((x) => x[0] === "desktop"), JSON.stringify(later));
});

test("turning everything off stops it all", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  c.update({ desktop: true, lockScreen: true, live: true, ...HERE }, "idle");
  await h.advance(1_000);
  h.take();
  c.update({ desktop: false, lockScreen: false, live: true, ...HERE }, "idle");
  assert.deepEqual(h.take(), [["live", false]]);
  assert.equal(h.timers.size, 0);
  await h.advance(60 * MIN);
  assert.deepEqual(h.calls, []);
});

test("Apply now redraws at once, even inside the gaps", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  c.update({ desktop: true, lockScreen: true, live: false, ...HERE }, "idle");
  await h.advance(1_000);
  h.take();
  c.applyNow();
  await h.settle();
  assert.equal(renders(h.take()).length, 3);
});

test("photos: a theme set to photos shows them in turn; none, the drawn sky", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  const prefs = { desktop: true, live: false, sources: { clear: "photos" }, ...HERE };
  c.update(prefs, "idle");
  await h.advance(1_000);
  assert.ok(renders(h.take()).every((x) => x[6] === null), "no photo yet");
  h.setPhotos([{ path: "p1" }, { path: "p2" }]);
  c.applyNow();
  await h.settle();
  const used = new Set(renders(h.take()).map((x) => x[6]));
  assert.equal(used.size, 1);
  assert.ok(used.has("p1") || used.has("p2"));
});

test("a failure is logged, never thrown, and tried again later", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  h.fail(true);
  c.update({ desktop: true, live: false, ...HERE }, "idle");
  await h.advance(1_000);
  assert.ok(h.take().some((x) => x[0] === "log"));
  h.fail(false);
  await h.advance(TIMING.stillMinGapMs + TIMING.tickMs);
  assert.ok(h.take().some((x) => x[0] === "desktop"));
});

test("a PNG goes to Rust as the raw body, the display's id percent-encoded in a header", async () => {
  const png = new Uint8Array([137, 80, 78, 71]);
  const id = "\\\\?\\DISPLAY#DEL40F6#5&2b2f&0&UID4352#{e6f07b5f}";
  await Bridge.wallpaperSetDesktop(id, png);
  const [cmd, body, options] = ipc.at(-1);
  assert.equal(cmd, "wallpaper_set_desktop");
  assert.equal(body, png);
  assert.equal(decodeURIComponent(options.headers.monitorId), id);
  assert.match(options.headers.monitorId, /^[A-Za-z0-9%._~!*'()-]+$/);
  await Bridge.wallpaperSetLockScreen(png);
  assert.equal(ipc.at(-1)[0], "wallpaper_set_lock_screen");
  assert.equal(ipc.at(-1)[1], png);
});

test("a custom desktop keeps its photo and notes off the lock screen and only updates visible clocks", async () => {
  const h = harness(), frames = [];
  h.deps.render = async (s, w, height, time, photo, picture) => {
    frames.push({ lock: s.lockScreen, path: photo?.path ?? null, note: picture?.widgets?.note });
    return new Uint8Array(8);
  };
  const c = new WallpaperController(h.deps);
  const studio = defaults();
  studio.enabled = true;
  studio.note = "Private";
  studio.layouts[0].items = [widget("note"), widget("clock")];
  const prefs = { desktop: true, lockScreen: true, live: false, studio, ...HERE };
  c.update(prefs, "idle");
  await h.advance(1_000);
  const desk = { lock: false, path: "desktop:orion.jpg", note: "Private" };
  assert.deepEqual(frames.filter(f => !f.lock), [desk, { ...desk, note: undefined }]);
  assert.deepEqual(frames.filter(f => f.lock), [{ lock: true, path: null, note: undefined }]);
  frames.length = 0;
  await h.advance(MIN);
  assert.deepEqual(frames, [desk]);
  c.session(true);
  await h.advance(MIN);
  assert.equal(frames.length, 1);
  c.session(false);
  await h.settle();
  assert.equal(frames.length, 2);
  studio.layouts[0].items = [widget("note")];
  c.update({ ...prefs, lockScreen: false }, "idle");
  await h.advance(1_000);
  frames.length = 0;
  await h.advance(2 * MIN);
  assert.deepEqual(frames, []);
  c.stop();
  assert.equal(h.timers.size, 0);
});

test("the opt-in lock background follows the primary crop and never receives widgets", async () => {
  const h = harness(), frames = [];
  const monitors = (await h.deps.monitors()).reverse();
  h.deps.monitors = async () => monitors;
  h.deps.render = async (spec, w, height, _, photo, picture) => {
    if (spec.lockScreen) frames.push({ w, height, path: photo?.path, picture });
    return new Uint8Array(8);
  };
  const c = new WallpaperController(h.deps);
  const studio = { ...defaults(), enabled: true, note: "Private", tasks: [{ text: "Secret", done: false }] };
  const layout = studio.layouts[0];
  layout.span = true;
  layout.items.push(widget("note"), widget("tasks"));
  const prefs = { desktop: true, live: true, lockScreen: true, lockStyle: "desktop", studio, ...HERE };
  c.update(prefs, "idle");
  await h.advance(1000);
  assert.equal(frames.length, 1);
  const [{ w, height, path, picture }] = frames.splice(0);
  assert.deepEqual([w, height, path, picture.index], [3440, 1440, "desktop:orion.jpg", 1]);
  assert.deepEqual(picture.span.screens[1], { x: 0, y: 0, width: 3440, height: 1440 });
  assert.deepEqual(picture.layout, { ...layout, items: [] });
  assert.equal(picture.widgets, undefined);
  assert.doesNotMatch(JSON.stringify(picture), /Private|Secret/);
  studio.note = "Another note";
  c.update({ ...prefs }, "working");
  await h.advance(16 * MIN);
  assert.equal(frames.length, 0, "edits, mood and timer ticks leave a static lock picture alone");
  layout.x = .27;
  c.update({ ...prefs }, "working");
  await h.advance(1000);
  assert.equal(frames.pop().picture.layout.x, .27);
  studio.active = 1;
  c.update({ ...prefs, desktop: false }, "working");
  await h.advance(1000);
  assert.equal(frames.pop().path, "desktop:fornax.jpg");
  monitors[1].width = 2560;
  c.screensChanged();
  await h.advance(1000);
  assert.equal(frames.pop().w, 2560);
  c.applyNow();
  await h.settle();
  assert.equal(frames.length, 1);
  c.stop();
});

test("switching away from a slow lock photo discards its pending render", async () => {
  const h = harness(), pending = Promise.withResolvers();
  h.deps.render = () => pending.promise;
  const c = new WallpaperController(h.deps);
  const prefs = { lockScreen: true, lockStyle: "desktop", studio: { ...defaults(), enabled: true } };
  c.update(prefs, "idle");
  await h.advance(1000);
  c.update({ ...prefs, lockStyle: "clock" }, "idle");
  await h.advance(1000);
  pending.resolve(new Uint8Array(8));
  await h.settle();
  assert.deepEqual(h.take(), [["clock", 3440, 1440, "12:30"], ["lock"]]);
  c.stop();
});

test("a refused lock background reaches Settings and retries until Windows accepts it", async () => {
  const h = harness(), messages = [];
  let attempts = 0;
  h.deps.setLockScreen = async () => { if (!attempts++) throw "Access denied"; };
  h.deps.lockError = message => messages.push(message);
  const c = new WallpaperController(h.deps);
  c.update({ lockScreen: true, lockStyle: "desktop", studio: { ...defaults(), enabled: true }, refreshMinutes: 2 }, "idle");
  await h.advance(1000);
  assert.deepEqual(messages, ["Access denied"]);
  await h.advance(5 * MIN);
  assert.deepEqual(messages, ["Access denied", ""]);
  assert.equal(attempts, 2);
  c.stop();
});

test("Windows paints widgets on the primary and only replaces a changed background elsewhere", async () => {
  const h = harness();
  const screens = (await h.deps.monitors()).reverse();
  h.deps.monitors = async () => screens;
  const studio = { ...defaults(), enabled: true };
  const layout = studio.layouts[0];
  const c = new WallpaperController(h.deps);
  const update = () => c.update({ desktop: true, live: false, studio }, "idle");
  const painted = [];
  h.deps.render = async (_s, w, height, _t, photo, picture) => {
    assert.deepEqual(picture.layout, layout);
    painted.push([w, height, !!picture.widgets, photo?.path]);
    return new Uint8Array(8);
  };
  update();
  await h.advance(1000);
  assert.deepEqual(painted.splice(0), [
    [1920, 1080, false, "desktop:orion.jpg"], [3440, 1440, true, "desktop:orion.jpg"],
  ]);
  h.take();
  await h.advance(MIN);
  assert.deepEqual(painted.splice(0), [[3440, 1440, true, "desktop:orion.jpg"]]);
  assert.deepEqual(h.take(), [["desktop", "A"]]);
  layout.items[0].x = .4;
  update();
  await h.advance(1000);
  assert.deepEqual(h.take(), [["desktop", "A"]]);
  for (const change of [{ dim: .5 }, { zoom: 2 }, { x: .7 }, { y: .8 }, { image: "" }]) {
    Object.assign(layout, change);
    update();
    await h.advance(1000);
    assert.deepEqual(h.take(), [["desktop", "B"], ["desktop", "A"]]);
  }
  painted.length = 0;
  screens[0].width = 1600;
  await h.advance(MIN);
  assert.deepEqual(painted.splice(0), [[1600, 1080, false, undefined], [3440, 1440, true, undefined]]);
  screens[1].primary = false;
  await h.advance(MIN);
  assert.deepEqual(painted.splice(0), [[1600, 1080, true, undefined], [3440, 1440, false, undefined]]);
  await h.advance(MIN);
  assert.deepEqual(painted, [[1600, 1080, true, undefined]]);
  c.stop();
});

test("a static Windows layout picks up a resized screen and a photo downloaded under the same name", async () => {
  const h = harness();
  const screens = await h.deps.monitors();
  h.deps.monitors = async () => screens;
  const load = h.deps.loadPhoto;
  h.deps.loadPhoto = async () => null;
  const c = new WallpaperController(h.deps);
  c.update({ desktop: true, live: false, studio: { ...defaults(), enabled: true, active: 1 } }, "idle");
  await h.advance(1000);
  assert.deepEqual(renders(h.take()).map(r => r[6]), [null, null]);
  c.screensChanged();
  await h.advance(1000);
  assert.deepEqual(h.take(), []);
  screens[1].height = 1200;
  c.screensChanged();
  await h.advance(1000);
  assert.deepEqual(renders(h.take()).map(r => r[4]), [1440, 1200]);
  h.deps.loadPhoto = load;
  c.applyNow();
  await h.settle();
  assert.deepEqual(renders(h.take()).map(r => r[6]), ["desktop:fornax.jpg", "desktop:fornax.jpg"]);
  c.stop();
});

function stillScreens(t, perMonitor) {
  const h = harness();
  const screens = [
    { id: "left", x: -1280, y: -240, width: 1280, height: 1024, scale: 1, primary: false, canSpan: !perMonitor },
    { id: "main", x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, canSpan: !perMonitor },
  ];
  const canvases = [], encoded = [];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  globalThis.OffscreenCanvas = class extends FakeCanvas {
    constructor(w, height) {
      super(w, height);
      canvases.push(this);
    }
    convertToBlob() {
      encoded.push([this.width, this.height]);
      return super.convertToBlob();
    }
  };
  t.after(() => { delete globalThis.OffscreenCanvas; });
  h.deps.perMonitor = perMonitor;
  h.deps.monitors = async () => screens;
  h.deps.render = islandDeps().render;
  const studio = { ...defaults(), enabled: true };
  const layout = studio.layouts[0];
  layout.items = [widget("clock")];
  const c = new WallpaperController(h.deps);
  const update = () => c.update({ desktop: true, live: false, studio }, "idle");
  return { h, c, screens, canvases, encoded, layout, update };
}

test("GNOME spans one PNG, cropping each photo locally and repainting just the primary on a clock tick", async t => {
  const { h, c, canvases, encoded, layout, update } = stillScreens(t, false);
  update();
  await h.advance(1000);
  assert.deepEqual(h.take(), [["desktop", "main"]]);
  assert.deepEqual(encoded.splice(0), [[3200, 1320]]);
  const [span, left, main] = canvases.splice(0);
  assert.deepEqual(span.ctx.calls, [
    ["drawImage", "canvas 1280x1024", 0, 0], ["drawImage", "canvas 1920x1080", 1280, 240],
  ]);
  for (const canvas of [left, main]) {
    const { x, y, w, h } = photoBox(layout, canvas.width, canvas.height, 4000, 2000);
    assert.deepEqual(canvas.ctx.calls.find(([op]) => op === "drawImage"), ["drawImage", "canvas 4000x2000", x, y, w, h]);
    assert.equal(canvas.ctx.calls.some(([op]) => op === "fillText"), canvas === main);
  }
  await h.advance(MIN);
  assert.deepEqual(h.take(), [["desktop", "main"]]);
  assert.deepEqual(encoded, [[3200, 1320]]);
  assert.deepEqual(canvases.map(c => [c.width, c.height]), [[1920, 1080]]);
  assert.equal(span.ctx.calls.length, 3);
  assert.deepEqual(span.ctx.calls.at(-1), ["drawImage", "canvas 1920x1080", 1280, 240]);
  c.stop();
});

test("GNOME frames a single photo across both screens and restores just the primary under the clock", async t => {
  const { h, c, canvases, encoded, layout, update } = stillScreens(t, false);
  Object.assign(layout, { span: true, zoom: 2, x: .7, y: .4, dim: .25 });
  update();
  await h.advance(1000);
  assert.deepEqual(h.take(), [["desktop", "main"]]);
  assert.deepEqual(encoded.splice(0), [[3200, 1320]]);
  const [span, clean] = canvases.splice(0);
  const rect = photoBox(layout, 3200, 1320, 4000, 2000);
  const clock = box(layout.items[0], 1920, 1080);
  assert.deepEqual(span.ctx.calls.slice(0, 3), [
    ["fillRect", 0, 0, 3200, 1320],
    ["drawImage", "canvas 4000x2000", rect.x, rect.y, rect.w, rect.h],
    ["fillRect", 0, 0, 3200, 1320],
  ]);
  assert.deepEqual(clean.ctx.calls, [["drawImage", "canvas 3200x1320", 1280, 240, 1920, 1080, 0, 0, 1920, 1080]]);
  assert.deepEqual(span.ctx.calls.find(([op]) => op === "translate"), ["translate", 1280 + clock.x, 240 + clock.y]);
  span.ctx.calls.length = 0;
  await h.advance(MIN);
  assert.deepEqual(encoded, [[3200, 1320]]);
  assert.equal(canvases.length, 0);
  assert.deepEqual(span.ctx.calls.filter(([op]) => op === "drawImage"), [["drawImage", "canvas 1920x1080", 1280, 240]]);
  assert.ok(span.ctx.calls.some(([op]) => op === "fillText"));
  layout.image = "";
  update();
  await h.advance(1000);
  assert.deepEqual(canvases[0].ctx.calls[0], ["fillRect", 0, 0, 3200, 1320]);
  // Count stars only. The clock face has its own round details.
  const calls = canvases[0].ctx.calls;
  const firstWidget = calls.findIndex(([op]) => op === "translate");
  assert.ok(firstWidget > 0);
  assert.equal(calls.slice(0, firstWidget).filter(([op]) => op === "arc").length, 1300);
  c.stop();
});

test("Windows cuts both PNGs from one background and updates a moved slice without a size change", async t => {
  const { h, c, screens, canvases, encoded, layout, update } = stillScreens(t, true);
  layout.span = true;
  update();
  await h.advance(1000);
  assert.deepEqual(h.take(), [["desktop", "left"], ["desktop", "main"]]);
  assert.deepEqual(encoded.splice(0), [[1280, 1024], [1920, 1080]]);
  const [span, left, main] = canvases.splice(0);
  const rect = photoBox(layout, 3200, 1320, 4000, 2000);
  assert.deepEqual(span.ctx.calls[1], ["drawImage", "canvas 4000x2000", rect.x, rect.y, rect.w, rect.h]);
  assert.deepEqual(left.ctx.calls, [["drawImage", "canvas 3200x1320", 0, 0, 1280, 1024, 0, 0, 1280, 1024]]);
  assert.deepEqual(main.ctx.calls[0], ["drawImage", "canvas 3200x1320", 1280, 240, 1920, 1080, 0, 0, 1920, 1080]);
  assert.ok(main.ctx.calls.some(([op]) => op === "fillText"));
  await h.advance(MIN);
  assert.deepEqual(h.take(), [["desktop", "main"]]);
  assert.deepEqual(encoded.splice(0), [[1920, 1080]]);
  assert.equal(canvases.length, 1);
  assert.deepEqual(canvases.pop().ctx.calls[0], main.ctx.calls[0]);
  screens[0].x = 1920;
  c.screensChanged();
  await h.advance(1000);
  assert.deepEqual(h.take(), [["desktop", "left"], ["desktop", "main"]]);
  assert.deepEqual(canvases[0].ctx.calls[0], ["drawImage", "canvas 3200x1320", 1920, 0, 1280, 1024, 0, 0, 1280, 1024]);
  screens[1].height = 1200;
  c.screensChanged();
  await h.advance(1000);
  assert.deepEqual(h.take(), [["desktop", "left"], ["desktop", "main"]]);
  assert.equal(canvases.at(-2).ctx.calls[0][1], "canvas 3200x1440");
  layout.span = false;
  update();
  await h.advance(1000);
  assert.deepEqual(h.take(), [["desktop", "left"], ["desktop", "main"]]);
  assert.equal(canvases.at(-2).ctx.calls[1][1], "canvas 4000x2000");
  c.stop();
});

test("Linux keeps the primary picture alone for the sky, Plasma and one screen", async () => {
  const h = harness();
  const screens = (await h.deps.monitors()).reverse();
  h.deps.perMonitor = false;
  h.deps.monitors = async () => screens;
  const c = new WallpaperController(h.deps);
  const studio = { ...defaults(), enabled: true };
  studio.layouts[0].span = true;
  for (const [enabled, canSpan] of [[false, true], [true, false], [true, true]]) {
    if (enabled && canSpan) screens.shift();
    for (const m of screens) m.canSpan = canSpan;
    c.update({ desktop: true, live: false, studio: { ...studio, enabled } }, "idle");
    c.applyNow();
    await h.settle();
    assert.deepEqual(renders(h.take()).map(r => r.slice(3, 5)), [[3440, 1440]]);
  }
  c.stop();
});

test("live layouts send one active frame and no stills, then return to the original sky", async () => {
  const h = harness(), scenes = [];
  h.deps.emitScene = scene => scenes.push(scene);
  const screens = (await h.deps.monitors()).reverse();
  h.deps.monitors = async () => screens;
  const c = new WallpaperController(h.deps);
  const studio = { ...defaults(), enabled: true, active: 1, note: "Private" };
  c.update({ desktop: true, live: true, studio }, "idle");
  await h.advance(1_000);
  assert.equal(scenes[0].photoPath, "desktop:fornax.jpg");
  assert.deepEqual(scenes[0].desktop.layout, studio.layouts[1]);
  assert.equal(scenes[0].desktop.note, "");
  assert.equal(scenes[0].primary, 1);
  screens[1].primary = false;
  await h.advance(MIN);
  assert.equal(scenes[1].primary, 0);
  assert.deepEqual(renders(h.take()), []);
  c.update({ desktop: true, live: true }, "idle");
  await h.advance(1_000);
  assert.equal(scenes[2].desktop, undefined);
  assert.equal(scenes[2].photoPath, null);
  c.stop();
});

test("a layout falls back to still snapshots when native live mode is unavailable", async () => {
  const h = harness();
  h.deps.live = async () => false;
  const c = new WallpaperController(h.deps);
  c.update({ desktop: true, live: true, studio: { ...defaults(), enabled: true } }, "idle");
  await h.advance(1_000);
  assert.equal(c.isLive, false);
  assert.deepEqual(renders(h.take()).map(r => r[6]), ["desktop:orion.jpg", "desktop:orion.jpg"]);
  await h.advance(MIN);
  assert.equal(renders(h.take()).length, 1);
  c.stop();
});

test("timed stills check the session even without a lock screen watch", async () => {
  const h = harness();
  let locked = true;
  h.deps.sessionLocked = async () => locked;
  const c = new WallpaperController(h.deps);
  c.update({ desktop: true, live: false, studio: { ...defaults(), enabled: true } }, "idle");
  await h.advance(1000);
  h.take();
  await h.advance(2 * MIN);
  assert.deepEqual(h.take(), []);
  locked = false;
  await h.advance(MIN);
  assert.equal(renders(h.take()).length, 1);
  const pending = Promise.withResolvers();
  h.deps.sessionLocked = () => pending.promise;
  await h.advance(MIN);
  c.stop();
  pending.resolve(false);
  await h.settle();
  assert.deepEqual(h.take(), []);
  assert.equal(h.timers.size, 0);
});

test("an empty display list and a failed static layout retry at the refresh interval until success", async () => {
  const h = harness();
  const c = new WallpaperController(h.deps);
  const monitors = h.deps.monitors;
  h.deps.monitors = async () => [];
  const studio = { ...defaults(), enabled: true, active: 1 };
  c.update({ desktop: true, live: false, studio, refreshMinutes: 2 }, "idle");
  await h.advance(1000);
  assert.equal(renders(h.take()).length, 0);
  h.deps.monitors = monitors;
  h.fail(true);
  await h.advance(MIN);
  assert.deepEqual(h.take(), []);
  await h.advance(MIN);
  assert.equal(renders(h.take()).length, 1);
  h.fail(false);
  await h.advance(2 * MIN);
  assert.equal(h.take().filter(c => c[0] === "desktop").length, 2);
  await h.advance(6 * MIN);
  assert.deepEqual(h.take(), []);
  h.fail(true);
  c.applyNow();
  await h.settle();
  h.take();
  c.update({}, "idle");
  await h.advance(3 * MIN);
  assert.deepEqual(h.take(), []);
  assert.equal(h.timers.size, 0);
});

test("a live window clips by label and repaints a moved screen but ignores widget edits", async t => {
  const { petDom } = await import("./pet-dom.mjs");
  petDom();
  const h = harness();
  const monitors = [
    { id: "main", x: 0, y: 0, width: 1920, height: 1080, primary: true },
    { id: "right", x: 1920, y: 180, width: 1280, height: 900, primary: false },
  ];
  h.deps.monitors = async () => monitors;
  const label = "wallpaper-1";
  internals.metadata = { currentWindow: { label }, currentWebview: { label } };
  const canvas = new FakeCanvas(1280, 900);
  const backgrounds = [];
  window.OffscreenCanvas = class extends FakeCanvas {
    constructor(w, h) {
      super(w, h);
      backgrounds.push(this);
    }
  };
  const events = new EventTarget();
  window.addEventListener = document.addEventListener = events.addEventListener.bind(events);
  document.getElementById = id => id === "sky" ? canvas : null;
  window.innerWidth = canvas.width;
  window.innerHeight = canvas.height;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  window.requestAnimationFrame = fn => setTimeout(() => fn(100), 1);
  window.cancelAnimationFrame = clearTimeout;
  window.createImageBitmap = async () => new FakeCanvas(4000, 2000);
  t.mock.method(Bridge, "wallpaperPhotoBytes", async () => new Uint8Array([1]));
  await import("../src/wallpaper/main.ts");
  await h.settle();
  const scenes = [];
  h.deps.emitScene = scene => {
    scenes.push(scene);
    emit("wallpaper-scene", scene);
  };
  const studio = { ...defaults(), enabled: true };
  const layout = studio.layouts[0];
  layout.span = true;
  const c = new WallpaperController(h.deps);
  const update = () => c.update({ desktop: true, live: true, studio }, "idle");
  const draw = async () => {
    await h.advance(1000);
    t.mock.timers.tick(0);
    t.mock.timers.tick(1);
    return canvas.ctx.calls.splice(0);
  };
  update();
  const rect = photoBox(layout, 3200, 1080, 4000, 2000);
  const calls = await draw();
  assert.equal(scenes[0].primary, 0);
  assert.deepEqual(scenes[0].span.screens[1], { x: 1920, y: 180, width: 1280, height: 900 });
  assert.deepEqual(calls, [["drawImage", "canvas 3200x1080", 1920, 180, 1280, 900, 0, 0, 1280, 900]]);
  assert.deepEqual(backgrounds[0].ctx.calls[1], ["drawImage", "canvas 4000x2000", rect.x, rect.y, rect.w, rect.h]);
  layout.items[0].x = .6;
  update();
  assert.deepEqual(await draw(), []);
  monitors[1].y = 70;
  c.screensChanged();
  assert.deepEqual(await draw(), [["drawImage", "canvas 3200x1080", 1920, 70, 1280, 900, 0, 0, 1280, 900]]);
  layout.span = false;
  update();
  const local = photoBox(layout, 1280, 900, 4000, 2000);
  assert.deepEqual((await draw()).find(([op]) => op === "drawImage"), ["drawImage", "canvas 4000x2000", local.x, local.y, local.w, local.h]);
  c.stop();
});
