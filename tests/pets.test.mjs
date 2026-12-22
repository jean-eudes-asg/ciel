import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { petDom } from "./pet-dom.mjs";

petDom();
const { pets } = await import("../src/pets/index.ts");
const { petOptions } = await import("../src/core/pet-options.ts");
const { DEFAULT_SETTINGS } = await import("../src/core/state.ts");

test("the changelog links the pet guide and explains how to take a pet out", () => {
  const log = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
  const release = log.split(/^## /m).find(entry => entry.includes("Pet of the day"));
  assert.ok(release?.includes("Ctrl+Alt+P"));
  assert.match(release, /\[Adding a pet\]\([^)]*docs\/pets\.md\)/);
});

test("the pet guide covers the frame, cleanup, shared controls and drawing helpers", () => {
  const guide = readFileSync(new URL("../docs/pets.md", import.meta.url), "utf8");
  for (const term of ["growth", "dispose()", "petWidgets", "adorn", "accessory", "personality", "pet window"]) {
    assert.ok(guide.includes(term), term);
  }
});

test("Rust recognizes exactly the registered pet ids", () => {
  const rust = readFileSync(new URL("../src-tauri/src/settings.rs", import.meta.url), "utf8");
  const list = rust.match(/const PET_IDS:\s*&\[&str\]\s*=\s*&\[([^\]]*)\];/);
  assert.ok(list, "missing PET_IDS in settings.rs");
  const ids = JSON.parse("[" + list[1].replace(/,\s*$/, "") + "]");
  assert.deepEqual(ids.sort(), pets.map(pet => pet.id).sort());
});

test("pet ids and option keys are stable, unique and usable in settings", () => {
  assert.ok(pets.some(p => p.id === "cloud"));
  assert.equal(new Set(pets.map(p => p.id)).size, pets.length);
  for (const definition of pets) {
    assert.match(definition.id, /^[a-z][a-z0-9-]*$/);
    assert.ok(definition.size.w > 0 && definition.size.h > 0);
    const options = petOptions(definition, DEFAULT_SETTINGS);
    assert.equal(Object.keys(options).length, definition.options?.length ?? 0);
    for (const control of definition.options ?? []) {
      assert.equal(options[control.key], control.default);
      if (control.type === "choice") assert.ok(Object.hasOwn(control.choices, control.default));
    }
    assert.equal(definition.preview(options).tagName, "CANVAS");
  }
});

for (const definition of pets) {
  test(definition.id + " draws every state and gives the frame loop back", async () => {
    const { create } = await definition.load();
    const pet = create();
    assert.equal(pet.el.nodeType, 1);
    pet.el.dataset.pet = definition.id;
    const still = { x: 0, y: 0 };
    const base = {
      now: new Date(2026, 11, 21, 12, 30), count: 0, notifying: false, weather: null,
      playing: false, bands: [], attention: "idle", status: "", timer: false,
      velocity: still, dragging: false, flying: false, strolling: false, landed: false,
      look: still, hovered: false, reduced: false, options: petOptions(definition, DEFAULT_SETTINGS),
    };
    function settle(changes) {
      const frame = { ...base, ...changes };
      for (let i = 0; i < 300; i++) {
        if (!pet.step(1 / 60, frame)) {
          assert.equal(pet.step(1 / 60, frame), false, "a still frame restarted animation");
          return;
        }
      }
      assert.fail("still animating after five seconds: " + JSON.stringify(changes));
    }

    settle({});
    settle({ count: 8, notifying: true });
    settle({ count: 8 });
    settle({ playing: true, bands: [.1, .6, 1, .5, .7, 1, .5, .3, .1] });
    settle({ playing: true });
    settle({ timer: true });
    settle({ hovered: true, look: { x: .5, y: -.25 } });
    settle({ look: { x: -1, y: 1 } });
    for (const attention of ["working", "thinking", "searching", "approval", "question", "error",
      "finished", "ratelimit", "sleeping", "dizzy"]) {
      settle({ attention, status: "Agent · " + attention });
    }
    for (const sky of ["clear", "partly", "cloudy", "fog", "drizzle", "rain", "snow", "storm"]) {
      for (const isDay of [true, false]) settle({ weather: { sky, isDay } });
    }
    for (const motion of ["dragging", "flying", "strolling"]) {
      const moving = { ...base, [motion]: true, velocity: { x: 350, y: -200 } };
      for (let i = 0; i < 20; i++) pet.step(1 / 60, moving);
      settle({ [motion]: true });
      pet.step(1 / 60, { ...base, landed: motion === "flying" });
      settle({});
      pet.step(1 / 60, moving);
      assert.equal(pet.step(1 / 60, { ...moving, reduced: true }), false);
    }
    settle({ reduced: true, count: 3, playing: true, look: { x: 1, y: -1 } });
    settle({});
  });
}

test("the small flip clock still overrides the shared clock size", () => {
  const css = readFileSync(new URL("../src/pets/cloud/cloud.css", import.meta.url), "utf8");
  assert.match(css, /\.flip-clock\.cloud-clock\s*\{[^}]*--flip-size:\s*18px/);
});
