import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { emit } from "./tauri.mjs";
import { Bridge } from "../src/core/bridge.ts";
import { State } from "../src/core/state.ts";
import { tl } from "../src/i18n/i18n.ts";
import { buildClipboard } from "../src/tools/clipboard.ts";
import { buildControls } from "../src/tools/controls.ts";
import { buildShelf } from "../src/tools/shelf.ts";
import { Tools, onShelfChanged } from "../src/tools/store.ts";
import { toolSlider } from "../src/tools/ui.ts";

const actions = { blip() {} };
const files = Array.from({ length: 50 }, (_, i) => ({
  path: "/inbox/" + i, name: i + ".txt", at: i, size: i,
}));

function dispatch(el, type, props) {
  const e = { type, target: el, currentTarget: el, preventDefault() {}, ...props };
  for (const listener of el.listeners.get(type) ?? []) listener(e);
}

test("Shelf keeps selected tiles through paging and opens the right file", t => {
  installFakeDom();
  Tools.shelf = files;
  const open = t.mock.method(Bridge, "shelfOpen", async () => true);
  const copy = t.mock.method(Bridge, "shelfCopy", async () => true);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const panel = buildShelf(actions);
  panel.sync();
  const first = panel.el.querySelector(".shelf-pick");
  first.fire("click");
  panel.sync();
  assert.equal(first, panel.el.querySelector(".shelf-pick"));
  assert.equal(first.getAttribute("aria-pressed"), "true");
  assert.equal(panel.el.find(".shelf-pick").length, 24);
  panel.el.querySelector(".shelf-more").fire("click");
  panel.el.querySelector(".shelf-more").fire("click");
  assert.equal(panel.el.querySelector(".shelf-more"), null);
  const picks = panel.el.find(".shelf-pick");
  assert.equal(picks.length, files.length);
  assert.equal(first, picks[0]);
  const last = picks.at(-1);
  last.fire("click");
  panel.el.querySelector(".tool-link").fire("click");
  assert.deepEqual(copy.mock.calls[0].arguments[0], [files[0].path, files.at(-1).path]);
  dispatch(last, "keydown", { key: "Enter" });
  first.fire("dblclick");
  assert.deepEqual(open.mock.calls.map(c => c.arguments[0]), [files.at(-1).path, files[0].path]);
});

test("a repeated Remove while a selection is pending cannot remove the whole Shelf", async t => {
  installFakeDom();
  Tools.shelf = files;
  const request = Promise.withResolvers();
  const remove = t.mock.method(Bridge, "shelfRemove", () => request.promise);
  t.mock.method(Bridge, "shelfList", async () => files.slice(1));
  const panel = buildShelf(actions);
  panel.sync();
  panel.el.querySelector(".shelf-pick").fire("click");
  const button = panel.el.querySelector(".shelf-head").find(".tool-link")[1];
  button.fire("click");
  button.fire("click");
  assert.equal(button.disabled, true);
  assert.deepEqual(remove.mock.calls.map(c => c.arguments[0]), [[files[0].path]]);
  request.resolve(1);
  await new Promise(resolve => setImmediate(resolve));
  panel.sync();
  assert.equal(button.disabled, true);
  assert.equal(panel.el.querySelector(".tool-count").textContent, "49");
});

test("a burst of shelf changes requests one refresh", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const refresh = t.mock.fn();
  await onShelfChanged(refresh);
  for (let i = 0; i < 32; i++) emit("shelf-changed");
  t.mock.timers.tick(100);
  assert.equal(refresh.mock.callCount(), 1);
});

function clipboard(items) {
  installFakeDom();
  State.settings.tools = { clipboard: true };
  Tools.clip = { on: true, watching: true, items };
  const collapse = test.mock.fn();
  const panel = buildClipboard({ ...actions, collapse });
  const input = panel.el.querySelector(".tool-input");
  input.value = "";
  panel.sync();
  return { panel, input, collapse };
}

const clips = files.map((f, i) => ({ id: i, kind: "text", text: f.name, at: i, app: "Editor" }));

test("clipboard pages include the oldest item and clear sensitive text when disabled", () => {
  const { panel, input } = clipboard(clips);
  assert.equal(panel.el.find(".clip-row").length, 40);
  panel.el.querySelector(".clip-more").fire("click");
  assert.equal(panel.el.find(".clip-row").length, clips.length);
  assert.equal(panel.el.querySelector(".clip-more"), null);
  input.value = "49.txt";
  input.fire("input");
  panel.sync();
  assert.equal(panel.el.find(".clip-row").length, 1);
  State.settings.tools.clipboard = false;
  panel.sync();
  assert.equal(input.value, "");
  assert.equal(panel.el.querySelector(".clip-row"), null);
});

test("copy failure never claims success and only a paste closes the island", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { panel, input, collapse } = clipboard(clips.slice(0, 1));
  const outcomes = ["failed", "copied", "pasted"];
  const use = t.mock.method(Bridge, "clipboardUse", async () => outcomes.shift());
  dispatch(input, "keydown", { key: "Enter", isComposing: true });
  assert.equal(use.mock.callCount(), 0);
  const primary = panel.el.querySelector(".clip-paste");
  for (const expected of ["Not available", "Copied"]) {
    primary.fire("click");
    await Promise.resolve();
    assert.equal(panel.el.querySelector(".tool-toast").textContent, expected);
    assert.equal(collapse.mock.callCount(), 0);
  }
  primary.fire("click");
  await Promise.resolve();
  assert.equal(collapse.mock.callCount(), 1);
});

test("thumbnail-only images keep Remove but cannot be copied or pinned", () => {
  const { panel } = clipboard([{ ...clips[0], kind: "image", thumb: "pic", previewOnly: true }]);
  assert.equal(panel.el.querySelector(".clip-paste").getAttribute("disabled"), "");
  assert.deepEqual(panel.el.find(".tool-round").map(b => b.getAttribute("title")), ["Remove"]);
});

test("an expiry wakes once a second without keeping the frame loop alive", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  const { panel } = clipboard([{ ...clips[0], expires: 13000 }]);
  t.mock.method(Bridge, "clipboardState", async () => null);
  const notify = t.mock.method(State, "notify", () => {});
  panel.shown();
  await Promise.resolve();
  for (let i = 0; i < 60; i++) assert.equal(panel.tick(), false);
  t.mock.timers.tick(1000);
  assert.equal(notify.mock.callCount(), 1);
  panel.tick();
  panel.hidden();
  t.mock.timers.tick(1000);
  assert.equal(notify.mock.callCount(), 1);
});

test("keys on the network picker button never activate its parent switch", t => {
  installFakeDom();
  const set = t.mock.method(Bridge, "controlSet", async () => null);
  const panel = buildControls(actions);
  const wifi = panel.el.find(".ctl-tile").find(e => e.textContent === "Wi-Fi");
  const more = wifi.querySelector(".ctl-more");
  for (const key of ["Enter", " "]) dispatch(wifi, "keydown", { key, target: more });
  assert.equal(set.mock.callCount(), 0);
  dispatch(wifi, "keydown", { key: "Enter" });
  assert.equal(set.mock.callCount(), 1);
});

test("slider serializes slow writes, commits the last value, and ignores cancel coordinates", async () => {
  installFakeDom();
  const writes = [];
  const first = Promise.withResolvers();
  const slider = toolSlider(tl("Brightness"), 0, async value => {
    writes.push(value);
    if (writes.length === 1) await first.promise;
  });
  slider.set(0.5);
  const el = slider.el;
  el.setPointerCapture = () => {};
  el.getBoundingClientRect = () => ({ left: 0, width: 100 });
  const move = (type, x) => dispatch(el, type, { button: 0, pointerId: 1, clientX: x, stopPropagation() {} });
  move("pointerdown", 20);
  move("pointermove", 50);
  move("pointermove", 80);
  move("pointercancel", 0);
  assert.deepEqual(writes, [0.2]);
  first.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [0.2, 0.8]);
  assert.equal(el.getAttribute("aria-valuenow"), "80");
  dispatch(el, "keydown", { key: "End" });
  assert.equal(el.getAttribute("aria-valuenow"), "100");
  await new Promise(resolve => setImmediate(resolve));
  slider.set(null);
  dispatch(el, "keydown", { key: "Home" });
  assert.equal(el.getAttribute("aria-disabled"), "true");
  assert.deepEqual(writes, [0.2, 0.8, 1]);
});

test("a quick second Remove cannot clear the Shelf and bulk removal needs confirmation", async t => {
  installFakeDom();
  Tools.shelf = files;
  const remove = t.mock.method(Bridge, "shelfRemove", async paths => paths.length);
  t.mock.method(Bridge, "shelfList", async () => files.slice(1));
  const panel = buildShelf(actions);
  panel.sync();
  const head = panel.el.querySelector(".shelf-head");
  const button = head.find(".tool-link")[1];
  panel.el.querySelector(".shelf-pick").fire("click");
  button.fire("click");
  await new Promise(resolve => setImmediate(resolve));
  panel.sync();
  button.fire("click");
  assert.equal(remove.mock.callCount(), 1);
  assert.equal(button.textContent, "Remove");
  const bulk = head.find("button").find(b => b.textContent === "Remove all");
  const confirm = () => panel.el.querySelector(".shelf-confirm").find("button");
  bulk.fire("click");
  assert.equal(remove.mock.callCount(), 1);
  confirm().find(b => b.textContent === "Cancel").fire("click");
  assert.equal(confirm().length, 0);
  bulk.fire("click");
  confirm().find(b => b.textContent === "Remove all").fire("click");
  assert.deepEqual(remove.mock.calls[1].arguments[0], files.slice(1).map(f => f.path));
});

test("a stale sync during a keyboard write cannot steal the next step", async () => {
  installFakeDom();
  const first = Promise.withResolvers();
  const writes = [];
  const slider = toolSlider(tl("Volume"), 0, async value => {
    writes.push(Math.round(value * 100));
    return writes.length === 1 ? first.promise : 0.59;
  });
  slider.set(0.5);
  dispatch(slider.el, "keydown", { key: "ArrowRight" });
  slider.set(0.5);
  dispatch(slider.el, "keydown", { key: "ArrowRight" });
  first.resolve(0.55);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [55, 60]);
  assert.equal(slider.el.getAttribute("aria-valuenow"), "59");
});
