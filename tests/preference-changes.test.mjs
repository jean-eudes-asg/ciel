import { test } from "node:test";
import assert from "node:assert/strict";
import { Bridge, onEvent, receivePreferences } from "../src/core/bridge.ts";
import { DEFAULT_SETTINGS } from "../src/core/state.ts";
import { emit, internals } from "./tauri.mjs";
import { PreferenceWriter, overlayPreferences } from "../src/core/preference-changes.ts";

test("a rejected batch is dropped and the next save writes only its own change", async () => {
  let stored = { sound: true, colors: { a: "red" } };
  const batches = [];
  const errors = [];
  const writer = new PreferenceWriter(stored, async batch => {
    batches.push(batch);
    if (batches.length === 1) throw Error("wrong type");
    stored = overlayPreferences(stored, batch);
  }, error => errors.push(error.message));

  await writer.save({ sound: "invalid", colors: {} });
  const restored = writer.receive(stored);
  assert.deepEqual(restored, { sound: true, colors: { a: "red" } });
  await writer.save({ ...restored, colors: {} });

  assert.deepEqual(errors, ["wrong type"]);
  assert.deepEqual(batches, [
    [{ path: ["sound"], value: "invalid" }, { path: ["colors", "a"], remove: true }],
    [{ path: ["colors", "a"], remove: true }],
  ]);
  assert.deepEqual(stored, { sound: true, colors: {} });
});

test("the saving window rolls back an early snapshot and keeps edits queued meanwhile", async (t) => {
  let stored = structuredClone(DEFAULT_SETTINGS);
  let settings = receivePreferences(stored);
  const batches = [];
  const firstWrite = Promise.withResolvers();
  await onEvent("settings-changed", snapshot => { settings = receivePreferences(snapshot); });
  t.mock.method(internals, "invoke", async (command, { changes }) => {
    assert.equal(command, "save_settings");
    batches.push(changes);
    if (batches.length === 1) await firstWrite.promise;
    stored = overlayPreferences(stored, changes);
  });

  const first = Bridge.saveSettings({ ...settings, soundVolume: "invalid" });
  const second = Bridge.saveSettings({ ...settings, soundVolume: "invalid", soundEnabled: false });
  stored = { ...stored, language: "tr" };
  emit("settings-changed", stored);
  assert.equal(settings.soundVolume, "invalid");
  assert.equal(settings.soundEnabled, false);

  firstWrite.reject(Error("wrong type"));
  await Promise.all([first, second]);
  assert.deepEqual(batches, [[{ path: ["soundVolume"], value: "invalid" }], [{ path: ["soundEnabled"], value: false }]]);
  assert.equal(settings.soundVolume, DEFAULT_SETTINGS.soundVolume);
  assert.equal(settings.soundEnabled, false);
  assert.equal(settings.language, "tr");
  assert.deepEqual(settings, stored);
});

test("saves made while a write is pending retain the later edit", async () => {
  let release;
  const written = [];
  const writer = new PreferenceWriter({ a: 0, b: 0 }, async changes => {
    written.push(changes);
    if (written.length === 1) await new Promise(resolve => { release = resolve; });
  }, () => {});
  const first = writer.save({ a: 1, b: 0 });
  const second = writer.save({ a: 1, b: 2 });
  release();
  await Promise.all([first, second]);
  assert.deepEqual(written, [[{ path: ["a"], value: 1 }], [{ path: ["b"], value: 2 }]]);
});

test("the old floating shape becomes the cloud and preserves its appearance", () => {
  const old = { ...DEFAULT_SETTINGS, islandShape: "floating", cloudShape: "bunny", cloudOpacity: 61,
    pillColors: { floating_cloud: "#ABCDEF" } };
  const next = receivePreferences(old);
  assert.deepEqual(next, { ...old, islandShape: "notch", pet: "cloud" });
  assert.equal(old.islandShape, "floating");
  assert.deepEqual(receivePreferences(next), next);
  assert.equal(DEFAULT_SETTINGS.pet, "");
  assert.deepEqual(DEFAULT_SETTINGS.petOptions, {});
  assert.equal(next.petOpenOnHover, false);
  for (const key of ["petWander", "petMusicMeter", "petFollowsPointer"]) assert.equal(next[key], true);
  const sky = { ...next, islandShape: "sky", pet: "other", petFollowsPointer: false };
  assert.deepEqual(receivePreferences(sky), sky);
});

test("saving a desktop layout reports failure and only patches the studio in the latest settings", async t => {
  const { defaults } = await import("../src/desktop/layout.ts");
  const studio = { ...defaults(), enabled: true };
  const latest = { soundEnabled: false, wallpaper: { lockScreen: true, lat: 42 } };
  let written;
  t.mock.method(internals, "invoke", async (cmd, { changes }) => {
    assert.equal(cmd, "save_settings");
    assert.deepEqual(changes, [{ path: ["wallpaper", "studio"], value: studio }]);
    if (!written) {
      written = latest;
      throw Error("Disk full");
    }
    written = overlayPreferences(written, changes);
  });
  await assert.rejects(Bridge.saveDesktopLayout(studio), /Disk full/);
  await Bridge.saveDesktopLayout(studio);
  assert.deepEqual(written, { ...latest, wallpaper: { ...latest.wallpaper, studio } });
});
