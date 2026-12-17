import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { Bridge } from "../src/core/bridge.ts";
import { State } from "../src/core/state.ts";
import { buildStatusbar } from "../src/tools/statusbar.ts";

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
