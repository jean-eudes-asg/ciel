import assert from "node:assert/strict";
import { test } from "node:test";
import { petDom } from "./pet-dom.mjs";
import { Bridge, emitLocal } from "../src/core/bridge.ts";
import { sent } from "./tauri.mjs";
import { setImmediate as flush } from "node:timers/promises";
import {
  backgroundKey, box, defaults, desktopFrame, photoBox, refreshPeriod, studioPrefs, timeLeft, widget, widgets,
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

test("one picture across screens is opt-in per layout, including older settings", () => {
  const studio = defaults();
  assert.ok(studio.layouts.every(l => l.span === false));
  const key = backgroundKey(studio.layouts[0]);
  studio.layouts[0].span = true;
  delete studio.layouts[1].span;
  studio.layouts[2].span = "true";
  const { layouts } = studioPrefs(JSON.parse(JSON.stringify(studio)));
  assert.deepEqual(layouts.map(l => l.span), [true, false, false, false]);
  assert.notEqual(backgroundKey(layouts[0]), key);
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

test("the timeline finds an afternoon meeting past the three rows shown in list view", async t => {
  const { State } = await import("../src/core/state.ts");
  const { desktopData } = await import("../src/island/desktop-data.ts");
  const { drawWidgets } = await import("../src/desktop/paint.ts");
  const { FakeCanvas } = await import("./fakecanvas.mjs");
  const now = new Date(2026, 4, 18, 12);
  const month = [8, 9, 10, 14].map(hour => {
    const start = new Date(2026, 4, 18, hour).getTime();
    return { start, end: start + 1800000, title: "Meeting " + hour, allDay: false };
  });
  const old = State.integrations;
  t.after(() => { State.integrations = old; });
  State.integrations = { integration_calendar: { data: { month } } };
  const data = desktopData(wallpaperPrefs({}), now);
  const studio = defaults();
  function rows(style) {
    studio.layouts[0].items = [{ ...widget("agenda"), style }];
    const ctx = new FakeCanvas(1920, 1080).getContext();
    drawWidgets(ctx, desktopFrame(studio, data), now);
    return ctx.calls.filter(([op, str]) => op === "fillText" && str.includes("Meeting")).map(([, text]) => text);
  }
  assert.deepEqual(rows(0), ["Meeting 8", "Meeting 9", "Meeting 10"]);
  assert.deepEqual(rows(1), ["14:00   Meeting 14"]);
});

async function editorDom(t) {
  const { root } = petDom();
  const page = new AbortController();
  t.after(() => page.abort());
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const events = new EventTarget();
  document.addEventListener = window.addEventListener = events.addEventListener.bind(events);
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(target) {
      if (target.classList.contains("wallpaper-preview")) this.callback([{ target, isIntersecting: true }]);
    }
    disconnect() {}
  };
  let picker;
  Object.assign(Object.getPrototypeOf(root()), {
    querySelectorAll(selector) { return this.find(selector); },
    showModal() { this.open = true; },
    close() {
      if (!this.open) return;
      this.open = false;
      this.onclose();
      this.fire("close");
    },
    click() { picker = this; },
  });
  const { editDesktop } = await import("../src/desktop/editor.ts");
  const open = (save, studio = defaults()) => editDesktop(studio, 1.6, page.signal, save);
  const hide = hidden => {
    document.hidden = hidden;
    events.dispatchEvent(new Event("visibilitychange"));
  };
  return { open, hide, page, picker: () => picker, focus: () => events.dispatchEvent(new Event("focus")) };
}

const click = (root, name) => root.find("button").find(b => b.textContent === name).fire("click");

test("the editor shows the span per layout and keeps dragged widgets on the offset primary", async t => {
  const { open, focus } = await editorDom(t);
  const monitors = [{ x: 0, y: 0, width: 1920, height: 1080, primary: true }];
  t.mock.method(Bridge, "wallpaperMonitors", async () => monitors);
  const save = t.mock.fn();
  const dialog = open(save);
  const control = () => dialog.querySelector(".switch");
  await flush();
  assert.equal(control(), null);
  monitors.unshift({ x: -1280, y: -240, width: 1280, height: 1024, primary: false });
  focus();
  await flush();
  assert.equal(control().getAttribute("aria-label"), "One picture across screens");
  assert.equal(control().getAttribute("aria-pressed"), "false");
  control().fire("click");
  const stage = dialog.querySelector(".ds-stage");
  assert.deepEqual(stage.find(".ds-screen").map(el => el.style.left), ["0%", "40%"]);
  const canvas = stage.find("canvas")[0];
  assert.deepEqual([canvas.width, canvas.height], [2400, 990]);
  const r = box(defaults().layouts[0].items[0], 1920, 1080);
  const clock = stage.find(".ds-hit")[0];
  assert.equal(clock.style.left, (1280 + r.x) / 3200 * 100 + "%");
  assert.equal(clock.style.top, (240 + r.y) / 1320 * 100 + "%");
  stage.clientWidth = 800;
  clock.onpointerdown({ button: 0, isPrimary: true, target: clock, clientX: 400, clientY: 100, preventDefault() {} });
  clock.onpointermove({ clientX: 0, clientY: 0 });
  clock.onlostpointercapture();
  assert.equal(clock.style.left, (1280 + .045 * 1920) / 3200 * 100 + "%");
  assert.equal(clock.style.top, (240 + .085 * 1080) / 1320 * 100 + "%");
  click(dialog, "Focus");
  assert.equal(control().getAttribute("aria-pressed"), "false");
  assert.equal(stage.find(".ds-screen").length, 0);
  click(dialog, "Work");
  assert.equal(control().getAttribute("aria-pressed"), "true");
  click(dialog, "Preview");
  assert.equal(stage.find(".ds-screen").length, 2);
  assert.equal(stage.find(".ds-hit").length, 0);
  click(dialog, "Save layout");
  await flush();
  const { layouts } = save.mock.calls[0].arguments[0];
  assert.equal(layouts[0].span, true);
  assert.equal(layouts[0].items[0].y, 0);
  assert.equal(layouts[1].span, false);
});

test("the editor retains the draft through a failed write and closes after a successful retry", async t => {
  const { open } = await editorDom(t);
  const first = Promise.withResolvers();
  const save = t.mock.fn(() => save.mock.callCount() ? Promise.resolve() : first.promise);
  const dialog = open(save);
  click(dialog, "Note");
  const note = dialog.find("textarea")[0];
  note.value = "My draft";
  note.oninput();
  click(dialog, "Save layout");
  assert.equal(dialog.open, true);
  first.reject(Error("Disk full"));
  await flush();
  assert.equal(dialog.open, true);
  assert.match(dialog.querySelector(".ds-status").textContent, /Disk full/);
  click(dialog, "Save layout");
  await flush();
  assert.equal(save.mock.calls[1].arguments[0].note, "My draft");
  assert.equal(dialog.open, false);
});

test("both native hide and document hide stop previews and requests without closing the draft", async t => {
  const { open, hide, focus } = await editorDom(t);
  const closed = t.mock.fn();
  window.AudioContext = class {
    createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { return { frequency: {}, connect: node => node, start() {} }; }
    close() { closed(); }
  };
  const dialog = open(null, { ...defaults(), sound: 1 });
  await flush();
  click(dialog, "Soundscape");
  const side = dialog.querySelector(".ds-side");
  const polls = () => sent("plugin:event|emit_to").length;
  for (const [stop, resume] of [[() => emitLocal("settings-hidden"), focus], [() => hide(true), () => hide(false)]]) {
    click(side, "Preview");
    const count = polls();
    stop();
    t.mock.timers.tick(61000);
    assert.equal(polls(), count);
    assert.equal(dialog.open, true);
    resume();
    assert.equal(polls(), count + 1);
  }
  assert.equal(closed.mock.callCount(), 2);
});

test("one folder import copies at most 50 photos and reports the rest", async t => {
  const { open, picker } = await editorDom(t);
  const copy = t.mock.method(Bridge, "importDesktopImage", async f => "user-" + f.name);
  const dialog = open();
  click(dialog, "Add folder");
  picker().files = Array.from({ length: 55 }, (_, i) => ({ name: i + ".JPG", size: 10 }));
  picker().files.push({ name: "big.png", size: 41 * 1024 * 1024 }, { name: "ignore.txt", size: 1 });
  await picker().onchange();
  assert.equal(copy.mock.callCount(), 50);
  assert.match(dialog.querySelector(".ds-status").textContent, /6/);
});

test("photo and city labels follow the language, while the selected zone stays an id", async t => {
  const { open } = await editorDom(t);
  const { setLanguage, t: translate } = await import("../src/i18n/i18n.ts");
  await setLanguage("fr");
  t.after(() => setLanguage("en"));
  const dialog = open();
  const orion = dialog.find("button").find(b => b.dataset.photo === "orion.jpg");
  assert.match(orion.getAttribute("aria-label"), /Nébuleuse/);
  click(dialog, translate("World clock"));
  const selects = dialog.find("select");
  assert.ok(selects.every(el => el.getAttribute("aria-label")));
  const london = selects[0].find("option").find(el => el.textContent === "Londres");
  assert.equal(london.getAttribute("value"), "Europe/London");
});

test("the small preview shows the primary crop only when this desktop can span", async t => {
  const { page } = await editorDom(t);
  const { wallpaperSections } = await import("../src/settings/wallpaper.ts");
  const studio = { ...defaults(), enabled: true };
  Object.assign(studio.layouts[0], { span: true, image: "", items: [] });
  const supported = { desktop: true, lockScreen: true, live: true };
  t.mock.method(Bridge, "wallpaperStatus", async () => ({ supported }));
  const main = { x: 0, y: 0, width: 1920, height: 1080, primary: true, canSpan: false };
  t.mock.method(Bridge, "wallpaperMonitors", async () => [{ ...main, primary: false, x: -1920 }, main]);
  async function crop(live) {
    const [section] = await wallpaperSections({ get: () => ({ studio, live }) }, page.signal);
    t.mock.timers.tick(1);
    const ctx = section.querySelector(".wallpaper-preview").getContext("2d");
    return ctx.calls.find(([op]) => op === "drawImage");
  }
  assert.equal(await crop(false), undefined);
  const live = await crop(true);
  assert.ok(live[2] > 0);
  assert.equal(live[2], live[4], "the right half of the two equal screens");
  main.canSpan = true;
  assert.deepEqual(await crop(false), live);
});

test("the wallpaper preview sleeps behind the editor and warns when GNOME mirrors the desktop", async t => {
  const { page } = await editorDom(t);
  const { wallpaperSections } = await import("../src/settings/wallpaper.ts");
  const { SkyRenderer } = await import("../src/sky/render.ts");
  const paint = t.mock.method(SkyRenderer.prototype, "render", () => {});
  const supported = { desktop: true, live: true, lockScreen: false, lockNeedsExtension: true };
  t.mock.method(Bridge, "wallpaperStatus", async () => ({ supported }));
  const [main] = await wallpaperSections({ get: () => ({}) }, page.signal);
  t.mock.timers.tick(100);
  const count = paint.mock.callCount();
  assert.ok(count > 0);
  click(main, "Edit desktop");
  await flush();
  t.mock.timers.tick(1000);
  assert.equal(paint.mock.callCount(), count);
  document.body.querySelector(".ds-editor").close();
  t.mock.timers.tick(100);
  assert.ok(paint.mock.callCount() > count);
  assert.match(main.textContent, /lock screen shows the desktop picture/);
  supported.lockScreen = true;
  supported.lockNeedsExtension = false;
  const [separate] = await wallpaperSections({ get: () => ({}) }, page.signal);
  assert.match(separate.textContent, /lock screen stays separate/);
});
