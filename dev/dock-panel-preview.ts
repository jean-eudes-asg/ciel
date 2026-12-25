// The panels over the dock in a plain browser (`npx vite`,
// /dev/dock-panel-preview.html): the real page (src/dock/panel.ts), with a
// stand-in for Rust that answers with made-up controls, notifications and
// menus. The console says what Rust would be asked. ?lang=fr for another
// language, ?toasts=off or refused for the line under the notifications.

import type { DockMenu, DockToasts } from "../src/core/dock";
import type { Controls } from "../src/core/tools";
import { DEFAULT_SETTINGS } from "../src/core/state";

const params = new URLSearchParams(location.search);
const MIN = 60_000;
const now = Date.now();

const square = (letter: string, color: string) =>
  `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="2" y="2" width="44" height="44" rx="11" fill="${color}"/><text x="24" y="32" font-family="Segoe UI, sans-serif" font-size="22" font-weight="700" fill="#fff" text-anchor="middle">${letter}</text></svg>`)}`;

const controls: Controls = {
  volume: 0.62, muted: false, micMuted: false, mics: 1, brightness: 0.8, wifi: true, bluetooth: true, nightLight: false,
  awake: false, awakeUntil: null,
  outputs: [{ id: "a", name: "Speakers", default: true }, { id: "b", name: "Headphones", default: false }],
  network: { kind: "wifi", name: "Home" }, connections: [], powerMode: "balanced",
  powerModes: ["power-saver", "balanced", "performance"], dark: true, dnd: false, battery: null,
};

let toasts: DockToasts = {
  state: (params.get("toasts") as DockToasts["state"]) ?? "on",
  list: [
    { id: 1, app: "Mail", title: "Ada", body: "The drawings are ready.\nCan you look before noon?", icon: square("M", "#1f8f6a"), at: now - 2 * MIN },
    { id: 2, app: "Calendar", title: "Review in 10 minutes", body: "", icon: square("C", "#2f6fdc"), at: now - 12 * MIN },
    { id: 3, app: "Store", title: "Updates installed", body: "A title long enough to need cutting somewhere, in a list this narrow, whatever the language", icon: null, at: now - 190 * MIN },
  ],
};
if (toasts.state !== "on") toasts = { ...toasts, list: [] };

const MENUS: Record<string, DockMenu> = {
  app: { serial: 1, icon: square("C", "#2f6fdc"), rows: [{ id: "open", label: "Code" }, { id: "unpin", label: "Unpin from the dock" }, { id: "close", label: "Close all windows" }] },
  "long name": { serial: 2, icon: null, rows: [{ id: "open", label: "An app whose name goes on for much longer than any menu should be" }, { id: "pin", label: "Pin to the dock" }] },
  bar: { serial: 3, icon: null, rows: [{ id: "taskManager", label: "Task Manager" }, { id: "settings", label: "Dock settings" }] },
};
let menu = MENUS.app;

const callbacks = new Map<number, (e: unknown) => void>();
const heard = new Map<string, number[]>();
let last = 0;
const send = (event: string, payload: unknown) => {
  for (const id of heard.get(event) ?? []) callbacks.get(id)?.({ event, id, payload });
};

const ANSWERS: Record<string, (args: Record<string, unknown>) => unknown> = {
  boot: () => ({ settings: { ...DEFAULT_SETTINGS, language: params.get("lang") ?? "en" } }),
  controls_state: () => controls,
  control_set: ({ what, value }) => Object.assign(controls, { [what as string]: typeof controls[what as keyof Controls] === "boolean" ? !!value : value }),
  dock_panel_kind: () => "",
  dock_panel_close: () => send("dock-panel-out", null),
  dock_key: ({ what }) => send("dock-panel", what === "notifications" ? "clock" : "controls"),
  dock_menu_rows: () => menu,
  dock_menu_choose: () => send("dock-panel-out", null),
  dock_toasts: () => toasts,
  dock_toast_settle: ({ id }) => {
    toasts = { ...toasts, list: id ? toasts.list.filter((n) => n.id !== id) : [] };
    return true;
  },
};

Object.assign(window, {
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: "dock-panel" }, currentWebview: { windowLabel: "dock-panel", label: "dock-panel" } },
    transformCallback(callback: (e: unknown) => void) {
      callbacks.set(++last, callback);
      return last;
    },
    async invoke(cmd: string, args: Record<string, unknown> = {}) {
      if (cmd === "plugin:event|listen") {
        const event = args.event as string;
        heard.set(event, [...(heard.get(event) ?? []), args.handler as number]);
        return args.handler;
      }
      if (!["dock_panel_fit", "dock_toasts"].includes(cmd)) console.log("[rust]", cmd, JSON.stringify(args));
      return ANSWERS[cmd]?.(args) ?? null;
    },
  },
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
});

const ask = document.getElementById("ask")!;
const button = (text: string, open: () => void) => {
  const el = document.createElement("button");
  el.textContent = text;
  el.onclick = open;
  ask.append(el);
};
button("corner", () => send("dock-panel", "controls"));
button("clock", () => send("dock-panel", "clock"));
for (const [name, rows] of Object.entries(MENUS)) button(`menu: ${name}`, () => {
  menu = rows;
  send("dock-panel", "menu");
});

await import("../src/dock/panel");
