import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { petDom } from "./pet-dom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

const { root } = petDom();
const hub = root();
document.documentElement.style.removeProperty = () => {};
document.getElementById = () => hub;
document.addEventListener = document.removeEventListener = () => {};
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const events = new EventTarget();
window.addEventListener = events.addEventListener.bind(events);
window.removeEventListener = events.removeEventListener.bind(events);
let modal;
document.querySelector = selector => selector === "dialog:modal" ? modal : null;

function press(key, modifiers = {}) {
  const event = Object.assign(new Event("keydown", { cancelable: true }), { key, ...modifiers });
  events.dispatchEvent(event);
  return event.defaultPrevented;
}
window.ResizeObserver = class { observe() {} disconnect() {} };
window.cancelAnimationFrame = () => {};
Object.getPrototypeOf(hub).removeEventListener = function (type, fn) {
  this.listeners.set(type, this.listeners.get(type).filter(listener => listener !== fn));
};
Object.getPrototypeOf(hub).toggleAttribute = function (key, on) {
  if (on) this.setAttribute(key, "");
  else this.removeAttribute(key);
};
const original = internals.invoke;
internals.invoke = async (cmd, ...args) => cmd === "boot"
  ? { settings: { setupSteps: ["hello"], pet: "noir" }, floatingSupported: true, clicksOutside: true }
  : original(cmd, ...args);
await import("../src/settings/main.ts");
await flush();

async function show(id) {
  emit("hub-page", id);
  await flush();
  return hub.find("main")[0].textContent;
}

test("opening simple settings never reads the keychain, hooks or shortcut report", async () => {
  calls.length = 0;
  assert.match(await show("pets"), /Choose a pet/);
  assert.match(await show("dock"), /Show the dock/);
  const general = await show("general");
  assert.match(general, /Launch at startup/);
  assert.match(general, /Open this window when you open Ciel/);
  assert.doesNotMatch(general, /Reload sounds|Open on hover|Auto-close/);
  assert.match(await show("appearance"), /Open on hover/);
  assert.match(await show("sound"), /Reload sounds/);
  assert.match(await show("notifications"), /Notifications/);
  for (const cmd of ["secret_present", "hooks_status", "agent_hooks_status", "agent_hooks_list", "shortcuts_status"]) {
    assert.equal(sent(cmd).length, 0, cmd);
  }
});

test("switching away from integrations cancels remaining reads and cannot replace the new page", async () => {
  calls.length = 0;
  emit("hub-page", "integrations");
  const text = await show("pets");
  assert.equal(sent("secret_present").length, 1);
  assert.match(text, /Choose a pet/);
  assert.doesNotMatch(text, /Integration token/);
});

test("leaving the shortcut recorder restores global shortcuts even without a keypress or blur", async () => {
  calls.length = 0;
  await show("shortcuts");
  const keycap = hub.find(".keycap").find(el => el.tagName === "BUTTON" && !el.disabled);
  keycap.fire("click");
  assert.deepEqual(sent("shortcuts_suspend"), [{ suspended: true }]);
  await show("dock");
  assert.deepEqual(sent("shortcuts_suspend"), [{ suspended: true }, { suspended: false }]);
});

test("changing a nickname or resetting a pet leaves other pets and global behavior intact", async () => {
  const { petsPage } = await import("../src/settings/pets.ts");
  const { petOptions } = await import("../src/core/pet-options.ts");
  const { selectedPet } = await import("../src/pets/index.ts");
  const { DEFAULT_SETTINGS } = await import("../src/core/state.ts");
  const settings = { ...DEFAULT_SETTINGS, pet: "noir", petWander: false, petOptions: {
    noir: { eyes: "green", accessory: "winter" }, pico: { nickname: "Snowy" },
  } };
  let changes = 0;
  const [gallery, details] = petsPage(() => settings, () => changes++, true);
  const input = details.find("input").find(el => el.getAttribute("aria-label") === "Nickname");
  input.value = "  Luna  ";
  input.onchange();
  assert.equal(settings.petOptions.noir.nickname, "Luna");
  assert.match(gallery.textContent, /Luna/);
  details.querySelector(".pet-reset").firstChild.fire("click");
  const pet = selectedPet("noir");
  assert.deepEqual(petOptions(pet, settings), petOptions(pet, DEFAULT_SETTINGS));
  assert.deepEqual(settings.petOptions.pico, { nickname: "Snowy" });
  assert.equal(settings.petWander, false);
  assert.equal(changes, 2);
});

test("a modal owns the keyboard and postpones all redraws until it closes", async () => {
  await show("sound");
  await show("general");
  const page = () => hub.querySelector(".hub-page");
  const before = page();
  const dialog = modal = new EventTarget();
  try {
    assert.equal(press("ArrowLeft", { altKey: true }), false);
    assert.equal(press("k", { ctrlKey: true }), false);
    emit("hub-page", "dock");
    emit("settings-changed", { soundVolume: 0.07 });
    emit("settings-changed", { soundVolume: 0.08 });
    await flush();
    assert.equal(page(), before);
  } finally {
    modal = null;
    dialog.dispatchEvent(new Event("close"));
  }
  await flush();
  assert.notEqual(page(), before);
  assert.equal(press("ArrowLeft", { altKey: true }), true);
  await flush();
  assert.match(page().textContent, /Reload sounds/);
});

test("leaving a recorder releases Backspace and keeps the next keycap attached", async () => {
  await show("shortcuts");
  const [first, second] = hub.find(".keycap").filter(el => el.tagName === "BUTTON" && !el.disabled);
  calls.length = 0;
  first.fire("click");
  events.dispatchEvent(new Event("pointerdown"));
  // Resuming global shortcuts can report their status before the next click.
  emit("shortcuts-status", { actions: [] });
  assert.ok(hub.find(".keycap").includes(second));
  second.fire("click");
  assert.ok(hub.find(".keycap").includes(second));
  assert.ok(!first.classList.contains("recording"));
  assert.ok(second.classList.contains("recording"));
  second.fire("blur");
  assert.equal(press("Backspace"), false);
  first.fire("click");
  second.fire("click");
  assert.ok(hub.find(".keycap").includes(second));
  events.dispatchEvent(new Event("pointerdown"));
  assert.equal(press("Backspace"), false);
  assert.deepEqual(sent("shortcuts_suspend").map(x => x.suspended), [true, false, true, false, true, false, true, false]);
});
