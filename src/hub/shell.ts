// Settings navigation and the lifetime of each page. Setup takes the whole window.

import "@fontsource-variable/nunito/wght.css";
import "./hub.css";
import { h, clear } from "../views/dom";
import { t } from "../i18n/i18n";
import { onEvent } from "../core/bridge";
import { FlowBridge, type FlowPrefs, type FlowStatus, type ModelsStatus } from "../core/flow";
import { NO_BRAIN } from "../core/brain";
import { cielMark, constellation } from "./constellation";
import { icon, iconButton, keyLabel } from "./ui";

import { ALL, SPACES, PageHistory, pinnedPages, searchPages, spaceOf, type PageId, type SpaceId } from "./navigation";
export { SPACES, type PageId, type SpaceId } from "./navigation";

/** The window's colours: pitch black, white, or the system's. */
export { applyTheme, type Theme as WindowTheme } from "../core/theme";

/** What a page gets to draw itself and reach the rest of the window. */
export interface HubContext {
  status: FlowStatus;
  navigate(page: PageId): void;
  /** Reads the status again (prefs, models) and redraws the menu's line. */
  refresh(): Promise<FlowStatus>;
  /** Saves new preferences and keeps them as the window's. */
  setPrefs(change: (p: FlowPrefs) => void): Promise<void>;
  /** The title of a page: its space, its name, a line, and its actions. */
  hero(page: PageId, title: string, subtitle: string | null, actions?: HTMLElement[], compact?: boolean): HTMLElement;
  /** Draws the menu again (the setup's progress changed). */
  redrawMenu(): void;
  /** Set by a page: called when the page is left. */
  onLeave?: () => void;
}

export type FlowPageRenderer = (container: HTMLElement, ctx: HubContext) => void | Promise<void>;

export interface HubOptions {
  version: string;
  flowPages: Partial<Record<PageId, FlowPageRenderer>>;
  /** Draws the island's settings for one of their pages into `container`. */
  renderNotch(page: PageId, container: HTMLElement, signal: AbortSignal, ctx: HubContext): Promise<void>;
  /** Draws the setup, over the whole window. */
  renderSetup(container: HTMLElement, ctx: HubContext): Promise<void>;
  /** The steps of the setup done so far, or null once it is finished. */
  setupProgress(): boolean[] | null;
  /** The page the window opens on. */
  firstPage: PageId;
}

const DEFAULT_STATUS: FlowStatus = {
  prefs: {
    enabled: false, key: "right_ctrl", edge: "island", mic: "", keepDays: 30, cleanup: false,
    defaultStyle: "natural", summaryEngine: "claude", openAtLaunch: true, voice: false, voiceOutput: "system", voiceGender: "female",
  },
  models: { parakeet: { state: "missing" }, downloadMb: 670, diarizer: { state: "missing" }, diarizerMb: 29, kitten: { state: "missing" }, kittenMb: 63, kokoro: { state: "missing" }, kokoroMb: 349 },
  keys: "ok",
  hasClaudeKey: false,
  ai: NO_BRAIN,
  mics: [],
  platform: navigator.userAgent.includes("Windows") ? "windows" : "linux",
  autostarted: false,
};

/** A page's title block: where it is, what it is, and its actions on the right. */
function pageHead(page: PageId, title: string, subtitle: string | null, actions: HTMLElement[] = []): HTMLElement {
  const copy = h("div", { class: "copy" },
    h("div", { class: "crumb", text: t(spaceOf(page).name) }),
    h("h1", { text: title }),
  );
  if (subtitle) copy.append(h("p", { text: subtitle }));
  const head = h("header", { class: "hub-head" }, copy);
  if (actions.length) head.append(h("div", { class: "actions" }, ...actions));
  return head;
}

export async function startHub(root: HTMLElement, opts: HubOptions) {
  document.body.classList.add("hub-window");
  let current: PageId = opts.firstPage;
  let status: FlowStatus = (await FlowBridge.status()) ?? DEFAULT_STATUS;
  const statusLine = h("div", { class: "hub-status" });
  const scroll = h("div", { class: "hub-scroll" });
  const nav = h("div", { class: "hub-nav" });
  const setupSlot = h("div", { class: "hub-setup-slot" });
  const setupLayer = h("div", { class: "hub-setup-layer" });
  let rendering = 0;

  const ctx: HubContext = {
    get status() {
      return status;
    },
    navigate: (page) => void show(page),
    refresh: async () => {
      status = (await FlowBridge.status()) ?? status;
      drawStatus();
      return status;
    },
    setPrefs: async (change) => {
      const next = { ...status.prefs };
      change(next);
      status = { ...status, prefs: next };
      drawStatus();
      await FlowBridge.setPrefs(next);
    },
    hero: (page, title, subtitle, actions = []) => pageHead(page, title, subtitle, actions),
    redrawMenu: () => drawMenu(),
  };

  function drawStatus() {
    clear(statusLine);
    const models = status.models.parakeet.state;
    let tone = "off";
    let text: string;
    if (!status.prefs.enabled) {
      text = t("Dictation is off");
    } else if (models !== "ready") {
      tone = "warn";
      text = models === "downloading" ? t("Downloading the voice model…") : t("Download the voice model to dictate");
    } else if (status.keys !== "ok" && status.keys !== "wayland") {
      tone = "warn";
      text = t("Use the pill's microphone to dictate");
    } else {
      tone = "ok";
      text = t("Ready · hold {0}", { 0: keyLabel(status.keys === "wayland" ? "wayland" : status.prefs.key, status.platform) });
    }
    statusLine.append(h("i", { class: `dot ${tone}` }), h("span", { text }));
  }

  const history = new PageHistory();
  const pinsKey = "ciel.hub.pins";
  let pins: PageId[] = [];
  try { pins = pinnedPages(localStorage.getItem(pinsKey)); } catch { /* Session only. */ }
  let expanded: SpaceId | null = null;
  const back = iconButton("back", "", () => travel(-1));
  const forward = iconButton("forward", "", () => travel(1));
  const pin = iconButton("pin", "", () => {
    pins = pins.includes(current) ? pins.filter((p) => p !== current) : [...pins, current];
    try { localStorage.setItem(pinsKey, JSON.stringify(pins)); } catch { /* Keep the session's pins. */ }
    drawMenu();
  });
  const search = h("input", {
    type: "search", class: "hub-input", role: "combobox", autocomplete: "off", spellcheck: "false",
    "aria-autocomplete": "list", "aria-controls": "hub-results", "aria-keyshortcuts": "Control+k Meta+k",
  });
  const results = h("div", { id: "hub-results", role: "listbox", hidden: true });
  const empty = h("div", { class: "hub-empty", role: "status", hidden: true });
  let hits: ReturnType<typeof searchPages> = [];
  let selected = 0;

  function travel(delta: -1 | 1) {
    const page = history.move(delta);
    if (page) void show(page);
  }

  function selectResult(index: number) {
    if (!hits.length) return;
    selected = (index + hits.length) % hits.length;
    for (const [i, el] of Array.from(results.children).entries()) {
      el.setAttribute("aria-selected", String(i === selected));
    }
    const item = results.children[selected];
    search.setAttribute("aria-activedescendant", item.id);
    item.scrollIntoView({ block: "nearest" });
  }

  function searchMenu() {
    const active = Boolean(search.value.trim());
    nav.hidden = active;
    results.hidden = !active;
    empty.hidden = true;
    search.setAttribute("aria-expanded", String(active));
    search.removeAttribute("aria-activedescendant");
    hits = searchPages(search.value);
    clear(results);
    if (!active) return;
    if (hits.length === 0) {
      empty.textContent = t("No results");
      empty.hidden = false;
    }
    for (const { page, group, target } of hits) {
      const title = t(page.name);
      results.append(h("button", {
        class: "hub-result", id: "result-" + page.id, role: "option", tabindex: "-1",
        onclick: () => void show(page.id, target),
      }, h("strong", { text: target ?? title }), h("small", { text: target ? t(group) + " / " + title : t(group) })));
    }
    selectResult(0);
  }

  search.addEventListener("input", searchMenu);
  search.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      search.value = "";
      searchMenu();
      search.blur();
    } else if (hits.length && e.key === "Enter") {
      const hit = hits[selected];
      void show(hit.page.id, hit.target);
    } else if (hits.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      selectResult(selected + (e.key === "ArrowDown" ? 1 : -1));
    } else return;
    e.preventDefault();
  });
  const modal = () => document.querySelector("dialog:modal");
  function redraw() {
    const dialog = modal();
    // Repeated requests attach the same listener only once.
    if (dialog) dialog.addEventListener("close", redraw, { once: true });
    else {
      drawStatus();
      void show(current);
    }
  }

  window.addEventListener("keydown", (e) => {
    if (current === "setup" || e.defaultPrevented || e.isComposing || modal()) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      search.focus();
      search.select();
    } else if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      travel(e.key === "ArrowLeft" ? -1 : 1);
    } else return;
    e.preventDefault();
  });

  function pageButton(id: PageId) {
    const page = ALL.find((p) => p.id === id)!;
    return h("button", {
      class: id === current ? "hub-item on" : "hub-item",
      "aria-current": id === current ? "page" : "false",
      onclick: () => void show(id),
    }, cielMark(16, "hub-here"), h("span", { text: t(page.name) }));
  }

  function drawMenu() {
    const pinned = pins.includes(current);
    function label(control: HTMLElement, value: string) {
      control.title = value;
      control.setAttribute("aria-label", value);
    }
    label(back, t("Back"));
    label(forward, t("Forward"));
    label(pin, pinned ? t("Unpin page") : t("Pin page"));
    pin.setAttribute("aria-pressed", String(pinned));
    back.toggleAttribute("disabled", !history.back);
    forward.toggleAttribute("disabled", !history.forward);
    search.placeholder = t("Search settings");
    search.setAttribute("aria-label", search.placeholder);
    clear(nav);
    if (pins.length) {
      nav.append(h("div", { class: "hub-pinned" }, h("small", { text: t("Pinned") }), ...pins.map(pageButton)));
    }
    for (const space of SPACES) {
      const open = expanded === space.id;
      const head = h("button", {
        class: space.id === spaceOf(current).id ? "hub-space open" : "hub-space",
        "aria-expanded": String(open), "data-space": space.id,
        onclick: () => {
          expanded = open ? null : space.id;
          drawMenu();
          nav.querySelector<HTMLButtonElement>('[data-space="' + space.id + '"]')?.focus();
        },
      }, icon(space.icon), h("span", { text: t(space.name) }), icon("down"));
      nav.append(head);
      if (open) nav.append(h("div", { class: "hub-subs" }, ...space.pages.map((p) => pageButton(p.id))));
    }
    searchMenu();

    clear(setupSlot);
    const progress = opts.setupProgress();
    if (progress) {
      const done = progress.filter(Boolean).length;
      const card = h("button", { class: "hub-setup-card", onclick: () => void show("setup") });
      card.append(
        h("span", { class: "night" }, constellation(48, 38, { done: progress, current: progress.indexOf(false), big: false })),
        h("span", { class: "words" },
          h("b", { text: t("Set up Ciel") }),
          h("span", { text: t("{0} of {1} done", { 0: done, 1: progress.length }) }),
        ),
      );
      setupSlot.append(card);
    }
  }

  let active: HubContext | undefined;
  async function show(page: PageId, target?: string) {
    const def = page === "setup" ? null : ALL.find((p) => p.id === page) ?? ALL[0];
    active?.onLeave?.();
    if (active) active.onLeave = undefined;
    const context: HubContext = Object.create(ctx);
    active = context;
    current = def?.id ?? "setup";
    const token = ++rendering;
    context.navigate = (id) => { if (token === rendering) void show(id); };
    history.visit(current);
    expanded = spaceOf(current).id;
    const fromSearch = !!search.value;
    search.value = "";

    if (!def) {
      const layer = h("div", { class: "setup" });
      await opts.renderSetup(layer, context);
      if (token !== rendering) return;
      clear(setupLayer);
      setupLayer.append(layer);
      root.classList.add("in-setup");
      drawMenu();
      return;
    }

    drawMenu();
    // A pending keychain or model query must not leave stale controls usable.
    scroll.inert = true;
    scroll.setAttribute("aria-busy", "true");
    const page_ = h("div", { class: def.wide ? "hub-page wide" : "hub-page" });
    const renderer = opts.flowPages[def.id];
    if (renderer) {
      await renderer(page_, context);
      // A slow renderer can finish attaching its listeners after we left.
      if (token !== rendering) return context.onLeave?.();
    } else {
      page_.append(pageHead(def.id, t(def.name), def.subtitle ? t(def.subtitle) : null));
      const container = h("div", { id: "settings-root" });
      page_.append(container);
      const pageLife = new AbortController();
      context.onLeave = () => pageLife.abort();
      await opts.renderNotch(def.id, container, pageLife.signal, context);
    }
    if (token !== rendering) return;
    root.classList.remove("in-setup");
    clear(setupLayer);
    clear(scroll);
    scroll.append(page_);
    scroll.inert = false;
    scroll.removeAttribute("aria-busy");
    scroll.scrollTop = 0;
    if (fromSearch) {
      const labels = page_.querySelectorAll<HTMLElement>("h2, label, .subhead, .name, .hub-label, .title, .shortcut-name, button, strong");
      const match = target && [...labels].find((el) => el.textContent?.trim() === target && el.getClientRects().length);
      const focus = match || page_.querySelector("h1");
      if (focus) {
        if (focus.tabIndex < 0) focus.tabIndex = -1;
        focus.focus({ preventScroll: true });
      }
      if (match) match.scrollIntoView({ block: "center" });
    }
    nav.querySelector(".hub-subs .on")?.scrollIntoView({ block: "nearest" });
  }

  // ── The menu ──
  const side = h("nav", { class: "hub-side" });
  side.append(
    h("div", { class: "hub-brand" }, cielMark(26, "hub-logo"), h("span", { text: "Ciel" }),
      h("div", { class: "hub-actions" }, back, forward, pin)),
    h("div", { class: "hub-search" }, search, h("kbd", { text: "Ctrl K" })),
    results, empty, nav,
    h("div", { class: "spacer" }),
    setupSlot,
    statusLine,
    h("div", { class: "hub-version", text: opts.version ? `Ciel ${opts.version}` : "Ciel" }),
  );

  clear(root);
  root.append(side, h("main", { class: "hub-panel" }, scroll), setupLayer);
  drawStatus();
  await show(current);

  void onEvent<string>("hub-page", (page) => {
    if (modal()) return;
    const id = (page === "settings" ? "flowsettings" : page) as PageId;
    if (id === "setup" || ALL.some((p) => p.id === id)) void show(id);
  });
  void onEvent<FlowPrefs>("flow-prefs", (prefs) => {
    status = { ...status, prefs };
    drawStatus();
  });
  void onEvent<ModelsStatus>("speech-models", (models) => {
    status = { ...status, models };
    drawStatus();
  });
  return {
    redraw,
    current: () => current,
    show: (page: PageId) => void show(page),
  };
}
