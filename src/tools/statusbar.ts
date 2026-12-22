import { Bridge } from "../core/bridge";
import { State } from "../core/state";
import type { StatusItem } from "../core/tools";
import { language, t, tl } from "../i18n/i18n";
import { h, svg } from "../views/dom";
import { ICONS } from "../views/icons";
import type { ViewActions } from "../views/views";
import { Tools } from "./store";

/** `apps`: the user's own apps, which share the row with the tray icons. */
export function buildStatusbar(actions: ViewActions, apps: HTMLElement) {
  const date = h("button", { class: "os-date", title: tl("Calendar"), onclick: () => {
    Tools.want("calendar");
    actions.setView("tools");
  } });
  const count = h("span");
  const header = h("div", { class: "os-head" },
    date,
    h("button", { class: "os-bell", title: tl("Notifications"), onclick: () => actions.setView("notifications") },
      svg(ICONS.bell, 13), count));
  const icons = h("div", { class: "ctl-apps os-icons" });
  const refresh = h("button", { class: "ctl-round small", title: tl("Refresh"), onclick: () => {
    void Tools.refreshControls();
    void load();
  } }, svg(ICONS.arrowClockwise, 13, { stroke: 2 }));
  const strip = h("div", { class: "os-strip" }, apps, icons, refresh);
  const el = h("div", { class: "os-tray" }, strip);
  let revision = 0;
  let timer = 0;
  let lastItems = "";
  let visible = false;

  function sync() {
    const now = new Date().toLocaleString(language(), {
      weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
    });
    const total = String(State.notifications.length);
    if (date.textContent !== now) date.textContent = now;
    if (count.textContent !== total) count.textContent = total;
  }

  async function load() {
    if (!visible) return;
    const rev = ++revision;
    window.clearTimeout(timer);
    if (el.firstChild !== strip) {
      el.classList.remove("expanded");
      el.replaceChildren(strip);
    }
    sync();
    if (State.os !== "linux") { icons.hidden = refresh.hidden = true; return; }
    if (!lastItems) icons.textContent = t("Loading…");
    const items = await Bridge.statusItems();
    if (rev !== revision) return;
    const key = JSON.stringify([language(), items]);
    if (key !== lastItems) {
      lastItems = key;
      icons.replaceChildren(...(items ?? []).map(item => {
        return h("button", {
          class: "ctl-app", title: item.name, "aria-label": item.name,
          onclick: () => item.menu ? showMenu(item, []) : activate(item, null),
        }, item.icon ? h("img", { class: item.symbolic ? "symbolic" : "", src: item.icon, alt: "", draggable: "false" }) : h("span", { text: item.name.slice(0, 2).toUpperCase() }));
      }));
      if (!items?.length) icons.textContent = items ? t("No tray icons") : t("Not available");
    }
    timer = window.setTimeout(load, 8000);
  }

  async function activate(item: StatusItem, action: number | null) {
    if (!visible) return;
    actions.blip();
    window.clearTimeout(timer);
    const rev = ++revision;
    const ok = await Bridge.statusClick(item.id, action);
    if (rev !== revision) return;
    if (ok) void load();
    else {
      lastItems = "";
      icons.textContent = t("Not available");
      el.classList.remove("expanded");
      el.replaceChildren(strip);
    }
  }

  async function showMenu(item: StatusItem, parents: number[]) {
    if (!visible) return;
    actions.blip();
    window.clearTimeout(timer);
    const rev = ++revision;
    const back = h("button", { class: "ctl-round small", title: tl("Back"), onclick: () =>
      parents.length ? showMenu(item, parents.slice(0, -1)) : load()
    }, svg(ICONS.chevronLeft, 13, { stroke: 2 }));
    const rows = h("div", { class: "ctl-list-rows", text: t("Loading…") });
    el.classList.add("expanded");
    el.replaceChildren(h("div", { class: "ctl-list-head" }, back, h("span", { class: "ctl-list-title", text: item.name })), rows);
    const entries = await Bridge.statusMenu(item.id, parents.at(-1) ?? 0);
    if (rev !== revision) return;
    if (!entries?.length) {
      rows.replaceChildren(h("button", { class: "ctl-row", text: t("Open"), onclick: () => activate(item, null) }));
      return;
    }
    rows.replaceChildren(...entries.map(entry => h("button", {
      class: "ctl-row", title: entry.label, disabled: !entry.enabled,
      onclick: () => entry.submenu ? showMenu(item, [...parents, entry.id]) : activate(item, entry.id),
    }, entry.checked && svg(ICONS.check, 13, { stroke: 2 }),
    h("span", { class: "ctl-label", text: entry.label }),
    entry.submenu && svg(ICONS.chevronRight, 12, { stroke: 2 }))));
  }

  return {
    header, el, sync,
    shown() {
      if (visible) return;
      visible = true;
      void load();
    },
    hidden() {
      if (!visible) return;
      visible = false;
      ++revision;
      window.clearTimeout(timer);
    },
  };
}
