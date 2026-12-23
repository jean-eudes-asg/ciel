import assert from "node:assert/strict";
import { test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { Bridge, emitLocal } from "../src/core/bridge.ts";
import { State } from "../src/core/state.ts";
import { Tools } from "../src/tools/store.ts";
import { placeSearch } from "../src/tools/places.ts";

test("new events survive late startup reads of clipboard, controls and timers", async t => {
  const clip = Promise.withResolvers(), timers = Promise.withResolvers(), controls = Promise.withResolvers();
  t.mock.method(Bridge, "clipboardState", () => clip.promise);
  t.mock.method(Bridge, "timersList", () => timers.promise);
  t.mock.method(Bridge, "controlsState", () => controls.promise);
  Tools.start();
  emitLocal("clipboard", { on: true, items: [{ id: "recent" }] });
  emitLocal("timers", [{ id: "new" }]);
  emitLocal("controls", { dnd: true });
  timers.resolve([]);
  clip.resolve({ on: false, items: [] });
  controls.resolve({ dnd: false });
  await Promise.all([clip.promise, timers.promise, controls.promise]);
  assert.equal(Tools.clip.items[0].id, "recent");
  assert.equal(Tools.timers[0].id, "new");
  assert.equal(Tools.controls.dnd, true);
});

test("out-of-order shelf and launcher replies keep the newest lists", async t => {
  for (const [action, read, field] of [["refreshShelf", "shelfList", "shelf"], ["refreshApps", "launcherApps", "apps"]]) {
    const early = Promise.withResolvers(), late = Promise.withResolvers();
    const queue = [early, late];
    t.mock.method(Bridge, read, () => queue.shift().promise);
    const a = Tools[action](), b = Tools[action]();
    late.resolve(["new"]);
    await b;
    early.resolve(["old"]);
    await a;
    assert.deepEqual(Tools[field], ["new"]);
  }
});

test("weather follows coordinates and drops replies and events for forgotten places", async t => {
  const before = State.settings.tools;
  t.after(() => { State.settings.tools = before; Tools.syncWeather(); });
  Tools.start();
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const queue = [first, second];
  const calls = t.mock.method(Bridge, "weatherNow", () => queue.shift().promise);
  const city = { weatherPlace: "Springfield", weatherLat: 39, weatherLon: -89 };
  State.settings.tools = city;
  Tools.syncWeather();
  const old = { place: city.weatherPlace, lat: 39, lon: -89, at: 10 };
  State.settings.tools = { ...city, weatherLat: 44 };
  Tools.syncWeather(city);
  assert.equal(calls.mock.callCount(), 1, "wait for the matching saved location");
  Tools.syncWeather();
  Tools.syncWeather();
  assert.equal(calls.mock.callCount(), 2);
  first.resolve(old);
  await first.promise;
  emitLocal("weather", old);
  assert.equal(Tools.weather, null);
  const current = { ...old, lat: 44, at: 20 };
  emitLocal("weather", current);
  assert.equal(Tools.weather, current);
  State.settings.tools = { ...city, weatherPlace: "" };
  Tools.syncWeather();
  second.resolve(current);
  await second.promise;
  emitLocal("weather", current);
  assert.equal(Tools.weather, null);
});

test("a first forecast failure can be retried without changing place", async t => {
  const before = State.settings.tools;
  t.after(() => { State.settings.tools = before; Tools.syncWeather(); });
  State.settings.tools = { weatherPlace: "Paris", weatherLat: 49, weatherLon: 2 };
  t.mock.method(Bridge, "weatherNow", async force => force ? { place: "Paris", lat: 49, lon: 2, at: 99 } : null);
  Tools.syncWeather();
  await Promise.resolve();
  assert.equal(Tools.weatherFailed, true);
  await Tools.refreshWeather(true);
  assert.equal(Tools.weatherFailed, false);
  assert.equal(Tools.weather.place, "Paris");
});

test("a cleared, superseded or closed city search cannot repopulate the picker", async t => {
  const { root } = installFakeDom();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const input = document.createElement("input");
  input.isConnected = true;
  const results = [];
  const first = Promise.withResolvers();
  const search = t.mock.method(Bridge, "weatherSearch", name => name === "Paris" ? first.promise : Promise.resolve([name]));
  const cancel = placeSearch(input, root(), values => results.push(values));
  const enter = value => { input.value = value; input.fire("input"); };
  enter("Paris");
  t.mock.timers.tick(350);
  enter("L");
  first.resolve(["Paris"]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(results, []);
  enter("Lyon");
  cancel();
  t.mock.timers.tick(350);
  enter("Madrid");
  enter("Berlin");
  t.mock.timers.tick(350);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(results, [["Berlin"]]);
  assert.equal(search.mock.callCount(), 2);
});
