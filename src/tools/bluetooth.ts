import { Bridge } from "../core/bridge";
import { State } from "../core/state";
import type { BluetoothDevice, BluetoothState } from "../core/tools";
import { h, svg } from "../views/dom";
import { ICONS } from "../views/icons";
import type { ViewActions } from "../views/views";
import { t, tl } from "../i18n/i18n";
import { Tools } from "./store";

export function buildBluetooth(actions: ViewActions) {
  const power = h("button", { class: "tool-chip", onclick: () => change(null) });
  const refresh = h("button", { class: "ctl-round small", title: tl("Refresh"), onclick: () => read() },
    svg(ICONS.arrowClockwise, 13, { stroke: 2 }));
  const message = h("span", { class: "ctl-sub", role: "status" });
  const rows = h("div", { class: "bt-devices" });
  const el = h("div", { class: "bt-picker" }, h("div", { class: "tool-row" }, power, message, refresh), rows);
  let state: BluetoothState | null = null;
  let revision = 0;
  let timer = 0;
  let visible = false;
  let pending = false;

  function paint() {
    power.disabled = !state || pending;
    power.textContent = state?.powered ? t("Turn off") : t("Turn on");
    power.classList.toggle("strong", !state?.powered);
    refresh.disabled = pending;
    if (!state?.powered || !state.devices.length) {
      rows.textContent = !state ? t("Not available") : state.powered ? t("No paired devices") : t("Bluetooth is off");
      return;
    }
    rows.replaceChildren(...state.devices.map(device => {
      const label = device.connected ? t("Disconnect") : t("Connect");
      const detail = [device.connected ? t("Connected") : t("Not connected")];
      if (device.battery != null) detail.push(device.battery + "%");
      return h("button", { class: "ctl-row" + (device.connected ? " on" : ""), disabled: pending,
        title: device.name + " · " + label, onclick: () => change(device) },
        h("span", { class: "ctl-icon" }, svg(ICONS.bluetooth, 14, { stroke: 2 })),
        h("span", { class: "ctl-text" }, h("span", { class: "ctl-label", text: device.name }),
          h("span", { class: "ctl-sub", text: detail.join(" · ") })),
        h("span", { class: "bt-action", text: label }));
    }));
  }

  async function read() {
    if (pending) return;
    window.clearTimeout(timer);
    const rev = ++revision;
    const next = await Bridge.bluetoothDevices();
    if (!visible || rev !== revision) return;
    if (JSON.stringify(next) !== JSON.stringify(state) || !rows.childElementCount) {
      state = next;
      paint();
    }
    timer = window.setTimeout(() => {
      if (State.mode === "expanded" && State.view === "tools" && el.isConnected) void read();
    }, 3500);
  }

  async function change(device: BluetoothDevice | null) {
    if (!state || pending) return;
    actions.blip();
    pending = true;
    ++revision;
    paint();
    message.textContent = !device ? t("Loading…") : device.connected ? t("Disconnecting…") : t("Connecting…");
    const ok = device
      ? await Bridge.bluetoothConnect(device.id, !device.connected)
      : (await Bridge.controlSet("bluetooth", state.powered ? 0 : 1))?.bluetooth === !state.powered;
    pending = false;
    message.textContent = ok ? "" : t("Failed");
    paint();
    if (visible) void read();
    if (device && ok) void Tools.refreshControls();
  }

  return {
    el,
    show() {
      visible = true;
      if (!pending) {
        state = null;
        power.textContent = t("Bluetooth");
        power.disabled = true;
        message.textContent = "";
        rows.textContent = t("Loading…");
        void read();
      }
    },
    close() {
      if (!visible) return;
      visible = false;
      ++revision;
      window.clearTimeout(timer);
    },
  };
}
