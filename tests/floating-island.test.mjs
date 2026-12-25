// Exercise the island's real frame loop, notification card and bridge with
// simulated display geometry. No native windows or audio devices are opened.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { readFileSync } from "node:fs";
import { petDom } from "./pet-dom.mjs";
import { emit, sent } from "./tauri.mjs";

// The upload sequence uses a TS parameter property.
registerHooks({
  load(url, context, next) {
    if (!url.endsWith("/upload/sequence.ts")) return next(url, context);
    const source = stripTypeScriptTypes(readFileSync(new URL(url), "utf8"), { mode: "transform" });
    return { format: "module", source, shortCircuit: true };
  },
});

const { root } = petDom();
const reduced = { matches: false, addEventListener(_, fn) { this.change = fn; } };
window.matchMedia = () => reduced;
window.addEventListener = document.addEventListener = () => {};
window.__TAURI_INTERNALS__.metadata = { currentWindow: { label: "island" }, currentWebview: { label: "island" } };
document.getElementById = () => null;
document.documentElement.style.removeProperty = () => {};
// The live chip builds a static SVG countdown ring.
const createSvg = document.createElementNS;
document.createElementNS = (ns, tag) => {
  const el = createSvg(ns, tag);
  if (tag === "svg") Object.defineProperty(el, "innerHTML", { writable: true });
  return el;
};
Object.assign(Object.getPrototypeOf(root()), {
  value: "", before() {},
  offsetHeight: 0, offsetWidth: 0, offsetTop: 0,
});

const { Island } = await import("../src/island/island.ts");
const { LANGUAGE_CODES, setLanguage, lookup } = await import("../src/i18n/i18n.ts");
const { State } = await import("../src/core/state.ts");
const { Bridge } = await import("../src/core/bridge.ts");
const { pets } = await import("../src/pets/index.ts");
const definition = pets.find(p => p.id === "cloud");
const { Tools } = await import("../src/tools/store.ts");
const { Spotify, SPOTIFY_ID } = await import("../src/core/spotify.ts");
const CLOUD_H = definition.size.h;
const { NOTE_ROOM, panelHeightFor } = await import("../src/core/layout.ts");
// A pet's window keeps room above it for a notification card.
const ROOM_H = panelHeightFor(CLOUD_H + NOTE_ROOM + 24);
const frames = [];
window.requestAnimationFrame = fn => frames.push(fn);
function settle() {
  let now = performance.now();
  // A full leg can take 30 seconds, plus time for the springs to settle.
  for (let i = 0; frames.length && i < 1800; i++) frames.shift()(now += 20);
  assert.equal(frames.length, 0, "the frame loop went to sleep");
}
const primary = { x: 0, y: 0, width: 1920, height: 1080, scale: 1 };
const secondary = { x: 1920, y: 0, width: 3840, height: 2160, scale: 2 };

test("floating island", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(Math, "random", () => 0.5);
  let displays = [primary, secondary];
  t.mock.method(Bridge, "listMonitors", async () => displays.map(bounds => ({ bounds, work: bounds, current: bounds === primary })));
  t.mock.method(Bridge, "desktopInfo", async () => ({ mode: "window", onDesktop: true }));
  const flyOut = t.mock.method(Bridge, "desktopFlyOut", async () => true);
  const island = new Island(root());
  State.settings = { ...State.settings, pet: "cloud" };

  await t.test("startup restores the desktop cloud and checks recap once after boot", async () => {
    island.applySettings();
    await definition.load();
    await island.desktop.init();
    assert.equal(flyOut.mock.callCount(), 0);
    const recap = island.onGreetingDone = t.mock.fn();
    island.launch();
    settle();
    assert.equal(State.mode, "compact");
    assert.equal(island.pet.el.dataset.pet, "cloud");
    assert.equal(island.liveChip.el.dataset.pet, undefined);
    assert.equal(recap.mock.callCount(), 1);
    assert.deepEqual(flyOut.mock.calls.map(c => c.arguments), [[false]]);
  });

  const cloud = island.pet;
  const f = island.floating;
  const pin = island.petBox.querySelector(".pet-pin");
  let overPin = false;
  pin.matches = selector => selector === ":hover" && overPin;
  await t.test("the cloud keeps its shadow and drops when only the display scale changes", () => {
    const shadow = cloud.el.querySelector(".cloud-shadow").getContext("2d");
    const thought = cloud.el.querySelector(".cloud-thought").firstChild;
    const time = cloud.el.querySelector(".cloud-time").firstChild;
    assert.equal(definition.preview(island.options).getAttribute("width"), "112");
    assert.equal(thought.getAttribute("width"), "224");
    assert.notEqual(time, thought);
    for (const [ratio, size] of [[1, "336"], [1.25, "448"], [2, "448"], [1, "336"]]) {
      window.devicePixelRatio = ratio;
      island.ensureRunning();
      settle();
      assert.equal(cloud.body.firstChild.getAttribute("width"), size);
      assert.equal(cloud.el.style.transform, "");
      assert.equal(cloud.el.querySelector(".cloud-thought").firstChild, thought);
      assert.equal(cloud.el.querySelector(".cloud-time").firstChild, time);
      assert.equal(shadow.calls.filter(([name]) => name === "drawImage").length, 1);
    }
    delete window.devicePixelRatio;
  });

  await t.test("a change or stroll replays a breath and blink, an unchanged frame does not", () => {
    const reacting = () => cloud.el.classList.contains("reacting");
    assert.ok(reacting());
    cloud.body.fire("animationend");
    State.notify();
    settle();
    assert.ok(!reacting());
    island.onCursor(-500, -500);
    settle();
    island.onCursor(-800, -800);
    assert.equal(frames.length, 0);
    t.mock.timers.tick(39_999);
    assert.equal(frames.length, 0);
    t.mock.timers.tick(1);
    assert.equal(frames.length, 1);
    settle();
    assert.ok(reacting());
    assert.ok(!f.drifting);
    assert.deepEqual(f.spot, { x: 960, y: 540 });
    cloud.body.fire("animationend");
    const old = Spotify.state;
    const pills = State.settings.activeIntegrations;
    State.settings.activeIntegrations = [SPOTIFY_ID];
    Spotify.state = { ...old, playing: true, track: { id: "track" } };
    State.notify();
    settle();
    assert.ok(reacting());
    cloud.body.fire("animationend");
    emit("music-bands", Array(9).fill(.5));
    settle();
    assert.ok(cloud.pet.classList.contains("metered"));
    assert.ok(!reacting());
    State.settings.petMusicMeter = false;
    State.notify();
    settle();
    assert.ok(!cloud.pet.classList.contains("metered"));
    emit("music-bands", Array(9).fill(.2));
    assert.equal(frames.length, 0);
    Spotify.state = old;
    State.settings.activeIntegrations = pills;
    State.settings.petMusicMeter = true;
    State.notify();
    settle();
    cloud.body.fire("animationend");
    const weather = Tools.weather;
    Tools.weather = { now: { code: 63, isDay: true }, at: Date.now() };
    State.notify();
    settle();
    assert.ok(reacting());
    const icon = cloud.sky.firstChild;
    cloud.body.fire("animationend");
    State.notify();
    settle();
    assert.ok(icon);
    assert.equal(cloud.sky.firstChild, icon);
    assert.ok(!reacting());
    Tools.weather = weather;
  });

  await t.test("sleep, pause, reduced motion and disabling wandering cancel the next stroll", () => {
    for (const [object, key, value] of [[State, "stateOverride", "sleeping"], [State, "paused", true], [reduced, "matches", true],
      [State.settings, "petWander", false]]) {
      const previous = object[key];
      object[key] = value;
      if (object === reduced) reduced.change();
      else State.notify();
      settle();
      assert.equal(f.timer, null);
      t.mock.timers.tick(60_000);
      settle(); // Only the clock advances.
      assert.equal(f.timer, null);
      assert.ok(!f.drifting && !f.ready);
      object[key] = previous;
      State.notify();
      settle();
    }
  });

  await t.test("resume restores the same physical origin on the second display after the wake strip", () => {
    f.spot = { x: 3500, y: 960 };
    island.ensureRunning();
    settle();
    const before = sent("set_island_rect").at(-1);
    assert.deepEqual(before.origin, [2780, 394]);
    State.paused = true;
    island.fsm.forceHidden();
    settle();
    assert.equal(f.timer, null);
    t.mock.timers.tick(60_000);
    assert.equal(frames.length, 0);
    assert.equal(sent("set_collapsed").at(-1).collapsed, true);
    const count = sent("set_island_rect").length;
    State.paused = false;
    island.reveal();
    settle();
    assert.equal(sent("set_collapsed").at(-1).collapsed, false);
    const restored = sent("set_island_rect").slice(count).find(r => r.origin);
    assert.deepEqual(restored.origin, before.origin);
    assert.equal(restored.scale, 2);
    assert.equal(restored.standby, true);
  });

  await t.test("gaze is local at 2x, saturates and stops waking the loop", () => {
    const { x, y, w, h } = island.islandRect();
    const cx = x + w / 2, cy = y + h / 2;
    assert.equal(cx, 360);
    assert.equal(cy, 283);
    island.onCursor(cx + 4000, cy);
    assert.equal(frames.length, 1);
    settle();
    assert.equal(cloud.turn.target, 12);
    assert.equal(cloud.nod.target, 0);
    assert.notEqual(cloud.face.dataset.look, "curious");
    for (let i = 0; i < 100; i++) island.onCursor(cx + 3000 + i, cy + 2);
    assert.equal(frames.length, 0);
    const right = cloud.face.style.transform;
    island.onCursor(cx - 2000, cy - 400);
    settle();
    assert.equal(cloud.turn.target, -12);
    assert.equal(cloud.nod.target, 8);
    assert.notEqual(cloud.face.style.transform, right);
    island.onCursor(cx + 22, cy + 20);
    settle();
    assert.equal(cloud.face.dataset.look, "curious");
    assert.equal(cloud.turn.target, 2);
    assert.equal(cloud.nod.target, -1);
    island.onCursor(cx + 23, cy + 21);
    assert.equal(frames.length, 0);
    island.onCursor(cx + 240, cy);
    settle();
    assert.notEqual(cloud.face.dataset.look, "curious");
    island.setPointerInside(false);
    assert.equal(frames.length, 0);
    assert.equal(cloud.turn.target, 12);
  });

  await t.test("disabled following and reduced motion ignore distant movement", () => {
    for (const [object, key, value] of [[State.settings, "petFollowsPointer", false], [reduced, "matches", true]]) {
      object[key] = value;
      if (object === reduced) reduced.change();
      else island.applySettings();
      settle();
      assert.equal(cloud.turn.target, 0);
      assert.equal(cloud.nod.target, 0);
      island.onCursor(-500, 800);
      island.onCursor(2000, 300);
      assert.equal(frames.length, 0);
      object[key] = !value;
      if (object === reduced) reduced.change();
      else island.applySettings();
      settle();
      assert.equal(cloud.turn.target, 12);
    }
  });

  await t.test("only the pet's own switch opens it after a 320 ms hover", () => {
    const { x, y, w, h } = island.islandRect();
    const enter = () => island.onCursor(x + w / 2, y + h / 2);
    const leave = () => island.onCursor(-500, -500);
    State.settings.openOnHover = true;
    island.applySettings();
    enter();
    t.mock.timers.tick(500);
    assert.equal(State.mode, "compact");
    leave();
    State.settings.openOnHover = false;
    State.settings.petOpenOnHover = true;
    island.applySettings();
    enter();
    t.mock.timers.tick(319);
    assert.equal(State.mode, "compact");
    leave();
    t.mock.timers.tick(1);
    assert.equal(State.mode, "compact");
    enter();
    State.settings.petOpenOnHover = false;
    island.applySettings();
    t.mock.timers.tick(320);
    assert.equal(State.mode, "compact");
    leave();
    State.settings.petOpenOnHover = true;
    island.applySettings();
    enter();
    t.mock.timers.tick(320);
    assert.equal(State.mode, "expanded");
    assert.equal(island.fsm.openedByHover, true);
    island.collapse();
    leave();
    settle();
  });

  await t.test("hovering the pin never opens the island, clicking the pinned pet still does", () => {
    const { x, y, w, h } = island.islandRect();
    assert.equal(State.settings.petOpenOnHover, true);
    assert.equal(pin.title, "Pin");
    assert.equal(pin.getAttribute("aria-pressed"), "false");
    overPin = true;
    pin.fire("mouseenter");
    island.onCursor(x + 16, y + 16);
    t.mock.timers.tick(500);
    assert.equal(State.mode, "compact");
    pin.fire("click");
    assert.equal(pin.title, "Unpin");
    assert.equal(pin.getAttribute("aria-pressed"), "true");
    assert.equal(f.timer, null);
    settle();
    overPin = false;
    island.onCursor(x + w / 2, y + h / 2);
    const el = island.islandEl;
    const press = { isPrimary: true, button: 0, pointerId: 3, timeStamp: 0, target: { closest: () => null },
      clientX: x + w / 2, clientY: y + h / 2, screenX: 1750, screenY: 480, preventDefault() {} };
    el.listeners.get("pointerdown")[0](press);
    el.listeners.get("pointerup")[0]({ ...press, type: "pointerup", timeStamp: 80 });
    assert.equal(State.mode, "expanded");
    island.collapse();
    island.onCursor(-500, -500);
    pin.fire("click");
    assert.equal(f.pinned, false);
    settle();
  });

  await t.test("stroking the island and holding still tickle the pet without opening the panel", () => {
    const el = island.islandEl;
    el.hasPointerCapture = () => false;
    const press = { isPrimary: true, button: 0, pointerId: 3, target: { closest: () => null },
      clientX: 360, clientY: 160, screenX: 1750, screenY: 480, preventDefault() {} };
    const time = performance.now();
    for (const [i, clientX] of [340, 378, 340, 378].entries()) {
      el.listeners.get("pointermove")[0]({ ...press, clientX, buttons: 0, timeStamp: time + i * 42 });
    }
    assert.equal(island.petLife.active?.kind, "pet");
    settle();
    el.listeners.get("pointerdown")[0]({ ...press, timeStamp: time + 3000 });
    el.listeners.get("pointerup")[0]({ ...press, type: "pointerup", timeStamp: time + 3700 });
    assert.equal(island.petLife.active?.kind, "tickle");
    assert.equal(State.mode, "compact");
    settle();
  });

  await t.test("a drag follows the pointer on screen however far the window trails", () => {
    const el = island.islandEl;
    el.hasPointerCapture = () => true;
    window.devicePixelRatio = 2;
    const press = { isPrimary: true, button: 0, pointerId: 1, timeStamp: 0, target: { closest: () => null },
      clientX: 360, clientY: 160, screenX: 1750, screenY: 480, preventDefault() {} };
    island.onCursor(360, 160);
    el.listeners.get("pointerdown")[0](press);
    t.mock.timers.tick(400);
    assert.equal(State.mode, "compact");
    const move = el.listeners.get("pointermove")[0];
    // The window hasn't moved yet, then catches up, the pointer resting at 1770.
    for (const [i, clientX] of [380, 380, 370, 360].entries()) {
      move({ ...press, screenX: 1770, clientX, timeStamp: 40 + i * 16 });
      if (!i) assert.equal(sent("set_island_rect").at(-1).origin[0], 2820);
      frames.shift()?.(performance.now() + i * 16);
      assert.deepEqual(f.spot, { x: 3540, y: 960 });
      island.onCursor(-900, -700);
      assert.deepEqual(island.petLook, { x: 0, y: 0 });
    }
    el.listeners.get("pointerup")[0]({ ...press, type: "pointerup", timeStamp: 400 });
    settle();
    delete window.devicePixelRatio;
    State.settings.petOpenOnHover = false;
    island.applySettings();
  });

  await t.test("a throw ignores the pointer until landing, then resumes following", () => {
    f.start({ pointerId: 4, timeStamp: 0 }, false, f.spot);
    f.move({ pointerId: 4, timeStamp: 40 }, { x: f.spot.x - 60, y: f.spot.y });
    f.release({ pointerId: 4, timeStamp: 45 }, false);
    assert.ok(f.flying);
    island.ensureRunning();
    island.onCursor(5000, 900);
    frames.shift()(performance.now() + 20);
    assert.deepEqual(island.petLook, { x: 0, y: 0 });
    settle();
    assert.ok(!f.flying);
    assert.equal(cloud.turn.target, 12);
  });

  await t.test("losing a secondary refits the page even when the selected screen stays put", async () => {
    displays = [primary];
    await island.refreshScreens();
    settle();
    const rect = sent("set_island_rect").at(-1);
    assert.equal(rect.scale, 1);
    assert.equal(rect.origin[0] + 720, 1920);
    assert.equal(f.spot.x, 1820);
  });

  await t.test("cards inside the kept room move nothing, a taller one grows the window once and keeps the whole card inside", () => {
    const pop = island.notes.pop;
    pop.parentElement.offsetHeight = CLOUD_H;
    pop.offsetWidth = 300;
    assert.equal(island.panelH, ROOM_H);
    const rects = sent("set_island_rect").length;
    const origin = island.origin;
    const heights = sent("set_panel_height").length;
    pop.offsetTop = -80;
    const note = { id: "first", source: "desktop", app: "Mail", title: "Hello", at: 1 };
    emit("notification", note);
    settle();
    pop.offsetTop = -160;
    emit("notification", { ...note, id: "second", body: "A taller message" });
    settle();
    assert.equal(sent("set_panel_height").length, heights);
    assert.ok(sent("set_island_rect").length > rects);
    assert.deepEqual(island.origin, origin);
    pop.offsetTop = -215;
    emit("notification-update", { id: "second", title: "Hello", body: "More lines" });
    settle();
    const { height } = sent("set_panel_height").at(-1);
    assert.equal(height, CLOUD_H + 215 + 32);
    const { y, h } = island.pushedRect;
    assert.ok(y >= 0 && y + h <= height);
    t.mock.timers.tick(21_000);
    settle();
    assert.equal(island.panelH, height);
    assert.equal(sent("set_panel_height").at(-1).height, height);
  });

  await t.test("a walking pet's window shrinks only once it stands still", () => {
    const rest = panelHeightFor(CLOUD_H + island.noteRoom + 24);
    island.syncPanel(CLOUD_H + 600, false);
    const grown = island.panelH;
    assert.ok(grown > rest);
    const count = sent("set_panel_height").length;
    f.drift = { from: f.spot, to: f.spot, elapsed: 0, last: 0, phase: 0, duration: 1000 };
    island.syncPanel(CLOUD_H, true);
    assert.equal(island.panelH, grown);
    assert.equal(sent("set_panel_height").length, count);
    f.drift = null;
    island.syncPanel(CLOUD_H, true);
    assert.equal(sent("set_panel_height").at(-1).height, rest);
  });

  await t.test("a stroll waits for the pointer and notification card without a fresh countdown", () => {
    const start = f.spot;
    const timer = f.timer;
    const { x, y, w, h } = island.islandRect();
    island.onCursor(x + w / 2, y + h / 2);
    settle();
    assert.equal(f.timer, timer);
    t.mock.timers.tick(40_000);
    settle();
    assert.ok(f.ready && !f.drifting);
    emit("notification", { id: "pause", source: "desktop", app: "Mail", title: "Hello", at: 1 });
    settle();
    // On the card, which hangs off the pet: off the island, and moving.
    const { pop } = island.notes;
    pop.getBoundingClientRect = () => ({ left: -600, top: -600, right: -400, bottom: -400, width: 200, height: 200 });
    t.after(() => delete pop.getBoundingClientRect);
    pop.fire("mouseenter", { screenX: 5, screenY: 5 });
    pop.fire("mousemove", { screenX: 6, screenY: 5 });
    island.onCursor(-500, -500);
    settle();
    assert.ok(island.notes.hovered);
    t.mock.timers.tick(60_000);
    settle();
    assert.equal(f.timer, null);
    assert.deepEqual(f.spot, start);
    island.notes.pop.fire("mouseleave");
    settle();
    assert.deepEqual(f.spot, { x: 960, y: 540 });
  });

  await t.test("a file drag keeps the original deadline even while the island is expanded", () => {
    const start = f.spot;
    const timer = f.timer;
    t.mock.timers.tick(30_000);
    island.onDragDrop({ type: "enter" });
    frames.shift()(performance.now() + 20);
    assert.equal(State.mode, "expanded");
    assert.equal(f.timer, timer);
    t.mock.timers.tick(10_000);
    frames.shift()(performance.now() + 40);
    assert.ok(f.ready && !f.drifting);
    island.onDragDrop({ type: "leave" });
    frames.shift()(performance.now() + 60);
    assert.deepEqual(f.spot, start);
    island.collapse();
    settle();
    assert.notDeepEqual(f.spot, start);
  });

  await t.test("the header face opens Ciel home and follows the interface language", async () => {
    const { el } = island.header;
    const actions = el.querySelector(".header-actions");
    const [plans, companion, face] = actions.children;
    assert.equal(actions.children.length, 3);
    assert.equal(companion.getAttribute("aria-label"), "Show the pet");
    companion.fire("click");
    assert.equal(sent("pet_toggle").length, 1);
    assert.ok(plans.classList.contains("plan-pills"));
    for (const lang of LANGUAGE_CODES) {
      await setLanguage(lang);
      const label = lang === "en" ? "Open Ciel" : lookup("Open Ciel", lang);
      assert.equal(face.getAttribute("title"), label);
      assert.equal(face.getAttribute("aria-label"), label);
    }
    await setLanguage("en");
    const icon = face.firstChild;
    assert.equal(icon.getAttribute("width"), "16");
    assert.equal(icon.getAttribute("height"), "16");
    assert.equal(icon.firstChild.getAttribute("stroke"), "currentColor");
    face.fire("click");
    assert.deepEqual(sent("open_settings_window").at(-1), { page: "home" });
    assert.ok(island.views.get("settings").el.querySelector(".switch"));
  });

  await t.test("the clock needs its own width plus 12px between tabs and actions", () => {
    const slot = island.header.el.querySelector(".header-clock");
    slot.firstChild.offsetWidth = 36;
    slot.clientWidth = 47;
    island.header.sync();
    assert.ok(slot.classList.contains("tight"));
    slot.clientWidth = 48;
    island.header.sync();
    assert.ok(!slot.classList.contains("tight"));
  });

  await t.test("pressing the pin catches a throw before the click", () => {
    f.start({ pointerId: 5, timeStamp: 0 }, false, f.spot);
    f.move({ pointerId: 5, timeStamp: 50 }, { x: f.spot.x + 80, y: f.spot.y + 40 });
    f.release({ pointerId: 5, timeStamp: 55 }, false);
    assert.ok(f.flying);
    const caught = f.spot;
    pin.listeners.get("pointerdown")[0]({ isPrimary: true, button: 0 });
    assert.ok(!f.flying && !f.pinned);
    pin.fire("click");
    settle();
    assert.ok(f.pinned);
    assert.deepEqual(f.spot, caught);
    assert.equal(f.timer, null);
    pin.fire("click");
  });

  await t.test("cards slide in at both edges without moving a pin on a 2x display", async () => {
    displays = [primary, secondary];
    await island.refreshScreens();
    const pop = island.notes.pop;
    Object.defineProperty(pop, "offsetTop", { configurable: true, get() {
      return this.classList.contains("below-pin") ? CLOUD_H + 5 : -this.offsetHeight - 5;
    } });
    pop.offsetWidth = 300;
    pop.parentElement.offsetHeight = CLOUD_H;
    for (const [x, y, below] of [[5560, 400, true], [2120, 1500, false]]) {
      f.spot = { x, y };
      pin.fire("click");
      settle();
      const origin = island.origin;
      const height = island.panelH;
      const check = () => {
        const pet = island.islandRect();
        assert.equal(island.originScale, 2);
        assert.equal(island.origin[0] + (pet.x + pet.w / 2) * 2, x);
        assert.equal(island.origin[1] + (pet.y + pet.h / 2) * 2, y);
        const box = island.pushedRect;
        assert.ok(box.y >= 0 && box.y + box.h <= island.panelH);
        assert.ok(box.x >= 0 && box.x + box.w <= 720);
        assert.equal(box.y, below ? pet.y : pet.y + pop.offsetTop);
        assert.equal(box.h, CLOUD_H + 5 + pop.offsetHeight);
        assert.equal(pop.classList.contains("below-pin"), below);
        assert.ok(pop.style.left);
      };
      pop.offsetHeight = 155;
      emit("notification", { id: "pinned", source: "desktop", app: "Mail", title: "Hello", at: 1 });
      settle();
      check();
      assert.deepEqual(island.origin, origin);
      assert.equal(island.panelH, height);
      pop.offsetHeight = 240;
      emit("notification-update", { id: "pinned", body: "Taller card" });
      settle();
      check();
      const grown = island.origin;
      t.mock.timers.tick(21_000);
      settle();
      assert.deepEqual(island.origin, grown);
      assert.ok(!pop.classList.contains("below-pin"));
      assert.equal(pop.style.left, "");
      pin.fire("click");
    }
    delete pop.offsetTop;
  });

  await t.test("a tall card scrolls within the short shared edge of two displays", () => {
    const pop = island.notes.pop;
    f.spot = { x: 1925, y: 500 };
    pin.fire("click");
    settle();
    const before = island.origin;
    const pet = island.islandRect();
    assert.equal(before[0] + (pet.x + pet.w / 2) * 2, 1925);
    assert.equal(before[1] + (pet.y + pet.h / 2) * 2, 500);
    pop.offsetTop = -330;
    emit("notification", { id: "seam", source: "desktop", app: "Mail", title: "Hello", at: 1 });
    settle();
    assert.ok(pop.classList.contains("below-pin"));
    assert.equal(pop.style.overflowY, "auto");
    assert.equal(parseFloat(pop.style.maxHeight) + 5, f.pinRoom);
    assert.deepEqual(island.islandRect(), pet);
    const { y, h } = island.pushedRect;
    assert.ok(y + h <= island.panelH);
    assert.ok(island.origin[1] + island.panelH * 2 <= primary.height);
    t.mock.timers.tick(21_000);
    settle();
    assert.equal(pop.style.maxHeight, "");
    assert.deepEqual(island.origin, before);
    pin.fire("click");
  });

  await t.test("the island mounts the same pin outside another pet's drawing", async () => {
    const el = root();
    const other = { id: "stub", size: { w: 90, h: 120 },
      load: async () => ({ create: () => ({ el, step: () => false }) }) };
    pets.push(other);
    try {
      State.settings.pet = other.id;
      island.applySettings();
      await Promise.resolve();
      settle();
      assert.equal(island.pet.el, el);
      assert.equal(el.querySelector(".pet-pin"), null);
      assert.equal(island.petBox.querySelector(".pet-pin"), pin);
      pin.fire("click");
      settle();
      assert.equal(island.floating.pinned, true);
      assert.equal(pin.getAttribute("aria-pressed"), "true");
      assert.equal(island.floating.timer, null);
      pin.fire("click");
    } finally {
      pets.pop();
      State.settings.pet = "cloud";
      island.applySettings();
      await Promise.resolve();
      settle();
    }
  });

  await t.test("switching pets while a module loads keeps the latest drawing and size", async () => {
    const pending = Promise.withResolvers();
    const other = { id: "other", size: { w: 90, h: 120 }, load: () => pending.promise };
    pets.push(other);
    try {
      State.settings.pet = "other";
      island.applySettings();
      settle();
      assert.equal(island.islandRect().w, 90);
      assert.equal(island.islandRect().h, 120);
      State.settings.pet = "cloud";
      island.applySettings();
      pending.resolve({ create: () => assert.fail("stale pet mounted") });
      await pending.promise;
      settle();
      assert.equal(island.pet, cloud);
      assert.equal(island.islandRect().h, CLOUD_H);
      assert.equal(island.liveChip.el.parentElement, island.petBox);
    } finally {
      pets.pop();
    }
  });

  await t.test("detaching leaves one regular island and returning restores the pinned pet", async () => {
    const store = new Map();
    const previous = globalThis.localStorage;
    globalThis.localStorage = { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) };
    try {
      State.settings.pet = "noir";
      island.applySettings();
      await pets.find(p => p.id === "noir").load();
      await island.refreshScreens();
      settle();
      pin.fire("click");
      settle();
      assert.equal(island.floating.pinned, true);
      const spot = { ...island.floating.spot };
      const drawing = island.pet;
      State.petVisible = true;
      island.applySettings();
      // The regular island continues to breathe while the pet is away.
      frames.shift()(performance.now());
      assert.equal(island.islandEl.dataset.shape, "notch");
      assert.equal(island.floating, null);
      assert.equal(island.pet, undefined);
      State.petVisible = false;
      island.applySettings();
      await island.refreshScreens();
      settle();
      assert.equal(island.pet === drawing, true);
      assert.equal(island.floating.pinned, true);
      assert.deepEqual(island.floating.spot, spot);
    } finally {
      State.petVisible = false;
      State.settings.pet = "cloud";
      globalThis.localStorage = previous;
      island.applySettings();
      await island.refreshScreens();
      settle();
    }
  });

  await t.test("the selected island shape returns when the pet is turned off", () => {
    State.settings.islandShape = "sky";
    State.settings.openOnHover = true;
    island.applySettings();
    assert.equal(island.fsm.openOnHover, false);
    assert.equal(island.sky, false);
    assert.equal(island.islandEl.dataset.shape, "floating");
    State.settings.pet = "";
    island.applySettings();
    assert.equal(island.sky, true);
    assert.equal(island.fsm.openOnHover, true);
    assert.equal(island.islandEl.dataset.shape, "sky");
    assert.equal(island.floating, null);
    State.settings.islandShape = "notch";
    State.settings.pet = "cloud";
    island.applySettings();
  });

  await t.test("an unknown pet stays saved while the island uses its normal shape", () => {
    State.settings.pet = "future-pet";
    island.applySettings();
    assert.equal(island.islandEl.dataset.shape, "notch");
    assert.equal(island.floating, null);
    assert.equal(island.pet, undefined);
    assert.equal(State.settings.pet, "future-pet");
    island.header.sync();
    const toggle = island.header.el.querySelector(".header-actions").children.at(-2);
    assert.equal(toggle.hidden, true);
    State.settings.pet = "cloud";
    island.applySettings();
    island.header.sync();
    assert.equal(toggle.hidden, false);
  });

  await t.test("layer-shell falls back to the notch without overwriting the saved shape", () => {
    island.floatingSupported = false;
    island.applySettings();
    assert.equal(island.islandEl.dataset.shape, "notch");
    assert.equal(island.floating, null);
    assert.equal(island.fsm.openOnHover, true);
    assert.equal(State.settings.islandShape, "notch");
    assert.equal(State.settings.pet, "cloud");
  });
});
