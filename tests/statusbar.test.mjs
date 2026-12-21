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

test("a folded Bluetooth picker stops polling even when its panel stays mounted", async (t) => {
  installFakeDom();
  const { buildBluetooth } = await import("../src/tools/bluetooth.ts");
  const previous = { mode: State.mode, view: State.view };
  t.after(() => Object.assign(State, previous));
  State.mode = "expanded";
  State.view = "tools";
  let next;
  t.mock.method(window, "setTimeout", (fn) => { next = fn; return 0; });
  const reads = t.mock.method(Bridge, "bluetoothDevices", async () => ({ powered: true, devices: [] }));
  const panel = buildBluetooth({ blip() {} });
  panel.el.isConnected = true;
  panel.show();
  await Promise.resolve();
  next();
  await Promise.resolve();
  assert.equal(reads.mock.callCount(), 2);
  State.mode = "compact";
  next();
  assert.equal(reads.mock.callCount(), 2);
  panel.close();
});

test("clipboard countdown reuses its text between seconds and refreshes new rows", async (t) => {
  installFakeDom();
  const { buildClipboard } = await import("../src/tools/clipboard.ts");
  const { Tools } = await import("../src/tools/store.ts");
  const before = State.settings.tools, clip = Tools.clip;
  t.after(() => { State.settings.tools = before; Tools.clip = clip; });
  let now = 5000;
  t.mock.method(Date, "now", () => now);
  State.settings.tools = { clipboard: true };
  Tools.clip = { on: true, watching: true, items: [{ id: 1, kind: "text", text: "sample", at: now, expires: 12000 }] };
  const panel = buildClipboard({});
  panel.el.querySelector(".tool-input").value = "";
  panel.sync();
  panel.tick();
  const label = panel.el.querySelector(".clip-expires");
  const first = label.firstChild;
  assert.match(label.textContent, /0:07/);
  now += 16;
  panel.tick();
  assert.equal(label.firstChild, first);
  now += 1000;
  panel.tick();
  assert.match(label.textContent, /0:06/);
  Tools.clip.items[0].id = 2;
  panel.sync();
  panel.tick();
  assert.match(panel.el.querySelector(".clip-expires").textContent, /0:06/);
});
