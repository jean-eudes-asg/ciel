// The panel over the dock (dock-panel.html): the corner opens Tools →
// Controls, the clock the month (Tools → Calendar) with the notifications, as
// the island has them. Rust shows it over the dock clicked once it is drawn,
// at its size (src-tauri/src/dock/linux.rs, panel.rs on Windows), and takes it
// away when another window takes the keyboard, or on Escape. The island
// keeps the notifications and the calendar's events (src/island/dock.ts): it
// tells this page, and what is opened or dismissed here goes back to it.
//
// On Windows it draws a right click's menu too (GNOME has its own), and under
// the clock the other apps' notifications once the user turned them on
// (Settings → Dock): read from Windows while they are on screen, and kept in
// this page alone.
//
// On GNOME the same page in a second window (dock-hover) opens while the
// pointer rests on Ciel's tile: the request that waits, with Allow and Deny,
// the agents at work and the plans' usage. That one never takes the keyboard,
// and goes once the pointer has left.

import "../style.css";
import "./panel.css";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Bridge, broadcast, emitToWindow, onEvent } from "../core/bridge";
import {
  CREW_MAX, DOCK_EVENTS, EMPTY_SNAPSHOT, crewNow, listedWith, toastNumber,
  type DockMenu, type DockPanelSnapshot, type DockRequest, type DockSnapshot, type DockToasts,
} from "../core/dock";
import { ageText } from "../core/sessions";
import { PLAN_TEXT, effectivePct, resetLabel, type PlanUsage, type PlanWindow } from "../core/plan";
import { State, type Settings } from "../core/state";
import { applyTheme } from "../core/theme";
import { onLanguageChange, resolveLanguage, setLanguage, systemLanguages, t, tl } from "../i18n/i18n";
import { Tools } from "../tools/store";
import { buildControls } from "../tools/controls";
import { buildCalendar } from "../tools/calendar";
import type { ToolPanel } from "../tools/view";
import type { ViewActions } from "../views/views";
import { ago, noteIcon } from "../views/inbox";
import { h } from "../views/dom";

const PANEL_EVENT = "dock-panel";
/** Rust: the window goes in a moment; the card fades first (panel.css). */
const PANEL_OUT = "dock-panel-out";
const CALENDAR_ID = "integration_calendar";
const WINDOWS = State.os === "windows";
/** The other apps' notifications are read again this often while they are on screen. */
const TOASTS_MS = 4000;
const FIRST_READ_MS = 5000;
/** The window shows and still draws nothing after this long: the card is shown all the same. */
const LATE_MS = 700;
/** The notifications' room at its tallest (.inbox-list in panel.css). */
const NOTES_PX = 260;

// The tools ask for their click sound, which a desktop's own panels don't make,
// and for the calendar or the notifications: the clock's panel has both.
const actions = { blip: () => {}, setView: () => void Bridge.dockKey("notifications") } as unknown as ViewActions;

/** The other apps' notifications (Windows), as last read; null: not read yet. */
let toasts: DockToasts | null = null;

/** Opened or dismissed (id), or all cleared (null): the island does it. */
const settle = (id: string | null, action: "open" | "dismiss") => void broadcast(DOCK_EVENTS.note, { id, action });

/** Another app's (its number), or all of them (null), by Rust. False: its app couldn't be opened. */
async function settleToast(id: number | null, open: boolean): Promise<boolean> {
  if (open && !(await Bridge.dockToastSettle(id, true))) return false;
  // Gone from here at once; Windows' list says the same at the next read.
  if (toasts) toasts = { ...toasts, list: id ? toasts.list.filter((n) => n.id !== id) : [] };
  State.notify();
  if (!open) void Bridge.dockToastSettle(id, false);
  return true;
}

/** The notifications, as the island's list draws them, under the month. */
function buildNotes(): ToolPanel {
  const count = h("span", { class: "inbox-count" });
  const clear = h("button", { class: "inbox-clear", text: tl("Clear"), onclick: () => {
    settle(null, "dismiss");
    if (toasts?.list.length) void settleToast(null, false);
  } });
  const list = h("div", { class: "inbox-list" });
  const empty = h("div", { class: "inbox-empty", text: tl("You're all caught up.") });
  // Windows: the other apps' aren't here, and where to change that.
  const more = h("button", { class: "tool-link", hidden: true, onclick: () => {
    if (toasts?.state === "refused") void Bridge.systemAction("notificationSettings");
    else void Bridge.openSettingsWindow("dock");
    void Bridge.dockPanelClose();
  } });
  const el = h("div", { class: "panel-notes" },
    h("div", { class: "inbox-head" }, h("span", { class: "inbox-title", text: tl("Notifications") }), count, h("div", { class: "grow" }), clear),
    list, empty, more);
  let key = "";
  let reading = 0;
  let timer = 0;
  /** The list's height last time, kept free while the other apps' are read: the panel opens as tall as it stays. */
  let room = NOTES_PX;
  let kept = false;

  async function read() {
    const turn = ++reading;
    window.clearTimeout(timer);
    const now = await Bridge.dockToasts();
    if (turn !== reading) return;
    toasts = now;
    kept = false;
    list.style.minHeight = "";
    State.notify();
    room = list.offsetHeight;
    if (now?.state === "on") timer = window.setTimeout(read, TOASTS_MS);
  }

  return {
    el,
    shown() {
      if (!WINDOWS) return;
      kept = !!State.settings.dock?.appNotifications && room > 0;
      list.style.minHeight = kept ? `${room}px` : "";
      void read();
    },
    hidden() {
      ++reading;
      window.clearTimeout(timer);
      // What they say isn't kept once it is off screen: the rows go too, after the card has faded.
      toasts = null;
      const turn = reading;
      window.setTimeout(() => {
        if (turn !== reading) return;
        list.replaceChildren();
        key = "";
      }, 250);
    },
    sync() {
      more.hidden = !toasts || toasts.state === "on";
      more.textContent = toasts?.state === "refused" ? t("Windows keeps other apps' notifications from Ciel. Open its settings") : t("Show other apps' notifications here");
      const all = listedWith(State.notifications, toasts?.list ?? []);
      count.textContent = all.length ? String(all.length) : "";
      clear.style.visibility = all.length ? "visible" : "hidden";
      empty.style.display = all.length || kept ? "none" : "";
      const now = Date.now();
      const next = JSON.stringify([all.map((n) => n.id), Math.floor(now / 60_000)]);
      if (next === key) return;
      key = next;
      list.replaceChildren(...all.map((n) => {
        const toast = toastNumber(n.id);
        const dismiss = h("button", { class: "inbox-dismiss", title: tl("Dismiss"), "aria-label": tl("Dismiss"), text: "✕" });
        dismiss.addEventListener("click", (e) => {
          e.stopPropagation();
          if (toast) void settleToast(toast, false);
          else settle(n.id, "dismiss");
        });
        const row = h("div", { class: "inbox-row", role: "button", tabindex: "0", title: t("Open") },
          noteIcon(n, 30),
          h("div", { class: "inbox-text" },
            h("div", { class: "inbox-meta" }, h("span", { class: "inbox-app", text: n.app }), h("span", { class: "inbox-when", text: ago(n.at, now) })),
            h("div", { class: "inbox-row-title", text: n.title }),
            ...(n.body ? [h("div", { class: "inbox-row-body", text: n.body })] : [])),
          dismiss);
        row.addEventListener("click", async () => {
          if (!toast) settle(n.id, "open");
          else if (!(await settleToast(toast, true))) return;
          void Bridge.dockPanelClose();
        });
        return row;
      }));
    },
  };
}

// ── A right click's menu (Windows) ────────────────────────────────────────────

/** What Rust says the click was on, read before the menu is drawn. */
let menu: DockMenu | null = null;

function buildMenu(): ToolPanel {
  const el = h("div", { class: "panel-menu", role: "menu" });
  el.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const rows = Array.from(el.querySelectorAll("button"));
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : (at + step + rows.length) % rows.length]?.focus();
  });
  return {
    el,
    shown() {
      const now = menu;
      if (!now) return el.replaceChildren();
      el.replaceChildren(...now.rows.flatMap((row, i) => {
        // An app's first row starts it: its icon and its name, over the rest.
        const app = row.id === "open";
        const button = h("button", { role: "menuitem", class: app ? "app" : "", onclick: () => void Bridge.dockMenuChoose(now.serial, row.id) },
          ...(app && now.icon ? [h("img", { src: now.icon, alt: "", draggable: "false" })] : []),
          h("span", { text: row.label }));
        return app && i < now.rows.length - 1 ? [button, h("hr", {})] : [button];
      }));
      // The arrows start from here; nothing is lit until one is pressed.
      el.tabIndex = -1;
      el.focus();
    },
    sync() {},
  };
}

// ── Over Ciel's tile: the agents (GNOME) ──────────────────────────────────────

const HOVER = getCurrentWebview().label === "dock-hover";
/** The island's agents and Claude plan (DOCK_EVENTS.island), and what waits (DOCK_EVENTS.panel). */
let island: DockSnapshot = EMPTY_SNAPSHOT;
let request: DockRequest | null = null;
let codex: PlanUsage | null = null;
/** Allow and Deny wait this long after they appear or move: a click meant for something else never answers. */
const ARM_MS = 400;

function buildAgents(): ToolPanel {
  const asks = h("div", { class: "ag-request" });
  const list = h("div", { class: "ag-list" });
  const plans = h("div", { class: "ag-plans" });
  const open = h("button", { class: "tool-link", text: tl("Open the island"), onclick: () => openIsland(false) });
  const el = h("div", { class: "panel-agents" },
    asks,
    h("div", { class: "ag-title", text: tl("Agents") }), list,
    plans,
    open);
  let armedAt = 0;
  // Never a request's key: the first paint hides the card when nothing waits.
  let requestKey = "-";

  function openIsland(waiting: boolean) {
    void emitToWindow("island", DOCK_EVENTS.open, waiting ? "waiting" : "agents");
    void Bridge.dockHover("close", false);
  }

  function paintRequest() {
    const key = request ? `${request.requestId}:${request.command}` : "";
    if (key === requestKey) return;
    requestKey = key;
    armedAt = Date.now() + ARM_MS;
    asks.hidden = !request;
    if (!request) return asks.replaceChildren();
    const req = request;
    const who = [req.agent, req.project].filter(Boolean).join(" · ");
    // The request whole, as the island's card shows it ("Bash · npm test"): what Allow allows.
    const what = req.command || req.tool;
    const decide = (decision: "allow" | "deny") => () => {
      if (Date.now() < armedAt) return;
      void broadcast(DOCK_EVENTS.decide, { requestId: req.requestId, decision });
    };
    asks.replaceChildren(
      h("div", { class: "ag-who", text: who || t("Agents") }),
      h("div", { class: "ag-what", text: req.question ? t("Asks you a question") : what }),
      h("div", { class: "ag-buttons" }, ...(req.question
        ? [h("button", { class: "ag-btn primary", text: tl("Answer"), onclick: () => openIsland(true) })]
        : [h("button", { class: "ag-btn", text: tl("Deny"), onclick: decide("deny") }),
          h("button", { class: "ag-btn primary", text: tl("Allow"), onclick: decide("allow") })])),
    );
  }

  function paintList(now: number) {
    const all = crewNow(island.crew, now);
    list.replaceChildren(...(all.length ? all.slice(0, CREW_MAX * 2).map((m) => {
      const doing = m.terminalRequest ? t("Answer in terminal") : m.phase === "asking" ? t("Asks you a question") : m.line;
      return h("div", { class: `ag-row ${m.phase}` },
        h("i", { class: "ag-pip" }),
        h("div", { class: "ag-text" },
          h("div", { class: "ag-name" }, h("b", { text: m.project || m.agent }), h("span", { text: m.project ? m.agent : "" })),
          ...(doing ? [h("div", { class: "ag-doing", text: doing })] : [])),
        h("span", { class: "ag-age", text: ageText(now - m.since) }));
    }) : [h("div", { class: "ag-none", text: t("No agent is running.") })]));
  }

  function planRows(title: string, u: PlanUsage | null, now: number): HTMLElement[] {
    const line = (name: string, w: PlanWindow | undefined, weekly: boolean): HTMLElement | null => {
      if (!w) return null;
      const pct = Math.round(effectivePct(w, now));
      const bar = h("span", { class: "ag-bar" }, h("i"));
      bar.style.setProperty("--used", `${pct}%`);
      bar.classList.toggle("high", pct >= 80);
      return h("div", { class: "ag-window" },
        h("span", { class: "ag-window-name", text: name }), bar,
        h("span", { class: "ag-pct", text: `${pct}%` }),
        h("span", { class: "ag-reset", text: `${PLAN_TEXT.resets} ${resetLabel(w, weekly, now)}` }));
    };
    const rows = [line(PLAN_TEXT.fiveHours, u?.fiveHour, false), line(PLAN_TEXT.week, u?.sevenDay, true)].filter((r): r is HTMLElement => !!r);
    return rows.length ? [h("div", { class: "ag-plan-name", text: title }), ...rows] : [];
  }

  return {
    el,
    sync() {
      const now = Date.now();
      paintRequest();
      paintList(now);
      const rows = [...planRows(PLAN_TEXT.claudeTitle, island.plan, now), ...planRows(PLAN_TEXT.codexTitle, codex, now)];
      plans.hidden = rows.length === 0;
      plans.replaceChildren(h("div", { class: "ag-title", text: tl("Plan usage") }), ...rows);
    },
  };
}

function buildClock(): ToolPanel {
  const calendar = buildCalendar(actions);
  const notes = buildNotes();
  return {
    el: h("div", { class: "panel-clock" }, calendar.el, notes.el),
    shown() {
      calendar.shown?.();
      notes.shown?.();
    },
    hidden() {
      calendar.hidden?.();
      notes.hidden?.();
    },
    sync() {
      calendar.sync();
      notes.sync();
    },
  };
}

// The hover window shows the agents alone; the clicked one the corner's, the clock's and the menu.
const panels: Record<string, ToolPanel> = HOVER
  ? { agents: buildAgents() }
  : { controls: buildControls(actions), clock: buildClock(), menu: buildMenu() };
const root = h("div", { class: `card dock-panel ${WINDOWS ? "windows waiting" : ""}` });
document.body.append(root);
let current: ToolPanel | null = null;

async function fit() {
  if (current) await Bridge.dockPanelFit(root.offsetWidth, root.offsetHeight);
}

/**
 * Windows: the window shows, and its page draws again only a moment later (up
 * to a third of a second the first time). The card rises from there: started
 * with the window, it would have risen before anything is seen.
 */
function rise(turn: number) {
  const go = () => {
    if (turn !== opening || !root.classList.contains("waiting")) return;
    root.classList.remove("waiting");
    root.classList.add("enter");
  };
  // Painted (see .waiting) and on screen, then risen.
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(go)));
  window.setTimeout(go, LATE_MS);
}

/** On Windows the page is there from launch, with the dock off too: it asks nothing of anyone until it is needed. */
let awake = false;
function wake() {
  if (awake) return;
  awake = true;
  Tools.start();
  void broadcast(DOCK_EVENTS.panelReady);
}

/** Which opening this is: a menu read for an older one isn't drawn. */
let opening = 0;

async function show(kind: string) {
  const turn = ++opening;
  if (kind === "menu") {
    const read = await Bridge.dockMenuRows();
    if (turn !== opening || !read) return;
    menu = read;
  } else {
    wake();
  }
  current?.hidden?.();
  current = panels[kind] ?? null;
  if (!current) return;
  root.dataset.kind = kind;
  root.replaceChildren(current.el);
  // It rises in, as the island opens: the animation again for each opening.
  root.classList.remove("enter", "leave");
  void root.offsetWidth;
  root.classList.add(WINDOWS ? "waiting" : "enter");
  current.shown?.();
  current.sync();
  // Not a frame later: a window not shown yet draws no frames.
  await fit();
  if (WINDOWS) rise(turn);
}

function apply(s: Partial<Settings> | null | undefined) {
  if (!s) return;
  State.settings = { ...State.settings, ...s };
  setLanguage(resolveLanguage(s.language, systemLanguages()));
  applyTheme(s.islandTheme ?? "black");
}

State.subscribe(() => current?.sync());
onLanguageChange(() => current?.sync());
// A list opened in place of the tiles: the window takes its new height.
new ResizeObserver(() => void fit()).observe(root);
// Windows: on a screen of another scale the window may come out another size.
window.addEventListener("resize", () => {
  if (WINDOWS && (Math.abs(window.innerWidth - root.offsetWidth) > 1 || Math.abs(window.innerHeight - root.offsetHeight) > 1)) void fit();
});
if (HOVER) {
  // The pointer on this window keeps it, as on Ciel's tile (Rust waits a moment for it to cross).
  document.documentElement.addEventListener("pointerenter", () => void Bridge.dockHover("panel", true));
  document.documentElement.addEventListener("pointerleave", () => void Bridge.dockHover("panel", false));
}
window.addEventListener("keydown", (e) => {
  // Escape in the calendar's city search only leaves the search.
  if (e.key === "Escape" && !(e.target instanceof HTMLInputElement)) void Bridge.dockPanelClose();
});
window.addEventListener("contextmenu", (e) => e.preventDefault());

// This window's own: listen() alone also hears what is sent to the other one.
void getCurrentWebview().listen<string>(PANEL_EVENT, (e) => void show(e.payload));
void getCurrentWebview().listen<null>(PANEL_OUT, () => {
  ++opening;
  current?.hidden?.();
  current = null;
  root.classList.add("leave");
});
void onEvent<Settings>("settings-changed", apply);
void onEvent<DockSnapshot>(DOCK_EVENTS.island, (s) => {
  island = s;
  State.notify();
});
void onEvent<DockPanelSnapshot>(DOCK_EVENTS.panel, ({ notifications, calendar, request: waiting, codex: plan }) => {
  request = waiting;
  codex = plan;
  State.notifications = notifications;
  if (calendar) State.integrations[CALENDAR_ID] = calendar;
  else delete State.integrations[CALENDAR_ID];
  State.notify();
});
void Bridge.boot()
  .then((boot) => {
    apply(boot?.settings);
    // The screens and the radios take a moment to answer: asked once, a little
    // after launch, or the corner's panel would first open without them.
    if (WINDOWS && !HOVER && boot?.settings?.dock?.on) window.setTimeout(() => {
      wake();
      void Tools.refreshControls();
    }, FIRST_READ_MS);
  })
  .catch(() => {})
  .finally(() => void Bridge.dockPanelKind().then((kind) => (kind ? show(kind) : undefined)));
