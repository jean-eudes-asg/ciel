import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { emit } from "./tauri.mjs";
import { Bridge } from "../src/core/bridge.ts";
import { State } from "../src/core/state.ts";
import { buildStatusbar } from "../src/tools/statusbar.ts";
import { Tools } from "../src/tools/store.ts";
import { buildTools } from "../src/tools/view.ts";

function openTools(t, tab) {
  installFakeDom();
  const create = document.createElement;
  document.createElement = tag => Object.assign(create(tag), { value: "", getContext: () => null });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(Bridge, "controlsState", async () => null);
  t.mock.method(Bridge, "launcherApps", async () => []);
  State.os = "linux";
  State.mode = "expanded";
  State.view = "tools";
  Tools.tab = tab;
  const view = buildTools({ blip() {} });
  view.sync();
  return view;
}

function openBluetooth(view) {
  view.el.find(".ctl-tile").find(tile => tile.textContent.startsWith("Bluetooth")).fire("click");
  view.sync();
  // The island can fold without removing the picker or its layout box.
  Object.assign(view.el.querySelector(".bt-picker"), { isConnected: true, getClientRects: () => [{}] });
}

test("the controls event updates DND without reopening the panel", async (t) => {
  const view = openTools(t, "controls");
  Tools.start();
  await Promise.resolve();
  t.after(State.subscribe(() => view.sync()));
  const tile = view.el.querySelector(".dnd");
  for (const dnd of [true, false]) {
    emit("controls", { dnd, outputs: [], connections: [] });
    assert.equal(Tools.controls.dnd, dnd);
    assert.equal(tile.classList.contains("on"), dnd);
  }
});

test("the Bluetooth picker stops polling on fold, view exit and tab change", async (t) => {
  const read = t.mock.method(Bridge, "bluetoothDevices", async () => ({ powered: true, devices: [] }));
  const view = openTools(t, "controls");
  for (const leave of ["fold", "view", "tab"]) {
    State.mode = "expanded";
    Tools.tab = "controls";
    view.sync();
    const before = read.mock.callCount();
    openBluetooth(view);
    await Promise.resolve();
    t.mock.timers.tick(3500);
    assert.equal(read.mock.callCount(), before + 2);
    // Leave with a read still in flight as well as with an armed timer.
    if (leave !== "view") await Promise.resolve();
    if (leave === "fold") State.mode = "compact";
    if (leave === "tab") Tools.tab = "timers";
    if (leave === "view") view.idle();
    else view.sync();
    await Promise.resolve();
    t.mock.timers.tick(8000);
    assert.equal(read.mock.callCount(), before + 2, leave);
  }
});

test("the tray sleeps under a picker and ignores a reply after leaving the view", async (t) => {
  let finish;
  const read = t.mock.method(Bridge, "statusItems", async () => []);
  t.mock.method(Bridge, "bluetoothDevices", async () => null);
  const view = openTools(t, "statusbar");
  await Promise.resolve();
  openBluetooth(view);
  await Promise.resolve();
  t.mock.timers.tick(8000);
  assert.equal(read.mock.callCount(), 1);
  read.mock.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  view.el.querySelector(".ctl-list-head").querySelector(".ctl-round").fire("click");
  view.sync();
  assert.equal(read.mock.callCount(), 2);
  view.idle();
  finish([{ id: "late", name: "Late" }]);
  await Promise.resolve();
  t.mock.timers.tick(8000);
  assert.equal(view.el.querySelector(".ctl-app"), null);
  assert.equal(read.mock.callCount(), 2);
});

test("unchanged tray icons, empty states, date and notification count keep their nodes", async (t) => {
  let items = [];
  const read = t.mock.method(Bridge, "statusItems", async () => items);
  const view = openTools(t, "statusbar");
  await Promise.resolve();
  const icons = view.el.querySelector(".ctl-apps");
  const date = view.el.querySelector(".os-date");
  const count = view.el.querySelector(".os-bell").lastElementChild;
  const tick = async () => {
    t.mock.timers.tick(8000);
    await Promise.resolve();
  };
  for (const next of [[], null, [{ id: "app", name: "App" }]]) {
    items = next;
    await tick();
    const nodes = [icons.firstChild, date.firstChild, count.firstChild];
    await tick();
    assert.equal(icons.firstChild, nodes[0]);
    assert.equal(date.firstChild, nodes[1]);
    assert.equal(count.firstChild, nodes[2]);
  }
  assert.ok(icons.querySelector(".ctl-app"));
  assert.equal(read.mock.callCount(), 7);
  State.mode = "compact";
  view.sync();
  await tick();
  assert.equal(read.mock.callCount(), 7);
});

test("opening tray menus only reads them, and only a selected leaf sends a click", async (t) => {
  installFakeDom();
  State.os = "linux";
  t.mock.method(window, "setTimeout", () => 0);
  const click = t.mock.method(Bridge, "statusClick", async () => true);
  t.mock.method(Bridge, "statusItems", async () => [{id: "app", name: "Demo", menu: true}]);
  t.mock.method(Bridge, "statusMenu", async (_, parent) => [
    { id: parent + 1, label: parent ? "<Run>" : "Tools", enabled: true, submenu: parent === 0 },
    { id: 8, label: "Disabled", enabled: false },
  ]);
  const panel = buildStatusbar({ blip() {} });
  panel.shown();
  await Promise.resolve();
  panel.el.querySelector(".ctl-app").fire("click");
  await Promise.resolve();
  assert.equal(panel.el.find(".ctl-row")[1].getAttribute("disabled"), "");
  panel.el.querySelector(".ctl-row").fire("click");
  await Promise.resolve();
  assert.equal(panel.el.querySelector(".ctl-row").textContent, "<Run>");
  assert.equal(click.mock.callCount(), 0);
  panel.el.querySelector(".ctl-row").fire("click");
  await Promise.resolve();
  assert.deepEqual(click.mock.calls.map(c => c.arguments), [["app", 2]]);
});

test("Bluetooth selection requests an explicit connection state", async (t) => {
  installFakeDom();
  const { buildBluetooth } = await import("../src/tools/bluetooth.ts");
  t.mock.method(window, "setTimeout", () => 0);
  t.mock.method(Bridge, "controlsState", async () => null);
  let connected = false;
  t.mock.method(Bridge, "bluetoothDevices", async () => ({
    powered: true, devices: [{ id: "ear", name: "Headphones", connected, battery: 83 }],
  }));
  const updates = t.mock.method(Bridge, "bluetoothConnect", async (_, on) => { connected = on; return true; });
  const panel = buildBluetooth({ blip() {} });
  panel.show();
  await Promise.resolve();
  assert.match(panel.el.textContent, /Headphones.*83%/);
  assert.equal(updates.mock.callCount(), 0);
  for (const expected of [true, false]) {
    panel.el.querySelector(".ctl-row").fire("click");
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(connected, expected);
    assert.equal(panel.el.querySelector(".bt-action").textContent, expected ? "Disconnect" : "Connect");
  }
  panel.close();
  assert.deepEqual(updates.mock.calls.map(c => c.arguments), [["ear", true], ["ear", false]]);
});
