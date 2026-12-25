// App state — mirror of AppState.swift (the parts the island needs).

import type { BotEmoteName, BotStateName, IslandMode, IslandViewName } from "./layout";
import type { EyeShape } from "../cloud/engine";
import {
  DEFAULT_MAIN_PILL, HOST_OS, availablePills, orderPills, pillDefinition, sanitizeDeclared,
  toggleDeclared, type HostOs, type PillDefinition,
} from "./pills";
import type { CodexPlanUsage, PlanUsage } from "./plan";
import type { ProviderId } from "./providers";
import { Sessions } from "./sessions";
import type { FileDiff } from "./diff";
import type { CielNotification } from "./notifications";
import type { Bindings } from "./shortcuts";
import type { AiEngine } from "./brain";
import type { Rule } from "./rules";
import type { DockPrefs } from "./dock";
import type { DrawingMeta } from "./canvas";
import { pillColor } from "./pill-colors";
import { Spotify, musicPlaying } from "./spotify";
import { YTMUSIC_ID, YtMusic } from "./ytmusic";
import { DEFAULT_WALLPAPER, type WallpaperPrefs } from "../sky/prefs";
import { DEFAULT_TOOL_PREFS, type ToolPrefs } from "./tools";

export type AgentSource = "claudeCode" | "n8n" | "agent";
export type PillBadge = "approval" | "finished" | "error";

export interface AgentTask {
  id: string;
  name: string;
  color: string;
  state: BotStateName;
  stepIndex: number;
  steps: string[];
  /**
   * Position of the newest step in the whole session. `steps` is capped, so
   * `stepIndex` stops moving once it is full; this keeps counting.
   */
  stepSeq?: number;
  source: AgentSource;
  isIntegration: boolean;
  emote?: BotEmoteName | null;
  miniEye?: EyeShape | null;
  pillBadge?: PillBadge | null;
  sessionCwd?: string | null;
  /** Claude Code's session, so "Open terminal" can find the window it runs in. */
  sessionId?: string | null;
  /** Claude's final message after Stop, one line; cleared when a new turn starts. */
  finalLine?: string | null;
}

export interface ApprovalInfo {
  requestId: string;
  sessionId: string;
  /** The pill the request belongs to: VS Code's or Cursor's (Claude Code), or an agent's (Codex…). */
  pillId: string;
  tool: string;
  command: string;
  /** Set when Claude Code is asking a question rather than for a permission. */
  questions?: AskedQuestion[];
  /** The rule "Don't ask again" would make for this request, when there is one. */
  remember?: Rule;
  /** The pill was made for this card alone (Ciel's own brain on Claude Code): it goes with it. */
  transient?: boolean;
}

/** One question of an AskUserQuestion call. */
export interface AskedQuestion {
  question: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
}

export type PromptContext =
  | { kind: "window"; appName: string; title: string; url?: string }
  | { kind: "file"; name: string; path?: string };

export interface ResultItem {
  label: string;
  detail: string;
  url?: string;
}

export interface SearchResult {
  title: string;
  items: ResultItem[];
  note?: string;
}

/** A fresh, idle task for a catalog pill, in the colour the user gave it if any. */
function taskFor(def: PillDefinition, colors: unknown, name = def.name): AgentTask {
  return {
    id: def.id, name, color: pillColor(def.id, def.color, colors), state: "idle", stepIndex: 0, steps: [],
    source: def.source, isIntegration: true,
  };
}

/** What an integration poller last reported. */
export interface IntegrationInfo {
  data: Record<string, unknown>;
  error: string | null;
  loaded: boolean;
  configured: boolean;
}

/**
 * What Ciel says aloud without being asked (speakup.rs), and the days and
 * hours you are at your desk to hear it (desk.rs). Off until turned on.
 */
/** Some days, from one hour to another. The same hour twice is the whole day. */
export interface Period {
  /** 0 Monday … 6 Sunday. */
  days: number[];
  from: string;
  to: string;
}

export interface SpeakUp {
  on: boolean;
  /** An agent waits for a permission or an answer. */
  needs: boolean;
  /** An agent finished a turn that took a while. */
  done: boolean;
  /** A meeting of the Calendar pill is about to start. */
  meeting: boolean;
  /** The day's brief, in the first hours at the desk. */
  brief: boolean;
  /** 0 Monday … 6 Sunday. */
  days: number[];
  /** "HH:MM" on the computer's clock. */
  from: string;
  to: string;
  /** Your hours as several periods, each with its days; when there are some, they are the hours. */
  periods: Period[];
  /** Away, the same lines are written to you on Discord by your own bot (discord.rs). */
  discord: boolean;
  /** Your own Discord user ID: the only one the bot writes to and reads. */
  discordUser: string;
  /** A permission request is read to you and your answer, aloud or with its code on Discord, gives it (asked.rs). */
  answer: boolean;
  /** Your answers to agents go in a journal, and Ciel asks you now and then whether it may allow what you always allow (learn.rs). */
  learn: boolean;
}

/**
 * What « OK Ciel » may read when its brain is Claude: what it reads then
 * leaves the computer, so the user picks. A local model reads it all.
 */
export interface BrainReads {
  calendar: boolean;
  notes: boolean;
  /** Off until the user turns it on. */
  finance: boolean;
}

/** Who shows an app's pop-ups on Windows (Settings.popupApps). */
export type PopupShower = "ciel" | "windows";

export interface Settings {
  soundEnabled: boolean;
  soundVolume: number;
  autoCloseInterval: number;
  /** Hovering the notch or sky island opens it all the way. */
  openOnHover: boolean;
  /** A press outside the open island folds it (on Wayland: the pointer leaving). */
  closeOnClickOutside: boolean;
  stepAside: boolean;
  /** Once a day, Ciel asks its latest release whether a newer version is out (off by default). */
  checkUpdates: boolean;
  absenceInterval: number;
  /** Declared pills next to the main one (at most 4), in the order they were added. */
  activeIntegrations: string[];
  /** The always-on workspace pill: VS Code, Cursor, Codex or Antigravity; "" for none (NO_MAIN_PILL). */
  mainPill: string;
  /** "primary", "cursor", or `at:<x>,<y>` for one display (logical origin). */
  screen: string;
  autostart: boolean;
  hooksInstalled: boolean;
  /** Claude model used by the chat. */
  model: string;
  /** Show the Claude plan pill (5 h and weekly limits) in the island's header. */
  showPlanInNotch: boolean;
  /** Ciel's status line relay is installed in Claude Code's settings. */
  planRelayInstalled: boolean;
  /** Show the Codex plan pill in the island's header. */
  showCodexPlanInNotch: boolean;
  /** How long a notification shows in the island, in seconds; 0: until opened or dismissed. */
  notificationSeconds: number;
  /** How many minutes before a meeting of the Calendar pill its card shows; 0: never. */
  meetingReminderMinutes: number;
  /** The other apps' notifications show in the island too: Linux, and Windows in place of its pop-ups. */
  desktopNotifications: boolean;
  /** Windows: who shows an app's pop-ups, by the app's id; only the user's own choices (src-tauri/src/popups.rs). */
  popupApps: Record<string, PopupShower>;
  /** GNOME: Ciel's extension hides the top bar, the island has the top. */
  hideGnomePanel: boolean;
  /** Windows: Ciel's windows are left out of screen shares, recordings and screenshots (src-tauri/src/capture.rs). */
  hideFromScreenSharing: boolean;
  /** With that on: the answer key's cards are in screen shares all the same (src-tauri/src/capture.rs). */
  answersInShares: boolean;
  /** The flip clock after this many minutes without input; 0 is off (src-tauri/src/screensaver.rs). */
  screensaverMinutes: number;
  /** The System pill warns when CPU, memory, disk or temperature runs high (src-tauri/src/system.rs). */
  systemWarnings: boolean;
  /** 12 or 24 hours on the flip clocks (island, Home, screensaver); "auto" follows the language. */
  clockFormat: "auto" | "12h" | "24h";
  /** The flip clock's size on the screensaver. */
  screensaverSize: "small" | "medium" | "large";
  /** The date under it. */
  screensaverDate: boolean;
  /** At night, the screens off once the clock has shown `nightOffAfter` minutes, back on at `nightUntil`. */
  nightOff: boolean;
  nightFrom: string;
  nightUntil: string;
  nightOffAfter: number;
  /** Who the chat talks to (see core/providers.ts); picked in the chat view. */
  chatProvider: ProviderId;
  /** The model picked for each provider other than Anthropic, by provider id. */
  chatModels: Record<string, string>;
  /** Model server addresses once connected; empty means not connected. */
  ollamaUrl: string;
  lmstudioUrl: string;
  customUrl: string;
  /**
   * Who thinks for « OK Ciel », the dictation clean-up and the call summaries
   * (core/brain.ts): Claude with a key else the chat's local model, or one forced.
   */
  aiEngine: AiEngine;
  /** Global shortcuts the user changed, by action id (see core/shortcuts.ts). */
  shortcuts: Bindings;
  /**
   * A colour of the user's own for a pill's Ciel, by pill ID ("#RRGGBB").
   * Empty means the catalog's colours; read it through core/pill-colors.ts.
   * Same key and values as the Mac's "pillColors".
   */
  pillColors: Record<string, string>;
  /**
   * Interface language: "" follows the system (when Ciel has its language,
   * else English), or one of src/i18n's ten codes ("fr", "pt-BR", "zh-Hans"…).
   */
  language: string;
  /** Ciel on the desktop. Rust owns it: whatever the page sends back is ignored. */
  desktopCloud?: {
    onDesktop: boolean;
    spot: { x: number; y: number; space: string } | null;
  };
  petSpot?: { x: number; y: number; space: string; display: string } | null;
  /**
   * The Finance pill's folder (expenses.csv + settings.json): a full path, or
   * "" for `<Ciel's config dir>/finance` (src-tauri/src/finance.rs).
   */
  financeFolder: string;
  /** The answer key's company folder (src-tauri/src/notes/folder.rs); "" for none. */
  companyFolder: string;
  /**
   * The folders of the user's work (src-tauri/src/work.rs): what « OK Ciel » is
   * told of their projects at the start of a conversation. None: nothing is looked at.
   */
  workFolders: string[];
  /** « OK Ciel » notes what is said and reads the latest back at the start of a conversation (src-tauri/src/talks.rs). Off by default. */
  rememberTalks: boolean;
  /** The tasks you scheduled in the Claude app are told with your work (schedules.rs). */
  scheduledTasks: boolean;
  /** What Ciel says aloud without being asked, and when you are at your desk. */
  speakUp: SpeakUp;
  /**
   * The answer key prepares the answer as soon as the others ask a question
   * (src-tauri/src/notes/answer.rs). Off by default: with Claude, each question
   * sends up to the call's last half hour to Anthropic.
   */
  prepareAnswers: boolean;
  /** The Alerts pill's port (src-tauri/src/alerts.rs). */
  alertsPort: number;
  /** The Alerts pill takes alerts from other computers; off, only from this one. */
  alertsLan: boolean;
  /**
   * Ciel's wallpapers (src/sky, island/wallpaper.ts): off until the user turns
   * them on. Rust (settings.rs) keeps the same defaults; read it through
   * sky/prefs.ts wallpaperPrefs(), which fills in anything missing.
   */
  wallpaper: WallpaperPrefs;
  /** What « OK Ciel » may read when its brain is Claude (src-tauri/src/voice/mod.rs `may_read`). */
  brainReads: BrainReads;
  /** The island's Tools (src/tools): each off until turned on there. */
  tools: ToolPrefs;
  /** The dock at the bottom of the screen (src/dock, src-tauri/src/dock): off by default. */
  dock: DockPrefs;
  /** The Ciel window's colours (hub/shell.ts applyTheme). */
  windowTheme: "black" | "white" | "system";
  /** The island's colours (core/theme.ts), on their own: a white window may keep a black island. */
  islandTheme: "black" | "white" | "system";
  /** The island to return to when no pet is active. */
  islandShape: "notch" | "sky";
  pet: string;
  petOptions: Record<string, import("../pets/types").PetOptions>;
  cloudShape: import("../cloud/render-cloud").CloudShape;
  cloudOpacity: number;
  petOpenOnHover: boolean;
  petWander: boolean;
  petFollowsPointer: boolean;
  petMusicMeter: boolean;
  /** In the sky island, an agent's reply comes in a bubble under it, or opens it as the notch does. */
  replyStyle: "bubble" | "open";
  /** The steps of the window's setup gone through (settings/setup.ts), "later" once put off. */
  setupSteps: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  soundEnabled: true,
  soundVolume: 0.12,
  autoCloseInterval: 15,
  openOnHover: false,
  closeOnClickOutside: true,
  stepAside: true,
  checkUpdates: false,
  absenceInterval: 180,
  activeIntegrations: [
    "integration_resend", "integration_n8n", "integration_vercel", "integration_github",
  ],
  mainPill: DEFAULT_MAIN_PILL,
  screen: "primary",
  autostart: false,
  hooksInstalled: false,
  model: "claude-opus-5",
  showPlanInNotch: false,
  planRelayInstalled: false,
  showCodexPlanInNotch: false,
  notificationSeconds: 7,
  meetingReminderMinutes: 5,
  desktopNotifications: false,
  popupApps: {},
  hideGnomePanel: false,
  hideFromScreenSharing: false,
  answersInShares: true,
  screensaverMinutes: 0,
  systemWarnings: false,
  clockFormat: "auto",
  screensaverSize: "large",
  screensaverDate: true,
  nightOff: false,
  nightFrom: "23:00",
  nightUntil: "06:00",
  nightOffAfter: 120,
  chatProvider: "anthropic",
  chatModels: {},
  ollamaUrl: "",
  lmstudioUrl: "",
  customUrl: "",
  aiEngine: "auto",
  shortcuts: {},
  pillColors: {},
  language: "",
  financeFolder: "",
  companyFolder: "",
  workFolders: [],
  rememberTalks: false,
  scheduledTasks: false,
  speakUp: { on: false, needs: true, done: true, meeting: true, brief: true, days: [0, 1, 2, 3, 4], from: "09:00", to: "18:00", periods: [], discord: false, discordUser: "", answer: false, learn: false },
  prepareAnswers: false,
  alertsPort: 9797,
  alertsLan: false,
  wallpaper: { ...DEFAULT_WALLPAPER },
  brainReads: { calendar: true, notes: true, finance: false },
  tools: { ...DEFAULT_TOOL_PREFS },
  dock: { on: false, hideTaskbar: false, magnify: true, taskView: true, widgets: false, music: true, autoHide: false, windowAnimations: false, appNotifications: false, pins: null },
  windowTheme: "black",
  islandTheme: "black",
  islandShape: "notch",
  pet: "",
  petOptions: {},
  cloudShape: "classic",
  cloudOpacity: 88,
  petOpenOnHover: false,
  petWander: true,
  petFollowsPointer: true,
  petMusicMeter: true,
  replyStyle: "bubble",
  setupSteps: [],
};

type Listener = () => void;

/** Every pill's diffs and their expiry timers (AppState.swapSessionDiffs). */
export interface SessionDiffStore {
  diffs: Map<string, FileDiff[]>;
  timers: Map<string, number>;
}

/** Live diffs kept per pill (oldest dropped first) — same cap as macOS. */
export const MAX_DIFFS_PER_PILL = 50;
/** A pill's diffs are forgotten after an hour without a new one, as on macOS. */
export const DIFF_TTL_MS = 3_600_000;

class AppState {
  mode: IslandMode = "hidden";
  view: IslandViewName = "overview";

  tasks: AgentTask[] = [];
  focusId: string | null = null;
  selectedSession: string | null = null;

  stateOverride: BotStateName | null = null;

  /** Cursor in logical screen pixels, origin top-left (like AppState.mousePosition). */
  mouse = { x: 0, y: 0 };
  /** Cursor relative to the island's top-left corner. */
  mouseInIsland = { x: 0, y: 0 };

  isPinned = false;
  paused = false;

  uploadProgress = 0;
  uploadDuration = 2.4;
  fileDragOver = false;

  promptContext: PromptContext | null = null;
  droppedFile: { name: string; path: string } | null = null;
  /** The other files of the same drop, on the shelf with it (not in the chat). */
  droppedMore = 0;
  noteMessage: string | null = null;
  searchResult: SearchResult | null = null;
  chatHistory: ChatMessage[] = [];
  pendingApproval: ApprovalInfo | null = null;
  /** The brain's latest drawing, shown by the island's canvas view (core/canvas.ts). */
  canvas: DrawingMeta | null = null;
  /** The pill that was in front when the card came up; it comes back after. */
  focusBeforeApproval: string | null = null;
  sessionBeforeApproval: { key: string; picked: boolean } | null = null;

  integrations: Record<string, IntegrationInfo> = {};

  /** Claude's 5 h / weekly limits, from the status line (null until the first call). */
  planUsage: PlanUsage | null = null;
  /** Codex's limits, from `codex app-server` (null until it has answered). */
  codexPlanUsage: CodexPlanUsage | null = null;
  /** A plan card is open in place of the overview's left card. */
  showingPlanDetail = false;
  /** The notifications kept until opened, dismissed or cleared, newest first (views/inbox.ts). */
  notifications: CielNotification[] = [];
  /** The island opens on that list: pressed from the folded island's icons. */
  openOnNotifications = false;
  /** Which one: the Codex card rather than Claude's. */
  planDetailIsCodex = false;
  /** Per-pill file diffs, in order of reception. Steps carry their ids. */
  sessionDiffs = new Map<string, FileDiff[]>();
  private sessionDiffTimers = new Map<string, number>();
  /** Never reset, so an id can never point at a newer diff than the one tapped. */
  private nextDiffId = 0;
  /** Ctrl+↑ / Ctrl+↓: the highlighted row of the card's list (AppState.cardSelection). */
  cardSelection: number | null = null;
  /** Rows in the list on screen, 0 when there is none (AppState.cardItemCount). */
  cardItemCount = 0;
  /**
   * Ciel is out of the island — on the desktop, flying, or being dragged
   * there — so the island's own Ciel is hidden (AppState.cloudOnDesktop).
   */
  cloudOnDesktop = false;
  petVisible = false;

  lastActivity = performance.now();

  settings: Settings = { ...DEFAULT_SETTINGS };

  /** Which pills this build offers depends on it (Claude Desktop is Windows only). */
  os: HostOs = HOST_OS;

  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Marks the UI dirty; the island re-renders on the next frame. */
  notify() {
    for (const fn of this.listeners) fn();
  }

  get focusTask(): AgentTask | null {
    return this.tasks.find((t) => t.id === this.focusId) ?? this.tasks[0] ?? null;
  }

  get effectiveState(): BotStateName {
    return this.stateOverride ?? this.focusTask?.state ?? "idle";
  }

  /** Music plays on a declared music pill (Spotify, YouTube Music): Ciel dances. */
  get spotifyPlaying(): boolean {
    const active = sanitizeDeclared(this.settings, this.os).activeIntegrations;
    const yt = YtMusic.state;
    return musicPlaying(Spotify.state, active) || (yt.playing && yt.track != null && active.includes(YTMUSIC_ID));
  }

  get otherTasks(): AgentTask[] {
    return this.tasks.filter((t) => t.id !== this.focusId);
  }

  displaySession(task: AgentTask) {
    const index = this.tasks.findIndex((other) => other.id === task.id);
    if (index < 0) this.insertAfterMain(task);
    else this.tasks[index] = task;
  }

  setFocus(id: string, sessionId?: string) {
    const session = sessionId ?? (this.pendingApproval?.pillId === id ? this.pendingApproval.sessionId : undefined);
    this.selectedSession = session === undefined ? null : `${id}:${session}`;
    const detail = Sessions.list.find((s) => s.key === this.selectedSession)?.task;
    if (detail) this.displaySession(detail);
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    this.focusId = id;
    this.showingPlanDetail = false;
    t.pillBadge = null;
    this.notify();
  }

  /**
   * A permission card or a question comes up: its pill comes to the front, and
   * the pill that was there is remembered (HookServer.focusBeforeApproval).
   */
  beginApproval(info: ApprovalInfo) {
    this.pendingApproval = info;
    this.isPinned = true;
    if (this.focusBeforeApproval == null) {
      this.focusBeforeApproval = this.focusId;
      // A session can be in front just because it spoke last.
      const visible = this.focusId === info.pillId ? this.focusTask : null;
      const key = this.selectedSession ?? Sessions.list.find(s => s.task === visible)?.key;
      this.sessionBeforeApproval = key ? { key, picked: this.selectedSession !== null } : null;
    }
    this.setFocus(info.pillId);
  }

  /**
   * The card has its answer, or is withdrawn: the session carries on, and the
   * pill you were on comes back — unless you moved to another one meanwhile.
   */
  endApproval() {
    const req = this.pendingApproval;
    if (!req) return;
    this.pendingApproval = null;
    this.isPinned = false;
    const owner = Sessions.list.find((s) => s.pillId === req.pillId && s.sessionId === req.sessionId)?.task ?? req.pillId;
    this.updateTask(owner, "working");
    this.setPillBadge(owner, null);
    const previous = this.focusBeforeApproval;
    const session = this.sessionBeforeApproval;
    this.focusBeforeApproval = null;
    this.sessionBeforeApproval = null;
    if (previous && this.focusId === req.pillId && this.selectedSession === req.pillId + ":" + req.sessionId && this.tasks.some((t) => t.id === previous)) {
      this.focusId = previous;
      const detail = Sessions.list.find((s) => s.key === session?.key)?.task;
      this.selectedSession = detail && session?.picked ? session.key : null;
      if (detail) this.displaySession(detail);
    }
    if (req.transient) this.removeTask(req.pillId);
    this.notify();
  }

  updateTask(id: string | AgentTask, state: BotStateName) {
    const t = typeof id === "string" ? this.tasks.find((x) => x.id === id) : id;
    if (!t) return;
    t.state = state;
    this.notify();
  }

  appendStep(id: string | AgentTask, step: string) {
    const t = typeof id === "string" ? this.tasks.find((x) => x.id === id) : id;
    if (!t) return;
    const newest = t.stepSeq ?? t.steps.length - 1;
    t.steps.push(step);
    if (t.steps.length > 20) t.steps.shift();
    t.stepIndex = t.steps.length - 1;
    t.stepSeq = newest + 1;
    this.notify();
  }

  setPillBadge(id: string | AgentTask, badge: PillBadge | null) {
    const t = typeof id === "string" ? this.tasks.find((x) => x.id === id) : id;
    if (!t) return;
    t.pillBadge = badge;
    this.notify();
  }

  /** Stores a diff for a pill and returns its id (for the ticker step). */
  appendSessionDiff(pillId: string, diff: FileDiff): number {
    const id = this.nextDiffId++;
    const list = this.sessionDiffs.get(pillId) ?? [];
    list.push({ ...diff, id });
    while (list.length > MAX_DIFFS_PER_PILL) list.shift();
    this.sessionDiffs.set(pillId, list);
    // One timer per pill, re-armed on every diff — nothing polls.
    const prev = this.sessionDiffTimers.get(pillId);
    if (prev != null) window.clearTimeout(prev);
    this.sessionDiffTimers.set(
      pillId,
      window.setTimeout(() => this.clearSessionDiffs(pillId), DIFF_TTL_MS),
    );
    return id;
  }

  diffKey(pillId: string, sessionId?: string | null): string {
    return sessionId ? `${pillId}:${sessionId}` : pillId;
  }

  visibleDiffs(pillId: string) {
    const task = this.tasks.find((item) => item.id === pillId);
    return this.sessionDiffs.get(this.diffKey(pillId, task?.sessionId));
  }

  findDiff(pillId: string, id: number): FileDiff | null {
    return this.visibleDiffs(pillId)?.find((d) => d.id === id) ?? null;
  }

  clearSessionDiffs(pillId: string) {
    const timer = this.sessionDiffTimers.get(pillId);
    if (timer != null) window.clearTimeout(timer);
    this.sessionDiffTimers.delete(pillId);
    this.sessionDiffs.delete(pillId);
  }

  /**
   * Demo mode (src/demo): puts every pill's diffs, with the timers that expire
   * them, aside whole and hands back what was there, so neither side's diffs
   * leak into the other's.
   */
  swapSessionDiffs(next: SessionDiffStore = { diffs: new Map(), timers: new Map() }): SessionDiffStore {
    const out = { diffs: this.sessionDiffs, timers: this.sessionDiffTimers };
    this.sessionDiffs = next.diffs;
    this.sessionDiffTimers = next.timers;
    return out;
  }

  /** The always-on workspace pill, once the setting has been checked. */
  get mainPillId(): string {
    return sanitizeDeclared(this.settings, this.os).mainPill;
  }

  /**
   * True for a pill that stays when its session ends: the main pill and the
   * declared ones go back to idle instead of going away.
   */
  isKept(id: string): boolean {
    const d = sanitizeDeclared(this.settings, this.os);
    return id === d.mainPill || d.activeIntegrations.includes(id);
  }

  /**
   * Loads the catalog pills: the main pill always, the declared ones, and none
   * of the others — a pill that is mid-session stays until its session ends.
   * Safe to call any number of times. AppState.loadIntegrationTasks on macOS.
   */
  loadIntegrationTasks() {
    const d = sanitizeDeclared(this.settings, this.os);
    this.settings.mainPill = d.mainPill;
    this.settings.activeIntegrations = d.activeIntegrations;
    for (const def of availablePills(this.os)) {
      const shouldLoad = def.id === d.mainPill || d.activeIntegrations.includes(def.id);
      const idx = this.tasks.findIndex((t) => t.id === def.id);
      if (shouldLoad && idx < 0) this.tasks.push(taskFor(def, this.settings.pillColors));
      const busy = idx >= 0 && (this.tasks[idx].state !== "idle" || this.tasks[idx].steps.length > 0);
      if (!shouldLoad && idx >= 0 && !busy) this.tasks.splice(idx, 1);
    }
    // A colour picked in Settings reaches the pills that are already up.
    for (const t of this.tasks) {
      const def = pillDefinition(t.id);
      if (def) t.color = pillColor(def.id, def.color, this.settings.pillColors);
    }
    this.tasks = orderPills(this.tasks, d.mainPill);
    if (!this.focusId || !this.tasks.some((t) => t.id === this.focusId)) this.focusId = d.mainPill || (this.tasks[0]?.id ?? null);
    this.notify();
  }

  /**
   * A session is over. The main and declared pills are put back as they were;
   * any other pill goes away (AppState.removeTask on macOS).
   */
  removeTask(id: string) {
    const idx = this.tasks.findIndex((t) => t.id === id);
    if (idx < 0) return;
    if (this.isKept(id)) {
      const t = this.tasks[idx];
      const row = Sessions.list.find((s) => s.task === t);
      if (row) row.task = { ...t };
      delete t.sessionId;
      delete t.sessionCwd;
      t.state = "idle";
      t.steps = [];
      t.stepIndex = 0;
      delete t.stepSeq;
      t.pillBadge = null;
      t.finalLine = null;
      const def = pillDefinition(id);
      if (def) t.name = def.name;
      this.clearSessionDiffs(id);
      this.notify();
      return;
    }
    this.tasks.splice(idx, 1);
    this.clearSessionDiffs(id);
    if (this.focusId === id) this.focusId = this.tasks[0]?.id ?? (this.mainPillId || null);
    this.notify();
  }

  /**
   * Creates the pill of a tagged agent on its first event; no-op if it exists.
   * Inserted right after the main pill so it is in the visible slice(0,4). A
   * catalog agent wears its catalog colour, as on macOS.
   */
  upsertExternalAgent(id: string, name: string, color: string) {
    if (this.tasks.some((t) => t.id === id)) return;
    const def = pillDefinition(id);
    this.insertAfterMain({
      id, name, color: def ? pillColor(def.id, def.color, this.settings.pillColors) : color,
      state: "idle", stepIndex: 0, steps: [],
      source: "agent", isIntegration: false,
    });
  }

  /**
   * The pill a Claude Code session belongs to (VS Code or Cursor). It is made
   * for the session when it is neither the main pill nor declared, as
   * upsertWorkspaceTask does on macOS.
   */
  upsertWorkspacePill(id: string, name: string, cwd: string): AgentTask | null {
    let t = this.tasks.find((x) => x.id === id);
    if (!t) {
      const def = pillDefinition(id);
      if (!def) return null;
      t = taskFor(def, this.settings.pillColors, name);
      this.insertAfterMain(t);
    }
    t.name = name;
    if (cwd) t.sessionCwd = cwd;
    return t;
  }

  private insertAfterMain(t: AgentTask) {
    const at = this.tasks.findIndex((x) => x.id === this.mainPillId) + 1;
    this.tasks.splice(at, 0, t);
    if (!this.focusId) this.focusId = t.id;
    this.notify();
  }

  /** Declares or undeclares a pill (max 4 next to the main one). */
  toggleIntegration(id: string) {
    const next = toggleDeclared(sanitizeDeclared(this.settings, this.os), id, this.os);
    if (!next) return;
    this.settings.activeIntegrations = next;
    if (!next.includes(id) && this.focusId === id) this.focusId = this.mainPillId || null;
    this.loadIntegrationTasks();
  }

  /**
   * What the island opens on. A card waiting for an answer comes first, so
   * reopening a folded island shows it again (Mac #117, #290).
   */
  defaultView(): IslandViewName {
    if (this.pendingApproval) return this.pendingApproval.questions ? "question" : "approval";
    if (this.openOnNotifications) return "notifications";
    return this.tasks.length === 0 ? "empty" : "overview";
  }
}

export const State = new AppState();
