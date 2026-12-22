// Hook events from Claude Code and every other agent → island state.
// Port of HookServer.processEvent / processPermissionRequest from the macOS app.
// Difference from macOS: no terminal filter. On Windows the hook fires from any
// terminal (Windows Terminal, VS Code, PowerShell…) and all of them are handled.
// The relay has already mapped every agent's events and fields onto Claude
// Code's (hook/src/normalize.rs), so one handler serves them all.

import { Bridge, onEvent } from "../core/bridge";
import { buildFileDiff, fileName, lastTextStep, makeDiffStep, toOneLine } from "../core/diff";
import { Sound } from "../core/sound";
import { State, type AgentTask, type AskedQuestion } from "../core/state";
import { pillDefinition } from "../core/pills";
import { APPROVAL_AGENTS, CIEL_AGENT, DESKTOP_AGENT, agentColor, agentName, validateAgent } from "./agents";
import type { Island } from "./island";
import { parseClaudePlan, restorePlanUsage } from "../core/plan";
import { setClaudePlanUsage, storedClaudePlanUsage } from "../views/usage";
import { N_, t } from "../i18n/i18n";
import { asRule, ruleLabel } from "../core/rules";
import { Sessions } from "../core/sessions";

const CLAUDE_ID = "integration_claude";
const CURSOR_ID = "agent_cursor";

/** Clears the approval card if no decision was made before the hook gave up. */
let pendingTimeout: number | null = null;

/** Takes the approval or question card down and gives the island back. */
export function dropPendingCard(island: Island): void {
  if (!State.pendingApproval) return;
  State.endApproval();
  island.dropPin();
  if (State.view === "approval" || State.view === "question") {
    island.setView(State.defaultView());
  }
  State.notify();
}

/** The return to idle that Stop arms, per pill, so the next turn can cancel it. */
const stopTimers = new Map<string, number>();
/** What each of those timers does when it fires, so it can also be run early. */
const stopEffects = new Map<string, () => void>();

function cancelStopTimer(id: string): boolean {
  const timer = stopTimers.get(id);
  if (timer == null) return false;
  window.clearTimeout(timer);
  stopTimers.delete(id);
  stopEffects.delete(id);
  return true;
}

/**
 * Demo mode (src/demo) puts the island's state aside and brings it back: no
 * timer kept here may fire into the other side. `run` brings stopped sessions
 * back to idle now — they were due within 5.2 s anyway — and `drop` forgets
 * them. The permission card's timeout goes either way.
 */
export function settleHookTimers(mode: "run" | "drop") {
  if (pendingTimeout != null) window.clearTimeout(pendingTimeout);
  pendingTimeout = null;
  for (const [id, timer] of [...stopTimers]) {
    const effect = stopEffects.get(id);
    window.clearTimeout(timer);
    stopTimers.delete(id);
    stopEffects.delete(id);
    if (mode === "run") effect?.();
  }
}

/** Events after which a pending permission request of the same session is moot. */
const TURN_OVER = new Set(["Stop", "StopFailure", "UserPromptSubmit", "SessionEnd", "Interrupt"]);

export interface HookPayload {
  hook_event_name?: string;
  request_id?: string;
  session_id?: string;
  cwd?: string;
  message?: string;
  /** UserPromptSubmit carries `prompt`; `message` belongs to Notification/Stop. */
  prompt?: string;
  /** Stop: the turn's final answer (Markdown) — Claude Code's, Hermes's, Codex's. */
  last_assistant_message?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  /** Set by the relay when an edit was too big to forward whole (> 256 KB). */
  ciel_diff_truncated?: boolean;
  /** Optional agent tag: lowercase, digits and hyphens, ≤ 24 chars. */
  ciel_agent?: string;
  /** Hermes: where the session runs (telegram, discord…; "cli" in a terminal). */
  platform?: string;
  /** "cursor" when Claude Code runs in Cursor's terminal (set by the relay). */
  term_editor?: string;
  /** StatusLine (the plan usage relay): Claude Code's 5-hour and weekly limits. */
  rate_limits?: unknown;
  /** PermissionRequest: the rule of the user's that covers it (src-tauri/src/rules.rs). */
  ciel_rule?: unknown;
  /** PermissionRequest: the rule "Don't ask again" would make for it. */
  ciel_remember?: unknown;
}

/** Display names for folders whose name reads badly as is. */
const PROJECT_ALIASES: Record<string, string> = {
  ciel: "Ciel",
};

function aliasProjectName(name: string): string {
  return PROJECT_ALIASES[name.toLowerCase()] ?? name;
}

function lastPathComponent(p: string): string {
  const cleaned = p.replace(/[\\/]+$/, "");
  const idx = Math.max(cleaned.lastIndexOf("\\"), cleaned.lastIndexOf("/"));
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

/**
 * localizedStep() — same labels as the macOS app, in English and shown in the
 * interface language (src/i18n) when the step is recorded.
 */
const TOOL_LABELS: Record<string, string> = {
  Bash: N_("Runs"),
  Read: N_("Reads"),
  Write: N_("Writes"),
  Edit: N_("Edits"),
  Glob: N_("Searches"),
  Grep: N_("Searches"),
  WebSearch: N_("Searches the web"),
  WebFetch: N_("Fetches"),
  TodoWrite: N_("Tasks"),
  Task: N_("Agent"),
  LS: N_("Lists"),
  MultiEdit: N_("Edits"),
  NotebookEdit: N_("Notebook"),
  PowerShell: N_("Runs"),
  // Antigravity's tools (#298).
  run_command: N_("Runs"),
  view_file: N_("Reads"),
  write_to_file: N_("Writes"),
  replace_file_content: N_("Edits"),
  read_url_content: N_("Fetches"),
  search_web: N_("Searches the web"),
};

function stepLabel(tool: string, input: Record<string, unknown>): string {
  const label = TOOL_LABELS[tool] ? t(TOOL_LABELS[tool]) : tool;
  const str = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : null);
  const cmd = str("command");
  if (cmd) return `${label} · ${cmd.slice(0, 40)}`;
  const path = str("path");
  if (path) return `${label} · ${lastPathComponent(path)}`;
  const file = str("file_path");
  if (file) return `${label} · ${lastPathComponent(file)}`;
  const query = str("query");
  if (query) return `${label} · ${query.slice(0, 40)}`;
  return label;
}

/**
 * What the Allow button actually authorises. Approving "Write" tells you nothing
 * — approving `Write · C:\…\.env` tells you everything, and the difference is
 * the whole point of approving from the island rather than blind.
 *
 * Ordered by how specific the field is, so an unfamiliar tool still shows
 * whatever identifying string it carries instead of falling back to its name.
 */
const APPROVAL_FIELDS = [
  "command", // Bash, PowerShell
  "file_path", // Write, Edit, MultiEdit, NotebookEdit
  "path", // Read, LS
  "url", // WebFetch
  "query", // WebSearch
  "pattern", // Glob, Grep
  "prompt", // Task
] as const;

function approvalTarget(tool: string, input: Record<string, unknown>): string {
  for (const field of APPROVAL_FIELDS) {
    const value = input[field];
    if (typeof value === "string" && value.trim()) {
      return `${tool} · ${value.trim()}`;
    }
  }
  return tool;
}

/**
 * The questions of an AskUserQuestion call, if the island can show all of them
 * as options to pick from. Anything it cannot is left to the terminal.
 */
function askedQuestions(tool: string, input: Record<string, unknown>): AskedQuestion[] | null {
  if (tool !== "AskUserQuestion" || !Array.isArray(input.questions)) return null;
  const out: AskedQuestion[] = [];
  for (const raw of input.questions as Record<string, unknown>[]) {
    const question = typeof raw?.question === "string" ? raw.question : "";
    const options = (Array.isArray(raw?.options) ? (raw.options as Record<string, unknown>[]) : [])
      .filter((o) => typeof o?.label === "string" && o.label)
      .map((o) => ({
        label: o.label as string,
        description: typeof o.description === "string" ? o.description : "",
      }));
    // A question cut short by the relay would be answered under the wrong text.
    if (!question || question.endsWith("…") || options.length < 2) return null;
    out.push({ question, options, multiSelect: raw.multiSelect === true });
  }
  return out.length > 0 ? out : null;
}

/**
 * PostToolUse of Edit / MultiEdit / Write → a diff stored for the pill and a
 * ticker step with its +N −M counts. Nothing is kept for a pill that does not
 * exist, so a stray event cannot grow memory. An edit the relay had to cut
 * would give wrong counts: the PreToolUse step ("Edits · file") stands alone.
 */
function recordDiff(task: AgentTask | undefined, payload: HookPayload) {
  if (payload.ciel_diff_truncated) return;
  if (!task) return;
  const diff = buildFileDiff(payload.tool_name ?? "", payload.tool_input ?? {});
  if (!diff) return;
  const id = State.appendSessionDiff(State.diffKey(task.id, task.sessionId), diff);
  State.appendStep(task, makeDiffStep(fileName(diff.path), diff.added, diff.removed, id));
}

export function registerHookHandlers(island: Island) {
  // The last plan numbers seen survive a restart, as on the Mac.
  State.planUsage ??= restorePlanUsage(storedClaudePlanUsage());
  void onEvent<HookPayload>("hook", (payload) => handleHook(island, payload));
  // A request answered without a click: by the user's spoken answer, or by
  // their reply on Discord with its code (asked.rs). Rust has answered it;
  // the card goes and the session keeps a line saying how.
  void onEvent<{ requestId: string; decision: string; by: string }>("approval-answered", (answered) => {
    const pending = State.pendingApproval;
    if (!pending || pending.requestId !== answered.requestId) return;
    if (pendingTimeout != null) window.clearTimeout(pendingTimeout);
    pendingTimeout = null;
    const allowed = answered.decision === "allow";
    const step = answered.by === "discord"
      ? (allowed ? t("Allowed from Discord") : t("Denied from Discord"))
      : (allowed ? t("Allowed by voice") : t("Denied by voice"));
    const owner = Sessions.list.find((s) => s.pillId === pending.pillId && s.sessionId === pending.sessionId)?.task;
    State.appendStep(owner ?? pending.pillId, step);
    Sound.play(allowed ? "approve" : "blip");
    dropPendingCard(island);
  });
}

/** One hook event, from Rust — or from the demo (src/demo), which feeds its own. */
export function handleHook(island: Island, payload: HookPayload) {
  // Account-wide numbers from the status line relay, not part of any session:
  // keep the latest, nothing else (no reveal, no sound), paused or not.
  if (payload.hook_event_name === "StatusLine") {
    const usage = parseClaudePlan(payload.rate_limits);
    if (usage) setClaudePlanUsage(usage);
    return;
  }

  if (State.paused) {
    // Silence here used to cost Claude Code nearly two minutes: the relay waited
    // for a decision from an island that had already decided not to look. Say so,
    // and the terminal takes the question immediately.
    if (payload.request_id) void Bridge.approvalDecline(payload.request_id);
    return;
  }

  const name = payload.hook_event_name ?? "";
  if (State.petVisible) island.onPetActivity?.(name === "Stop");
  const cwd = payload.cwd ?? "";
  const raw = lastPathComponent(cwd);
  const projectName = aliasProjectName(raw || "Session");

  // Route to the right pill. Valid ciel_agent → dynamic "agent_<name>" pill.
  // "claude" is reserved; absent or invalid → Claude Code's own pill: Cursor's
  // when it runs in Cursor's terminal (Mac #120), VS Code's otherwise.
  const validAgent = validateAgent(payload.ciel_agent);
  const workspaceId = payload.term_editor === "cursor" ? CURSOR_ID : CLAUDE_ID;
  const agentId = validAgent ? `agent_${validAgent}` : workspaceId;
  const isExternalAgent = validAgent !== null;
  const visible = State.tasks.find((item) => item.id === agentId);
  const peers = Sessions.list.filter((s) => s.pillId === agentId);
  const matches = cwd ? peers.filter((s) => s.cwd === cwd) : peers;
  const inferred = matches.length === 1 ? matches[0].sessionId : undefined;
  const sessionId = payload.session_id || inferred || (!peers.length && visible?.sessionId) || "";

  const key = `${agentId}:${sessionId}`;
  const diffKey = State.diffKey(agentId, sessionId);
  const known = Sessions.list.find((item) => item.key === key);
  let task = ((visible?.sessionId ?? "") === sessionId ? visible : undefined) ?? known?.task;
  let terminalRequest = false;
  const blockedByCard = State.pendingApproval?.pillId === agentId && State.pendingApproval.sessionId !== sessionId;
  const selected = Sessions.list.find((item) => item.key === State.selectedSession && item.pillId === agentId);
  const foreground = !blockedByCard && (!selected || selected.sessionId === sessionId);

  function ensurePill(show = foreground || !visible) {
    if (!task) {
      const def = pillDefinition(agentId);
      task = {
        id: agentId, name: validAgent ? agentName(validAgent) : projectName,
        color: visible?.color ?? def?.color ?? agentColor(validAgent ?? ""),
        state: "idle", steps: [], stepIndex: 0, source: validAgent ? "agent" : "claudeCode",
        isIntegration: !validAgent, sessionId,
      };
    }
    if (!isExternalAgent && (cwd || name === "SessionStart")) task.name = projectName;
    if (cwd) task.sessionCwd = cwd;
    if (sessionId) task.sessionId = sessionId;
    if (show) State.displaySession(task);
    return task;
  }

  /** Alerts force the island open; work events only reveal the compact island. */
  const surface = (view: Parameters<Island["alert"]>[0], isAlert: boolean) => {
    if (State.mode === "expanded") {
      if (isAlert) island.setView(view);
    } else if (isAlert) {
      island.alert(view);
    } else if (State.mode === "hidden") {
      island.reveal();
    }
  };

  /**
   * Called where a handler is about to replace `finished` with a newer state:
   * the timer Stop armed would otherwise put the pill back to idle over it. The
   * badge that timer was going to clear goes now.
   */
  const supersedeStop = () => {
    if (cancelStopTimer(diffKey) && task) State.setPillBadge(task, null);
  };

  // The turn that asked for a permission is over — answered in the terminal,
  // interrupted, or a new prompt — so the card would be lying. It goes, and the
  // relay is released without a decision. Same rule as the Mac.
  const pending = State.pendingApproval;
  if (
    pending &&
    TURN_OVER.has(name) &&
    pending.pillId === agentId &&
    pending.sessionId === (payload.session_id ?? "")
  ) {
    if (pendingTimeout != null) window.clearTimeout(pendingTimeout);
    pendingTimeout = null;
    if (pending.requestId) void Bridge.approvalDecline(pending.requestId);
    dropPendingCard(island);
  }

  // Read after the card above is dropped: its pill may have handed the front
  // back to the pill you were on.
  const focused = State.focusId === agentId && foreground;

  if (!task && sessionId && ["PostToolUse", "PostToolUseFailure", "Stop", "StopFailure", "SubagentStart", "SubagentStop", "PreCompact"].includes(name)) {
    ensurePill(false);
  }

  switch (name) {
    case "SessionStart": {
      const task = ensurePill();
      task.finalLine = null;
      // Hermes through its gateway says where the session comes from.
      if (validAgent === "hermes" && payload.platform && payload.platform !== "cli") {
        State.appendStep(task, payload.platform.charAt(0).toUpperCase() + payload.platform.slice(1));
      }
      surface("overview", false);
      Sound.play("work");
      break;

    }
    case "UserPromptSubmit": {
      const task = ensurePill();
      supersedeStop();
      task.finalLine = null;
      State.updateTask(task, "thinking");
      // The field is `prompt`; reading `message` meant this step was always blank.
      const asked = payload.prompt ?? payload.message;
      if (asked) State.appendStep(task, asked.slice(0, 60));
      surface("overview", false);
      break;
    }

    case "PreToolUse": {
      const task = ensurePill();
      supersedeStop();
      task.finalLine = null;
      State.updateTask(task, "working");
      const tool = payload.tool_name ?? "Tool";
      State.appendStep(task, stepLabel(tool, payload.tool_input ?? {}));
      surface("overview", false);
      break;
    }

    case "PostToolUse":
      supersedeStop();
      // The question was answered in the terminal: the card would be lying.
      if (
        payload.tool_name === "AskUserQuestion" &&
        State.pendingApproval?.questions && State.pendingApproval.pillId === agentId &&
        State.pendingApproval.sessionId === sessionId
      ) {
        if (pendingTimeout != null) window.clearTimeout(pendingTimeout);
        pendingTimeout = null;
        dropPendingCard(island);
      }
      if (task) State.updateTask(task, "working");
      recordDiff(task, payload);
      break;

    case "PostToolUseFailure":
      supersedeStop();
      if (task) State.updateTask(task, "working");
      if (task) State.appendStep(task, t("⚠ failed"));
      break;

    case "Notification": {
      const message = payload.message ?? "";
      const lower = message.toLowerCase();
      if (lower.includes("rate limit") || lower.includes("limite d")) {
        supersedeStop();
        if (task) State.updateTask(task, "ratelimit");
        Sound.play("rate");
      } else if (message.endsWith("?")) {
        supersedeStop();
        if (task) State.updateTask(task, "question");
        if (task) State.appendStep(task, message);
      }
      break;
    }

    case "Stop": {
      if (task) State.updateTask(task, "finished");
      // Claude Code puts the turn's answer in the Stop payload itself, so there is
      // no transcript to read (the relay does not even forward its path). Other
      // agents report their last words the same way (Hermes, Codex) or as
      // `message`.
      const finalText = toOneLine(payload.last_assistant_message ?? payload.message ?? "");
      if (finalText) {
        if (task) State.appendStep(task, finalText);
        if (task) task.finalLine = finalText;
      }
      Sound.play("finish");
      // A card waiting for an answer is never covered by another alert.
      // In the sky island the reply comes in a bubble under it, whoever said it.
      const inBubble = !State.pendingApproval && island.sayReply(agentId, finalText);
      if (focused && !State.pendingApproval) {
        if (!inBubble) surface("finished", true);
      } else if (task) State.setPillBadge(task, "finished");
      cancelStopTimer(diffKey);
      const backToIdle = () => {
        stopTimers.delete(diffKey);
        stopEffects.delete(diffKey);
        const active = State.tasks.find((item) => item.id === agentId);
        if (isExternalAgent && active === task && !Sessions.list.some((s) => s.pillId === agentId && s.key !== key)) {
          State.removeTask(agentId);
        } else {
          if (task) State.updateTask(task, "idle");
          if (task) State.setPillBadge(task, null);
        }
      };
      stopEffects.set(diffKey, backToIdle);
      stopTimers.set(diffKey, window.setTimeout(backToIdle, 5200));
      break;
    }

    case "Interrupt":
      // Codex: the user stopped the turn. Back to idle, nothing to celebrate.
      supersedeStop();
      if (task) State.updateTask(task, "idle");
      if (task) State.setPillBadge(task, null);
      break;

    case "StopFailure":
      supersedeStop();
      if (task) State.updateTask(task, "error");
      Sound.play("error");
      if (focused && !State.pendingApproval) surface("error", true);
      else if (task) State.setPillBadge(task, "error");
      break;

    case "SessionEnd":
      // Nothing left for the timer to do, and it must not outlive the session: a
      // pill recreated within 5.2 s would be removed by it.
      cancelStopTimer(diffKey);
      State.clearSessionDiffs(diffKey);
      if (State.selectedSession === key) State.selectedSession = null;
      if (visible === task || !visible?.sessionId && !sessionId) {
        const sibling = Sessions.list.filter((s) => s.pillId === agentId && s.key !== key && s.task)
          .sort((a, b) => b.seen - a.seen)[0];
        if (sibling?.task) State.displaySession(sibling.task);
        else State.removeTask(agentId);
      }
      break;

    case "SubagentStart":
      if (task) State.appendStep(task, t("+ subagent"));
      break;

    case "SubagentStop":
      if (task) State.appendStep(task, t("• subagent done"));
      break;

    case "PermissionRequest": {
      // Only Claude Code and the agents the relay can answer for (Codex, Copilot
      // CLI, Muse Code — same as the Mac) get a card. Anyone else's request is
      // declined at once, so the agent asks in its own terminal.
      if (isExternalAgent && !APPROVAL_AGENTS.has(validAgent!)) {
        if (payload.request_id) void Bridge.approvalDecline(payload.request_id);
        break;
      }

      const requestId = payload.request_id ?? "";
      // A rule you made with "Don't ask again" covers this one: no card, no
      // sound. Rust found the rule and checks it once more as it answers; the
      // island passes the request on and leaves a line on the session, so an
      // answer given for you is never given unseen.
      const rule = asRule(payload.ciel_rule);
      if (rule && requestId) {
        ensurePill();
        void Bridge.approvalByRule(requestId);
        if (task) State.appendStep(task, rule.learned
          ? t("Allowed by what Ciel learned · {what}", { what: ruleLabel(rule) })
          : t("Allowed by your rule · {what}", { what: ruleLabel(rule) }));
        break;
      }
      // One card, one request. A second one must never quietly replace the first
      // — that would leave a human staring at request B while request A waits for
      // a decision nobody can give. Hand it straight back to the terminal.
      if (State.pendingApproval && State.pendingApproval.requestId !== requestId) {
        ensurePill();
        terminalRequest = true;
        if (requestId) void Bridge.approvalDecline(requestId);
        break;
      }
      // Keep the current session in view until beginApproval remembers it.
      const owner = ensurePill(!visible);
      supersedeStop();
      if (pendingTimeout != null) window.clearTimeout(pendingTimeout);
      const tool = payload.tool_name ?? "Tool";
      const input = payload.tool_input ?? {};
      // Claude Code asking a question is not a permission to grant: the island
      // shows the options and sends back the one that was picked. Only Claude
      // Code asks questions this way, in a terminal or in the Claude app.
      const claudeCode = !isExternalAgent || validAgent === DESKTOP_AGENT;
      const questions = claudeCode ? askedQuestions(tool, input) : null;
      const view = questions ? "question" : "approval";
      const remember = questions ? null : asRule(payload.ciel_remember);
      // The card always comes up, even over another pill or an island that is
      // already open: its pill comes to the front, and the one you were on
      // comes back once you answer (Mac #117, #120).
      State.beginApproval({
        requestId,
        sessionId,
        pillId: agentId,
        tool,
        command: approvalTarget(tool, input),
        ...(questions ? { questions } : {}),
        ...(remember ? { remember } : {}),
        ...(validAgent === CIEL_AGENT ? { transient: true } : {}),
      });
      State.displaySession(owner);
      // The relay's short ack window closes in 800 ms; everything below this
      // line is synchronous, so the card really is up by the time it lands.
      if (requestId) void Bridge.approvalAck(requestId);
      State.updateTask(owner, view);
      Sound.play(view);
      // Any agent's card (Claude Code, Codex, Copilot CLI, Muse Code) comes up
      // the same way: beginApproval brought its pill to the front.
      island.alert(view);
      // Ciel answers within 108 s or not at all; after that the terminal has
      // taken over and the card would be lying.
      pendingTimeout = window.setTimeout(() => {
        pendingTimeout = null;
        dropPendingCard(island);
      }, 110_000);
      break;
    }

    default:
      break;
  }
  // The agents' list keeps each session's own line (core/sessions.ts), read
  // from its pill now that the event is handled. Ciel's own brain has no row.
  if (validAgent !== CIEL_AGENT) {
    const pill = task;
    Sessions.observe({
      event: name,
      task, terminalRequest,
      pillId: agentId,
      sessionId,
      agent: validAgent ? agentName(validAgent) : (pillDefinition(agentId)?.name ?? "Claude Code"),
      color: pill?.color ?? (validAgent ? agentColor(validAgent) : "#FFFFFF"),
      project: cwd ? projectName : "",
      cwd,
      prompt: payload.prompt,
      line: pill ? lastTextStep(pill.steps) : undefined,
      final: pill?.finalLine,
      now: Date.now(),
    });
  }
  State.notify();
}
