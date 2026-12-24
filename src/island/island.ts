// The island: DOM shell, sizing animation, Ciel placement, mouse handling.
// Mirrors IslandRootView.swift + IslandWindowController.swift.

import { Tracked, Spring, clamp } from "../core/anim";
import { applyTheme, onWhite } from "../core/theme";
import { buildReplyBubble, type ReplyBubble } from "./reply";
import { Bridge, emitToWindow, IS_TAURI, onDragDrop, onEvent } from "../core/bridge";
import {
  EXPANDED_CORNER, EXPANDED_W, NOTCH_W, PANEL_H, PANEL_W, ISLET_GAP, SKY_COMPACT_W, SKY_DOT, SKY_EXPANDED_CORNER, SKY_GAP,
  ROUNDED_CORNER, VIEW_LAYOUTS, botGlowColor, botGlowOpacity, botPosition, chatPromptHeight,
  TALL_TOOL_H, TALL_TOOLS, inboxHeight, islandSize, panelHeightFor, NOTE_ROOM,
  QUESTION_PICKER_H, WAKE_STRIP_H,
  type BotEmoteName, type IslandMode, type IslandViewName,
} from "../core/layout";
import { Sound } from "../core/sound";
import { State } from "../core/state";
import { SPOTIFY_ID, islandDances } from "../core/spotify";
import { FINANCE_ID } from "../core/finance";
import { BotEngine, hexToRGB } from "../cloud/engine";
import { Greeting } from "../cloud/greeting";
import { createMiniBot, pruneMiniBots, syncMiniBotStates, tickMiniBots } from "../cloud/minibots";
import { UploadCanvas } from "../upload/canvas";
import { USC, UploadSeq } from "../upload/sequence";
import { closePlanCard, openPlanColor, planCardOpen } from "../views/usage";
import { buildPlanRings, type PlanRings } from "../views/plan-rings";
import { buildFlipClock, setClockFormat } from "../views/flipclock";
import { buildNoteStack, type NoteStack } from "../views/inbox";
import { buildFlowStrip, type FlowStrip } from "./flow";
import { buildNotificationCard, type NotificationCard } from "./notifications";
import { isPopup } from "../core/notifications";
import { buildHeader, buildViews, type ViewActions, type ViewHost } from "../views/views";
import { h, svg } from "../views/dom";
import { ICONS } from "../views/icons";
import { islandHover, isAside, type IslandHover } from "./step-aside";
import { FloatingIsland, PAD as PET_PAD, petGaze, placement, type Point } from "./floating";
import { selectedPet } from "../pets/index";
import { focusGrowth } from "../core/pet-focus";
import type { Pet, PetDefinition, PetFrame, PetOptions } from "../pets/types";
import { petName, petOptions, dailySwitch } from "../core/pet-options";
import { PetLife, petWeather } from "../core/pet-life";
import { Sessions } from "../core/sessions";
import { moodName } from "../core/mood";
import { onLanguageChange, t } from "../i18n/i18n";
import { IslandStateMachine } from "./fsm";
import { refreshHookPills } from "./integrations";
import { DesktopLink } from "./desktop";
import type { ViewCommand } from "./shortcuts";
import { DRAG_THRESHOLD } from "../cloud/desktop-logic";
import { buildLiveChip, type LiveChip } from "./live";
import { holdsIsland } from "../core/live";
import { Tools } from "../tools/store";
import { sessionsHeight } from "../views/sessions";

const BOT_OVERHANG = 40;
const CLAUDE_DESKTOP_ID = "agent_claude-desktop";
/** Extra canvas on each side of Ciel, for the witch hat's brim and the Santa hat's tip. */
const BOT_SIDE = 24;

/** The three views the drop sequence owns; leaving them stops the engine. */
const UPLOAD_VIEWS: ReadonlySet<IslandViewName> = new Set(["upload", "uploading", "choose"]);

/** Seconds between the drop and the moment the progress bar starts filling. */
const PRE_PROGRESS = USC.T_PROG_START - USC.T_DROP;

/** How long after the last click or key Ciel's idle life goes on in the open island. */
const LIVELY_MS = 10_000;
/** Matches the compact transition in style.css: the window shrinks only after the slide. */
const ASIDE_SLIDE_MS = 150;

const modeOrder = (m: IslandMode) => (m === "hidden" ? 0 : m === "compact" ? 1 : 2);

export type PetCue = "squint" | "returning" | "blink" | "plip" | "splash" | "slurp" | "patter" | "phew" | "gulp";

export class Island {
  readonly fsm = new IslandStateMachine();
  /** Ciel on the desktop: his life cycle and the drag out of the island. */
  readonly desktop: DesktopLink;

  private root: HTMLElement;
  private islandEl!: HTMLElement;
  private clipEl!: HTMLElement;
  private contentEl!: HTMLElement;
  private viewsEl!: HTMLElement;
  private botCanvas!: HTMLCanvasElement;
  private botGlow!: HTMLElement;
  private greetingCanvas!: HTMLCanvasElement;
  private miniGrid!: HTMLElement;
  private planRings!: PlanRings;
  private flowStrip!: FlowStrip;
  onPetAudio?: () => void;
  onPetActivity?: (finished: boolean) => void;
  get petAudio() { return this.flowStrip.audio; }

  private glance?: { x: number; y: number; until: number };
  petLanded([x, y]: [number, number]) {
    if (State.mode === "hidden" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    this.glance = { x: x + this.panelWidth / 2, y, until: performance.now() + 620 };
    this.ensureRunning();
  }

  private visited(id: string, sessionId?: string | null) {
    if (State.petVisible && sessionId != null) void emitToWindow("pet", "pet-visited", id + ":" + sessionId);
  }
  private notes!: NotificationCard;
  private countdown!: HTMLElement;
  private clock!: HTMLElement;
  private flip = buildFlipClock("island-flip");
  private noteStack!: NoteStack;
  private liveChip!: LiveChip;
  /** The live activity held the island last time: a new one reveals it once. */
  private liveWasHolding = false;
  private clockTimer = 0;
  private wakeStrip!: HTMLElement;

  private header!: ViewHost;
  private views!: Map<IslandViewName, ViewHost>;
  private uploadCanvas!: UploadCanvas;

  private width = new Tracked(NOTCH_W);
  private height = new Tracked(0);
  private radius = new Tracked(ROUNDED_CORNER);
  private botCx = new Spring(46);
  private botCy = new Spring(16);
  private botSize = new Spring(10);

  private engine = new BotEngine();
  private greeting = new Greeting();
  private greetingShown = false;

  private running = false;
  private lastFrame = 0;
  /** The height was animating last frame: its end is when the island is at rest. */
  private sizing = false;
  /** The notifications list's height: its usual one, or what holds them all (fitInbox). */
  private inboxH = VIEW_LAYOUTS.notifications.height;
  /** The window's height, as last asked of Rust: the panel's, or more for a long list. */
  private panelH = PANEL_H;
  private noteRoom = NOTE_ROOM;
  private wasRoomy = false;
  floatingSupported = true;
  private floating: FloatingIsland | null = null;
  private screenRequest = 0;
  private origin: [number, number] | undefined;
  private originScale = 1;
  private floatingRect?: { x: number; y: number; w: number; h: number };
  private metering = false;
  private floatHover = 0;
  private reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  private petBox = h("div", { id: "standby-pet" });
  private petPin = h("button", { class: "pet-pin", type: "button" }, svg(ICONS.pin, 34, { stroke: 1.8 }));
  private selectedPet?: PetDefinition;
  private pet?: Pet;
  private drawings = new Map<PetDefinition, Pet>();
  private options: PetOptions = {};
  private petLife = new PetLife(() => this.ensureRunning());
  private petTime = new Date();
  private daily = dailySwitch(() => this.applySettings());
  private playing = false;
  private bands: number[] = [];
  private attention: PetFrame["attention"] = "idle";
  private status = "";
  private pointer: Point | null = null;
  private petLook = { x: 0, y: 0 };

  private get standby() {
    return !!this.floating && State.mode === "compact" && !this.flowStrip.active;
  }
  /** Where the sky island's islets sit: beside it folded, under it open. */
  private isletsLeft = h("div", { class: "islets left" });
  private isletsRight = h("div", { class: "islets right" });
  private isletsBelow = h("div", { id: "islets-below", class: "islets" });
  /** Under the folded sky island: the line of the song being sung, in a bubble of its own. */
  private isletsUnder = h("div", { class: "islets under" });
  private reply: ReplyBubble = buildReplyBubble(
    (taskId) => {
      State.setFocus(taskId);
      this.alert("finished");
    },
    () => {
      State.notify();
      this.ensureRunning();
    },
  );
  private dirty = true;
  private canvasPx = 0;

  // Rust starts the window at full size so the launch greeting has room.
  private collapsed = false;
  private collapseTimer: number | null = null;
  private hover: IslandHover = "outside";
  private get wasInIsland() { return this.hover === "over"; }

  private setHover(next: IslandHover) {
    const changed = isAside(next) !== isAside(this.hover);
    this.hover = next;
    if (!changed) return;
    if (this.asideTimer != null) window.clearTimeout(this.asideTimer);
    this.asideTimer = null;
    // On Linux stepping aside shrinks the window to the strip: let the slide
    // finish first, and on the way back slide in only once the panel is back.
    if (!(IS_TAURI && State.os === "linux")) {
      this.islandEl.classList.toggle("stepped-aside", isAside(next));
      this.pushRect();
    } else if (isAside(next)) {
      this.islandEl.classList.add("stepped-aside");
      this.asideTimer = window.setTimeout(() => {
        this.asideTimer = null;
        this.pushRect();
      }, ASIDE_SLIDE_MS);
    } else {
      this.pushRect();
      this.whenPanelBack(() => {
        if (!isAside(this.hover)) this.islandEl.classList.remove("stepped-aside");
      });
    }
  }
  private asideTimer: number | null = null;

  private whenPanelBack(then: () => void) {
    if (!this.stripViewport) return then();
    const done = () => {
      window.removeEventListener("resize", onResize);
      window.clearTimeout(fallback);
      then();
    };
    const onResize = () => { if (!this.stripViewport) done(); };
    const fallback = window.setTimeout(done, 300);
    window.addEventListener("resize", onResize);
  }

  private pushRect(origin?: [number, number], standby?: boolean) {
    const { x, y, w, h } = this.pushedRect;
    void Bridge.setIslandRect(x, y, w, h, isAside(this.hover), origin, origin && this.originScale, standby);
  }
  /** Last shape handed to Rust for the click-through test. */
  private pushedRect = { x: -1, y: -1, w: -1, h: -1 };

  // Bot hover → love (IslandWindowController.botHoverIn)
  private botHovering = false;
  private botHoverTimer: number | null = null;
  private lastLoveTime = 0;
  private botHoverStart = { x: 0, y: 0 };

  private confusedRecovery: number | null = null;
  private prevViewBeforeConfused: IslandViewName = "overview";
  private lastSyncedView: IslandViewName | null = null;

  /** The launch greeting ended, or the island came out of hidden — two of the
   *  moments the Monday recap may open (see src/recap/recap.ts). */
  onGreetingDone: (() => void) | null = null;
  onWake: (() => void) | null = null;

  /** What the views' buttons do. The demo (src/demo) presses them too. */
  viewActions!: ViewActions;

  /** Where a press on Ciel started: moving past DRAG_THRESHOLD drags him out. */
  private botPress: { x: number; y: number } | null = null;

  /** The next reveal from hidden makes no peek (music starting, as on macOS). */
  private silentReveal = false;

  /** Drop sequence bookkeeping: last tick played, and whether the ✓ has fired. */
  private uploadTens = 0;
  private uploadDone = false;

  constructor(root: HTMLElement) {
    onLanguageChange(() => this.petBox.setAttribute("aria-label", petName(this.selectedPet, this.options)));
    this.root = root;
    this.desktop = new DesktopLink({
      reveal: () => this.reveal(),
      dizzyFromDesktop: () => this.handleDizzy(),
    });
    this.build();
    this.wireFsm();
    this.wireInput();
    this.reduced.addEventListener("change", () => {
      this.bands = [];
      this.ensureRunning();
    });
    void onEvent<number[]>("music-bands", levels => {
      if (!this.standby || !this.playing || this.reduced.matches || !State.settings.petMusicMeter) return;
      this.bands = levels;
      this.ensureRunning();
    });
    this.engine.onDizzy = () => this.handleDizzy();
    this.greeting.onComplete = () => {
      this.fsm.greetComplete();
      this.onGreetingDone?.();
    };
    State.subscribe(() => {
      if (isAside(this.hover) && State.mode === "compact" &&
          (State.pendingApproval || this.notes.active || !State.settings.stepAside)) {
        this.onCursor(State.mouse.x, State.mouse.y);
      }
      this.dirty = true;
      this.ensureRunning();
    });
  }

  /**
   * Allow or Deny clicked in the dock's window: made exactly as the card's
   * own buttons make it, and only for the request that waits now, never a
   * question (answered in the island) nor one already answered.
   */
  decide(requestId: string, decision: "allow" | "deny") {
    const req = State.pendingApproval;
    if (!req || req.requestId !== requestId || req.questions) return;
    void Bridge.log(`dock: ${decision} clicked req=${requestId}`);
    this.viewActions.decide(decision);
  }

  /** The request has its answer: the card goes and the session carries on. */
  private closeApproval() {
    State.endApproval();
    this.fsm.pinned = false;
    this.setView(State.defaultView());
  }

  /**
   * Folds a card that is waiting for an answer down to the compact island,
   * without answering it (Mac #290). Nothing is decided: the request keeps
   * waiting, the island stays on screen, and opening it shows the card again.
   */
  foldApproval() {
    if (!State.pendingApproval || State.mode !== "expanded") return;
    State.isPinned = true;
    this.fsm.pinned = true;
    this.fsm.forcePetit();
  }

  // ── DOM ─────────────────────────────────────────────────────────────────────

  private build() {
    const actions: ViewActions = {
      setView: (v) => this.setView(v),
      openShelf: () => this.openShelf(),
      collapse: () => this.collapse(),
      foldApproval: () => this.foldApproval(),
      setFocus: (id, sessionId) => {
        State.setFocus(id, sessionId);
        this.visited(id, sessionId);
        Sound.play("blip");
        // A pill with a waiting request opens on its card: going back to it
        // after looking at another pill brings the card up again.
        const req = State.pendingApproval;
        if (req?.pillId === id && (sessionId === undefined || req.sessionId === sessionId)) this.setView(req.questions ? "question" : "approval");
      },
      openTerminal: (session) => {
        const task = session ?? State.focusTask;
        if (task) this.visited(task.id, task.sessionId);
        // Sessions from the Claude desktop app live there, not in a terminal.
        if (task?.id === CLAUDE_DESKTOP_ID) void Bridge.openClaudeDesktop();
        else void Bridge.openSession(task?.sessionId ?? null, task?.sessionCwd ?? null);
      },
      // The ↗ button — same targets as openAgentTarget() on macOS.
      openTarget: () => {
        const task = State.focusTask;
        if (!task) return;
        const urls: Record<string, string> = {
          integration_resend: "https://resend.com/emails",
          integration_vercel: "https://vercel.com/dashboard",
          integration_github: "https://github.com/pulls",
          integration_stripe: "https://dashboard.stripe.com/payments",
          integration_notion: "https://notion.so",
          integration_calcom: "https://app.cal.com/bookings",
        };
        if (task.sessionId) this.visited(task.id, task.sessionId);
        if (task.id === CLAUDE_DESKTOP_ID) void Bridge.openClaudeDesktop();
        else if (task.id === "integration_claude" || task.sessionId) {
          void Bridge.openSession(task.sessionId ?? null, task.sessionCwd ?? null);
        } else if (task.id === "integration_n8n") void Bridge.openN8n();
        else if (task.id === SPOTIFY_ID) void Bridge.spotifyOpen();
        else if (task.id === FINANCE_ID) void Bridge.financeOpenFolder();
        else if (urls[task.id]) void Bridge.openUrl(urls[task.id]);
      },
      openUrl: (url) => {
        if (url) void Bridge.openUrl(url);
      },
      decide: (d) => {
        const req = State.pendingApproval;
        void Bridge.log(`decide ${d} req=${req?.requestId ?? "none"}`);
        if (!req) return;
        Sound.play(d === "deny" ? "blip" : "approve");
        void Bridge.approvalDecision(req.requestId, d);
        this.closeApproval();
      },
      answer: (answers) => {
        const req = State.pendingApproval;
        if (!req) return;
        Sound.play("approve");
        void Bridge.approvalAnswer(req.requestId, answers);
        this.closeApproval();
      },
      answerInTerminal: () => {
        const req = State.pendingApproval;
        if (!req) return;
        Sound.play("blip");
        void Bridge.approvalDecline(req.requestId);
        this.closeApproval();
      },
      toggleSound: () => {
        State.settings.soundEnabled = !State.settings.soundEnabled;
        Sound.setEnabled(State.settings.soundEnabled);
        void Bridge.saveSettings(State.settings);
        State.notify();
      },
      setVolume: (v) => {
        State.settings.soundVolume = v;
        Sound.setVolume(v);
        void Bridge.saveSettings(State.settings);
        State.notify();
      },
      setAutoClose: (s) => {
        State.settings.autoCloseInterval = s;
        this.fsm.homeToPetitDelay = s;
        void Bridge.saveSettings(State.settings);
        State.notify();
      },
      openSettingsWindow: (page) => void Bridge.openSettingsWindow(page),
      blip: () => Sound.play("blip"),
    };
    this.viewActions = actions;

    this.wakeStrip = h("div", { id: "wake-strip" });
    this.botGlow = h("div", { id: "bot-glow" });
    this.botCanvas = h("canvas", { id: "bot-canvas" });
    this.greetingCanvas = h("canvas", { id: "greeting-canvas" });
    this.miniGrid = h("div", { id: "mini-grid" });
    this.planRings = buildPlanRings();
    this.flowStrip = buildFlowStrip(() => this.onOverlayChange());
    this.flowStrip.onAudioChange = () => this.onPetAudio?.();
    this.notes = buildNotificationCard(
      () => this.onOverlayChange(),
      (n) => {
        // A notification: the island slides out for it, and Ciel looks up.
        if (State.mode === "hidden") this.revealSilently();
        if (!this.floating && !State.pendingApproval) this.engine.triggerEmote("surprised");
        // Windows plays the sound of the pop-up it stands for.
        if (!isPopup(n)) Sound.play("blip");
      },
    );
    this.notes.pop.addEventListener("mouseenter", () => this.ensureRunning());
    this.notes.pop.addEventListener("mouseleave", () => this.ensureRunning());
    this.countdown = h("div", { id: "countdown" });
    this.clock = h("div", { id: "island-clock" }, this.flip.el);
    this.noteStack = buildNoteStack();
    // A timer, the microphones off, rain coming: in place of the clock (island/live.ts).
    this.liveChip = buildLiveChip((tool) => {
      Tools.want(tool);
      this.alert("tools");
    });
    // A timer or reminder rang: Ciel looks up and chimes, the island comes out for it.
    Tools.onRang = (timer) => {
      if (State.mode === "hidden") this.revealSilently();
      this.engine.triggerEmote(timer.kind === "focus" ? "happy" : "surprised");
      Sound.play(timer.kind === "focus" ? "finish" : "approval");
      if (timer.kind !== "focus") {
        // Twice more, unless it was answered meanwhile.
        for (const delay of [1400, 2800]) {
          window.setTimeout(() => {
            if (Tools.timers.some((x) => x.id === timer.id && x.ringing)) Sound.play("approval");
          }, delay);
        }
      }
      this.ensureRunning();
    };

    this.header = buildHeader(actions);
    this.views = buildViews(actions, () => this.animateGeometry(false), () => this.fitInbox());
    this.viewsEl = h("div", { id: "views" });
    for (const v of this.views.values()) this.viewsEl.append(v.el);
    this.contentEl = h("div", { id: "content" }, this.header.el, this.viewsEl);

    // The drop sequence draws the card, the bar and its own Ciel. It sits under
    // the header, which stays visible on top of it exactly as on macOS.
    this.uploadCanvas = new UploadCanvas({
      ask: () => {
        State.promptContext = State.droppedFile
          ? { kind: "file", name: State.droppedFile.name, path: State.droppedFile.path }
          : null;
        this.setView("prompt");
      },
      shelf: () => this.openShelf(),
    });

    this.clipEl = h(
      "div",
      { id: "island-clip" },
      this.greetingCanvas,
      this.uploadCanvas.el,
      this.contentEl,
    );
    this.islandEl = h(
      "div",
      { id: "island" },
      this.clipEl,
      this.botGlow,
      this.botCanvas,
      this.petBox,
      this.miniGrid,
      this.clock,
      this.liveChip.el,
      this.noteStack.el,
      this.planRings.el,
      this.planRings.pop,
      this.isletsLeft,
      this.isletsRight,
      this.isletsBelow,
      this.isletsUnder,
      this.flowStrip.el,
      this.flowStrip.pop,
      this.notes.el,
      this.notes.pop,
      this.countdown,
    );

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.greetingCanvas.width = Math.round(EXPANDED_W * dpr);
    this.greetingCanvas.height = Math.round(150 * dpr);
    this.greetingCanvas.style.width = `${EXPANDED_W}px`;
    this.greetingCanvas.style.height = "150px";

    this.root.append(this.wakeStrip, this.islandEl);
    this.applyGeometry();
  }

  // ── FSM ─────────────────────────────────────────────────────────────────────

  private wireFsm() {
    this.fsm.homeToPetitDelay = State.settings.autoCloseInterval;
    this.fsm.onTransition = (from, to) => {
      // The greeting is over, however it ended: back to his desktop spot.
      if (from === "ciel" && to !== "ciel") this.desktop.launch();
      switch (to) {
        case "hidden":
          this.setMode("hidden");
          break;
        case "petit":
          if (from === "ciel") this.greeting.interrupt();
          else if (from === "hidden" && !this.silentReveal) Sound.play("peek");
          this.setMode("compact");
          if (from === "ciel") State.view = State.defaultView();
          if (!this.wasInIsland) this.fsm.mouseLeft();
          break;
        case "home":
          this.expand(State.defaultView());
          if (!this.wasInIsland) this.fsm.mouseLeft();
          // Hooks may have been installed in a terminal since: the idle cards
          // say so on the next open, without polling while the island is shut.
          void refreshHookPills();
          break;
        case "ciel":
          this.expand("greeting");
          this.greeting.start();
          break;
      }
      State.notify();
      if (from === "hidden") this.onWake?.();
    };
  }

  launch() {
    if (!this.floating) return this.fsm.launch();
    // No greeting to finish. Desktop and recap are ready only now, after boot.
    this.fsm.forcePetit();
    this.desktop.launch();
    this.onGreetingDone?.();
  }

  // ── Mode / view ─────────────────────────────────────────────────────────────

  private setMode(mode: IslandMode) {
    const prev = State.mode;
    if (mode === prev) return;
    State.mode = mode;
    if (mode !== "hidden" && isAside(this.hover)) this.setHover("outside");
    if (mode === "expanded") Sound.play("open");
    if (prev === "expanded") {
      Sound.play("close");
      // A folded card is still waiting: it keeps the island pinned.
      if (!State.pendingApproval) State.isPinned = false;
      void Bridge.focusWindow(false);
    }
    if (mode !== "expanded") {
      closePlanCard();
      State.openOnNotifications = false;
      this.engine.resetMorph();
      // Nothing can be seen of the sequence once the island is shut, and leaving
      // it running would keep the frame loop awake — the island must cost
      // nothing while hidden.
      UploadSeq.deactivate();
    }
    this.updateWindowCollapsed();
    this.animateGeometry(modeOrder(mode) < modeOrder(prev));
    State.notify();
  }

  /** True while the drop sequence owns the island body. */
  private get uploadActive(): boolean {
    return State.mode === "expanded" && UploadSeq.isActive && UPLOAD_VIEWS.has(State.view);
  }

  /** Navigating out of the drop flow ends the sequence, as on macOS. */
  private stopSequenceIfLeaving(view: IslandViewName) {
    if (UploadSeq.isActive && !UPLOAD_VIEWS.has(view)) UploadSeq.deactivate();
  }

  expand(view: IslandViewName) {
    this.stopSequenceIfLeaving(view);
    if (view !== "overview") closePlanCard();
    State.view = view;
    if (State.mode !== "expanded") this.setMode("expanded");
    else this.animateGeometry(false);
    State.lastActivity = performance.now();
    State.notify();
  }

  setView(view: IslandViewName) {
    this.stopSequenceIfLeaving(view);
    if (view !== "overview") closePlanCard();
    if (State.mode !== "expanded") {
      this.fsm.forceHome();
      State.view = view;
      this.animateGeometry(false);
      State.notify();
      return;
    }
    const grew = VIEW_LAYOUTS[view].height >= VIEW_LAYOUTS[State.view].height;
    State.view = view;
    State.lastActivity = performance.now();
    this.animateGeometry(!grew);
    State.notify();
  }

  collapse() {
    // A waiting card is only ever folded, never dropped by a close.
    if (State.pendingApproval) {
      this.foldApproval();
      return;
    }
    State.isPinned = false;
    this.fsm.pinned = false;
    // Drive the state machine rather than the mode: setting the mode behind its
    // back left it thinking the island was still open, and a click on the compact
    // island then did nothing — the island could never be reopened.
    this.fsm.forcePetit();
  }

  /** Alert from the hook server: open on this view. Pinned alerts never auto-close. */
  alert(view: IslandViewName) {
    this.fsm.pinned = State.isPinned;
    this.fsm.forceHome();
    this.expand(view);
  }

  reveal() {
    this.fsm.reveal();
  }

  /**
   * An agent finished and said `text`. In the sky island (unless Preferences
   * says to open it), the island folds if it was left open and shows it in a
   * bubble, and this is true; else nothing is done and the caller opens the
   * island as before.
   */
  sayReply(taskId: string, text: string): boolean {
    if (!this.sky || State.settings.replyStyle === "open" || !text) return false;
    const task = State.tasks.find((t) => t.id === taskId);
    if (!task) return false;
    if (State.mode === "expanded") {
      // Open and in use (the pointer on it, or the chat): the card, as before.
      // Open on a card that is done with (a question just answered): it folds,
      // and the reply comes in its bubble.
      if (this.wasInIsland || State.view === "prompt") {
        void Bridge.log(`reply: on its card, the island is in use (${this.wasInIsland ? "pointer on it" : "chat"})`);
        return false;
      }
      this.collapse();
      if (State.mode === "expanded") {
        void Bridge.log("reply: on its card, the island would not fold");
        return false;
      }
    }
    if (this.reply.el.parentElement !== this.isletsUnder) this.isletsUnder.append(this.reply.el);
    this.reply.show(task, text);
    if (State.mode === "hidden") this.revealSilently();
    return true;
  }

  /** Music started playing: the compact island, without the peek sound (musicReveal). */
  revealSilently() {
    this.silentReveal = true;
    this.fsm.reveal();
    this.silentReveal = false;
  }

  /** An alert stopped waiting for an answer: let the island auto-close again. */
  dropPin() {
    this.fsm.pinned = false;
    // The countdown the pin held back starts now, if the mouse is elsewhere.
    if (!this.wasInIsland) this.fsm.mouseLeft();
  }

  petCue(cue: PetCue) {
    if (cue === "gulp" || cue === "phew" || cue === "plip" || cue === "splash" || cue === "slurp" || cue === "patter") {
      if (cue === "phew") Sound.play("yawn", 1.65);
      else Sound.play(cue);
      // Braking can wake the audio context while the island is asleep.
      if (!this.running) window.setTimeout(() => { if (!this.running) Sound.idle(); }, 400);
      return;
    }
    if (State.paused) return;
    if (State.mode === "hidden") this.revealSilently();
    if (cue === "squint") this.engine.triggerEmote("squint", 0.34);
    if (cue === "blink") {
      this.engine.blink();
      // The smiling eyes are arcs, so let the eyelids close first.
      window.setTimeout(() => {
        this.engine.triggerEmote("happy", 0.7);
        this.ensureRunning();
      }, 140);
    }
    this.ensureRunning();
  }

  // ── Keyboard shortcuts (island/shortcuts.ts) ────────────────────────────────

  emote(name: BotEmoteName) {
    this.engine.triggerEmote(name);
    this.ensureRunning();
  }

  /** Ctrl+P: keep the open island from folding away, or let it fold again. */
  setPinned(on: boolean) {
    State.isPinned = on;
    this.fsm.pinned = on;
    if (on) {
      // The countdown bar reads the state machine's deadline, cleared with it.
      this.fsm.cancelTimers();
    } else if (!this.wasInIsland && this.fsm.state === "home") {
      this.fsm.mouseLeft();
    }
    State.notify();
  }

  /** The island takes the keyboard, so its own shortcuts work (Mac: makeKey).
   *  It gives it back when it closes, or when the chat is left. */
  takeKeyboard() {
    void Bridge.focusWindow(true);
  }

  /** The desktop shortcut needs a desktop Ciel: none on GNOME's Wayland. */
  canLeaveIsland(): boolean {
    return this.desktop.supported;
  }

  /** The desktop shortcut (macOS DesktopCloudController.flyOutOrHome). */
  flyOutOrHome() {
    // The greeting and the drop sequence draw a Ciel of their own: he stays
    // for them, as he does for a drag (canDragOut).
    const busy = State.mode === "expanded" && (State.view === "greeting" || this.uploadActive);
    if (busy && !State.cloudOnDesktop) return;
    this.desktop.flyOutOrHome();
  }

  /** Ctrl+O / Ctrl+E go to the view on screen. */
  viewCommand(command: ViewCommand) {
    this.views.get(State.view)?.command?.(command);
  }

  /** The view on screen's text field gets the keys (island/shortcuts.ts). */
  focusView() {
    this.views.get(State.view)?.focus?.();
  }

  // ── File drop ───────────────────────────────────────────────────────────────

  private onDragDrop(e: { type: string; paths?: string[] }) {
    if (e.type !== "over") void Bridge.log(`drag ${e.type} ${e.paths?.length ?? 0} file(s)`);
    if (State.paused) return;
    // A file dragged out of the shelf passing over the island: not a new drop.
    if (Tools.draggingOut) return;
    switch (e.type) {
      case "enter":
      case "over": {
        if (State.fileDragOver) return;
        State.fileDragOver = true;
        this.engine.animateMorph(1);
        // enterZone must run before the island expands, so the sequence is
        // already active by the time the view becomes `upload`.
        UploadSeq.enterZone(State.mouseInIsland.x, State.mouseInIsland.y);
        this.alert("upload");
        break;
      }
      case "leave": {
        if (!State.fileDragOver) return;
        State.fileDragOver = false;
        this.engine.animateMorph(0);
        // The island deliberately stays open: the drag session is still alive.
        UploadSeq.exitZone();
        State.notify();
        break;
      }
      case "drop": {
        State.fileDragOver = false;
        const paths = e.paths ?? [];
        if (!paths.length) {
          this.engine.animateMorph(0);
          this.setView(State.defaultView());
          return;
        }
        this.swallow(paths);
        break;
      }
    }
  }

  /**
   * Ciel eats the files and puts them on the shelf. Nothing here waits on the
   * file system: the copies into the inbox run in the background and the first
   * one's path is swapped in when it lands, so a slow disk can never stall the
   * animation — same as FileDropHandler on macOS. The first file is the one
   * the chat can ask about; the others wait on the shelf with it.
   */
  private swallow(paths: string[]) {
    const [path, ...others] = paths;
    const name = path.split(/[\\/]/).pop() || "file";
    State.droppedFile = { name, path };
    State.droppedMore = others.length;
    State.promptContext = { kind: "file", name, path };
    State.chatHistory = [];
    void Bridge.chatReset();

    UploadSeq.performDrop(State.uploadDuration);
    this.uploadTens = 0;
    this.uploadDone = false;

    this.engine.gulp();
    Sound.play("approve");
    this.engine.triggerEmote("happy");
    this.engine.animateMorph(0);

    State.uploadProgress = 0;
    this.setView("uploading");
    this.ensureRunning();

    void Bridge.ingestFile(path)
      .then((file) => {
        // Gone elsewhere (or replaced by another drop) while the copy was running.
        if (State.droppedFile?.path !== path) return;
        State.droppedFile = { name: file.name, path: file.path };
        State.promptContext = { kind: "file", name: file.name, path: file.path };
        State.notify();
      })
      .catch((err) => {
        if (State.droppedFile?.path !== path) return;
        UploadSeq.deactivate();
        State.noteMessage = String(err).replace(/^Error:\s*/, "");
        this.engine.animateMorph(0);
        this.setView("note");
        Sound.play("error");
        window.setTimeout(() => this.setView(State.defaultView()), 2400);
      });
    // The others go straight to the shelf; one that can't be copied (a folder) stays out.
    for (const other of others) {
      void Bridge.ingestFile(other).catch(() => {});
    }
  }

  /** "Open the shelf" after a drop: the files are there, to drag out or ask about later. */
  private openShelf() {
    State.droppedFile = null;
    State.droppedMore = 0;
    State.promptContext = null;
    Tools.want("shelf");
    this.setView("tools");
  }

  /**
   * Sounds and view changes hung off the canvas timeline: a `tick` every 10 %,
   * the ✓ chime when the bar completes, then `choose` once Ciel has grown back.
   */
  private stepSequence() {
    const since = UploadSeq.sinceDrop();
    if (since == null) return;
    const dur = State.uploadDuration;
    const p = Math.max(0, Math.min(1, (since - PRE_PROGRESS) / dur));

    const tens = Math.floor(p * 10);
    if (tens > this.uploadTens && tens < 10) {
      this.uploadTens = tens;
      Sound.play("tick");
    }

    if (!this.uploadDone && since >= PRE_PROGRESS + dur) {
      this.uploadDone = true;
      Sound.play("approve");
      this.engine.triggerEmote("happy");
    }
    // The extra second is the grow-back, after which the choose card is up.
    if (since >= PRE_PROGRESS + dur + 1 && State.view === "uploading") {
      this.setView("choose");
    }
  }

  // ── Geometry ────────────────────────────────────────────────────────────────

  private targetSize(): { w: number; h: number; r: number } {
    let { w, h } = islandSize(State.mode, State.view, State.chatHistory.length);
    if (State.mode === "expanded" && State.view === "question" && State.pendingApproval?.questions) {
      h = QUESTION_PICKER_H;
    }
    if (State.mode === "expanded" && State.view === "notifications") h = this.inboxH;
    if (State.mode === "expanded" && State.view === "tools" && TALL_TOOLS.includes(Tools.tab)) h = TALL_TOOL_H;
    if (State.mode === "expanded" && State.view === "agents") h = sessionsHeight();
    if (this.floating) {
      if (this.standby) return { ...this.floating.size, r: 40 };
      return { w, h, r: State.mode === "expanded" ? SKY_EXPANDED_CORNER : h / 2 };
    }
    if (this.sky) {
      // A pill at rest, rounder corners open, and a dot before it is gone.
      if (State.mode === "hidden") return { w: SKY_DOT, h: SKY_DOT, r: SKY_DOT / 2 };
      if (State.mode === "expanded") return { w, h, r: SKY_EXPANDED_CORNER };
      // Dictation and notifications write across the folded island: they keep its full width.
      const roomy = this.flowStrip?.active || this.notes?.active;
      return { w: roomy ? w : SKY_COMPACT_W, h, r: h / 2 };
    }
    const r = State.mode === "expanded" ? EXPANDED_CORNER : ROUNDED_CORNER;
    return { w, h, r };
  }

  /** The sky island (Island → Appearance and behavior → Shape): floating under the edge, not hung from it. */
  private get sky(): boolean {
    return !this.floating && State.settings.islandShape === "sky";
  }

  /**
   * How far the islets reach beyond the folded sky island, on its wider side:
   * the pointer over them is over the island (they are hovered and clicked).
   */
  private isletReach(): number {
    if (!this.sky || State.mode !== "compact") return 0;
    const widest = Math.max(this.isletsLeft.offsetWidth, this.isletsRight.offsetWidth);
    return widest ? widest + ISLET_GAP : 0;
  }

  /** How far the row of pills reaches under the open sky island (0 with none). */
  private isletDrop(): number {
    if (!this.sky) return 0;
    const el = this.isletsBelow.classList.contains("on") ? this.isletsBelow : this.isletsUnder;
    return el.offsetHeight ? el.offsetTop + el.offsetHeight - this.height.value : 0;
  }

  /** How far under the screen's edge the island's top is. */
  private get gap(): number {
    return this.sky ? SKY_GAP : 0;
  }

  private animateGeometry(shrinking: boolean) {
    const { w, h, r } = this.targetSize();
    this.syncPanel(h + this.gap + this.isletDrop(), false);
    if (shrinking) {
      // Folds up first, then draws in: the height leads the width.
      this.height.curveTowards(h, 280);
      this.width.curveTowards(w, 360);
      this.radius.curveTowards(r, 320);
    } else {
      // Opens wide a touch ahead of its fall, and lands with a little give.
      this.width.springTo(w, 0.42, 0.82);
      this.height.springTo(h, 0.5, 0.68);
      this.radius.springTo(r, 0.42, 0.82);
    }
    this.ensureRunning();
  }

  // GTK can still be showing the strip for a frame after we ask for the panel back.
  private get stripViewport() {
    return IS_TAURI && State.os === "linux" && window.innerHeight <= WAKE_STRIP_H;
  }

  private get panelWidth() {
    return this.stripViewport ? PANEL_W : window.innerWidth || PANEL_W;
  }

  private applyGeometry() {
    const w = this.width.value;
    const hh = this.height.value;
    const r = this.radius.value;
    this.islandEl.style.width = `${w}px`;
    this.islandEl.style.height = `${hh}px`;
    this.islandEl.style.borderRadius = this.sky || this.floating ? `${r}px` : `0 0 ${r}px ${r}px`;
    // These follow the island as it resizes, so they belong here rather than in
    // the state-driven DOM sync.
    // In the sky island the little clouds are an islet of their own (style.css places it).
    this.miniGrid.style.left = this.sky ? "" : `${w - 40 - 14.5}px`;
    this.miniGrid.style.top = this.sky ? "" : `${hh / 2 - 14.5}px`;
    this.greetingCanvas.style.left = `${(w - EXPANDED_W) / 2}px`;
    this.uploadCanvas.el.style.left = `${(w - EXPANDED_W) / 2}px`;

    // Keep testing against the shape the pointer entered until the island returns.
    if (IS_TAURI && State.os === "linux" && isAside(this.hover)) return;
    // A dictation message or a notification under the island has buttons: they take clicks too.
    const extra = this.flowStrip?.hitBox() ?? this.notes?.hitBox();
    const rw = (extra ? Math.max(w, extra.w) : w) + 2 * this.isletReach();
    // The gap above a floating island counts as the island: the pointer crosses
    // it coming down from the edge, and must not be taken for having left.
    const f = State.mode === "hidden" ? null : this.floating;
    const pinned = this.standby && f?.pinned && f.areas.length > 0;
    const limit = pinned ? f.pinRoom : Infinity;
    const rh = extra ? clamp(extra.h, hh, hh + limit) : hh;
    const extension = this.standby && extra ? rh - hh : 0;
    this.noteRoom = Math.max(this.noteRoom, extension);
    const reserve = this.standby ? Math.min(this.noteRoom, limit) : 0;
    // Reserve the same side even between cards so the window stays put.
    const below = pinned && f.cardBelow(reserve);
    const above = pinned ? 0 : extension;
    const span = this.standby && w === f?.size.w && hh === f.size.h;
    const pos = f?.areas.length
      ? placement(f.spot, f.areas, pinned ? w : rw, pinned ? hh : rh, this.panelH, span,
          above, below ? 0 : reserve, below ? reserve : 0)
      : null;
    const cx = pos?.x ?? this.panelWidth / 2;
    // At a side edge only the wider card slides inward.
    const pinnedCard = pinned && this.notes.active;
    const inset = rw / 2 + PET_PAD;
    const cardX = pinnedCard ? clamp(cx, inset, PANEL_W - inset) : cx;
    const offset = cardX - cx;
    const pop = this.notes.pop;
    if (pinnedCard || pop.style.left || pop.style.maxHeight || pop.classList.contains("below-pin")) {
      pop.classList.toggle("below-pin", !!below && this.notes.active);
      pop.style.left = offset ? `calc(50% + ${offset}px)` : "";
      // Leave the 5px gap and scroll a card too tall for either side of a pin.
      const scroll = pinnedCard && extension >= limit;
      pop.style.maxHeight = scroll ? `${limit - 5}px` : "";
      pop.style.overflowY = scroll ? "auto" : "";
    }
    this.islandEl.style.left = pos ? `${cx}px` : "50%";
    this.islandEl.style.top = `${(pos?.y ?? this.gap) + above}px`;
    // Keep the actual pet bounds separate from the larger, rounded native hit box.
    this.floatingRect = pos ? { x: cx - w / 2, y: pos.y + above, w, h: hh } : undefined;
    const top = (pos?.y ?? 0) - (pinnedCard && !below ? extension : 0);
    const rect = { x: cardX - rw / 2, y: top, w: rw, h: rh + this.gap + this.isletDrop() };
    const moved = pos && (pos.left !== this.origin?.[0] || pos.top !== this.origin[1] || pos.scale !== this.originScale);
    this.origin = pos ? [pos.left, pos.top] : undefined;
    this.originScale = pos?.scale ?? 1;
    const standby = !!pos && this.standby && !this.reduced.matches;
    const changed = standby !== this.metering;
    this.metering = standby;
    const p = this.pushedRect;
    if (changed || moved || Math.abs(p.y - rect.y) > 0.5 || Math.abs(p.x - rect.x) > 0.5 || Math.abs(p.w - rect.w) > 0.5 || Math.abs(p.h - rect.h) > 0.5) {
      this.pushedRect = rect;
      this.pushRect(moved ? this.origin : undefined, changed ? standby : undefined);
    }
  }

  /**
   * The window grows before the island does (a long notifications list), and
   * goes back to the panel's size once the island has shrunk.
   */
  private syncPanel(islandH: number, atRest: boolean) {
    const pet = this.standby ? this.floating : null;
    if (pet) {
      const noteH = this.notes.hitBox()?.h ?? 0;
      const room = Math.min(pet.pinRoom, Math.max(this.noteRoom, noteH - pet.size.h));
      islandH = Math.max(islandH, pet.size.h + room + 2 * PET_PAD);
    }
    const want = panelHeightFor(islandH);
    // Shrinking a pet's window while it moves stalls the webview for about a
    // second on XWayland: it shrinks once the pet stands still.
    const moving = !!this.floating && (this.floating.drifting || this.floating.active);
    if (want > this.panelH || (atRest && want < this.panelH && !moving)) {
      this.panelH = want;
      void Bridge.setPanelHeight(want);
    }
  }

  /**
   * The notifications list holds them all: once the island is at rest on it,
   * it grows by what the rows lack, or gives back what they leave spare, up to
   * three quarters of the display (then the list scrolls). One step: the list
   * is measured at its real width and height.
   */
  private fitInbox() {
    if (State.mode !== "expanded" || State.view !== "notifications" || this.height.animating) return;
    const extra = this.views.get("notifications")?.shortfall?.() ?? 0;
    const want = inboxHeight(this.height.value + extra, window.screen?.availHeight || 1080);
    if (Math.abs(want - this.inboxH) < 2) return;
    this.inboxH = want;
    this.animateGeometry(want < this.height.value);
  }

  /** Island rect in window coordinates (origin top-left of the 720×320 window). */
  private islandRect(): { x: number; y: number; w: number; h: number } {
    const w = this.width.value;
    const hh = this.height.value;
    if (this.origin && this.floatingRect) return this.floatingRect;
    return { x: (this.panelWidth - w) / 2, y: this.gap, w, h: hh };
  }

  // ── Window collapse (hidden → tiny wake strip, zero polling) ────────────────

  private updateWindowCollapsed() {
    if (this.collapseTimer != null) {
      window.clearTimeout(this.collapseTimer);
      this.collapseTimer = null;
    }
    if (State.mode === "hidden") {
      this.floating?.stopMotion();
      // Rust moves the window to the wake strip. Resend the spot on the first visible frame.
      this.origin = undefined;
      // Let the island finish retracting, then drop the window to the wake strip:
      // from there the OS delivers no cursor events, so nothing polls at all.
      this.collapseTimer = window.setTimeout(() => {
        this.collapseTimer = null;
        if (State.mode !== "hidden") return;
        this.collapsed = true;
        void Bridge.setCollapsed(true);
      }, 420);
    } else if (this.collapsed) {
      // Grow the window back before the island animates open.
      this.collapsed = false;
      void Bridge.setCollapsed(false);
    }
  }

  // ── Input ───────────────────────────────────────────────────────────────────

  private wireInput() {
    // The wake strip is the only thing the OS can hit while the island is hidden.
    this.wakeStrip.addEventListener("mouseenter", () => {
      Sound.resume();
      if (State.mode === "hidden") this.fsm.mouseEntered();
    });

    this.petPin.addEventListener("mouseenter", () => window.clearTimeout(this.floatHover));
    this.petPin.addEventListener("pointerdown", e => {
      if (!e.isPrimary || e.button !== 0) return;
      window.clearTimeout(this.floatHover);
      this.floating?.stopMotion();
      this.ensureRunning();
    });
    this.petPin.addEventListener("click", () => {
      const f = this.floating;
      if (!f?.areas.length) return;
      window.clearTimeout(this.floatHover);
      f.togglePin();
      this.syncPetPin();
      this.syncPanel(this.targetSize().h, true);
      this.ensureRunning();
    });

    // Where the pointer is on the desktop, in physical pixels: from the window at
    // the press, then from how far it went on screen. The window trails what was
    // asked of it, so its place read during the drag would shake the pet.
    let grab = { x: 0, y: 0 };
    let pressedAt = 0;
    const screenPoint = (e: PointerEvent) => {
      const dpr = window.devicePixelRatio || 1;
      return { x: e.screenX * dpr, y: e.screenY * dpr };
    };
    this.islandEl.addEventListener("pointerdown", (e) => {
      const f = this.floating;
      if (!f?.areas.length || !this.origin || !e.isPrimary || e.button !== 0) return;
      if (State.mode === "expanded" && !this.isBotHit(e.clientX, e.clientY)) return;
      if ((e.target as Element).closest("button, input, a, textarea, [role=button], .note-pop")) return;
      e.preventDefault();
      window.clearTimeout(this.floatHover);
      this.fsm.userInteracted();
      State.lastActivity = performance.now();
      this.islandEl.setPointerCapture(e.pointerId);
      const start = { x: this.origin[0] + e.clientX * this.originScale, y: this.origin[1] + e.clientY * this.originScale };
      const screen = screenPoint(e);
      grab = { x: start.x - screen.x, y: start.y - screen.y };
      pressedAt = e.timeStamp;
      f.start(e, State.mode === "expanded", start);
    });
    this.islandEl.addEventListener("pointermove", (e) => {
      const f = this.floating;
      if (!f) return;
      // The portrait is transparent to pointer events. Its island owns both
      // hover strokes and captured drags.
      if (!f.active && !e.buttons && this.standby && !this.reduced.matches &&
          !this.playing && this.canPlay() && !(e.target as Element).closest("button, .note-pop")) {
        if (this.petLife.stroke(e.clientX, e.timeStamp, 16)) window.clearTimeout(this.floatHover);
      }
      if (!this.islandEl.hasPointerCapture(e.pointerId)) return;
      const wasDragging = f.dragging;
      const screen = screenPoint(e);
      f.move(e, { x: grab.x + screen.x, y: grab.y + screen.y });
      if (f.dragging && State.mode === "expanded") this.collapse();
      if (!wasDragging && f.dragging) this.applyGeometry();
      this.ensureRunning();
    });
    const release = (e: PointerEvent) => {
      const f = this.floating;
      if (!f) return;
      if (f.release(e, e.type !== "pointerup")) {
        if (this.standby && !this.reduced.matches && !this.playing && e.timeStamp - pressedAt > 500 && this.canPlay()) {
          this.petLife.react("tickle", performance.now());
          return;
        }
        Sound.resume();
        if (State.mode === "expanded") this.collapse();
        else this.fsm.click();
      }
      this.ensureRunning();
    };
    this.islandEl.addEventListener("pointerup", release);
    this.islandEl.addEventListener("lostpointercapture", release);
    this.islandEl.addEventListener("pointercancel", release);

    this.islandEl.addEventListener("mousedown", (e) => {
      if (isAside(this.hover)) return;
      if (this.floating && State.mode !== "expanded") return;
      Sound.resume();
      State.lastActivity = performance.now();
      // A click makes a hover-opened island an ordinary open one.
      this.fsm.userInteracted();
      // A press on Ciel may become a drag out to the desktop.
      if (e.button === 0 && this.isBotHit(e.clientX, e.clientY)) {
        this.botPress = { x: e.clientX, y: e.clientY };
      }
      if (State.mode !== "expanded") {
        this.fsm.click();
        return;
      }
      if (this.isBotHit(e.clientX, e.clientY)) {
        this.cancelBotHover();
        this.engine.slap();
      }
    });

    // No browser menu over Ciel. Everywhere else (the chat field) the webview
    // keeps its own menu.
    this.islandEl.addEventListener("contextmenu", (e) => {
      if (this.isBotHit(e.clientX, e.clientY)) e.preventDefault();
    });

    // Dragging Ciel out of the island puts him on the desktop.
    window.addEventListener("mousemove", (e) => {
      if (this.desktop.carrying) {
        this.desktop.carry(e.clientX, e.clientY);
        return;
      }
      const press = this.botPress;
      if (!press) return;
      if (!(e.buttons & 1)) {
        this.botPress = null;
        return;
      }
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) <= DRAG_THRESHOLD) return;
      this.botPress = null;
      if (!this.canDragOut()) return;
      this.cancelBotHover();
      this.desktop.pickUp(e.clientX, e.clientY);
    });
    window.addEventListener("mouseup", (e) => {
      this.botPress = null;
      if (this.desktop.carrying) this.desktop.carryEnd(e.clientX, e.clientY);
    });

    // Only keys typed into the island itself land here, never Escape typed in
    // a terminal — so it may fold a waiting card away, as Escape in the notch
    // does on macOS.
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && State.mode === "expanded") {
        if (State.pendingApproval) this.foldApproval();
        else if (!State.isPinned) this.collapse();
      }
      State.lastActivity = performance.now();
    });

    void onDragDrop((e) => this.onDragDrop(e));

    // Outside Tauri (plain browser) drive the cursor from DOM events so the
    // island can be inspected with `npm run dev`.
    if (!IS_TAURI) this.followPageCursor();
  }

  /**
   * Takes the cursor from the page's own mouse events instead of Rust's poll.
   * Used where the OS has no global cursor position (Wayland): the events only
   * fire while the pointer is over the island, so leaving the window is
   * reported as a cursor far away, which is what the poll would have said.
   */
  followPageCursor() {
    // WebKitGTK can deliver a mousemove after the pointer has left the layer
    // surface; trusting it re-enters the island and the auto-close never runs.
    window.addEventListener("mousemove", (e) => {
      // Rust reports strip motion in panel coordinates, including the top edge.
      if (!this.stripViewport && this.pointerInside !== false) this.onCursor(e.clientX, e.clientY);
    });
    window.addEventListener("mouseout", (e) => {
      if (e.relatedTarget == null) this.pointerLeftSurface();
    });
  }

  /**
   * Pointer on/off the island as the compositor sees it (Linux only). Null
   * until the first report, so a platform that never sends it is not gated.
   */
  private pointerInside: boolean | null = null;

  setPointerInside(inside: boolean) {
    this.pointerInside = inside;
    if (!inside) this.pointerLeftSurface();
  }

  private pointerLeftSurface() {
    // Giving up the mouse causes a leave even when the pointer has not moved.
    if (!isAside(this.hover) && !this.stripViewport) this.updateHover(-10_000, -10_000, false, 0);
  }

  /** Cursor in window-logical coordinates. */
  onCursor(x: number, y: number, altPressed = false, screenTop = 0) {
    this.pointer = { x, y };
    if (!this.stripViewport) this.notes.pointerAt(x, y);
    this.updateHover(x, y, altPressed, screenTop);
  }

  // A synthetic leave must never turn the pet toward a fictitious distant point.
  private updateHover(x: number, y: number, altPressed: boolean, screenTop: number) {
    // After retracting from aside, only the wake strip should bring the island back.
    if (State.mode === "hidden" && isAside(this.hover)) return;
    State.mouse = { x, y };
    const rect = this.islandRect();
    State.mouseInIsland = { x: x - rect.x, y: y - rect.y };

    // Windows sends no cursor position with an OLE drag, so the drop sequence is
    // fed from the Win32 cursor poll instead — it runs throughout the drag.
    if (UploadSeq.isActive && !UploadSeq.dropped) {
      UploadSeq.updateCursor(State.mouseInIsland.x, State.mouseInIsland.y);
    }

    const wasIn = this.wasInIsland;
    const stepAside = !this.floating && State.settings.stepAside;
    const hit = State.mode === "compact" && stepAside && !State.pendingApproval && !this.notes.active
      ? this.pushedRect : rect;
    this.setHover(islandHover(this.hover, hit, { x, y, altPressed, screenTop },
      State.mode, stepAside, !!State.pendingApproval, this.notes.active));
    const inIsland = this.wasInIsland;
    if (!inIsland) window.clearTimeout(this.floatHover);
    if (inIsland && !wasIn && this.floating && State.mode === "compact") {
      if (!this.floating.active && this.fsm.openOnHover) {
        this.floatHover = window.setTimeout(() => {
          if (this.floating && !this.floating.active && this.wasInIsland && State.mode === "compact" && !this.petPin.matches(":hover")) {
            this.fsm.mouseEntered();
          }
        }, 320);
      }
    } else if (inIsland && !wasIn) {
      if (this.fsm.state === "ciel") this.greeting.hover();
      this.fsm.mouseEntered();
    }
    if (!this.wasInIsland && wasIn) {
      this.fsm.mouseLeft();
    }

    // Bot hover → love
    const overBot = State.mode === "expanded" && State.stateOverride == null && this.isBotHit(x, y);
    if (overBot && !this.botHovering) this.botHoverIn(x, y);
    if (!overBot && this.botHovering) this.cancelBotHover();
    this.botHovering = overBot;
    if (this.botHovering) {
      const d = Math.hypot(x - this.botHoverStart.x, y - this.botHoverStart.y);
      if (d > 40) {
        this.botHoverStart = { x, y };
        this.scheduleLove();
      }
    }

    if (!this.standby || wasIn !== inIsland) return this.ensureRunning();
    const look = this.gaze();
    if (look.x !== this.petLook.x || look.y !== this.petLook.y) this.ensureRunning();
  }

  private gaze(): Point {
    if (!this.pointer || !State.settings.petFollowsPointer || this.reduced.matches || this.floating?.active) {
      return { x: 0, y: 0 };
    }
    // Both inputs are local CSS pixels, even while the native origin and DPI change.
    const { x, y, w, h } = this.islandRect();
    return petGaze(this.pointer.x - (x + w / 2), y + h / 2 - this.pointer.y);
  }

  /** The greeting and the drop sequence draw a Ciel of their own: not that one. */
  private canDragOut(): boolean {
    if (this.floating || State.mode === "hidden" || !this.desktop.canPickUp()) return false;
    return !(State.mode === "expanded" && (State.view === "greeting" || this.uploadActive));
  }

  private isBotHit(x: number, y: number): boolean {
    // Out on the desktop, the island's Ciel is invisible: nothing to hit.
    if (State.cloudOnDesktop) return false;
    const rect = this.islandRect();
    const cx = rect.x + this.botCx.value;
    const cy = rect.y + this.botCy.value;
    const radius = this.botSize.value / 2;
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius * radius;
  }

  private botHoverIn(x: number, y: number) {
    if (performance.now() / 1000 - this.lastLoveTime < 6) return;
    this.botHoverStart = { x, y };
    this.engine.blink();
    this.engine.tgEs = 1.08;
    Sound.play("hover");
    this.scheduleLove();
  }

  private scheduleLove() {
    if (this.botHoverTimer != null) window.clearTimeout(this.botHoverTimer);
    this.botHoverTimer = window.setTimeout(() => {
      this.botHoverTimer = null;
      if (!this.botHovering || State.stateOverride != null) return;
      if (performance.now() / 1000 - this.lastLoveTime < 6) return;
      this.lastLoveTime = performance.now() / 1000;
      this.engine.triggerEmote("love");
      Sound.play("love");
    }, 1900);
  }

  private cancelBotHover() {
    if (this.botHoverTimer != null) window.clearTimeout(this.botHoverTimer);
    this.botHoverTimer = null;
    this.engine.tgEs = 1;
  }

  /** Three slaps → dizzy + confused view for 3.3 s, then back. */
  handleDizzy() {
    this.prevViewBeforeConfused = State.view;
    State.stateOverride = "dizzy";
    this.engine.setState("dizzy");
    Sound.play("dizzy");
    this.alert("confused");
    if (this.confusedRecovery != null) window.clearTimeout(this.confusedRecovery);
    this.confusedRecovery = window.setTimeout(() => {
      this.confusedRecovery = null;
      State.stateOverride = null;
      this.engine.setState(State.effectiveState);
      if (State.view === "confused") {
        const fallback = State.defaultView();
        this.setView(this.prevViewBeforeConfused === "confused" ? fallback : this.prevViewBeforeConfused);
      }
      this.engine.triggerEmote("happy");
    }, 3300);
  }

  private canPlay() {
    return !State.paused && !this.notes.active && !this.flowStrip.calling &&
      this.attention === "idle" &&
      !Tools.timers.some(t => t.kind === "focus" && t.phase === "focus");
  }

  // ── Frame loop ──────────────────────────────────────────────────────────────

  ensureRunning() {
    if (this.running) return;
    this.running = true;
    this.lastFrame = performance.now();
    requestAnimationFrame(this.frame);
  }

  private frame = (nowMs: number) => {
    const dt = clamp((nowMs - this.lastFrame) / 1000, 0, 0.05);
    this.lastFrame = nowMs;

    const f = this.floating;
    const flying = f?.flying;
    const wander = State.mode !== "hidden" && State.settings.petWander &&
      State.effectiveState !== "sleeping" && !State.paused && !this.reduced.matches;
    // A file drag opens the island. Keep the countdown until it folds again.
    const blocked = !this.standby || this.wasInIsland || this.notes.hovered || State.fileDragOver;
    const moving = f?.step(nowMs, wander ? this.wakeStroll : undefined, blocked);
    const play = this.standby && !this.reduced.matches && !this.playing && !f?.active && !f?.drifting && this.canPlay();
    if (!play) this.petLife.stop();
    let petBusy = false;
    this.width.step(dt, nowMs);
    this.height.step(dt, nowMs);
    this.radius.step(dt, nowMs);
    this.applyGeometry();
    // At rest: the list measures itself, and a window grown for it shrinks back.
    if (this.sizing && !this.height.animating) {
      this.fitInbox();
      this.syncPanel(this.targetSize().h + this.gap + this.isletDrop(), true);
    }
    this.sizing = this.height.animating;

    if (this.dirty) {
      this.dirty = false;
      this.syncDom();
    }

    this.updateBotTargets();
    this.botCx.step(dt);
    this.botCy.step(dt);
    this.botSize.step(dt);

    if (this.glance && (State.mode === "hidden" || nowMs >= this.glance.until)) this.glance = undefined;
    const greetingActive = State.mode === "expanded" && State.view === "greeting";
    if (greetingActive) {
      const gctx = this.greetingCanvas.getContext("2d");
      if (gctx) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        gctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.greeting.draw(gctx);
      }
    } else if (f && this.standby) {
      this.petLook = this.gaze();
      const weather = petWeather(Tools.weather, this.petTime.getTime());
      const moment = play
        ? this.petLife.sample(nowMs, this.options, weather) : undefined;
      petBusy = this.pet?.step(dt, {
        now: this.petTime, count: State.notifications.length, notifying: this.notes.active,
        weather, moment,
        playing: this.playing, bands: this.bands, attention: this.attention, status: this.status,
        timer: this.islandEl.dataset.standby === "timer",
        growth: focusGrowth(Tools.timers, this.petTime.getTime()),
        velocity: { ...f.velocity }, dragging: f.dragging, flying: f.flying, strolling: f.drifting,
        landed: !!flying && !f.flying, look: this.petLook, hovered: this.wasInIsland && !f.active,
        reduced: this.reduced.matches, devicePixelRatio: window.devicePixelRatio || 1, options: this.options,
      }) || !!moment;
    } else {
      // Kept running even while the drop canvas is up, so the island's own Ciel
      // is already in the right place the moment the canvas fades out.
      this.drawBot(dt);
    }

    const uploadActive = this.uploadActive;
    if (uploadActive) this.uploadCanvas.draw(UploadSeq.frame(), nowMs / 1000);
    this.uploadCanvas.el.classList.toggle("on", uploadActive);
    this.viewsEl.classList.toggle("hidden-by-upload", uploadActive);

    if (!this.standby && State.mode !== "hidden") tickMiniBots(dt);
    // A ticker scroll that loses its frames freezes mid-way, rows overlapping.
    const viewAnimating = !this.standby && State.mode === "expanded" && this.views.get(State.view)?.tick?.(nowMs) === true;
    if (UploadSeq.isActive) this.stepSequence();
    this.updateCountdown(nowMs);

    // Nothing is drawn while the island is hidden, so nothing may keep the loop
    // alive either. This used to read `... || this.engine.busy || State.mode !==
    // "hidden"`, and engine.busy is permanently true for any state with a
    // looping animation — breathing, ratelimit sweat, sleeping z's, the search
    // sweep — so a hidden island went on burning frames in exactly the states it
    // spends most of its life in. Geometry still has to finish retracting.
    const settling =
      this.width.animating || this.height.animating || this.radius.animating;
    const busy = State.mode === "hidden"
      ? settling
      : settling ||
        !this.botCx.settled || !this.botCy.settled || !this.botSize.settled ||
        greetingActive || !!this.glance || (this.standby ? petBusy : this.engine.busy) || UploadSeq.isActive || viewAnimating;

    if (busy || moving || f?.drifting) {
      requestAnimationFrame(this.frame);
    } else {
      this.running = false;
      Sound.idle();
    }
  };

  private wakeStroll = () => this.ensureRunning();

  private updateBotTargets() {
    const p = botPosition(State.mode, State.view, this.height.value, State.uploadProgress);
    if (this.standby) {
      p.cx = this.width.value / 2;
      p.cy = this.height.value / 2;
      p.opacity = 0;
    }
    this.botCx.target = p.cx;
    this.botCy.target = p.cy;
    this.botSize.target = p.diameter / 0.6;

    const greetingActive = State.mode === "expanded" && State.view === "greeting";
    // The drop canvas draws its own Ciel; two of them would overlap. Out on the
    // desktop, he isn't here at all.
    const away = State.cloudOnDesktop && !this.floating;
    const visible = p.opacity > 0 && !greetingActive && !this.uploadActive && !away;
    this.botCanvas.style.opacity = visible ? "1" : "0";

    if (State.mode === "expanded" && p.opacity > 0 && State.view !== "uploading" && !greetingActive && !this.uploadActive && !away) {
      const d = p.diameter;
      const color = botGlowColor(State.effectiveState);
      this.botGlow.style.display = "block";
      this.botGlow.style.width = `${d * 2.2}px`;
      this.botGlow.style.height = `${d * 2.2}px`;
      this.botGlow.style.left = `${this.botCx.value - d * 1.1}px`;
      this.botGlow.style.top = `${this.botCy.value - d * 1.1}px`;
      this.botGlow.style.background = `radial-gradient(circle, ${color} 0%, transparent 62%)`;
      this.botGlow.style.opacity = String(botGlowOpacity(State.effectiveState));
    } else {
      this.botGlow.style.display = "none";
    }
  }

  private drawBot(dt: number) {
    const size = this.botSize.value;
    const w = Math.max(1, Math.round(size));
    const hCss = w + BOT_OVERHANG;
    const wCss = w + BOT_SIDE * 2;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.canvasPx !== w) {
      this.canvasPx = w;
      this.botCanvas.width = Math.round(wCss * dpr);
      this.botCanvas.height = Math.round(hCss * dpr);
      this.botCanvas.style.width = `${wCss}px`;
      this.botCanvas.style.height = `${hCss}px`;
    }
    this.botCanvas.style.left = `${this.botCx.value - wCss / 2}px`;
    this.botCanvas.style.top = `${this.botCy.value - BOT_OVERHANG / 2 - hCss / 2}px`;

    const ctx = this.botCanvas.getContext("2d");
    if (!ctx) return;

    const focus = State.focusTask;
    // While a plan card is open Ciel wears the plan's colour, like its pill.
    this.engine.bodyColor = planCardOpen()
      ? hexToRGB(openPlanColor())
      : focus?.isIntegration
        ? hexToRGB(focus.color)
        : null;
    this.engine.particleOverhang = BOT_OVERHANG;
    this.engine.onLight = onWhite();
    // Open and just used, someone is looking at him: he breathes, glances
    // about, fidgets. Left alone he goes still, and the island stops redrawing.
    this.engine.lively = State.mode === "expanded" && performance.now() - State.lastActivity < LIVELY_MS;
    this.engine.carryX = this.botCx.velocity / Math.max(1, size);
    this.engine.carryY = this.botCy.velocity / Math.max(1, size);
    this.engine.lookX = this.lookX();
    this.engine.lookY = this.lookY();
    if (this.engine.morph > 0.3) {
      this.engine.slotHTarget = State.fileDragOver ? 0.2 : 0;
    } else {
      this.engine.slotHTarget = 0;
      if (this.engine.morph < 0.05) {
        this.engine.slotH = 0;
        this.engine.slotHVel = 0;
      }
    }
    // Dances while music plays: always in the compact island, expanded only on
    // the music pill's card (BotCanvasView, macOS). Asked every frame.
    this.engine.setDancing(islandDances({
      music: State.spotifyPlaying,
      state: State.effectiveState,
      mode: State.mode,
      view: State.view,
      focusId: State.focusTask?.id,
    }));

    this.engine.update(dt);
    ctx.setTransform(dpr, 0, 0, dpr, BOT_SIDE * dpr, 0);
    ctx.clearRect(-BOT_SIDE, 0, wCss, hCss);
    ctx.save();
    this.engine.applyDance(ctx, w, hCss);
    this.engine.draw(ctx, w, hCss);
    ctx.restore();
  }

  /** BotCanvasView.lookX / lookY — tanh of the distance to the bot. */
  private lookX(): number {
    const rect = this.islandRect();
    const botScreenX = rect.x + this.botCx.value;
    return Math.tanh(((this.glance ?? State.mouse).x - botScreenX) / 260);
  }

  private lookY(): number {
    return -Math.tanh(((this.glance ?? State.mouse).y - this.islandRect().y - this.botCy.value) / 200);
  }

  private updateCountdown(nowMs: number) {
    // The state machine's own deadline, so the bar follows an auto-close delay
    // edited while the countdown runs.
    const dueAt = this.fsm.homeCollapseDueAt;
    if (State.mode !== "expanded" || State.isPinned || dueAt == null) {
      this.countdown.style.width = "0px";
      return;
    }
    const autoClose = this.fsm.homeToPetitDelay;
    const windowS = Math.min(10, autoClose * 0.6);
    const remaining = (dueAt - nowMs) / 1000;
    this.countdown.style.width =
      remaining < windowS ? `${Math.max(0, clamp(remaining / windowS, 0, 1) * 160)}px` : "0px";
  }

  // ── DOM sync ────────────────────────────────────────────────────────────────

  private syncDom() {
    if (this.floating) this.syncPetPin();
    const expanded = State.mode === "expanded";
    const greetingActive = expanded && State.view === "greeting";
    this.islandEl.dataset.mode = State.mode;
    if (expanded) this.reply.hide();

    const live = expanded && !greetingActive;
    this.contentEl.classList.toggle("live", live);
    // While the drop sequence owns the body its buttons are painted on the canvas
    // underneath, so only the header may keep taking clicks up here.
    this.contentEl.style.pointerEvents = live && !this.uploadActive ? "auto" : "none";
    this.header.el.style.pointerEvents = live ? "auto" : "none";
    this.greetingCanvas.style.display = greetingActive ? "block" : "none";

    // Leaving the greeting, however it ends, lets its sound fade out.
    if (this.greetingShown && !greetingActive) this.greeting.leave();
    this.greetingShown = greetingActive;

    this.header.sync();
    for (const [name, view] of this.views) {
      const on = name === State.view;
      view.el.classList.toggle("on", on);
      if (on) view.sync();
      else view.idle?.();
    }

    // The chat is the only view with a text field, so it is the only time the
    // island is allowed to take keyboard focus.
    if (this.lastSyncedView !== State.view) {
      const wasChat = this.lastSyncedView === "prompt";
      this.lastSyncedView = State.view;
      if (State.view === "prompt") {
        void Bridge.focusWindow(true);
        window.setTimeout(() => this.views.get("prompt")?.focus?.(), 120);
      } else if (wasChat) {
        void Bridge.focusWindow(false);
      }
    }

    // Dictation in the island takes the folded island's room while it shows;
    // a notification takes it otherwise. A call the Notetaker records keeps
    // the row, and the answer key's cards show under it meanwhile.
    this.flowStrip.sync(State.mode === "compact");
    const dictating = this.flowStrip.active;
    this.playing = this.standby && !State.paused && State.spotifyPlaying;
    if (!this.playing || !State.settings.petMusicMeter) this.bands = [];
    const calling = this.flowStrip.calling;
    this.notes.sync(State.mode === "compact" && (!dictating || calling), calling);
    const busy = dictating || this.notes.active;

    // Compact mini grid
    const showGrid = !this.floating && State.mode === "compact" && !busy;
    this.miniGrid.style.opacity = showGrid ? "1" : "0";
    this.miniGrid.classList.toggle("on", showGrid && State.otherTasks.length > 0);
    if (showGrid) {
      const others = State.otherTasks.slice(0, 4);
      // On their islet the little clouds have room to be a little bigger.
      const cloudSize = this.sky ? 16 : 13;
      const key = `${cloudSize}:${others.map((t) => t.id).join("|")}`;
      if (this.miniGrid.dataset.key !== key) {
        this.miniGrid.dataset.key = key;
        this.miniGrid.replaceChildren();
        for (const t of others) {
          this.miniGrid.append(createMiniBot(t, cloudSize));
        }
        pruneMiniBots();
      }
    }

    // A live activity takes the clock's place in the folded island.
    this.liveChip.sync(State.mode === "compact" && !busy, this.standby);
    const liveShown = this.liveChip.live != null;
    if (this.sky) {
      // A song's words are not a status: they go under the island, like a thought of his.
      const home = this.liveChip.live?.kind === "lyric" ? this.isletsUnder : this.isletsRight;
      if (this.liveChip.el.parentElement !== home) home.prepend(this.liveChip.el);
    }
    // The folded island's own clock, in its middle. Open, the header has the
    // time in its row (views.ts buildHeader), clear of the icons.
    // On its own islet, what is going on no longer takes the time's place.
    this.syncClock(this.standby || (!this.floating && State.mode === "compact" && !busy && (!liveShown || this.sky)));
    this.isletsBelow.classList.toggle("on", this.sky && live && State.view === "overview");
    this.noteStack.sync(showGrid);
    // The microphones just went off, a timer rang: the folded island comes out to say so.
    if (State.mode === "hidden" && this.liveHolds() && !this.liveWasHolding) this.revealSilently();
    this.liveWasHolding = this.liveHolds();
    this.fsm.hold(this.mustStay());

    // Plan usage rings: beside the mini grid, or at the end when it is empty.
    this.planRings.sync();
    if (busy) this.planRings.el.classList.remove("on");
    this.planRings.el.style.right = this.sky ? "" : `${showGrid && State.otherTasks.length ? 62 : 14}px`;
    // The folded shapes make room for dictation and notification cards.
    const roomy = this.flowStrip.active || this.notes.active;
    if ((this.sky || this.floating) && State.mode === "compact" && roomy !== this.wasRoomy) this.animateGeometry(!roomy);
    this.wasRoomy = roomy;
    let mood = State.effectiveState;
    if (State.pendingApproval) mood = State.pendingApproval.questions ? "question" : "approval";
    if (this.floating && State.mode === "compact") {
      const session = Sessions.rows(State.pendingApproval, Date.now())[0];
      const active = session?.phase === "working" || session?.phase === "asking";
      const terminal = session?.terminalRequest && !State.pendingApproval;
      if (terminal) mood = "approval";
      else if (active && !State.pendingApproval) {
        const state = State.tasks.find(task => task.id === session.pillId)?.state;
        mood = state === "thinking" || state === "searching" ? state : "working";
      } else if (mood === "idle" || mood === "sleeping") {
        mood = State.tasks.find((task) => ["working", "thinking", "searching"].includes(task.state))?.state ?? mood;
      }
      const timer = this.liveChip.live?.kind === "timer" || this.liveChip.live?.kind === "rang";
      const idle = mood === "idle" || mood === "sleeping" || mood === "dizzy";
      const kind = dictating ? "overlay" : !idle ? "status" : timer ? "timer" : "idle";
      this.attention = mood;
      const agent = active || (session && session.pillId === State.focusTask?.id) ? session.agent + " · " : "";
      const label = terminal ? t("Answer in terminal") : mood === "approval" ? t("Permission") : mood === "question" ? t("Reply") : moodName(mood);
      this.status = kind === "status" ? agent + label : "";
      this.islandEl.dataset.standby = kind;
    }

    syncMiniBotStates(State.tasks);
    this.engine.setState(mood);
  }

  /** The time in the middle of the island, redrawn on the minute while it shows. */
  private syncClock(on: boolean) {
    this.clock.style.opacity = on && !this.standby ? "1" : "0";
    window.clearTimeout(this.clockTimer);
    if (!on) return;
    const now = new Date();
    if (this.standby) {
      this.petTime = now;
      this.ensureRunning();
    } else this.flip.set(now);
    this.clockTimer = window.setTimeout(() => this.syncClock(true), 60_000 - (now.getTime() % 60_000));
  }

  /**
   * Dictation, a notification showing, some waiting in the list, or a timer
   * running or rung: the folded island stays on screen. (The microphones off
   * show when it does, but don't keep it: they may stay off for hours.)
   */
  private mustStay(): boolean {
    return !!this.floating || this.flowStrip.active || this.notes.active || this.reply.active || State.notifications.length > 0 || this.liveHolds();
  }

  /** What the live chip would show holds the island (asked whatever the mode). */
  private liveHolds(): boolean {
    return holdsIsland(this.liveChip?.live ?? null) || Tools.timers.some((x) => x.ringing);
  }

  /** Dictation or a notification in the folded island: it shows them, and stays while they do. */
  private onOverlayChange() {
    const dictating = this.flowStrip.active;
    if (dictating && State.mode === "hidden") this.revealSilently();
    this.fsm.hold(this.mustStay());
    // A replacement or a streamed update can grow without changing the island's mode.
    if (this.standby && this.notes.active) this.syncPanel(this.targetSize().h, true);
    this.applyGeometry();
    State.notify();
  }

  async refreshScreens() {
    const f = this.floating;
    if (!f) return;
    const request = ++this.screenRequest;
    const monitors = await Bridge.listMonitors();
    if (!monitors?.length || f !== this.floating || request !== this.screenRequest) return;
    const initial = !f.areas.length;
    const selected = monitors.find((m) => m.key === State.settings.screen);
    const home = selected?.work ?? monitors.find(m => m.current)?.work ?? monitors[0].work;
    f.screens(monitors.map((m) => ({ ...m.bounds, work: m.work })), home, initial);
    this.syncPetPin();
    if (f.pinned && this.standby) this.syncPanel(f.size.h, true);
    this.origin = undefined;
    this.ensureRunning();
  }

  private syncPetPin() {
    const pinned = !!this.floating?.pinned;
    const label = pinned ? t("Unpin") : t("Pin");
    this.petPin.setAttribute("aria-pressed", String(pinned));
    this.petPin.setAttribute("aria-label", label);
    this.petPin.title = label;
  }

  private async mountPet(definition: PetDefinition) {
    let drawing = this.drawings.get(definition);
    if (!drawing) {
      const module = await definition.load();
      if (this.selectedPet !== definition || this.pet) return;
      drawing = module.create();
      // Retain the current drawing through a trip to the desktop. Do not
      // retain every high-resolution canvas after a gallery tour.
      if (this.drawings.size >= 2) {
        const oldest = this.drawings.keys().next().value!;
        this.drawings.get(oldest)?.dispose?.();
        this.drawings.delete(oldest);
      }
      this.drawings.set(definition, drawing);
    }
    this.pet = drawing;
    drawing.el.dataset.pet = definition.id;
    this.petBox.replaceChildren(drawing.el, this.liveChip.el, this.petPin);
    this.ensureRunning();
  }

  /** Applies settings coming from Rust at boot. */
  applySettings() {
    Sound.setEnabled(State.settings.soundEnabled);
    Sound.setVolume(State.settings.soundVolume);
    this.fsm.homeToPetitDelay = State.settings.autoCloseInterval;
    setClockFormat(State.settings.clockFormat);
    applyTheme(State.settings.islandTheme ?? "black");
    // A change of shape is animated like any other change of size.
    this.daily(State.settings.pet === "daily" && !State.petVisible);
    const selected = !State.petVisible && this.floatingSupported ? selectedPet(State.settings.pet) : undefined;
    this.fsm.openOnHover = selected ? State.settings.petOpenOnHover : State.settings.openOnHover;
    if (!this.fsm.openOnHover) window.clearTimeout(this.floatHover);
    const shape = selected ? "floating" : State.settings.islandShape ?? "notch";
    if (this.selectedPet !== selected) this.petLife.stop();
    this.options = selected ? petOptions(selected, State.settings) : {};
    this.petBox.setAttribute("aria-label", petName(selected, this.options));
    if (this.islandEl.dataset.shape !== shape || this.selectedPet !== selected) {
      this.islandEl.dataset.shape = shape;
      delete this.islandEl.dataset.standby;
      window.clearTimeout(this.floatHover);
      this.floating?.stopMotion();
      this.selectedPet = selected;
      this.pet = undefined;
      this.petBox.replaceChildren();
      this.floating = selected ? new FloatingIsland(selected.size) : null;
      this.origin = undefined;
      if (this.floating) {
        if (isAside(this.hover)) this.setHover("outside");
        void this.refreshScreens();
        if (!State.paused) this.revealSilently();
      }
      // What the notch carries inside it, the sky island sets down beside it:
      // the other agents and the notifications to its left, what is going on
      // now (a timer, the microphones, rain, a song) and the plans to its right.
      if (this.sky) {
        this.isletsLeft.append(this.miniGrid, this.noteStack.el);
        this.isletsRight.append(this.liveChip.el, this.planRings.el, this.planRings.pop);
      } else {
        this.planRings.pop.before(this.miniGrid, this.noteStack.el, this.liveChip.el, this.planRings.el);
        if (selected) {
          this.petBox.style.width = `${selected.size.w}px`;
          this.petBox.style.height = `${selected.size.h}px`;
          void this.mountPet(selected);
        }
        this.isletsLeft.before(this.planRings.pop);
      }
      this.isletsBelow.dataset.sky = this.sky ? "1" : "0";
      this.animateGeometry(false);
    }
    // Where no click elsewhere can be seen (Wayland), leaving stands in for it.
    this.fsm.quickLeave = State.settings.closeOnClickOutside && !this.clicksOutside;
    State.notify();
  }

  /** « OK Ciel » starts or stops speaking: his mouth follows. */
  setTalking(on: boolean) {
    this.engine.setTalking(on);
    this.ensureRunning();
  }

  /** Rust sees a press anywhere on screen (Windows, X11); not on Wayland. */
  private clicksOutside = true;

  setClicksOutside(seen: boolean) {
    this.clicksOutside = seen;
    this.applySettings();
  }

  /**
   * A press somewhere else on screen (Rust's cursor poll, X11's pointer watch):
   * Close when I click outside folds the open island, as a popover. A card
   * waiting for an answer stays (the state machine's pinned), and so does
   * whatever the press may be part of: a file being dropped, Ciel carried out.
   */
  pressedOutside() {
    if (!State.settings.closeOnClickOutside || State.mode !== "expanded") return;
    if (UploadSeq.isActive || this.desktop.carrying) return;
    this.fsm.pressedOutside();
  }

  get panelSize() {
    return { w: PANEL_W, h: this.panelH };
  }

  get chatHeight() {
    return chatPromptHeight(State.chatHistory.length);
  }
}
