// The Ciel window (settings.html): your day, the voice pages and every setting
// of the island — the place where anything that writes to disk is confirmed.
// The window's frame and the voice pages live in ../hub; the island's settings
// are drawn here, one page at a time, and so is the setup (./setup.ts).

import "./save-error.css";
import "./settings.css";
import { receivePreferences, Bridge, onEvent, type AlertsInfo, type HookPreview, type HookStatus, type ShortcutsReport } from "../core/bridge";
import { CUSTOM_SERVER_KEY, providerDef, urlExposure } from "../core/providers";
import {
  ISLAND_SHORTCUTS, SHORTCUTS, SHORTCUT_TEXT, activeKeys, displayKeys, duplicates, effective,
  recordPress, type Binding,
} from "../core/shortcuts";
import { preferenceChanges } from "../core/preference-changes";
import { DEFAULT_SETTINGS, type Settings, type SpeakUp, type Period } from "../core/state";
import { isFullPath, type FinanceFolderInfo } from "../core/finance";
import { SOUND_NAMES, Sound } from "../core/sound";
import {
  HOST_OS, MAX_DECLARED, NO_MAIN_PILL, PILL_CATEGORIES, availablePills, chooseMainPill, isComingSoon, mainPillChoices,
  sanitizeDeclared, toggleDeclared, type PillDefinition,
} from "../core/pills";
import { h, clear } from "../views/dom";
import { DEFAULT_TOOL_PREFS, type ToolPrefs } from "../core/tools";
import type { DockPrefs } from "../core/dock";
import { applyTheme, startHub, type HubContext, type PageId, type WindowTheme } from "../hub/shell";
import { renderSetup, setupFirstTime, setupProgress, type SetupHost } from "./setup";
import { FLOW_PAGE_RENDERERS } from "../hub/pages";
import { agentsSection } from "./agents";
import { rulesSection } from "./rules";
import { brainSection } from "./brain";
import { petsPage } from "./pets";
import { colorDot } from "./colors";
import { demoRows } from "./demo";
import { notificationsSection } from "./notifications";
import { updatesSection } from "./updates";
import { linkLabels, renderDiff, statusDot, toggle } from "./parts";
import { wallpaperSections } from "./wallpaper";
import { setClockFormat } from "../views/flipclock";
import {
  LANGUAGES, N_, isRtl, language, onLanguageChange, resolveLanguage, setLanguage, systemLanguages, t, tn,
} from "../i18n/i18n";

/** Where secrets.rs keeps the keys on this OS. */
const KEY_STORE = navigator.userAgent.includes("Windows")
  ? "Windows Credential Manager"
  : "Secret Service (GNOME Keyring, KWallet)";

let settings: Settings = { ...DEFAULT_SETTINGS };
let version = "";
/** Ciel sees a press anywhere on screen (Windows, X11); Wayland shows it none. */
let clicksOutside = true;
let floatingSupported = true;

const windowRoot = document.getElementById("hub")!;

let hub: { redraw(): void; current(): PageId; show(page: PageId): void } | null = null;

async function save() {
  followSound();
  await Bridge.saveSettings(settings);
}

/** The Games page plays with Ciel's sound switch and volume (src/play/sfx.ts). */
function followSound() {
  Sound.setEnabled(settings.soundEnabled);
  Sound.setVolume(settings.soundVolume);
}

/** A colour was picked for a pill's Ciel (see ./colors.ts): the island follows. */
function pickColor(next: Record<string, string>) {
  settings.pillColors = next;
  void save();
}

// ── Dock ──────────────────────────────────────────────────────────────────────

/** The dock at the bottom of the screen (src/dock, src-tauri/src/dock): Windows, and GNOME through Ciel's extension. */
function dockSection(): HTMLElement {
  const gnome = !navigator.userAgent.includes("Windows");
  const dock = (): DockPrefs => ({ ...DEFAULT_SETTINGS.dock, ...settings.dock });
  const set = (change: Partial<DockPrefs>) => {
    settings.dock = { ...dock(), ...change };
    void save();
    showTaskbarStays();
  };
  // Windows: the taskbar and an auto-hidden dock would come up from the same edge.
  const taskbarStays = h("div", {
    class: "hint",
    text: t("While the Windows taskbar shows at the bottom of the main screen, the dock stays too. Hide the taskbar below."),
  });
  const showTaskbarStays = () => { taskbarStays.hidden = gnome || !dock().autoHide || dock().hideTaskbar; };
  showTaskbarStays();
  // GNOME: the dock hears of the apps and windows from Ciel's extension, version 5 on.
  const needs = h("div", { class: "hint", hidden: true });
  const animations = h("span", { hidden: true });
  if (gnome) {
    void Bridge.gnomeExtensionStatus().then((ext) => {
      if (ext?.available) {
        animations.replaceWith(
          h("div", { class: "row" }, h("label", { text: t("Ciel's window animations") }),
            toggle(dock().windowAnimations, (v) => set({ windowAnimations: v }))),
          h("div", { class: "hint", text: t("Windows grow from their dock icons and flow back when minimized or closed.") }),
        );
      }
      if (ext?.dock) return;
      needs.hidden = false;
      needs.textContent = !ext?.available ? t("On Linux, the dock needs GNOME.")
        : ext.installed ? t("Restart GNOME Shell to turn it on: Alt+F2, then r (or log out and back in).")
        : t("Needs Ciel's extension for GNOME Shell: Preferences → Notifications → Open in the app.");
    });
  }
  return h("section", {},
    h("h2", {}, h("span", { text: t("Dock") })),
    h("div", { class: "row" },
      h("label", { text: t("Show the dock") }),
      toggle(dock().on, (v) => set({ on: v })),
    ),
    h("div", {
      class: "hint",
      text: gnome
        ? t("Your favourite apps and the ones open, Ciel with your agents, what is playing and the time. It never takes the keyboard, and steps aside for a full-screen game or video.")
        : t("The apps pinned to your taskbar and the ones open, Ciel with your agents, what is playing and the time. It never takes the keyboard, and steps aside for a full-screen game or video."),
    }),
    needs,
    h("div", { class: "row" },
      h("label", { text: t("Magnify icons under the pointer") }),
      toggle(dock().magnify, (v) => set({ magnify: v })),
    ),
    h("div", { class: "row" },
      h("label", { text: gnome ? t("Activities") : t("Task view") }),
      toggle(dock().taskView, (v) => set({ taskView: v })),
    ),
    ...(gnome ? [] : [h("div", { class: "row" },
      h("label", { text: t("Widgets") }),
      toggle(dock().widgets, (v) => set({ widgets: v })),
    )]),
    h("div", { class: "row" },
      h("label", { text: t("Hide the dock") }),
      toggle(dock().autoHide, (v) => set({ autoHide: v })),
    ),
    h("div", {
      class: "hint",
      text: t("It comes up when the pointer reaches the bottom of its screen, and goes once the pointer has left it. Windows then take the whole screen."),
    }),
    taskbarStays,
    // On GNOME the island has them (Settings → Notifications), and the panel with it.
    ...(gnome ? [animations] : [
      h("div", { class: "row" },
        h("label", { text: t("Other apps' notifications") }),
        toggle(dock().appNotifications, (v) => set({ appNotifications: v })),
      ),
      h("div", {
        class: "hint",
        text: t("Listed under the calendar when you click the time. With this alone, Ciel reads them from Windows only while that panel is open, and keeps none of them."),
      }),
    ]),
    h("div", { class: "row" },
      h("label", { text: t("Music in the dock") }),
      toggle(dock().music, (v) => set({ music: v })),
    ),
    h("div", {
      class: "hint",
      text: t("What is playing, with its cover, its buttons and the words being sung, is in the dock and no longer comes up in the island."),
    }),
    h("div", {
      class: "hint",
      text: gnome
        ? t("Drag an app along the dock to move it among your favourites, or to add it. Right-click an app for its own menu.")
        : t("Drag an app along the dock to move it among the pins, or to pin it. Right-click an app to pin, unpin or close it. Its windows show when the pointer rests on it."),
    }),
    h("div", { class: "row" },
      h("label", { text: gnome ? t("Turn off GNOME's dock") : t("Hide the Windows taskbar") }),
      toggle(dock().hideTaskbar, (v) => set({ hideTaskbar: v })),
    ),
    h("div", {
      class: "hint",
      text: gnome
        ? t("While Ciel's dock shows, the Ubuntu Dock (or Dash to Dock) is turned off, as in Extensions. Turn this off or quit Ciel and it comes back.")
        : t("While the dock shows, it takes the taskbar's place on the main screen. Turn this off or quit Ciel and the taskbar comes back as it was. The arrow on the dock shows it for a moment, for the icons in its corner."),
    }),
    gnomePanelRows(),
  );
}

// ── Tools ─────────────────────────────────────────────────────────────────────

/**
 * The island's Tools (src/tools): what reads the clipboard or reaches the
 * network, each off until turned on — here or in the tool itself.
 */
function toolsSection(): HTMLElement {
  const tools = () => ({ ...DEFAULT_TOOL_PREFS, ...(settings.tools ?? {}) });
  const set = (change: Partial<ToolPrefs>) => {
    settings.tools = { ...tools(), ...change };
    void save();
  };
  const row = (label: string, control: HTMLElement) => h("div", { class: "row" }, h("label", { text: label }), control);
  const hint = (text: string) => h("div", { class: "hint", text });

  // Clipboard.
  const forget = h("button", { text: t("Forget what was copied") });
  forget.addEventListener("click", () => {
    void Bridge.clipboardClear();
    forget.textContent = t("Forgotten");
  });
  const clipboard = [
    row(t("Keep what I copy"), toggle(tools().clipboard, (v) => set({ clipboard: v }))),
    hint(t("Text, links, pictures and files you copy, on this computer only and until Ciel quits; what you pin stays. Password managers' copies are never kept, one-time codes go after two minutes.")),
    h("div", { class: "row" }, forget),
  ];

  // Music.
  const lyrics = [
    row(t("Lyrics"), toggle(tools().lyrics, (v) => set({ lyrics: v }))),
    hint(t("The words of the song playing, timed, from lrclib.net: only the song's title, artist, album and length are sent.")),
  ];

  // Weather.
  const place = h("span", { class: "hint", text: tools().weatherPlace || t("None yet: pick it in the island, Tools → Weather.") });
  const clearPlace = h("button", { text: t("Forget the place") });
  clearPlace.style.display = tools().weatherPlace ? "" : "none";
  clearPlace.addEventListener("click", () => {
    set({ weatherPlace: "", weatherLat: 0, weatherLon: 0 });
    place.textContent = t("None yet: pick it in the island, Tools → Weather.");
    clearPlace.style.display = "none";
  });
  const units = h("select", {}) as HTMLSelectElement;
  for (const [value, label] of [["auto", t("Automatic")], ["c", "°C"], ["f", "°F"]] as const) {
    units.append(h("option", { value, text: label }));
  }
  units.value = tools().weatherUnits;
  units.addEventListener("change", () => set({ weatherUnits: units.value as ToolPrefs["weatherUnits"] }));
  const weather = [
    row(t("Place"), h("div", { style: "display:flex;align-items:center;gap:10px" }, place, clearPlace)),
    row(t("Units"), units),
    row(t("Rain alerts"), toggle(tools().rainWarnings, (v) => set({ rainWarnings: v }))),
    hint(t("A card when rain is about to start where you are.")),
    row(t("The sky wears the weather"), toggle(tools().skyWeather, (v) => set({ skyWeather: v }))),
    hint(t("Ciel's sky wallpaper turns grey or stormy with the weather outside; on clear days it follows his mood.")),
    hint(t("From Open-Meteo, free and without an account. Only the place you pick is ever sent.")),
  ];

  return h("section", {},
    h("h2", {}, h("span", { text: t("Clipboard") })), ...clipboard,
    h("h2", {}, h("span", { text: t("Music") })), ...lyrics,
    h("h2", {}, h("span", { text: t("Weather") })), ...weather,
    hint(t("Timers, the controls and the shelf need nothing set up: they are in the island's Tools tab. The microphone key is in Shortcuts.")),
  );
}

// ── Changes to Claude Code's settings.json ────────────────────────────────────

/** One kind of change to ~/.claude/settings.json, with the words that go with it. */
interface Change {
  preview: (install: boolean) => Promise<HookPreview | null>;
  apply: (install: boolean, fingerprint: string) => Promise<string | null>;
  installText: string;
  removeText: string;
  installButton: string;
  removeButton: string;
  /** The note once written; `backup` is "" when there was no file to back up. */
  done: (backup: string) => string;
}

const HOOKS_CHANGE: Change = {
  preview: Bridge.hooksPreview,
  apply: Bridge.hooksApply,
  get installText() { return t("This is exactly what will change in your settings.json. Your own hooks are left untouched."); },
  get removeText() { return t("This removes Ciel's entries only. Your own hooks are left untouched."); },
  get installButton() { return t("Back up and write"); },
  get removeButton() { return t("Back up and remove"); },
  done: (backup) => backup
    ? t("Done. Previous settings saved as {backup}. Open a new Claude Code session to pick the hooks up.", { backup })
    : t("Done. Open a new Claude Code session to pick the hooks up."),
};

const STATUS_LINE_CHANGE: Change = {
  preview: Bridge.statusLinePreview,
  apply: Bridge.statusLineApply,
  get installText() { return t("This is exactly what will change: only the status line. If you already have one it keeps working, Ciel's relay runs it for you."); },
  get removeText() { return t("This puts your previous status line back, or removes the entry if there was none."); },
  get installButton() { return t("Back up and write"); },
  get removeButton() { return t("Back up and remove"); },
  done: (backup) => backup
    ? t("Done. Previous settings saved as {backup}. The numbers appear after the next reply of a Claude Code session.", { backup })
    : t("Done. The numbers appear after the next reply of a Claude Code session."),
};

/**
 * Shows the diff of a change in `body` and writes it only after an explicit
 * click, and only if settings.json still matches the diff that was shown.
 * `back` redraws the section; `applied` runs a moment after a successful write.
 */
async function reviewChange(
  body: HTMLElement,
  change: Change,
  install: boolean,
  back: () => void,
  applied: () => void,
) {
  let preview;
  try {
    preview = await change.preview(install);
  } catch (err) {
    // An unreadable or invalid settings.json stops here rather than being
    // treated as empty and written over.
    clear(body);
    body.append(
      h("div", { class: "notice err", text: String(err).replace(/^Error:\s*/, "") }),
      h("div", { class: "row" }, h("button", { text: t("Back"), onclick: back })),
    );
    return;
  }
  if (!preview) return;
  clear(body);
  body.append(
    h("div", { class: "hint", text: install ? change.installText : change.removeText }),
    renderDiff(preview.diff),
    h("div", { class: "row" },
      h("span", {
        class: "path",
        text: preview.backup
          ? t("Backup → {path}", { path: preview.backup })
          : t("No settings.json yet — nothing to back up."),
      }),
    ),
  );
  const confirm = h("button", {
    class: install ? "primary" : "danger",
    text: install ? change.installButton : change.removeButton,
  });
  confirm.addEventListener("click", async () => {
    confirm.disabled = true;
    try {
      const backup = await change.apply(install, preview.fingerprint);
      clear(body);
      body.append(h("div", { class: "notice ok", text: change.done(backup ?? "") }));
      window.setTimeout(applied, 2600);
    } catch (err) {
      confirm.disabled = false;
      body.append(h("div", { class: "notice err", text: t("Could not write: {error}", { error: String(err) }) }));
    }
  });
  body.append(h("div", { class: "row" }, confirm, h("button", { text: t("Cancel"), onclick: back })));
}

// ── Claude Code section ───────────────────────────────────────────────────────

function claudeSection(status: HookStatus): HTMLElement {
  const body = h("div", { style: "display:flex;flex-direction:column;gap:12px" });
  const section = h(
    "section",
    {},
    h("h2", {}, statusDot(status.installed), h("span", { text: "Claude Code" })),
    body,
  );

  const redraw = () => {
    clear(body);
    draw();
  };
  const rebuild = async () => {
    const fresh = await Bridge.hooksStatus();
    if (fresh) Object.assign(status, fresh);
    redraw();
    const head = section.querySelector("h2")!;
    clear(head);
    head.append(statusDot(status.installed), h("span", { text: "Claude Code" }));
  };

  function draw() {
    body.append(
      h("div", {
        class: "hint",
        text: status.installed
          ? t("Ciel is hooked into your Claude Code sessions. Tool calls, questions and permission requests show up in the island, and you can answer them there.")
          : t("Install the hooks to see your Claude Code sessions in the island and approve permissions without leaving what you are doing."),
      }),
      h("div", { class: "row" },
        h("label", { text: "settings.json" }),
        h("span", { class: "path", text: status.settingsPath }),
      ),
      h("div", { class: "row" },
        h("label", { text: t("Relay") }),
        h("span", { class: "path", text: status.hookPath }),
        statusDot(status.hookReady),
      ),
    );

    if (!status.hookReady) {
      body.append(h("div", {
        class: "notice warn",
        text: t("ciel-hook.exe is not in place yet. Restart Ciel; if it still fails, build it with `cargo build -p ciel-hook`."),
      }));
    }

    const actions = h("div", { class: "row" });
    const install = h("button", {
      class: "primary",
      text: status.installed ? t("Reinstall hooks…") : t("Install hooks…"),
      onclick: () => void reviewChange(body, HOOKS_CHANGE, true, redraw, () => void rebuild()),
    });
    // Writing hook commands that point at a relay which isn't there would give
    // every Claude Code session a broken hook and nothing to show for it.
    if (!status.hookReady) {
      install.disabled = true;
      install.title = t("The relay isn't installed yet.");
    }
    actions.append(install);
    if (status.installed) {
      actions.append(h("button", {
        class: "danger",
        text: t("Uninstall hooks…"),
        onclick: () => void reviewChange(body, HOOKS_CHANGE, false, redraw, () => void rebuild()),
      }));
    }
    body.append(actions);
  }

  draw();
  return section;
}

// ── Plan usage section ────────────────────────────────────────────────────────

/**
 * The 5-hour and weekly limits in the island's header. They come from Claude
 * Code's status line, so the relay has to be the status line first: turning the
 * switch on without it starts the install, and the switch only stays on once
 * that has been confirmed. A status line the user had keeps working.
 */
const PLAN_SETTINGS_TEXT = {
  get claude() { return t("Shows your Claude plan usage (5-hour and weekly limits) in the island's header, and as a ring beside Ciel while the island is folded. Ciel adds a status line relay in ~/.claude/settings.json. If you already have a status line, it keeps working as before. Pro and Max plans only."); },
  get claudeCli() { return t("The numbers come from the Claude Code command-line tool. The Claude desktop app does not report them, so the gauge stays empty if you only use the desktop app."); },
  get showClaude() { return t("Show in notch"); },
  get codex() { return t("Shows your Codex plan usage (weekly limit and free resets left) in the island's header, and as a ring beside Ciel while the island is folded. Ciel asks the Codex CLI (codex app-server) when the pill or the ring shows; nothing is installed. Codex must be signed in with ChatGPT."); },
  get showCodex() { return t("Show Codex plan in the notch"); },
};

function planSection(status: HookStatus): HTMLElement {
  const body = h("div", { style: "display:flex;flex-direction:column;gap:12px" });
  const section = h("section", {}, h("h2", {}, h("span", { text: t("Plan usage") })), body);

  const redraw = () => {
    clear(body);
    draw();
  };
  const rebuild = async () => {
    const fresh = await Bridge.hooksStatus();
    if (fresh) Object.assign(status, fresh);
    settings.planRelayInstalled = status.planRelayInstalled;
    // Cancelled or failed: a switch that was waiting for the install falls back.
    if (!status.planRelayInstalled) settings.showPlanInNotch = false;
    redraw();
  };

  function draw() {
    // The switch shows "on" while the install it asked for is being reviewed.
    const sw = toggle(settings.showPlanInNotch, (on) => {
      if (!on) {
        settings.showPlanInNotch = false;
        void save();
      } else if (status.planRelayInstalled) {
        settings.showPlanInNotch = true;
        void save();
      } else {
        // Turned on before the relay is in: install it first; it stays on once confirmed.
        void reviewChange(body, STATUS_LINE_CHANGE, true, () => void rebuild(), () => {
          settings.planRelayInstalled = true;
          settings.showPlanInNotch = true;
          void save().then(rebuild);
        });
      }
    });
    body.append(
      h("div", {
        class: "hint",
        text: PLAN_SETTINGS_TEXT.claude,
      }),
      h("div", { class: "hint", text: PLAN_SETTINGS_TEXT.claudeCli }),
      h("div", { class: "row" }, h("label", { text: PLAN_SETTINGS_TEXT.showClaude }), sw),
      h("div", { class: "row" },
        h("label", { text: t("Relay") }),
        statusDot(status.planRelayInstalled),
        h("span", { class: "hint", text: status.planRelayInstalled ? t("installed") : t("not installed") }),
        status.planRelayInstalled
          ? h("button", {
              class: "danger",
              text: t("Uninstall relay…"),
              onclick: () => void reviewChange(body, STATUS_LINE_CHANGE, false, redraw, () => void rebuild()),
            })
          : h("button", {
              class: "primary",
              text: t("Install relay…"),
              onclick: () => void reviewChange(body, STATUS_LINE_CHANGE, true, redraw, () => void rebuild()),
            }),
      ),
      // Codex: nothing to install, Ciel asks the Codex CLI when the pill shows.
      h("div", { class: "hint", text: PLAN_SETTINGS_TEXT.codex }),
      h("div", { class: "row" },
        h("label", { text: PLAN_SETTINGS_TEXT.showCodex }),
        toggle(settings.showCodexPlanInNotch, (on) => {
          settings.showCodexPlanInNotch = on;
          void save();
        }),
      ),
    );
  }

  draw();
  return section;
}

// ── Claude API section ────────────────────────────────────────────────────────

const MODELS: [string, string][] = [
  ["claude-opus-5", "Claude Opus 5"],
  ["claude-sonnet-5", "Claude Sonnet 5"],
  ["claude-haiku-4-5", "Claude Haiku 4.5"],
];

function apiSection(hasKey: boolean): HTMLElement {
  const dot = statusDot(hasKey);
  const state = h("span", { class: "hint", text: hasKey ? t("Key saved in the {store}.", { store: KEY_STORE }) : t("No key yet — the chat needs one.") });

  const field = h("input", {
    type: "password",
    placeholder: hasKey ? `••••••••••••  ${t("(stored)")}` : "sk-ant-...",
    style: "flex:1 1 auto;min-width:0",
    autocomplete: "off",
    spellcheck: "false",
  }) as HTMLInputElement;

  const saveBtn = h("button", { class: "primary", text: t("Save key") });
  const clearBtn = h("button", { class: "danger", text: t("Remove") });
  const feedback = h("div", {});

  async function refresh() {
    const present = (await Bridge.secretPresent("anthropic-api-key")) ?? false;
    dot.style.background = present ? "#22c55e" : "#f4505e";
    state.textContent = present
      ? t("Key saved in the {store}.", { store: KEY_STORE })
      : t("No key yet — the chat needs one.");
    field.placeholder = present ? `••••••••••••  ${t("(stored)")}` : "sk-ant-...";
    clearBtn.style.display = present ? "" : "none";
    brainRefresh?.();
  }

  saveBtn.addEventListener("click", async () => {
    const value = field.value.trim();
    if (!value) return;
    clear(feedback);
    try {
      await Bridge.secretSet("anthropic-api-key", value);
      field.value = "";
      feedback.append(h("div", { class: "notice ok", text: t("Saved. It never touches disk.") }));
      await refresh();
    } catch (err) {
      feedback.append(h("div", { class: "notice err", text: t("Could not save: {error}", { error: String(err) }) }));
    }
  });

  clearBtn.addEventListener("click", async () => {
    clear(feedback);
    try {
      await Bridge.secretClear("anthropic-api-key");
      feedback.append(h("div", { class: "notice ok", text: t("Key removed.") }));
      await refresh();
    } catch (err) {
      feedback.append(h("div", { class: "notice err", text: t("Could not remove: {error}", { error: String(err) }) }));
    }
  });

  const model = h("select", {}) as HTMLSelectElement;
  for (const [id, label] of MODELS) model.append(h("option", { value: id, text: label }));
  if (!MODELS.some(([id]) => id === settings.model)) {
    model.append(h("option", { value: settings.model, text: settings.model }));
  }
  model.value = settings.model;
  model.addEventListener("change", () => {
    settings.model = model.value;
    void save();
  });

  clearBtn.style.display = hasKey ? "" : "none";

  return h(
    "section",
    {},
    h("h2", {}, dot, h("span", { text: "Claude" })),
    state,
    h("div", { class: "row" }, h("label", { text: t("API key") }), field, saveBtn, clearBtn),
    h("div", { class: "row" }, h("label", { text: t("Model") }), model),
    feedback,
  );
}

// ── Ciel's brain section (./brain.ts) ─────────────────────────────────────────

/** Redraws Ciel's brain after the Claude key was saved or removed. */
let brainRefresh: (() => void) | null = null;

function brain(): HTMLElement {
  const { section, refresh } = brainSection(
    settings.aiEngine,
    async (engine) => {
      settings.aiEngine = engine;
      await save();
    },
    {
      get: () => settings.brainReads,
      set: (reads) => {
        settings.brainReads = reads;
        void save();
      },
    },
  );
  brainRefresh = refresh;
  return section;
}

// ── The company folder (notes/folder.rs) ──────────────────────────────────────

/** The answer key as the user has it, or "off". */
function answerKeys(): string {
  const def = SHORTCUTS.find((d) => d.id === "meetingAnswer");
  const b = def && effective(def, settings.shortcuts);
  return b?.enabled && b.keys ? displayKeys(b.keys) : t("Off");
}

/**
 * The folder the answer key reads during a call: the passages that fit the
 * question go to the brain with it. Saved as `companyFolder`; empty is none.
 */
function companyFolderSection(): HTMLElement {
  const input = h("input", {
    type: "text", value: settings.companyFolder, autocomplete: "off", spellcheck: "false",
    placeholder: t("The full path of a folder"), style: "flex:1 1 auto;min-width:0",
  }) as HTMLInputElement;
  const saveBtn = h("button", { text: t("Save") });
  const dotEl = statusDot(false);
  const status = h("div", { class: "hint", style: "padding-top:5px" });
  const describe = async () => {
    const path = settings.companyFolder;
    if (!path) {
      dotEl.style.background = "#6b7079";
      status.textContent = t("No folder yet.");
      return;
    }
    const info = await Bridge.notesFolderInfo(path);
    dotEl.style.background = info?.exists && info.files > 0 ? "#22c55e" : "#f5a524";
    status.textContent = !info?.exists
      ? t("This folder doesn't exist.")
      : tn("{count} file Ciel can read here.", "{count} files Ciel can read here.", info.files);
  };
  void describe();
  saveBtn.addEventListener("click", async () => {
    const value = input.value.trim();
    if (value && !isFullPath(value)) {
      dotEl.style.background = "#f4505e";
      status.textContent = t("Enter the full path of a folder.");
      return;
    }
    settings.companyFolder = value;
    await save();
    await describe();
  });
  return h("section", {},
    h("h2", {}, h("span", { text: t("Company folder") })),
    h("div", { class: "row" }, input, saveBtn, dotEl),
    status,
    h("div", { class: "hint", text: t("During a call the Notetaker records, the answer key ({keys}) reads this folder as it is then: the passages that fit the question go to the brain with it, with Claude to Anthropic. Text files: Markdown, text, CSV, JSON, YAML, HTML.", { keys: answerKeys() }) }),
    // Off by default: it sends the call's words without a press (notes/answer.rs).
    h("div", { class: "row", style: "margin-top:12px" },
      h("label", { text: t("Prepare answers ahead") }),
      toggle(settings.prepareAnswers, (on) => { settings.prepareAnswers = on; void save(); })),
    h("div", { class: "hint", text: t("When the others ask you a question during a call, Ciel writes the answer before you press the key, and the key's button lights up. With Claude, up to the last half hour of the call goes to Anthropic with each question, pressed or not.") }),
  );
}

// ── Your work (work.rs) ───────────────────────────────────────────────────────

/**
 * The folders of the user's work: what « OK Ciel » is told of their projects
 * at the start of a conversation, with the list of what must be done. Saved
 * as `workFolders`; with none, nothing is looked at.
 */
function workSection(): HTMLElement {
  const list = h("div", {});
  const input = h("input", {
    type: "text", autocomplete: "off", spellcheck: "false",
    placeholder: t("The full path of a folder"), style: "flex:1 1 auto;min-width:0",
  }) as HTMLInputElement;
  const addBtn = h("button", { text: t("Add") });
  const status = h("div", { class: "hint", style: "padding-top:5px" });
  const file = h("label", { style: "flex:1 1 auto;min-width:0;overflow-wrap:anywhere" });
  void Bridge.workFile().then((path) => { file.textContent = path ?? ""; });
  const draw = async () => {
    const folders = settings.workFolders;
    const there = folders.length ? await Bridge.workFoldersExist(folders) : [];
    clear(list);
    folders.forEach((folder, i) => {
      list.append(h("div", { class: "row" },
        statusDot(there?.[i] !== false),
        h("label", { text: folder, style: "flex:1 1 auto;min-width:0;overflow-wrap:anywhere" }),
        h("button", {
          class: "danger", text: t("Remove"),
          onclick: () => {
            settings.workFolders = settings.workFolders.filter((f) => f !== folder);
            void save().then(draw);
          },
        })));
    });
    status.textContent = folders.length === 0
      ? t("No folder yet.")
      : there?.some((ok) => !ok) ? t("This folder doesn't exist.") : "";
  };
  void draw();
  const add = async () => {
    const value = input.value.trim();
    if (!value) return;
    if (!isFullPath(value)) {
      status.textContent = t("Enter the full path of a folder.");
      return;
    }
    if (!settings.workFolders.some((f) => f.toLowerCase() === value.toLowerCase())) {
      settings.workFolders = [...settings.workFolders, value];
      await save();
    }
    input.value = "";
    await draw();
  };
  addBtn.addEventListener("click", () => void add());
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") void add(); });
  return h("section", {},
    h("h2", {}, h("span", { text: t("Your work") })),
    list,
    h("div", { class: "row" }, input, addBtn),
    status,
    h("div", { class: "hint", text: t("When you talk to Ciel, it looks at these folders: for each project, its branch, what isn't committed and its last commits; for any other folder, the names of the files changed lately. That and your list of what must be done go to the brain with your question, with Claude to Anthropic. Never what is inside a file.") }),
    h("div", { class: "row", style: "margin-top:12px" }, file, h("button", { text: t("Open"), onclick: () => void Bridge.workOpen() })),
    h("div", { class: "hint", text: t("Your list of what must be done is this file. Tell Ciel to note something, or that one is done, or edit it yourself.") }),
    // Off by default: a conversation otherwise lives in memory only (talks.rs).
    h("div", { class: "row", style: "margin-top:12px" },
      h("label", { text: t("Remember what we say") }),
      toggle(settings.rememberTalks, (on) => { settings.rememberTalks = on; void save(); })),
    h("div", { class: "hint", text: t("Ciel notes what you ask it out loud and what it answered in talks.md, beside your list, and reads the latest back at the start of a conversation: it follows on even after a restart. The words only, never the sound. With Claude, they go to Anthropic with your question.") }),
    // Off by default: Claude's own list of scheduled tasks is read only once asked (schedules.rs).
    h("div", { class: "row", style: "margin-top:12px" },
      h("label", { text: t("Claude's scheduled tasks") }),
      toggle(settings.scheduledTasks, (on) => { settings.scheduledTasks = on; void save(); })),
    h("div", { class: "hint", text: t("With your work, Ciel also tells its brain of the tasks you scheduled in the Claude app: each one's name, when it runs, when it last ran, and the line that says what it is for. It reads that from Claude's own list on this computer when you talk to it; never a task's instructions, and nothing else of Claude's. With Claude, those lines go to Anthropic with your question.") }),
  );
}

/**
 * Speak up on Discord (discord.rs): the user's own bot writes to them while
 * they are away. Its token goes to the keychain; the switch and their user
 * ID are saved in `speakUp`.
 */
function discordRows(set: (change: Partial<SpeakUp>) => void): HTMLElement[] {
  const KEY = "discord-bot-token";
  const dot = statusDot(false);
  const token = h("input", {
    type: "password", placeholder: t("Bot token"), autocomplete: "off", spellcheck: "false", style: "flex:1 1 auto;min-width:0",
  }) as HTMLInputElement;
  const removeBtn = h("button", { class: "danger", text: t("Remove"), style: "display:none" });
  const feedback = h("div", {});
  const say = (ok: boolean, text: string) => {
    clear(feedback);
    feedback.append(h("div", { class: ok ? "notice ok" : "notice err", text }));
  };
  const refresh = async () => {
    const present = (await Bridge.secretPresent(KEY)) ?? false;
    dot.style.background = present ? "#22c55e" : "#f4505e";
    token.placeholder = present ? `••••••••••••  ${t("(stored)")}` : t("Bot token");
    removeBtn.style.display = present ? "" : "none";
  };
  void refresh();
  const saveToken = async () => {
    const value = token.value.trim();
    if (!value) return;
    try {
      await Bridge.secretSet(KEY, value);
      token.value = "";
      say(true, t("Saved. It never touches disk."));
    } catch (err) {
      say(false, t("Could not save: {error}", { error: String(err) }));
    }
    await refresh();
  };
  removeBtn.addEventListener("click", async () => {
    try {
      await Bridge.secretClear(KEY);
      say(true, t("Key removed."));
    } catch (err) {
      say(false, t("Could not remove: {error}", { error: String(err) }));
    }
    await refresh();
  });
  const user = h("input", {
    type: "text", inputmode: "numeric", value: settings.speakUp.discordUser, placeholder: "123456789012345678",
    autocomplete: "off", spellcheck: "false", style: "width:200px",
  }) as HTMLInputElement;
  user.addEventListener("change", () => set({ discordUser: user.value.trim() }));
  const testBtn = h("button", { text: t("Send a test message") });
  testBtn.addEventListener("click", async () => {
    // The ID typed but not yet left: saved first, so the test uses it.
    if (user.value.trim() !== settings.speakUp.discordUser) {
      settings.speakUp = { ...settings.speakUp, discordUser: user.value.trim() };
      await save();
    }
    try {
      await Bridge.discordTest();
      say(true, t("Sent: look at your direct messages on Discord."));
    } catch (err) {
      say(false, String(err));
    }
  });
  return [
    h("div", { class: "row", style: "margin-top:12px" },
      h("label", { text: t("On Discord when you are away") }), toggle(settings.speakUp.discord, (discord) => set({ discord }))),
    h("div", { class: "row" },
      dot, token, h("button", { class: "primary", text: t("Save key"), onclick: () => void saveToken() }), removeBtn),
    h("div", { class: "row" }, h("label", { text: t("Your Discord user ID") }), user),
    h("div", { class: "row" }, h("label", {}), testBtn),
    feedback,
    h("div", { class: "hint", text: t("Make a bot of your own in Discord's developer portal, add it to a server you are in, then give Ciel its token and your own user ID. While you are away from your desk, Ciel writes you there what it would have said aloud. What you write back goes to Ciel's brain like words spoken to it, and it answers there. From there, an agent's request is answered only by your reply with its code, if you turned that on, and a session is never started. Ciel asks Discord for your messages only while you are away, and the token stays in the {store}.", { store: KEY_STORE }) }),
  ];
}

/**
 * Speak up (speakup.rs, desk.rs): what Ciel says aloud without being asked,
 * and the days and hours you are at your desk to hear it. Saved as `speakUp`;
 * off until turned on.
 */
function speakSection(): HTMLElement {
  const prefs = () => settings.speakUp;
  const set = (change: Partial<SpeakUp>) => {
    settings.speakUp = { ...settings.speakUp, ...change };
    void save();
  };
  const dayName = new Intl.DateTimeFormat(language(), { weekday: "short", timeZone: "UTC" });
  const time = (label: string, value: string, change: (v: string) => void) => {
    const input = h("input", { type: "time", "aria-label": label, value, style: "width:110px" }) as HTMLInputElement;
    input.addEventListener("change", () => { if (input.value) change(input.value); });
    return input;
  };
  // Your hours: one period or several, each with its days (desk.rs). An older
  // settings file has only days, from and to: that is the first period. The
  // first is also kept there, for an older Ciel.
  const periods = (): Period[] => prefs().periods.length
    ? prefs().periods
    : [{ days: prefs().days, from: prefs().from, to: prefs().to }];
  const setPeriods = (next: Period[]) => {
    const first = next[0];
    set({ periods: next, ...(first ? { days: first.days, from: first.from, to: first.to } : {}) });
    drawPeriods();
  };
  const change = (i: number, part: Partial<Period>) => setPeriods(periods().map((p, j) => (j === i ? { ...p, ...part } : p)));
  const hoursBox = h("div", {});
  const drawPeriods = () => {
    clear(hoursBox);
    const all = periods();
    all.forEach((period, i) => {
      const days = h("div", { style: "display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end" });
      for (let day = 0; day < 7; day++) {
        const on = period.days.includes(day);
        days.append(h("button", {
          // 5 January 2026 is a Monday.
          text: dayName.format(new Date(Date.UTC(2026, 0, 5 + day))),
          "aria-pressed": on, style: on ? "" : "opacity:.4",
          onclick: () => change(i, { days: on ? period.days.filter((d) => d !== day) : [...period.days, day].sort() }),
        }));
      }
      hoursBox.append(
        h("div", { class: "row", style: i === 0 ? "margin-top:12px" : "margin-top:10px" },
          h("label", { text: i === 0 ? t("At your desk") : "" }), days),
        h("div", { class: "row" },
          h("label", {}),
          time(t("Start time"), period.from, (from) => change(i, { from })),
          h("span", { class: "hint", text: "→" }),
          time(t("End time"), period.to, (to) => change(i, { to })),
          ...(all.length > 1
            ? [h("button", { class: "danger", text: t("Remove"), onclick: () => setPeriods(all.filter((_, j) => j !== i)) })]
            : [])),
      );
    });
    if (all.length < 12) {
      hoursBox.append(h("div", { class: "row" }, h("label", {}),
        h("button", { text: t("Add hours"), onclick: () => setPeriods([...all, { days: [5, 6], from: "00:00", to: "00:00" }]) })));
    }
  };
  drawPeriods();
  return h("section", {},
    h("h2", {}, h("span", { text: t("Speak up") })),
    h("div", { class: "row" }, h("label", { text: t("Ciel tells you aloud") }), toggle(prefs().on, (on) => set({ on }))),
    h("div", { class: "hint", text: t("Without being asked, Ciel says in a few words what waits for you; the card shows in the island as before. Only while « OK Ciel » is listening and you are at your desk, never during a meeting, a recorded call, a dictation or a presentation. It answers nothing for you, unless you turn on answering agents below.") }),
    h("div", { class: "row", style: "margin-top:12px" },
      h("label", { text: t("An agent needs you") }), toggle(prefs().needs, (needs) => set({ needs }))),
    h("div", { class: "row" }, h("label", { text: t("An agent has finished") }), toggle(prefs().done, (done) => set({ done }))),
    h("div", { class: "row" }, h("label", { text: t("A meeting is about to start") }), toggle(prefs().meeting, (meeting) => set({ meeting }))),
    h("div", { class: "row" }, h("label", { text: t("Morning brief") }), toggle(prefs().brief, (brief) => set({ brief }))),
    h("div", { class: "hint", text: t("An agent is said to have finished after a minute of work or more. The morning brief comes once a day, the first time you are at your desk within four hours of the start of your hours: your list, your projects and your meetings, as Ciel's brain tells them.") }),
    // Off by default: a request answered without a click (asked.rs).
    h("div", { class: "row", style: "margin-top:12px" },
      h("label", { text: t("Answer agents by voice and on Discord") }), toggle(prefs().answer, (answer) => set({ answer }))),
    h("div", { class: "hint", text: t("When an agent asks for a permission, Ciel reads it to you and asks; your answer allows or denies it, as a click would. Away, it writes it to you on Discord with a code, and only your reply with that code answers it. Never « Don't ask again », never a request of Ciel's own, never an agent's question: those wait for a click.") }),
    // Off by default: the journal and what Ciel learns from it (learn.rs).
    h("div", { class: "row", style: "margin-top:12px" },
      h("label", { text: t("Learn from my answers") }), toggle(prefs().learn, (learn) => set({ learn }))),
    h("div", { class: "hint", text: t("Each answer you give an agent, by click, voice or Discord, goes in a journal on this computer (approvals.jsonl in Ciel's folder). When you always allow the same thing in a project, Ciel's brain judges whether it is safe and asks you at your desk whether Ciel may allow it on its own from then on. Your yes makes it a remembered answer you can remove in Settings → Agents; nothing destructive is ever put forward.") }),
    hoursBox,
    h("div", { class: "hint", text: t("Ciel takes you to be at your desk on these days, between these hours, while your session is unlocked. Add hours for a day in two parts or for other days; 00:00 → 00:00 is the whole day. Tell it « I'm leaving » or « I'm back » to say otherwise for the day.") }),
    ...discordRows(set),
  );
}

// ── Active pills section ──────────────────────────────────────────────────────

/**
 * The tools you use (Mac 0.1.1–0.1.2): pick the main workspace tool, which is
 * always on and takes no slot, and declare the agents and chat providers you
 * want as pills. Services are declared in Integrations below, next to their keys.
 */
function activePillsSection(connected: Record<string, boolean>): HTMLElement {
  const slots = h("div", { class: "hint" });
  const main = h("select", {}) as HTMLSelectElement;
  for (const def of mainPillChoices()) main.append(h("option", { value: def.id, text: def.name }));
  // Ciel for someone who doesn't code: no pill is always on (NO_MAIN_PILL).
  main.append(h("option", { value: NO_MAIN_PILL, text: t("None — I don't code") }));
  main.addEventListener("change", () => {
    const next = chooseMainPill(settings, main.value);
    if (!next) return;
    settings.mainPill = next.mainPill;
    settings.activeIntegrations = next.activeIntegrations;
    declaredChanged();
  });
  const groups = h("div", { style: "display:flex;flex-direction:column;gap:12px" });

  /** Why a pill would show nothing yet, as on the Mac's row. */
  function hint(def: PillDefinition): string | null {
    if (isComingSoon(def.id)) return t("Coming soon");
    if (def.connect.kind === "hooks" && !connected[def.id]) return t("Hooks not installed");
    if (def.connect.kind === "key" && !connected[def.id]) return t("Key not configured");
    if (def.connect.kind === "server" && !settings[def.connect.field]) return t("Not connected");
    return null;
  }

  function row(def: PillDefinition): HTMLElement {
    const isMain = def.id === settings.mainPill;
    const on = settings.activeIntegrations.includes(def.id);
    const full = !isMain && !on && settings.activeIntegrations.length >= MAX_ACTIVE;
    const el = h("div", { class: full ? "pill-row full" : "pill-row" },
      colorDot(def, "width:10px;height:10px", () => settings.pillColors, pickColor),
      h("span", { class: "name", text: def.name }),
    );
    if (isMain) {
      el.append(h("span", { class: "state", text: t("Main") }));
      return el;
    }
    const why = hint(def);
    el.append(h("span", { class: "state", text: why ?? "" }));
    const sw = h("button", { class: on ? "switch on" : "switch", "aria-label": def.name, "aria-pressed": on });
    sw.disabled = full;
    sw.addEventListener("click", () => {
      const next = toggleDeclared(settings, def.id);
      if (!next) return;
      settings.activeIntegrations = next;
      declaredChanged();
    });
    el.append(sw);
    return el;
  }

  function draw() {
    const used = settings.activeIntegrations.length;
    slots.textContent = t("{used}/{max} slots in use — the main tool doesn't take one.", { used, max: MAX_ACTIVE });
    slots.classList.toggle("full", used >= MAX_ACTIVE);
    main.value = settings.mainPill;
    clear(groups);
    for (const cat of PILL_CATEGORIES) {
      if (cat.id === "service") continue;
      const pills = availablePills().filter((p) => p.category === cat.id);
      if (pills.length === 0) continue;
      groups.append(h("div", { class: "pill-group" }, h("h3", { text: t(cat.title) }), ...pills.map(row)));
    }
  }
  declaredViews.push(draw);
  draw();

  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: t("Active pills") })),
    h("div", { class: "hint", text: t("Choose the tools you use. Ciel only shows what you declare here.") }),
    slots,
    h("div", { class: "row" }, h("label", { text: t("Main tool") }), main),
    groups,
  );
}

// ── Chat providers section ────────────────────────────────────────────────────

const CHAT_STRINGS = {
  get providersTitle() { return t("Chat providers"); },
  get providersHint() { return t("Chat with Google AI, OpenAI or OpenRouter instead of Claude: add a key here, then click the model name above the chat box to switch provider and model. Keys stay in the system keychain. These providers get no web search and no tools: they can answer, never act on this computer."); },
  get stored() { return `••••••••  ${t("(stored)")}`; },
  get save() { return t("Save"); },
  get remove() { return t("Remove"); },
  get localTitle() { return t("Local models"); },
  get localHint() { return t("Chat with a model you run yourself: Ollama or LM Studio (leave the address empty for the usual one on this computer), or any server that speaks the OpenAI API, such as vLLM or llama.cpp. Once connected, pick it above the chat box."); },
  get connect() { return t("Connect"); },
  get connecting() { return t("Connecting…"); },
  get disconnect() { return t("Disconnect"); },
  get useInChat() { return t("Use in chat"); },
  get inUse() { return t("In use"); },
  get keyOptional() { return t("API key (optional)"); },
  get localOnly() { return t("Nothing leaves your PC: the server runs on this computer."); },
  get remote() { return t("This address is another machine: what you ask is sent to it."); },
  get remoteHttp() { return t("This address is another machine, over plain http: what you ask travels unencrypted."); },
  get keyOverHttp() { return t("Warning: the key would be sent unencrypted (http://) to another machine. Use https://, or a server on this computer."); },
  get invalid() { return t("Not a valid http:// or https:// address."); },
  noModels: (name: string) => t("No models yet. Download one in {name} first.", { name }),
  models: (n: number) => tn("{count} model", "{count} models", n),
};

interface CloudDef {
  id: "google" | "openai" | "openrouter";
  name: string;
  placeholder: string;
  where: string;
}

const CLOUD: CloudDef[] = [
  { id: "google", name: "Google AI", placeholder: "AIza…", where: "aistudio.google.com" },
  { id: "openai", name: "OpenAI", placeholder: "sk-…", where: "platform.openai.com" },
  { id: "openrouter", name: "OpenRouter", placeholder: "sk-or-…", where: "openrouter.ai/keys" },
];

function chatProvidersSection(
  present: Record<string, boolean>,
): HTMLElement {
  const list = h("div", { style: "display:flex;flex-direction:column;gap:8px" });
  for (const def of CLOUD) {
    const p = providerDef(def.id);
    const key = p.key!;
    const input = h("input", {
      type: "password",
      placeholder: present[key] ? CHAT_STRINGS.stored : def.placeholder,
      autocomplete: "off",
      spellcheck: "false",
      style: "flex:1 1 auto;min-width:0",
    }) as HTMLInputElement;
    const dotEl = statusDot(present[key] ?? false);
    const saveBtn = h("button", { text: CHAT_STRINGS.save });
    const removeBtn = h("button", { class: "danger", text: CHAT_STRINGS.remove });
    const refresh = () => {
      input.placeholder = present[key] ? CHAT_STRINGS.stored : def.placeholder;
      dotEl.style.background = present[key] ? "#22c55e" : "#f4505e";
      removeBtn.style.display = present[key] ? "" : "none";
    };
    saveBtn.addEventListener("click", async () => {
      const value = input.value.trim();
      if (!value) return;
      try {
        await Bridge.secretSet(key, value);
        present[key] = true;
        input.value = "";
      } catch {
        dotEl.style.background = "#f5a524";
        return;
      }
      refresh();
    });
    removeBtn.addEventListener("click", async () => {
      try {
        await Bridge.secretClear(key);
        present[key] = false;
      } catch {
        dotEl.style.background = "#f5a524";
        return;
      }
      refresh();
    });
    refresh();
    list.append(
      h("div", { class: "row" },
        h("label", {},
          h("i", { class: "dot", style: `background:${p.accent};margin-right:8px` }),
          h("span", { text: def.name }),
        ),
        input, saveBtn, removeBtn, dotEl,
      ),
      h("div", { class: "hint", style: "margin:-4px 0 0 144px", text: t("Key from {site}", { site: def.where }) }),
    );
  }
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: CHAT_STRINGS.providersTitle })),
    h("div", { class: "hint", text: CHAT_STRINGS.providersHint }),
    list,
  );
}

// ── Local models section ──────────────────────────────────────────────────────

type LocalId = "ollama" | "lmstudio" | "custom";

/** Redraws the local models section after a change made elsewhere (the island). */
let localRedraw: (() => void) | null = null;

const LOCAL: Record<LocalId, { name: string; usual: string }> = {
  ollama: { name: "Ollama", usual: "http://127.0.0.1:11434" },
  lmstudio: { name: "LM Studio", usual: "http://127.0.0.1:1234" },
  // No usual address: any server that speaks the OpenAI API.
  custom: { name: N_("OpenAI-compatible"), usual: "" },
};

/** What an address means for the user's data, as a hint line. */
function exposureNotice(url: string, withKey: boolean): HTMLElement | null {
  switch (urlExposure(url)) {
    case "local":
      return h("div", { class: "hint", text: CHAT_STRINGS.localOnly });
    case "remote":
      return h("div", { class: "hint", text: CHAT_STRINGS.remote });
    case "remote-http":
      return withKey
        ? h("div", { class: "notice warn", text: CHAT_STRINGS.keyOverHttp })
        : h("div", { class: "hint", text: CHAT_STRINGS.remoteHttp });
    case "invalid":
      return url.trim() ? h("div", { class: "notice err", text: CHAT_STRINGS.invalid }) : null;
  }
}

function localSection(customKey: boolean): HTMLElement {
  const body = h("div", { style: "display:flex;flex-direction:column;gap:14px" });
  const section = h(
    "section",
    {},
    h("h2", {}, h("span", { text: CHAT_STRINGS.localTitle })),
    h("div", { class: "hint", text: CHAT_STRINGS.localHint }),
    body,
  );
  const redraw = () => {
    clear(body);
    for (const id of Object.keys(LOCAL) as LocalId[]) body.append(serverBlock(id));
  };

  function serverBlock(id: LocalId): HTMLElement {
    const def = LOCAL[id];
    const p = providerDef(id);
    const field = p.urlField!;
    const connected = settings[field] !== "";
    const status = h("div", {});
    const exposure = h("div", {});
    const label = h("label", {},
      h("i", { class: "dot", style: `background:${p.accent};margin-right:8px` }),
      h("span", { text: t(def.name) }),
    );
    const block = h("div", { style: "display:flex;flex-direction:column;gap:6px" });

    if (connected) {
      const inUse = settings.chatProvider === id;
      const use = h("button", { class: inUse ? "" : "primary", text: inUse ? CHAT_STRINGS.inUse : CHAT_STRINGS.useInChat });
      use.disabled = inUse;
      use.addEventListener("click", () => {
        settings.chatProvider = id;
        void save().then(redraw);
      });
      const disconnect = h("button", { class: "danger", text: CHAT_STRINGS.disconnect });
      disconnect.addEventListener("click", async () => {
        settings[field] = "";
        if (settings.chatProvider === id) settings.chatProvider = "anthropic";
        if (id === "custom") {
          await Bridge.secretClear(CUSTOM_SERVER_KEY).catch(() => {});
          customKey = false;
        }
        await save();
        redraw();
      });
      block.append(
        h("div", { class: "row" }, label, h("span", { class: "path", text: settings[field] }), statusDot(true), use, disconnect),
        status,
      );
      exposure.append(exposureNotice(settings[field], id === "custom" && customKey) ?? "");
      block.append(exposure);
      return block;
    }

    const input = h("input", {
      type: "text",
      placeholder: def.usual || "https://llm.example.com",
      style: "flex:1 1 auto;min-width:0",
      spellcheck: "false",
      autocomplete: "off",
    }) as HTMLInputElement;
    // A custom server may want a key; it goes to the keychain, never to settings.json.
    const key = h("input", {
      type: "password",
      placeholder: customKey ? CHAT_STRINGS.stored : CHAT_STRINGS.keyOptional,
      style: "flex:1 1 auto;min-width:0",
      autocomplete: "off",
      spellcheck: "false",
    }) as HTMLInputElement;
    const connect = h("button", { class: "primary", text: CHAT_STRINGS.connect });

    const showExposure = () => {
      clear(exposure);
      const withKey = id === "custom" && (customKey || key.value.trim() !== "");
      const notice = exposureNotice(input.value || def.usual, withKey);
      if (notice) exposure.append(notice);
    };
    input.addEventListener("input", showExposure);
    key.addEventListener("input", showExposure);

    connect.addEventListener("click", async () => {
      connect.disabled = true;
      clear(status);
      status.append(h("div", { class: "hint", text: CHAT_STRINGS.connecting }));
      try {
        if (id === "custom" && key.value.trim()) {
          // Stored with this address: the key is only ever sent there.
          await Bridge.localSetKey(input.value || def.usual, key.value.trim());
          key.value = "";
          customKey = true;
        }
        const server = await Bridge.localConnect(id, input.value);
        if (!server.models.length) {
          clear(status);
          status.append(h("div", { class: "notice err", text: CHAT_STRINGS.noModels(t(def.name)) }));
        } else {
          settings[field] = server.url;
          if (!server.models.includes(settings.chatModels[id] ?? "")) {
            settings.chatModels = { ...settings.chatModels, [id]: server.models[0] };
          }
          await save();
          redraw();
          return;
        }
      } catch (err) {
        clear(status);
        status.append(h("div", { class: "notice err", text: String(err).replace(/^Error:\s*/, "") }));
      }
      connect.disabled = false;
    });

    block.append(h("div", { class: "row" }, label, input, connect));
    if (id === "custom") block.append(h("div", { class: "row" }, h("label", { text: "" }), key));
    block.append(status, exposure);
    showExposure();
    return block;
  }

  redraw();
  localRedraw = redraw;
  return section;
}

// ── Integrations section ──────────────────────────────────────────────────────

interface IntegrationDef {
  id: string;
  name: string;
  color: string;
  /** Credential Manager keys, in the order they are shown. */
  fields: { key: string; label: string; placeholder: string; secret: boolean }[];
  /** What the key needs, shown under its field. */
  hint?: string;
}

const INTEGRATIONS: IntegrationDef[] = [
  { id: "integration_stripe", name: "Stripe", color: "#0570DE",
    fields: [{ key: "stripe-api-key", label: N_("Secret key"), placeholder: "sk_live_…", secret: true }] },
  { id: "integration_github", name: "GitHub", color: "#F4505E",
    fields: [{ key: "github-token", label: N_("Token"), placeholder: "ghp_…", secret: true }],
    hint: N_("Classic token with the repo scope, or fine-grained with read access to Pull requests, Commit statuses and Actions.") },
  { id: "integration_vercel", name: "Vercel", color: "#7C5CFF",
    fields: [{ key: "vercel-token", label: N_("Token"), placeholder: "…", secret: true }] },
  { id: "integration_n8n", name: "n8n", color: "#F29B38",
    fields: [
      { key: "n8n-url", label: N_("Instance URL"), placeholder: "https://n8n.example.com", secret: false },
      { key: "n8n-api-key", label: N_("API key"), placeholder: "…", secret: true },
    ] },
  { id: "integration_resend", name: "Resend", color: "#22C55E",
    fields: [{ key: "resend-api-key", label: N_("API key"), placeholder: "re_…", secret: true }] },
  { id: "integration_gmail", name: "Gmail", color: "#EA4335",
    fields: [
      { key: "gmail-address", label: N_("Gmail address"), placeholder: "you@gmail.com", secret: false },
      { key: "gmail-app-password", label: N_("App password"), placeholder: "abcd efgh ijkl mnop", secret: true },
    ],
    hint: N_("An app password from your Google account, which needs 2-Step Verification: myaccount.google.com/apppasswords. Ciel reads only who new mail is from and its subject.") },
  { id: "integration_notion", name: "Notion", color: "#8C8C8C",
    fields: [{ key: "notion-api-key", label: N_("Integration token"), placeholder: "ntn_…", secret: true }] },
  { id: "integration_calcom", name: "Cal.com", color: "#C9956A",
    fields: [{ key: "calcom-api-key", label: N_("API key"), placeholder: "cal_…", secret: true }] },
  // Secret iCal links, read-only, no sign-in (src-tauri/src/calendar/).
  { id: "integration_calendar", name: "Calendar", color: "#F472B6",
    fields: [
      { key: "calendar-ics-1", label: N_("Calendar link"), placeholder: "https://calendar.google.com/calendar/ical/…/basic.ics", secret: true },
      { key: "calendar-ics-2", label: N_("Another calendar"), placeholder: "webcal://…", secret: true },
      { key: "calendar-ics-3", label: N_("Another calendar"), placeholder: "webcal://…", secret: true },
    ],
    hint: N_("A calendar's secret iCal link. Google Calendar: Settings → your calendar → Integrate calendar → Secret address in iCal format. Outlook: Settings → Calendar → Shared calendars → Publish a calendar, with Can view all details. iCloud: share the calendar as a public calendar. The link is as secret as a password: it stays in the keychain.") },
  // Nothing to enter: Spotify is read from the OS (src-tauri/src/spotify.rs).
  { id: "integration_spotify", name: "Spotify", color: "#1DB954", fields: [] },
  // No key either: a folder on this computer (src-tauri/src/finance.rs).
  { id: "integration_finance", get name() { return t("Finance"); }, color: "#10B981", fields: [] },
  // An address to give monitoring tools; its token is made by Ciel (src-tauri/src/alerts.rs).
  { id: "integration_alerts", get name() { return t("Alerts"); }, color: "#F97316", fields: [] },
  // Nothing to enter: this computer, read by Ciel (src-tauri/src/system.rs).
  { id: "integration_system", name: "System", color: "#22D3EE", fields: [] },
];

/**
 * The Alerts pill: its port, whether other computers may send, and its
 * address, shown with the token hidden and copied whole by Rust, so the token
 * never comes to this page.
 */
function alertsRows(): HTMLElement[] {
  const port = h("input", {
    type: "number", min: "1024", max: "65535", value: String(settings.alertsPort), style: "width:96px",
  }) as HTMLInputElement;
  const savePort = h("button", { text: t("Save") });
  const dotEl = statusDot(false);
  const address = h("code", {
    style: "flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px",
  });
  const status = h("div", { class: "hint", style: "padding-top:5px" });
  const copy = h("button", { text: t("Copy address") }) as HTMLButtonElement;
  const renew = h("button", { text: t("New address") }) as HTMLButtonElement;
  const zabbix = h("button", { text: t("Copy Zabbix script") }) as HTMLButtonElement;

  const describe = (info: AlertsInfo | null) => {
    if (!info) return;
    address.textContent = info.address;
    dotEl.style.background = info.listening ? "#22c55e" : info.error ? "#f4505e" : "#6b7079";
    status.textContent = info.error
      ?? (info.listening ? t("Listening on port {port}", { port: settings.alertsPort }) : t("Turn the pill on to listen."));
  };
  const refresh = () => void Bridge.alertsInfo().then(describe);
  // Ciel starts listening, or finds the port taken, a moment after a save.
  const refreshSoon = () => {
    refresh();
    window.setTimeout(refresh, 600);
    window.setTimeout(refresh, 2500);
  };
  declaredViews.push(refreshSoon);

  /** "Copied" on the button for a moment; the dot says when it failed. */
  const copied = (button: HTMLButtonElement, label: string, ok: boolean | null) => {
    if (!ok) {
      dotEl.style.background = "#f5a524";
      return;
    }
    button.textContent = t("Copied");
    window.setTimeout(() => (button.textContent = label), 1500);
  };

  savePort.addEventListener("click", async () => {
    const value = Number(port.value);
    if (!Number.isInteger(value) || value < 1024 || value > 65535) {
      dotEl.style.background = "#f4505e";
      status.textContent = t("Pick a port from 1024 to 65535.");
      return;
    }
    settings.alertsPort = value;
    await save();
    refreshSoon();
  });
  copy.addEventListener("click", async () => copied(copy, t("Copy address"), await Bridge.alertsCopyAddress()));
  // Two clicks: the tools still sending to the old address will be refused.
  let armed = 0;
  renew.addEventListener("click", async () => {
    if (!armed) {
      renew.textContent = t("Click again to replace it");
      armed = window.setTimeout(() => {
        armed = 0;
        renew.textContent = t("New address");
      }, 4000);
      return;
    }
    window.clearTimeout(armed);
    armed = 0;
    renew.textContent = t("New address");
    copied(renew, t("New address"), await Bridge.alertsNewAddress());
  });
  zabbix.addEventListener("click", async () => copied(zabbix, t("Copy Zabbix script"), await Bridge.alertsCopyZabbixScript()));

  refresh();
  return [
    h("div", { class: "row" },
      h("label", { style: "min-width:104px", text: t("Port") }),
      port, savePort, dotEl,
    ),
    h("div", { class: "row" },
      h("label", { text: t("Accept alerts from other computers") }),
      toggle(settings.alertsLan, (v) => {
        settings.alertsLan = v;
        void save().then(refreshSoon);
      }),
    ),
    h("div", { class: "hint", text: t("Off, only this computer can send. On, alerts and their token travel unencrypted on your network: keep it to a network you trust.") }),
    h("div", { class: "row" },
      h("label", { style: "min-width:104px", text: t("Address") }),
      address,
    ),
    h("div", { class: "row" }, copy, renew),
    status,
    h("div", { class: "hint", text: t("Paste the address in Grafana (Contact points → Webhook), Alertmanager (webhook_configs), Uptime Kuma (Notifications → Webhook, application/json) or any tool that can POST JSON. The token at its end is the pill's password: New address replaces it.") }),
    h("div", { class: "row" }, zabbix),
    h("div", { class: "hint", text: t("Zabbix: Alerts → Media types → Create media type, type Webhook, and paste the script. Its first lines list the parameters to add.") }),
  ];
}

/**
 * The Finance pill's folder: where it is, what is in it, and Open folder.
 * Saved as `financeFolder`; empty is Ciel's own folder.
 */
function financeFolderRows(): HTMLElement[] {
  const input = h("input", {
    type: "text", value: settings.financeFolder, autocomplete: "off", spellcheck: "false",
    style: "flex:1 1 auto;min-width:0",
  }) as HTMLInputElement;
  const saveBtn = h("button", { text: t("Save") });
  const openBtn = h("button", { text: t("Open folder") });
  const dotEl = statusDot(false);
  const status = h("div", { class: "hint", style: "padding-top:5px" });

  const describe = (info: FinanceFolderInfo | null) => {
    if (!info) return;
    input.placeholder = info.defaultPath;
    const missing = [info.hasExpenses ? "" : "expenses.csv", info.hasSettings ? "" : "settings.json"].filter(Boolean);
    dotEl.style.background = !info.exists || missing.length > 0 ? "#f5a524" : "#22c55e";
    status.textContent = !info.exists
      ? t("This folder doesn't exist yet: Ciel creates it the first time it's used.")
      : missing.length > 0
        ? t("Not found here: {files}. The defaults are used until they exist.", { files: missing.join(", ") })
        : t("Found expenses.csv and settings.json.");
  };
  void Bridge.financeFolderInfo().then(describe);

  saveBtn.addEventListener("click", async () => {
    const value = input.value.trim();
    if (value && !isFullPath(value)) {
      dotEl.style.background = "#f4505e";
      status.textContent = t("Enter the full path of a folder.");
      return;
    }
    settings.financeFolder = value;
    await save();
    describe(await Bridge.financeFolderInfo());
  });
  openBtn.addEventListener("click", async () => {
    await Bridge.financeOpenFolder();
    describe(await Bridge.financeFolderInfo());
  });

  return [
    h("div", { class: "row" },
      h("label", { style: "min-width:104px", text: t("Data folder") }),
      input, saveBtn, dotEl,
    ),
    h("div", { class: "row" }, openBtn),
    status,
    h("div", { class: "hint", text: t("Leave it empty for Ciel's own folder, or enter a folder that already holds expenses.csv and settings.json, such as a dashboard's data folder. Ciel adds expenses there and never changes settings.json.") }),
  ];
}

/** The Calendar pill's card before a meeting, in minutes; 0 is no card. */
const MEETING_CARD_CHOICES = [0, 1, 2, 5, 10, 15] as const;

/** When a meeting's card shows in the island, with Join and Take notes (`meetingReminderMinutes`). */
function meetingCardRows(): HTMLElement[] {
  const select = h("select", {}) as HTMLSelectElement;
  for (const m of MEETING_CARD_CHOICES) {
    select.append(h("option", { value: String(m), text: m === 0 ? t("Never") : t("{n} min before", { n: m }) }));
  }
  const current = settings.meetingReminderMinutes;
  select.value = String(MEETING_CARD_CHOICES.includes(current as never) ? current : 5);
  select.addEventListener("change", () => {
    settings.meetingReminderMinutes = Number(select.value);
    void save();
  });
  return [
    h("div", { class: "row" }, h("label", { style: "min-width:104px", text: t("Meeting card") }), select),
    h("div", { class: "hint", text: t("Before each meeting, a card in the island: Join opens its Meet, Teams or Zoom room, Take notes starts the Notetaker with the meeting's title and who is invited.") }),
  ];
}

const MAX_ACTIVE = MAX_DECLARED;

/** Everything that shows the declared pills, redrawn when any of them changes. */
const declaredViews: (() => void)[] = [];

function declaredChanged() {
  for (const redraw of declaredViews) redraw();
  void save();
}

function integrationsSection(present: Record<string, boolean>, offered: IntegrationDef[]): HTMLElement {
  const note = h("div", { class: "hint" });
  const list = h("div", { style: "display:flex;flex-direction:column;gap:14px" });

  function updateNote() {
    const used = settings.activeIntegrations.length;
    note.textContent = t("Pick up to {max} pills to show next to Ciel — {used}/{max} in use. Keys are stored in the {store}, never on disk.", { max: MAX_ACTIVE, used, store: KEY_STORE });
  }
  declaredViews.push(updateNote);

  for (const def of offered) {
    const active = settings.activeIntegrations.includes(def.id);
    const sw = h("button", { class: active ? "switch on" : "switch", "aria-label": def.name, "aria-pressed": active });
    sw.addEventListener("click", () => {
      const on = settings.activeIntegrations.includes(def.id);
      if (on) {
        settings.activeIntegrations = settings.activeIntegrations.filter((x) => x !== def.id);
      } else {
        if (settings.activeIntegrations.length >= MAX_ACTIVE) return;
        settings.activeIntegrations = [...settings.activeIntegrations, def.id];
      }
      sw.classList.toggle("on", !on);
      sw.setAttribute("aria-pressed", String(!on));
      declaredChanged();
    });

    const rows = h("div", { style: "display:flex;flex-direction:column;gap:6px;flex:1 1 auto;min-width:0" });
    for (const field of def.fields) {
      const input = h("input", {
        type: field.secret ? "password" : "text",
        placeholder: present[field.key] ? CHAT_STRINGS.stored : field.placeholder,
        autocomplete: "off",
        spellcheck: "false",
        style: "flex:1 1 auto;min-width:0",
      }) as HTMLInputElement;
      const saveBtn = h("button", { text: t("Save") });
      const dotEl = statusDot(present[field.key] ?? false);
      saveBtn.addEventListener("click", async () => {
        const value = input.value.trim();
        try {
          await Bridge.secretSet(field.key, value);
          present[field.key] = value.length > 0;
          input.value = "";
          input.placeholder = value ? CHAT_STRINGS.stored : field.placeholder;
          dotEl.style.background = value ? "#22c55e" : "#f4505e";
        } catch {
          dotEl.style.background = "#f5a524";
        }
      });
      rows.append(
        h("div", { class: "row" },
          h("label", { style: "min-width:104px", text: t(field.label) }),
          input, saveBtn, dotEl,
        ),
      );
    }

    if (def.hint) rows.append(h("div", { class: "hint", text: t(def.hint) }));
    if (def.id === "integration_finance") rows.append(...financeFolderRows());
    if (def.id === "integration_calendar") rows.append(...meetingCardRows());
    if (def.id === "integration_alerts") rows.append(...alertsRows());
    if (def.id === "integration_system") {
      rows.append(
        h("div", { class: "row" },
          h("label", { text: t("Warn me") }),
          toggle(settings.systemWarnings, (v) => { settings.systemWarnings = v; void save(); }),
        ),
        h("div", { class: "hint", text: t("A notification when CPU, memory, disk or temperature runs high, naming what uses the most, at most once an hour each. Ciel then looks every 30 seconds, even with the island shut.") }),
      );
    }
    if (def.id === "integration_spotify" && HOST_OS === "windows") {
      // Windows: the pill follows whatever plays, not Spotify alone.
      rows.append(h("div", {
        class: "hint",
        style: "padding-top:5px",
        text: t("Shows whatever is playing: Spotify, a browser, VLC, Media Player… The volume slider is Spotify's alone."),
      }));
    } else if (def.id === "integration_spotify") {
      // Linux follows any MPRIS player too, Spotify first when none plays.
      rows.append(h("div", {
        class: "hint",
        style: "padding-top:5px",
        text: t("Shows whatever is playing: Spotify, a browser, VLC, Rhythmbox…"),
      }));
    }

    list.append(
      h("div", { style: "display:flex;gap:12px;align-items:flex-start" },
        h("div", { style: "display:flex;align-items:center;gap:8px;min-width:132px;padding-top:4px" },
          sw,
          colorDot(def, "", () => settings.pillColors, pickColor),
          h("span", { class: "name", style: "font-size:12.5px", text: def.name }),
        ),
        rows,
      ),
    );
  }

  updateNote();
  return h("section", {}, h("h2", {}, h("span", { text: t("Integrations") })), note, list);
}

// ── General section ───────────────────────────────────────────────────────────

function soundSection(): HTMLElement {
  const volume = h("input", {
    type: "range", min: "0", max: "0.2", step: "0.005", "aria-label": t("Volume"),
    value: String(settings.soundVolume),
  }) as HTMLInputElement;
  volume.addEventListener("input", () => {
    settings.soundVolume = Number(volume.value);
    void save();
  });

  // Your own sounds: the folder, a reload, and how many are replaced.
  const customCount = h("span", { class: "hint" });
  const countCustom = () =>
    void Bridge.customSounds(SOUND_NAMES).then((own) => {
      const n = own?.length ?? 0;
      customCount.textContent = n > 0 ? t("{0} custom", { 0: n }) : "";
    });
  countCustom();
  const soundsFolder = h("button", { text: t("Open sounds folder"), onclick: () => void Bridge.revealSoundsFolder() });
  const reloadSounds = h("button", {
    text: t("Reload sounds"),
    onclick: () => void Bridge.reloadSounds().then(() => window.setTimeout(countCustom, 300)),
  });

  return h("section", {},
    h("h2", {}, h("span", { text: t("Sound") })),
    h("div", { class: "row" },
      h("label", { text: t("Sound") }),
      toggle(settings.soundEnabled, (v) => { settings.soundEnabled = v; void save(); }),
      volume,
    ),
    h("div", { class: "row" }, soundsFolder, reloadSounds, customCount),
    h("div", { class: "hint", text: t("Drop a file named like one of Ciel's sounds (finish.wav, approval.mp3, greet.m4a…) in the sounds folder to replace it, then Reload.") }),
  );
}

function behaviorSection(): HTMLElement {
  // Seconds after the pointer leaves the open island, or 0: never. A value set
  // before (any 5…120) stays on the list.
  const autoClose = h("select", {}) as HTMLSelectElement;
  const current = Math.round(settings.autoCloseInterval);
  const choices = [...new Set([5, 10, 15, 30, 60, 120, current])].filter((s) => s > 0).sort((a, b) => a - b);
  for (const s of choices) autoClose.append(h("option", { value: String(s), text: t("{n} seconds", { n: s }) }));
  autoClose.append(h("option", { value: "0", text: t("Never") }));
  autoClose.value = String(current);
  autoClose.addEventListener("change", () => {
    settings.autoCloseInterval = Number(autoClose.value);
    void save();
  });

  const screen = h("select", {}) as HTMLSelectElement;
  screen.append(
    h("option", { value: "primary", text: t("Main display") }),
    h("option", { value: "cursor", text: t("Display under the cursor") }),
  );
  screen.value = settings.screen;
  void Bridge.listMonitors().then((list) => {
    for (const m of list ?? []) screen.append(h("option", { value: m.key, text: m.label }));
    // Set again now the option exists. A display saved under an older key (moved,
    // resized, or saved before names were kept) is shown by its place or its
    // name; one that is gone shows as the main one.
    const saved = settings.screen;
    const [place, name] = saved.split("|");
    const keys = (list ?? []).map((m) => m.key);
    screen.value =
      keys.find((k) => k === saved) ??
      (saved.startsWith("at:") ? keys.find((k) => k.split("|")[0] === place) : undefined) ??
      (name ? keys.find((k) => k.split("|")[1] === name) : undefined) ??
      saved;
    if (!screen.value) screen.value = "primary";
  });
  screen.addEventListener("change", () => {
    settings.screen = screen.value;
    void save();
  });

  return h("section", {},
    h("h2", {}, h("span", { text: t("Behavior") })),
    h("div", { class: "row" },
      h("label", { text: t("Open on hover") }),
      toggle(settings.openOnHover, (v) => { settings.openOnHover = v; void save(); }),
    ),
    h("div", { class: "hint", text: t("Only the notch and sky island use this setting. The island folds shortly after the pointer leaves. Click inside to keep it open.") }),
    h("div", { class: "row" },
      h("label", { text: t("Auto-close") }),
      autoClose,
      h("span", { class: "hint", text: t("after you leave the island") }),
    ),
    h("div", { class: "row" },
      h("label", { text: t("Close when I click outside") }),
      toggle(settings.closeOnClickOutside, (v) => { settings.closeOnClickOutside = v; void save(); }),
    ),
    h("div", {
      class: "hint",
      text: clicksOutside
        ? t("A click anywhere else folds the open island. A card waiting for your answer stays open.")
        : t("Wayland shows no app the clicks in other windows: the open island folds a moment after the pointer leaves it instead."),
    }),
    h("div", { class: "row" },
      h("label", { text: t("Step aside for what is under the island") }),
      toggle(settings.stepAside, (v) => { settings.stepAside = v; void save(); }),
    ),
    h("div", { class: "hint", text: t("While it is small, the island slides away when the pointer comes from below or the side, or when you press Alt over it. Push the pointer against the top of the screen to reach it.") }),
    h("div", { class: "row" },
      h("label", { text: t("Island lives on") }),
      screen,
    ),
  );
}

function generalSection(ctx: HubContext): HTMLElement {
  const setup = h("button", { text: setupProgress(settings) ? t("Continue the setup") : t("Go through the setup again"), onclick: () => hub?.show("setup") });
  return h("section", {},
    h("h2", {}, h("span", { text: t("Window") })),
    h("div", { class: "row" }, h("label", { text: t("Colours") }), themePicker("windowTheme", applyTheme)),
    languageRow(),
    clockRow(),
    h("h2", {}, h("span", { text: t("App") })),
    h("div", { class: "row" },
      h("label", { text: t("Launch at startup") }),
      toggle(settings.autostart, (v) => { settings.autostart = v; void save(); }),
    ),
    h("div", { class: "row" },
      h("label", { text: t("Open this window when you open Ciel") }),
      toggle(ctx.status.prefs.openAtLaunch, (on) => void ctx.setPrefs((p) => (p.openAtLaunch = on))),
    ),
    h("div", { class: "hint", text: t("Not when Ciel starts with the computer.") }),
    h("div", { class: "row" }, h("label", { text: t("Setup") }), setup),
    h("div", { class: "hint", text: t("The questions of the first launch: what Ciel follows, how the island opens, your tools, your voice.") }),
    ...demoRows(),
  );
}

/** The flip clock on the main display after a while, and the screens off at night (src-tauri/src/screensaver.rs). */
function screensaverSection(): HTMLElement {
  const choose = (values: number[], value: number, label: (v: number) => string, set: (v: number) => void) => {
    const select = h("select", {}) as HTMLSelectElement;
    for (const v of values) select.append(h("option", { value: String(v), text: label(v) }));
    select.value = String(values.includes(value) ? value : values[0]);
    select.addEventListener("change", () => {
      set(Number(select.value));
      void save();
    });
    return select;
  };
  const time = (label: string, value: string, set: (v: string) => void) => {
    const input = h("input", { type: "time", "aria-label": label, value, style: "width:110px" }) as HTMLInputElement;
    input.addEventListener("change", () => {
      if (!input.value) return;
      set(input.value);
      void save();
    });
    return input;
  };
  const sizes = () => {
    const select = h("select", {}) as HTMLSelectElement;
    for (const [value, label] of [["small", t("Small")], ["medium", t("Medium")], ["large", t("Large")]] as const) {
      select.append(h("option", { value, text: label }));
    }
    select.value = settings.screensaverSize;
    select.addEventListener("change", () => {
      settings.screensaverSize = select.value as typeof settings.screensaverSize;
      void save();
    });
    return select;
  };
  const span = (minutes: number) =>
    minutes === 0 ? t("Right away") : minutes < 60 ? t("{0} min", { 0: minutes }) : t("{0} h", { 0: minutes / 60 });
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: t("Screensaver") })),
    h("div", { class: "row" },
      h("label", { text: t("Flip clock after") }),
      choose([0, 2, 5, 10, 15, 30, 60], settings.screensaverMinutes, (m) => (m === 0 ? t("Never") : t("{0} min", { 0: m })), (m) => {
        settings.screensaverMinutes = m;
      }),
      h("button", { text: t("Preview"), onclick: () => void Bridge.screensaverPreview() }),
    ),
    h("div", { class: "hint", text: t("A flip clock on black, on the main display only, after these minutes without the mouse or a key. Keep it shorter than your system's own blank screen delay.") }),
    h("div", { class: "row" },
      h("label", { text: t("Clock size") }),
      sizes(),
    ),
    h("div", { class: "row" },
      h("label", { text: t("Show the date") }),
      toggle(settings.screensaverDate, (v) => { settings.screensaverDate = v; void save(); }),
    ),
    h("div", { class: "row" },
      h("label", { text: t("Screens off at night") }),
      toggle(settings.nightOff, (v) => { settings.nightOff = v; void save(); }),
    ),
    h("div", { class: "row" },
      h("label", { text: t("Night") }),
      time(t("Start time"), settings.nightFrom, (v) => { settings.nightFrom = v; }),
      h("span", { class: "hint", text: "→" }),
      time(t("End time"), settings.nightUntil, (v) => { settings.nightUntil = v; }),
    ),
    h("div", { class: "row" },
      h("label", { text: t("Once the clock has shown") }),
      choose([0, 30, 60, 120, 240], settings.nightOffAfter, span, (m) => {
        settings.nightOffAfter = m;
      }),
    ),
    h("div", { class: "hint", text: t("At night, once the clock has shown that long, the screens go off. When the night ends they come back on, with the clock.") }),
  );
}

/** GNOME: the top bar hidden by Ciel's extension (src-tauri/src/gnome_ext.rs), the island at the very top. */
function gnomePanelRows(): HTMLElement {
  const box = h("div", { style: "display:contents" });
  void Bridge.gnomeExtensionStatus().then((ext) => {
    if (!ext?.available) return;
    const ready = ext.installed && ext.active;
    box.append(
      h("div", { class: "row" },
        h("label", { text: t("Hide GNOME's top bar") }),
        toggle(settings.hideGnomePanel, (v) => { settings.hideGnomePanel = v; void save(); }),
      ),
      h("div", {
        class: "hint",
        text: ready
          ? t("The island takes the top of the screen; the bar still shows in the Activities overview.")
          : t("Needs Ciel's extension for GNOME Shell: Preferences → Notifications → Open in the app."),
      }),
    );
  });
  return box;
}

/** Windows: every window of Ciel's left out of screen shares (src-tauri/src/capture.rs). Linux has no way to. */
function screenSharingRows(): HTMLElement[] {
  if (!navigator.userAgent.includes("Windows")) return [];
  // The answer key's cards in shares or not (src-tauri/src/capture.rs): a
  // choice only while Ciel is left out of them, else they are in anyway.
  const answers = [
    h("div", { class: "row" },
      h("label", { text: t("Show answers in screen shares") }),
      toggle(settings.answersInShares, (v) => { settings.answersInShares = v; void save(); }),
    ),
    h("div", { class: "hint", text: t("During a call the Notetaker records, the answer key's cards are in screen shares like the rest of your screen, so the others see them too. Off, only you see them.") }),
  ];
  const showAnswers = (on: boolean) => answers.forEach((e) => (e.style.display = on ? "" : "none"));
  showAnswers(settings.hideFromScreenSharing);
  return [
    h("div", { class: "row" },
      h("label", { text: t("Hide from screen sharing") }),
      toggle(settings.hideFromScreenSharing, (v) => { settings.hideFromScreenSharing = v; showAnswers(v); void save(); }),
    ),
    h("div", { class: "hint", text: t("Ciel stays on your screen but is left out of screen shares, recordings and screenshots, yours included. A camera pointed at the screen still sees everything.") }),
    ...answers,
  ];
}

/** 12 or 24 hours on the flip clocks: the island's, Home's and the screensaver's. */
function clockRow(): HTMLElement {
  const select = h("select", {}) as HTMLSelectElement;
  for (const [value, label] of [["auto", t("Automatic")], ["12h", t("12-hour")], ["24h", t("24-hour")]] as const) {
    select.append(h("option", { value, text: label }));
  }
  select.value = settings.clockFormat;
  select.addEventListener("change", () => {
    settings.clockFormat = select.value as typeof settings.clockFormat;
    setClockFormat(settings.clockFormat);
    void save();
  });
  return h("div", { class: "row" }, h("label", { text: t("Clock") }), select);
}

/**
 * Settings → General → Language, as on the Mac: "System" follows the
 * system's language when Ciel has it (else English), or one of the ten.
 * Both windows and the tray switch in place, without a restart.
 */
function languageRow(): HTMLElement {
  const select = h("select", {}) as HTMLSelectElement;
  select.append(h("option", { value: "", text: t("System") }));
  for (const { code, name } of LANGUAGES) select.append(h("option", { value: code, text: name, lang: code }));
  select.value = LANGUAGES.some((l) => l.code === settings.language) ? settings.language : "";
  select.addEventListener("change", () => {
    settings.language = select.value;
    void save();
    applyLanguage();
  });
  return h("div", { class: "row" }, h("label", { text: t("Language") }), select);
}

// ── Shortcuts section ─────────────────────────────────────────────────────────

const SHORTCUTS_UI = {
  get title() { return t("Shortcuts"); },
  get hint() { return t("Work from any app. Click a shortcut to change it, then press the new keys — Esc cancels, Backspace removes it."); },
  get global() { return t("From anywhere"); },
  get island() { return t("In the open island"); },
  get recording() { return t("Press keys…"); },
  get none() { return t("None"); },
  get reset() { return t("Reset to defaults"); },
  get inUse() { return t("In use by another app"); },
  get duplicate() { return t("Used twice"); },
  get invalid() { return t("Not a valid shortcut"); },
  get unavailable() { return t("Not available"); },
  types: (ch: string) => t("Types “{char}”", { char: ch }),
  typesNote: (keys: string, ch: string) =>
    t("{keys} types “{char}” on your keyboard, so it can't be a shortcut. Pick another key.", { keys, char: ch }),
  get needsModifier() { return t("Hold Ctrl, Alt or the Windows key with it."); },
  get unsupportedKey() { return t("That key can't be used in a shortcut."); },
  get wayland() {
    return t("Your Wayland desktop doesn't let apps listen for keys outside their own windows. Add the shortcuts in your system's keyboard settings instead, with these commands:");
  },
  get noDisplay() { return t("No display server was found, so global shortcuts are off."); },
  get portalPending() {
    return t("Asking your desktop to register the shortcuts. It may show its own window to confirm them.");
  },
  get portalActive() {
    return t("These shortcuts are registered with your desktop. It may ask you to confirm them or to pick other keys; when it says which keys it uses, they show next to each shortcut.");
  },
  get portalFallback() {
    return t("If one doesn't work, you can also add it in your system's keyboard settings with these commands:");
  },
  desktopKeys: (keys: string) => t("Desktop: {keys}", { keys }),
  get refused() { return t("Not set by your desktop"); },
};

function shortcutsSection(initial: ShortcutsReport | null, signal: AbortSignal): HTMLElement {
  let report = initial;
  const list = h("div", { class: "shortcut-list" });
  const feedback = h("div", {});
  const blockedNote = h("div", {});

  let stopRecording: (() => void) | null = null;
  signal.addEventListener("abort", () => stopRecording?.(), { once: true });

  function store(id: string, binding: Binding) {
    settings.shortcuts = { ...settings.shortcuts, [id]: binding };
    draw();
    void save();
  }

  function tagFor(id: string, dups: Set<string>): HTMLElement | null {
    if (dups.has(id)) return h("span", { class: "tag err", text: SHORTCUTS_UI.duplicate });
    const st = report?.actions.find((a) => a.id === id);
    switch (st?.status) {
      case "inUse": return h("span", { class: "tag warn", text: SHORTCUTS_UI.inUse });
      case "duplicate": return h("span", { class: "tag err", text: SHORTCUTS_UI.duplicate });
      case "invalid": return h("span", { class: "tag err", text: SHORTCUTS_UI.invalid });
      case "typesCharacter": return h("span", { class: "tag warn", text: SHORTCUTS_UI.types(st.typed ?? "?") });
      case "unsupported": return h("span", { class: "tag", text: SHORTCUTS_UI.unavailable });
      case "refused": return h("span", { class: "tag warn", text: SHORTCUTS_UI.refused });
      // Wayland: the desktop may run it on other keys than the ones asked for.
      case "active": return st.trigger ? h("span", { class: "tag", text: SHORTCUTS_UI.desktopKeys(st.trigger) }) : null;
      default: return null;
    }
  }

  function record(id: string, binding: Binding, button: HTMLButtonElement) {
    stopRecording?.();
    clear(feedback);
    const previous = button.textContent;
    button.focus();
    button.classList.add("recording");
    button.textContent = SHORTCUTS_UI.recording;
    void Bridge.shortcutsSuspend(true);

    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const result = recordPress(e);
      switch (result.kind) {
        case "pending":
          return;
        case "keys":
          finish();
          store(id, { keys: result.keys, enabled: true });
          return;
        case "clear":
          finish();
          store(id, { keys: "", enabled: binding.enabled });
          return;
        case "typesCharacter":
          finish();
          feedback.append(h("div", {
            class: "notice warn",
            text: SHORTCUTS_UI.typesNote(displayKeys(result.keys), result.typed),
          }));
          return;
        case "needsModifier":
          feedback.replaceChildren(h("div", { class: "notice warn", text: SHORTCUTS_UI.needsModifier }));
          return;
        case "unsupported":
          feedback.replaceChildren(h("div", { class: "notice warn", text: SHORTCUTS_UI.unsupportedKey }));
          return;
        case "cancel":
          finish();
          return;
      }
    };
    const outside = (e: PointerEvent) => {
      if (e.target !== button) finish();
    };

    function finish() {
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("pointerdown", outside, { capture: true });
      window.removeEventListener("blur", finish);
      button.removeEventListener("blur", finish);
      button.classList.remove("recording");
      button.textContent = previous;
      stopRecording = null;
      // Takes the global shortcuts back, from what is saved by now.
      void Bridge.shortcutsSuspend(false);
    }
    stopRecording = finish;
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("blur", finish);
    button.addEventListener("blur", finish);
  }

  const tags = new Map<string, HTMLElement>();
  function draw() {
    clear(list);
    tags.clear();
    for (const d of SHORTCUTS) {
      if (!d.ported) continue;
      const binding = effective(d, settings.shortcuts);
      const keycap = h("button", {
        class: "keycap",
        text: binding.keys ? displayKeys(binding.keys) : SHORTCUTS_UI.none,
      }) as HTMLButtonElement;
      keycap.disabled = !binding.enabled;
      keycap.addEventListener("click", () => record(d.id, binding, keycap));
      const sw = toggle(binding.enabled, (on) => store(d.id, { keys: binding.keys, enabled: on }));
      sw.setAttribute("aria-label", t(SHORTCUT_TEXT[d.id]));
      const tag = h("span", { style: "display:contents" });
      if (binding.enabled) tags.set(d.id, tag);
      list.append(h("div", { class: binding.enabled ? "row shortcut" : "row shortcut off" },
        sw,
        h("span", { class: "shortcut-name", text: t(SHORTCUT_TEXT[d.id]) }),
        tag, keycap,
      ));
    }

    drawReport();
  }

  // Restoring shortcuts can report back between pointerdown and click.
  // Keep the keycaps in place when only the status changed.
  function drawReport() {
    const dups = duplicates(activeKeys(settings.shortcuts));
    for (const [id, slot] of tags) {
      const tag = tagFor(id, dups);
      slot.replaceChildren(...(tag ? [tag] : []));
    }
    clear(blockedNote);
    const commands = (command: string) => {
      const list = h("div", { class: "diff" });
      for (const d of SHORTCUTS) {
        if (d.ported) list.append(h("div", { class: "ctx", text: `${command} ${d.id}` }));
      }
      return list;
    };
    if (report?.portal) {
      // Wayland, through the desktop's GlobalShortcuts portal; the commands
      // stay as a way around a shortcut the desktop didn't take.
      const active = report.portal === "active";
      blockedNote.append(
        h("div", {
          class: active ? "notice ok" : "notice",
          text: active ? SHORTCUTS_UI.portalActive : SHORTCUTS_UI.portalPending,
        }),
        h("div", { class: "hint", text: SHORTCUTS_UI.portalFallback }),
        commands(report.command),
      );
    } else if (report?.blocked === "wayland") {
      blockedNote.append(h("div", { class: "notice warn", text: SHORTCUTS_UI.wayland }), commands(report.command));
    } else if (report?.blocked) {
      blockedNote.append(h("div", { class: "notice warn", text: SHORTCUTS_UI.noDisplay }));
    }
  }

  const islandList = h("div", { class: "shortcut-list" });
  for (const row of ISLAND_SHORTCUTS) {
    islandList.append(h("div", { class: "row shortcut" },
      h("span", { class: "shortcut-name", text: t(row.description) }),
      h("span", { class: "keycap static", text: row.keys }),
    ));
  }

  const reset = h("button", {
    text: SHORTCUTS_UI.reset,
    onclick: () => {
      stopRecording?.();
      settings.shortcuts = {};
      clear(feedback);
      void save();
      draw();
    },
  });

  // The events are listened to once (see main); only the section on screen redraws.
  shortcutsListener = {
    report(fresh) {
      report = fresh;
      drawReport();
    },
    settingsChanged() {
      if (!stopRecording) draw();
    },
  };

  draw();
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: SHORTCUTS_UI.title })),
    h("div", { class: "hint", text: SHORTCUTS_UI.hint }),
    h("div", { class: "subhead", text: SHORTCUTS_UI.global }),
    list,
    blockedNote,
    feedback,
    h("div", { class: "row" }, reset),
    h("div", { class: "subhead", text: SHORTCUTS_UI.island }),
    islandList,
  );
}

/** Preferences → Updates and privacy → Weekly recap. The prefs live with the history in Rust. */
function recapRows(): HTMLElement[] {
  const T = {
    label: t("Weekly recap"),
    keep: t("Keep a history of my coding sessions"),
    clear: t("Clear history"),
    cleared: t("History cleared."),
    about: t("Counts and project names only — never commands, files or prompts. Kept on this computer for 12 weeks."),
  };
  const feedback = h("span", { class: "hint" });
  const sw = toggle(true, (v) => { void Bridge.recapSetEnabled(v); });
  void Bridge.recapPrefs().then((prefs) => {
    if (prefs) sw.set(prefs.enabled);
  });
  const clearBtn = h("button", {
    class: "danger",
    text: T.clear,
    onclick: async () => {
      clearBtn.disabled = true;
      await Bridge.recapClear();
      feedback.textContent = T.cleared;
      window.setTimeout(() => {
        clearBtn.disabled = false;
        feedback.textContent = "";
      }, 2400);
    },
  }) as HTMLButtonElement;
  return [
    h("div", { class: "row" },
      h("label", { text: T.label }),
      sw,
      h("span", { class: "hint", text: T.keep }),
    ),
    h("div", { class: "row" },
      h("label", {}),
      clearBtn,
      feedback,
    ),
    h("div", { class: "row" },
      h("label", {}),
      h("span", { class: "hint", style: "flex:1 1 0;min-width:0", text: T.about }),
    ),
  ];
}

// ── Language ──────────────────────────────────────────────────────────────────

/** The shortcuts section on screen, told about the events listened to once in main. */
let shortcutsListener: { report(fresh: ShortcutsReport): void; settingsChanged(): void } | null = null;

/**
 * Shows the language Settings asks for. A change redraws the window in place,
 * where it was scrolled to: nothing reloads, nothing is written.
 */
function applyLanguage() {
  setLanguage(resolveLanguage(settings.language, systemLanguages()));
}

function applyDirection() {
  document.documentElement.dir = isRtl() ? "rtl" : "ltr";
  document.title = "Ciel";
}

// ── Boot ──────────────────────────────────────────────────────────────────────

async function main() {
  const boot = await Bridge.boot();
  if (boot) {
    settings = receivePreferences({ ...settings, ...boot.settings });
    setClockFormat(settings.clockFormat);
    followSound();
    version = boot.version;
    clicksOutside = boot.clicksOutside;
    floatingSupported = boot.floatingSupported;
  }
  await setLanguage(resolveLanguage(settings.language, systemLanguages()));
  applyDirection();
  applyTheme(settings.windowTheme ?? "black");
  hub = await startHub(windowRoot, {
    version,
    flowPages: FLOW_PAGE_RENDERERS,
    renderNotch: async (...args) => {
      await render(...args);
      const [, root, signal] = args;
      if (!signal.aborted) linkLabels(root);
    },
    renderSetup: (container, ctx) => renderSetup(container, ctx, setupHost),
    setupProgress: () => setupProgress(settings),
    firstPage: setupFirstTime(settings) ? "setup" : "home",
  });
  onLanguageChange(() => {
    applyDirection();
    hub?.redraw();
  });

  void onEvent<ShortcutsReport>("shortcuts-status", (fresh) => shortcutsListener?.report(fresh));
  void onEvent<Settings>("settings-changed", (s) => {
    const before = `${settings.chatProvider}|${settings.ollamaUrl}|${settings.lmstudioUrl}|${settings.customUrl}`;
    const next = receivePreferences({ ...settings, ...s });
    const changed = preferenceChanges(settings, next).length > 0;
    settings = next;
    if (changed) hub?.redraw();
    shortcutsListener?.settingsChanged();
    for (const redraw of declaredViews) redraw();
    const after = `${settings.chatProvider}|${settings.ollamaUrl}|${settings.lmstudioUrl}|${settings.customUrl}`;
    if (before !== after) localRedraw?.();
    applyLanguage();
    applyTheme(settings.windowTheme ?? "black");
    setClockFormat(settings.clockFormat);
    followSound();
  });
}

/** What the setup reaches here: the settings, and the island's own sections it embeds. */
const setupHost: SetupHost = {
  settings: () => settings,
  change(apply) {
    apply(settings);
    void save();
  },
  languageChanged: () => applyLanguage(),
  async agentSections(mainPill) {
    if (mainPill === "integration_claude") {
      const status = (await Bridge.hooksStatus()) ?? {
        installed: false, planRelayInstalled: false, settingsPath: "", hookPath: "", hookReady: false,
      };
      return [claudeSection(status)];
    }
    const agents = (await Bridge.agentHooksList()) ?? [];
    const mine = agents.filter((a) => `agent_${a.id}` === mainPill);
    return mine.length ? [agentsSection(mine)] : [];
  },
  async pillsSection() {
    settings = { ...settings, ...sanitizeDeclared(settings) };
    const connected = await pillConnections();
    declaredViews.length = 0;
    return activePillsSection(connected);
  },
};

function themePicker(key: "windowTheme" | "islandTheme", picked?: (value: WindowTheme) => void) {
  const choices: [WindowTheme, string][] = [["black", t("Black")], ["white", t("White")], ["system", t("System")]];
  const group = h("div", { class: "hub-segmented" });
  for (const [value, label] of choices) {
    const b = h("button", { class: (settings[key] ?? "black") === value ? "on" : "", text: label });
    b.addEventListener("click", () => {
      for (const other of group.querySelectorAll("button")) other.classList.toggle("on", other === b);
      settings[key] = value;
      picked?.(value);
      void save();
    });
    group.append(b);
  }
  return group;
}

function appearanceSection(): HTMLElement {
  const shape = h("div", { class: "hub-segmented" });
  for (const [value, label] of [["notch", t("Notch")], ["sky", t("Sky island")]] as const) {
    const b = h("button", { class: (settings.islandShape ?? "notch") === value ? "on" : "", text: label });
    b.setAttribute("aria-pressed", String(b.classList.contains("on")));
    b.addEventListener("click", () => {
      for (const other of shape.querySelectorAll("button")) {
        other.classList.toggle("on", other === b);
        other.setAttribute("aria-pressed", String(other === b));
      }
      settings.islandShape = value;
      void save();
    });
    shape.append(b);
  }
  const replies = h("div", { class: "hub-segmented" });
  for (const [value, label] of [["bubble", t("In a bubble")], ["open", t("Open the island")]] as const) {
    const b = h("button", { class: (settings.replyStyle ?? "bubble") === value ? "on" : "", text: label });
    b.addEventListener("click", () => {
      for (const other of replies.querySelectorAll("button")) other.classList.toggle("on", other === b);
      settings.replyStyle = value;
      void save();
    });
    replies.append(b);
  }
  return h("section", {},
    h("h2", {}, h("span", { text: t("Island") })),
    h("div", { class: "row" }, h("label", { text: t("Colours") }), themePicker("islandTheme")),
    h("div", { class: "row" }, h("label", { text: t("Shape") }), shape),
    h("div", { class: "hint", text: t("A notch hangs from the top of the screen. The sky island floats under it, and draws in to a dot when it hides.") }),
    h("div", { class: "row" }, h("label", { text: t("Replies") }), replies),
    h("div", { class: "hint", text: t("In the sky island, what an agent answers shows in a bubble under it; a click opens the island. A permission or a question always opens it.") }),
  );
}

async function presentKeys(keys: string[], signal?: AbortSignal) {
  const present: Record<string, boolean> = {};
  for (const key of new Set(keys)) {
    if (signal?.aborted) break;
    present[key] = (await Bridge.secretPresent(key)) ?? false;
  }
  return present;
}

async function pillConnections(signal?: AbortSignal) {
  const connected: Record<string, boolean> = { ...await Bridge.agentHooksStatus() };
  const pills = availablePills();
  const keys = await presentKeys(pills.flatMap(({ connect }) => connect.kind === "key" ? [connect.key] : []), signal);
  for (const { id, connect } of pills) {
    if (connect.kind === "key") connected[id] = keys[connect.key];
  }
  return connected;
}

// Build just the requested page. Leaving it stops keychain reads and detaches
// the callbacks that could otherwise redraw a discarded page.
async function render(page: PageId, root: HTMLElement, signal: AbortSignal, ctx: HubContext) {
  const reset = () => {
    declaredViews.length = 0;
    localRedraw = null;
    shortcutsListener = null;
  };
  reset();
  signal.addEventListener("abort", reset, { once: true });
  settings = { ...settings, ...sanitizeDeclared(settings) };
  switch (page) {
    case "general": return root.append(generalSection(ctx));
    case "appearance": return root.append(appearanceSection(), behaviorSection());
    case "sound": return root.append(soundSection());
    case "pets": return root.append(...petsPage(() => settings, save, floatingSupported, signal));
    case "screensaver": return root.append(screensaverSection());
    case "tools": return root.append(toolsSection());
    case "dock": return root.append(dockSection());
    case "work": return root.append(workSection(), companyFolderSection());
    case "speak": return root.append(speakSection());
    case "notifications": {
      const section = await notificationsSection({
        seconds: settings.notificationSeconds,
        setSeconds: (s) => { settings.notificationSeconds = s; void save(); },
        desktop: settings.desktopNotifications,
        setDesktop: (on) => { settings.desktopNotifications = on; void save(); },
        setPopupApp: (id, shower) => { settings.popupApps = { ...settings.popupApps, [id]: shower }; void save(); },
      });
      if (!signal.aborted) root.append(section);
      return;
    }
    case "updates": return root.append(
      updatesSection({
        auto: settings.checkUpdates,
        setAuto: (on) => { settings.checkUpdates = on; void save(); },
      }),
      h("section", {},
        h("h2", {}, h("span", { text: t("Privacy") })),
        ...screenSharingRows(), ...recapRows(),
        h("div", { class: "hint", text: t("No telemetry. Network requests only go to the services you configure yourself.") }),
      ),
    );
    case "pills": {
      const connected = await pillConnections(signal);
      if (!signal.aborted) root.append(activePillsSection(connected));
      return;
    }
    case "agents": {
      const [hooks, agents] = await Promise.all([Bridge.hooksStatus(), Bridge.agentHooksList()]);
      if (signal.aborted) return;
      const status = hooks ?? {
        installed: false, planRelayInstalled: false, settingsPath: "", hookPath: "", hookReady: false,
      };
      return root.append(claudeSection(status), agentsSection(agents), rulesSection(), planSection(status));
    }
    case "chat": {
      const keys = await presentKeys([
        "anthropic-api-key", ...CLOUD.map(({ id }) => providerDef(id).key!), CUSTOM_SERVER_KEY,
      ], signal);
      if (!signal.aborted) root.append(apiSection(keys["anthropic-api-key"]), brain(), chatProvidersSection(keys), localSection(keys[CUSTOM_SERVER_KEY]));
      return;
    }
    case "integrations": {
      const ids = new Set(availablePills().map((p) => p.id));
      const offered = INTEGRATIONS.filter((d) => ids.has(d.id));
      const keys = await presentKeys(offered.flatMap((d) => d.fields.map((f) => f.key)), signal);
      if (!signal.aborted) root.append(integrationsSection(keys, offered));
      return;
    }
    case "shortcuts": {
      const report = await Bridge.shortcutsStatus();
      if (!signal.aborted) root.append(shortcutsSection(report, signal));
      return;
    }
    case "wallpaper": {
      const sections = await wallpaperSections({
        get: () => settings.wallpaper,
        set: (next) => { settings.wallpaper = next; void save(); },
      }, signal);
      if (!signal.aborted) root.append(...sections);
    }
  }
}

void main();
