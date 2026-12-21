import { test } from "node:test";
import assert from "node:assert/strict";
import { petDom } from "./pet-dom.mjs";
import { FakeCanvas } from "./fakecanvas.mjs";

petDom();
const { pets, selectedPet } = await import("../src/pets/index.ts");
const { petOptions, setPetOption, dailySwitch } = await import("../src/core/pet-options.ts");
const { focusGrowth } = await import("../src/core/pet-focus.ts");
const { DEFAULT_SETTINGS } = await import("../src/core/state.ts");
const { Companion } = await import("../src/pet/draw.ts");
const { Motion } = await import("../src/pet/motion.ts");
const { Personality } = await import("../src/pet/personality.ts");

test("the picker and companion use the same cast and respect None", () => {
  assert.deepEqual(pets.map(p => p.name), [
    "Cloud", "Blob", "Noir", "Lumi", "Boo", "Ember", "Pico", "Yuki", "Mochi", "Orbit", "Inky", "Byte", "Pip",
  ]);
  assert.equal(selectedPet(""), undefined);
  assert.equal(selectedPet("unknown"), undefined);
  for (const pet of pets) assert.equal(selectedPet(pet.id), pet);
});

test("a daily selection stays stable until local midnight and cancels on manual selection", t => {
  const now = new Date(2026, 11, 21, 23, 59, 59, 990);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: now.getTime() });
  const changed = [];
  const schedule = dailySwitch(() => changed.push(selectedPet("daily").id));
  assert.equal(selectedPet("daily"), selectedPet("daily", new Date(2026, 11, 21, 0, 0)));
  schedule(true);
  schedule(true);
  t.mock.timers.tick(9);
  assert.deepEqual(changed, []);
  t.mock.timers.tick(1);
  assert.deepEqual(changed, [selectedPet("daily", new Date(2026, 11, 22)).id]);
  schedule(false);
  t.mock.timers.tick(86400000);
  assert.equal(changed.length, 1);
});

test("outfits, colours and personalities survive switching without changing another pet", () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const cloud = selectedPet("cloud"), noir = selectedPet("noir");
  setPetOption(cloud, settings, "accessory", "hat");
  setPetOption(cloud, settings, "opacity", 76);
  setPetOption(noir, settings, "color", "#32659E");
  setPetOption(noir, settings, "personality", "playful");
  setPetOption(noir, settings, "markings", "stars");
  assert.equal(petOptions(cloud, settings).accessory, "hat");
  assert.equal(petOptions(cloud, settings).personality, "balanced");
  assert.equal(settings.cloudOpacity, 76);
  assert.equal(petOptions(noir, settings).accessory, "none");
  assert.equal(petOptions(noir, settings).color, "#32659E");
  assert.equal(petOptions(noir, settings).personality, "playful");
  assert.equal(petOptions(noir, settings).markings, "stars");
});

test("Mochi grows during focus and holds its progress on pause", () => {
  const timer = { kind: "focus", phase: "focus", due: 2100, focusMs: 2000 };
  assert.equal(focusGrowth([timer], 1100), .5);
  assert.equal(focusGrowth([{ ...timer, due: 0, left: 500 }], 1400), .75);
  assert.equal(focusGrowth([timer], 2200), 1);
  assert.equal(focusGrowth([{ ...timer, phase: "break" }], 1100), 0);
});

test("every pet can walk, perch, sleep and expand its work panel in both motion modes", () => {
  const companion = new Companion();
  const ctx = new FakeCanvas().getContext("2d");
  const motion = new Motion();
  const mood = new Personality();
  const frame = { centre: [100, 100], scale: 1, edge: [0, 1], size: [64, 64], velocity: [0, 0] };
  for (const pet of pets) {
    companion.configure({ ...DEFAULT_SETTINGS, pet: pet.id });
    for (const reduced of [false, true]) {
      for (const pose of [
        { state: "walking", gait: { edge: [0, 1] } },
        { state: "sitting" }, { state: "thrown" }, { state: "carried" }, { state: "rest", rest: "sleep" },
        { state: "rest", size: [340, 420], part: "expand", progress: .5, anchor: [88, 40] },
        { state: "rest", size: [340, 420] },
      ]) {
        mood.settle(pose.rest ?? "awake", 0);
        ctx.calls.length = 0;
        companion.draw(ctx, { ...frame, ...pose }, motion, false, 4000, reduced, mood);
        assert.ok(ctx.calls.some(([op]) => op === "drawImage"), pet.name);
        assert.ok(!ctx.calls.flat().some(Number.isNaN), pet.name);
      }
    }
  }
});
