import { test } from "node:test";
import assert from "node:assert/strict";
import { petDom } from "./pet-dom.mjs";
import { PetLife, petWeather } from "../src/core/pet-life.ts";
import { gesture } from "../src/pets/moments.ts";

petDom();
const { pets, portrait } = await import("../src/pets/index.ts");
const { petOptions } = await import("../src/core/pet-options.ts");
const { DEFAULT_SETTINGS } = await import("../src/core/state.ts");

test("a pass is not a stroke, a back and forth reacts once, and hiding cancels the next habit", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let wakes = 0;
  const life = new PetLife(() => wakes++);
  for (const x of [0, 24, 38, 34, 22, 5, 6]) life.stroke(x, 100, 16);
  assert.equal(wakes, 0);
  life.stroke(35, 180, 16);
  assert.equal(wakes, 1);
  assert.equal(life.sample(210, {}, null).kind, "pet");
  assert.equal(life.sample(2500, {}, null), undefined);
  for (let i = 0; i < 30; i++) life.sample(2600 + i, {}, null);
  t.mock.timers.tick(60000);
  assert.equal(wakes, 2);
  assert.equal(life.sample(performance.now(), {}, null).kind, "habit");
  life.sample(performance.now() + 3000, {}, null);
  life.stop();
  t.mock.timers.tick(120000);
  assert.equal(wakes, 2);
});

test("weather changes trigger once and old data, disabled habits and hidden pets stay quiet", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const weather = { at: 100, now: { code: 61, isDay: true, feels: 12 } };
  assert.equal(petWeather(weather, 100).sky, "rain");
  assert.equal(petWeather(weather, 4 * 3600000), null);
  let wakes = 0;
  const life = new PetLife(() => wakes++);
  const sunny = { isDay: true, sky: "clear", feels: 15 };
  life.sample(0, {}, sunny);
  let time = 2000;
  for (const [kind, change] of [["rain", { sky: "rain" }], ["snow", { sky: "snow" }],
    ["cold", { feels: -5 }], ["hot", { feels: 32 }], ["dusk", { isDay: false }], ["dawn", {}]]) {
    const sky = { ...sunny, ...change };
    assert.equal(life.sample(time, {}, sky).kind, kind);
    time += 2000;
    assert.equal(life.sample(time, {}, sky), undefined);
  }
  life.stop();
  life.sample(time, { habits: false }, sunny);
  life.sample(time, { habits: false }, { ...sunny, sky: "rain" });
  t.mock.timers.tick(120000);
  assert.equal(wakes, 6);
});

test("all 13 habits differ, settle at rest and draw every reaction in both pet sizes", async () => {
  const poses = new Set();
  const ctx = document.createElement("canvas").getContext("2d");
  for (const pet of pets) {
    poses.add(JSON.stringify(gesture(pet.id, { kind: "habit", progress: 0.36 })));
    const end = gesture(pet.id, { kind: "habit", progress: 1 });
    assert.ok(Object.values(end).every(v => Math.abs(Number(v)) < 1e-8));
    const options = { ...petOptions(pet, DEFAULT_SETTINGS), accessory: "cozy", eyes: "amber" };
    const art = portrait(pet.id, options, true);
    const drawing = (await pet.load()).create();
    const frame = { now: new Date(), count: 0, attention: "idle", status: "", look: { x: 0, y: 0 },
      bands: [], velocity: { x: 0, y: 0 }, options };
    for (const kind of ["habit", "pet", "tickle", "snow", "rain", "hot", "cold", "dusk", "dawn", "glance"]) {
      const moment = { kind, progress: 0.45 };
      art.draw(ctx, { moment, t: 1 });
      drawing.step(1 / 60, { ...frame, moment });
      assert.equal(drawing.step(1 / 60, { ...frame, reduced: true }), false);
    }
    drawing.dispose?.();
  }
  assert.equal(poses.size, pets.length);
});

test("switching idle animations off cancels a scheduled habit without losing deliberate interactions", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let wakes = 0;
  const life = new PetLife(() => wakes++);
  life.sample(0, { personality: "playful" }, null);
  life.sample(100, { habits: false }, null);
  t.mock.timers.tick(30000);
  assert.equal(wakes, 0);
  life.react("tickle", 30000);
  assert.equal(life.sample(30100, { habits: false }, null).kind, "tickle");
  assert.equal(life.sample(32000, { habits: false }, null), undefined);
  life.sample(32000, { personality: "calm" }, null);
  life.sample(32010, { personality: "playful" }, null);
  t.mock.timers.tick(30000);
  assert.equal(wakes, 2);
  life.stop();
});

test("the pet window names the actual daily pet and follows language and nickname changes", async () => {
  const { PetView } = await import("../src/pet/view.ts");
  const { selectedPet } = await import("../src/pets/index.ts");
  const { t, setLanguage } = await import("../src/i18n/i18n.ts");
  document.getElementById = () => document.createElement("div");
  document.addEventListener = window.addEventListener = () => {};
  window.matchMedia = () => ({ matches: true, addEventListener() {} });
  const view = new PetView();
  const name = () => view.root.getAttribute("aria-label");
  try {
    view.configure({ ...DEFAULT_SETTINGS, pet: "daily" });
    assert.equal(name(), selectedPet("daily").name);
    view.configure({ ...DEFAULT_SETTINGS, pet: "cloud" });
    await setLanguage("fr");
    assert.equal(name(), t("Cloud"));
    view.configure({ ...DEFAULT_SETTINGS, pet: "cloud", petOptions: { cloud: { nickname: "Luna" } } });
    assert.equal(name(), "Luna");
  } finally {
    view.configure(DEFAULT_SETTINGS);
    await setLanguage("en");
  }
});
