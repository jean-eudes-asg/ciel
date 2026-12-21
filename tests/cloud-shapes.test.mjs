import { test } from "node:test";
import assert from "node:assert/strict";
import { petDom } from "./pet-dom.mjs";

petDom();
const { petsPage } = await import("../src/settings/pets.ts");
const { CLOUD_SHAPES } = await import("../src/cloud/render-cloud.ts");
const { DEFAULT_SETTINGS } = await import("../src/core/state.ts");
const { pets } = await import("../src/pets/index.ts");
const { petOptions, setPetOption } = await import("../src/core/pet-options.ts");

test("the picker edits the latest snapshot after each save and preserves the island shape", () => {
  let settings = { ...DEFAULT_SETTINGS, islandShape: "sky" };
  const saved = [];
  const [page, details] = petsPage(() => settings, () => {
    saved.push(settings.cloudShape);
    settings = structuredClone(settings);
  }, true);
  const [none, cloud] = page.find("button");
  assert.equal(none.getAttribute("aria-pressed"), "true");
  assert.equal(page.find("canvas").length, pets.length);
  assert.equal(details.children.length, 0);
  cloud.onclick();
  assert.equal(settings.pet, "cloud");
  assert.equal(none.getAttribute("aria-pressed"), "false");
  assert.equal(cloud.getAttribute("aria-pressed"), "true");
  saved.length = 0;
  const picker = details.querySelector(".pet-choices");
  for (const button of picker.children) {
    button.onclick();
    assert.equal(button.getAttribute("aria-pressed"), "true");
    assert.equal(button.find("canvas").length, 1);
  }
  assert.deepEqual(saved, Object.keys(CLOUD_SHAPES));
  const [range] = details.find("input");
  range.valueAsNumber = 45;
  range.onchange();
  assert.equal(settings.cloudOpacity, 45);
  for (const toggle of details.find(".switch")) {
    const hover = toggle.getAttribute("aria-label") === "Open the island on hover";
    assert.equal(toggle.getAttribute("aria-pressed"), String(!hover));
    toggle.fire("click");
    assert.equal(toggle.getAttribute("aria-pressed"), String(hover));
  }
  assert.equal(settings.petOpenOnHover, true);
  assert.equal(settings.openOnHover, false);
  assert.deepEqual([settings.petWander, settings.petFollowsPointer, settings.petMusicMeter], [false, false, false]);
  none.onclick();
  assert.equal(settings.pet, "");
  assert.equal(settings.islandShape, "sky");
  assert.equal(details.children.length, 0);
});

test("layer-shell disables every card and leaves the saved pet alone", () => {
  const settings = { ...DEFAULT_SETTINGS, pet: "cloud" };
  const [page, details] = petsPage(() => settings, () => assert.fail("unexpected save"), false);
  assert.match(page.textContent, /layer-shell/);
  for (const card of page.find("button")) {
    assert.notEqual(card.getAttribute("disabled"), null);
    card.onclick();
  }
  assert.equal(details.children.length, 0);
  assert.equal(settings.pet, "cloud");
});

test("cloud appearance uses the old keys and other pets keep independent options", () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const cloud = pets.find(p => p.id === "cloud");
  const pet = { id: "test", options: [
    { key: "mark", type: "choice", choices: { stripes: "Stripes", spots: "Spots" }, default: "spots" },
    { key: "color", type: "color", default: "#001122" },
    { key: "speed", type: "range", min: 1, max: 4, default: 2 },
    { key: "ears", type: "toggle", default: true },
  ] };
  setPetOption(cloud, settings, "color", "#aabbcc");
  assert.equal(settings.pillColors.floating_cloud, "#AABBCC");
  assert.equal(petOptions(cloud, settings).color, "#AABBCC");
  assert.deepEqual(settings.petOptions, {});
  const original = petOptions(pet, settings);
  assert.deepEqual(original, { mark: "spots", color: "#001122", speed: 2, ears: true });
  for (const [key, value] of Object.entries({ mark: "stripes", color: "#FF1100", speed: 3, ears: false })) {
    setPetOption(pet, settings, key, value);
  }
  assert.deepEqual(petOptions(pet, settings), settings.petOptions.test);
  assert.deepEqual(petOptions({ ...pet, id: "another" }, settings), original);
  settings.petOptions.test = { mark: "constructor", color: "oops", speed: 99, ears: "yes" };
  assert.deepEqual(petOptions(pet, settings), { ...original, speed: 4 });
});

test("a new pet gets controls from its definition without loading its live drawing", () => {
  const other = {
    id: "other", name: "Other", size: { w: 100, h: 120 },
    options: [
      { key: "ears", type: "toggle", label: "Ears", default: true },
      { key: "tail", type: "choice", label: "Tail", choices: { long: "Long", short: "Short" }, default: "long" },
    ],
    preview: () => document.createElement("canvas"),
    load: () => assert.fail("Settings must never load a live pet"),
  };
  pets.push(other);
  try {
    let settings = { ...DEFAULT_SETTINGS, pet: "other", petOptions: { previous: { spots: true } } };
    const [page, details] = petsPage(() => settings, () => { settings = structuredClone(settings); }, true);
    assert.equal(page.find("button").find(b => b.textContent === "Other").getAttribute("aria-pressed"), "true");
    details.querySelector(".switch").fire("click");
    details.querySelector(".pet-choices").lastElementChild.onclick();
    assert.deepEqual(settings.petOptions, { previous: { spots: true }, other: { ears: false, tail: "short" } });
  } finally {
    pets.pop();
  }
});
