// The pill catalog (src/core/pills.ts) and the declared pills in the app state.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MAIN_PILL, MAX_DECLARED, PILL_CATALOG, PILL_CATEGORIES, availablePills, chooseMainPill,
  isComingSoon, isHookPill, mainPillChoices, orderPills, pillDefinition, sanitizeDeclared, sessionSubtitle,
  toggleDeclared,
} from "../src/core/pills.ts";
import { DEFAULT_SETTINGS, State } from "../src/core/state.ts";
import { installFakeDom } from "./fakedom.mjs";
import { renderIntegrationCard } from "../src/views/integrations.ts";

installFakeDom();

// ── The catalog itself ────────────────────────────────────────────────────────

test("the catalog holds the Mac's pills with the Claude Code label for Windows and Linux", () => {
  // Copied from Coucou's PillCatalog.swift: an ID is a
  // contract value, and a colour or subtitle that drifts is a visible bug.
  // Windows and Linux name the Claude Code integration after the agent.
  const mac = [
    ["integration_claude", "Claude Code", "#F5F6F8", "workspace", "Integration"],
    ["agent_cursor", "Cursor", "#C0C4CC", "workspace", "Integration"],
    ["agent_antigravity", "Antigravity", "#E879F9", "workspace", "Integration"],
    ["agent_codex", "Codex", "#2DD4BF", "workspace", "Integration"],
    ["agent_gemini", "Gemini CLI", "#8AB4F8", "agent", "Agent"],
    ["agent_copilot", "Copilot CLI", "#818CF8", "agent", "Agent"],
    ["agent_muse", "Muse Code", "#38BDF8", "agent", "Agent"],
    ["agent_opencode", "OpenCode", "#4ADE80", "agent", "Agent"],
    ["agent_amp", "Amp", "#F59E0B", "agent", "Agent"],
    ["agent_hermes", "Hermes", "#C084FC", "agent", "Agent"],
    ["agent_claude-desktop", "Claude Desktop", "#D97757", "agent", "Agent"],
    ["ai_anthropic", "Anthropic", "#E07950", "ai", "Chat"],
    ["ai_google", "Google AI", "#4285F4", "ai", "Chat"],
    ["ai_openai", "OpenAI", "#10A37F", "ai", "Chat"],
    ["ai_ollama", "Ollama", "#FACC15", "ai", "Chat"],
    ["ai_lmstudio", "LM Studio", "#A3E635", "ai", "Chat"],
    ["integration_resend", "Resend", "#22C55E", "service", "Integration"],
    // Not on the Mac: new mail over IMAP (src-tauri/src/gmail.rs).
    ["integration_gmail", "Gmail", "#EA4335", "service", "Integration"],
    ["integration_n8n", "n8n", "#F29B38", "service", "Integration"],
    ["integration_vercel", "Vercel", "#7C5CFF", "service", "Integration"],
    ["integration_github", "GitHub", "#F4505E", "service", "Integration"],
    ["integration_notion", "Notion", "#8C8C8C", "service", "Integration"],
    ["integration_calcom", "Cal.com", "#C9956A", "service", "Integration"],
    ["integration_stripe", "Stripe", "#0570DE", "service", "Integration"],
    ["integration_music", "Apple Music", "#FA2D48", "service", "Integration"],
    ["integration_spotify", "Spotify", "#1DB954", "service", "Integration"],
    ["integration_youtube_music", "YouTube Music", "#FF0033", "service", "Integration"],
    // Not the Mac's: Windows and Linux only, after every pill of its.
    ["integration_finance", "Finance", "#10B981", "service", "Spending"],
    // Windows and Linux only too: secret iCal links (src-tauri/src/calendar/).
    ["integration_calendar", "Calendar", "#F472B6", "service", "Meetings"],
    ["integration_alerts", "Alerts", "#F97316", "service", "Monitoring"],
    ["integration_system", "System", "#22D3EE", "service", "This computer"],
    // Windows, Linux and macOS: the engine is in link/ (src-tauri/src/link.rs).
    ["integration_link", "Link", "#A78BFA", "service", "One keyboard and mouse"],
  ];
  assert.deepEqual(
    PILL_CATALOG.map((p) => [p.id, p.name, p.color, p.category, p.subtitle]),
    mac,
  );
  assert.deepEqual(PILL_CATEGORIES.map((c) => c.title), [
    "Where you code", "Agents", "AI for the chat", "Services",
  ]);
});

test("the shipped pills keep their IDs, colours and sources with current display names", () => {
  const shipped = [
    ["integration_claude", "Claude Code", "#F5F6F8", "claudeCode"],
    ["integration_resend", "Resend", "#22C55E", "n8n"],
    ["integration_n8n", "n8n", "#F29B38", "n8n"],
    ["integration_vercel", "Vercel", "#7C5CFF", "n8n"],
    ["integration_github", "GitHub", "#F4505E", "n8n"],
    ["integration_notion", "Notion", "#8C8C8C", "n8n"],
    ["integration_calcom", "Cal.com", "#C9956A", "n8n"],
    ["integration_stripe", "Stripe", "#0570DE", "n8n"],
  ];
  for (const [id, name, color, source] of shipped) {
    const def = pillDefinition(id);
    assert.deepEqual([def.id, def.name, def.color, def.source], [id, name, color, source]);
    assert.equal(def.support, "yes");
  }
});

test("IDs are unique", () => {
  const ids = PILL_CATALOG.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("this build leaves out what only macOS has, and Claude Desktop on Linux", () => {
  const windows = availablePills("windows").map((p) => p.id);
  const linux = availablePills("linux").map((p) => p.id);
  for (const id of ["integration_music"]) {
    assert.ok(!windows.includes(id), id);
    assert.ok(!linux.includes(id), id);
  }
  // Their plugins are written from Settings → Agents, and the chat talks to
  // every provider (port/chat-providers), on both systems.
  for (const id of ["agent_opencode", "agent_amp", "agent_hermes", "ai_google", "ai_openai", "ai_ollama", "ai_lmstudio"]) {
    assert.ok(windows.includes(id), id);
    assert.ok(linux.includes(id), id);
  }
  assert.ok(windows.includes("agent_claude-desktop"));
  assert.ok(!linux.includes("agent_claude-desktop"));
  // Spotify: MPRIS on Linux, the system media controls on Windows.
  assert.ok(linux.includes("integration_spotify"));
  assert.ok(windows.includes("integration_spotify"));
  assert.deepEqual(linux, windows.filter((id) => id !== "agent_claude-desktop"));
});

test("Spotify: a service on both systems with nothing to set up", () => {
  const def = pillDefinition("integration_spotify");
  assert.equal(def.support, "yes");
  assert.deepEqual(def.connect, { kind: "none" });
  assert.equal(def.category, "service");
  assert.ok(!isComingSoon("integration_spotify"));
  assert.ok(!isHookPill("integration_spotify"));
  assert.ok(!mainPillChoices("linux").some((p) => p.id === "integration_spotify"));
  assert.ok(!mainPillChoices("windows").some((p) => p.id === "integration_spotify"));
});

test("Finance: a service on both systems with nothing to set up, declarable like any other", () => {
  const def = pillDefinition("integration_finance");
  assert.equal(def.support, "yes");
  assert.deepEqual(def.connect, { kind: "none" });
  assert.equal(def.category, "service");
  assert.ok(!isHookPill("integration_finance"));
  for (const os of ["windows", "linux"]) {
    assert.ok(availablePills(os).some((p) => p.id === "integration_finance"), os);
    assert.ok(!mainPillChoices(os).some((p) => p.id === "integration_finance"), os);
    const empty = { mainPill: "integration_claude", activeIntegrations: [] };
    assert.deepEqual(toggleDeclared(empty, "integration_finance", os), ["integration_finance"]);
  }
});

test("Spotify can be declared on both systems; Claude Desktop only on Windows", () => {
  const d = { mainPill: "integration_claude", activeIntegrations: ["integration_spotify", "integration_n8n"] };
  assert.deepEqual(sanitizeDeclared(d, "linux").activeIntegrations, ["integration_spotify", "integration_n8n"]);
  assert.deepEqual(sanitizeDeclared(d, "windows").activeIntegrations, ["integration_spotify", "integration_n8n"]);
  const empty = { mainPill: "integration_claude", activeIntegrations: [] };
  assert.deepEqual(toggleDeclared(empty, "integration_spotify", "linux"), ["integration_spotify"]);
  assert.deepEqual(toggleDeclared(empty, "integration_spotify", "windows"), ["integration_spotify"]);
  // Claude Desktop stays Windows only.
  assert.equal(toggleDeclared(empty, "agent_claude-desktop", "linux"), null);
  assert.deepEqual(toggleDeclared(empty, "agent_claude-desktop", "windows"), ["agent_claude-desktop"]);
});

test("no chat provider that works here says Coming soon", () => {
  for (const id of ["ai_anthropic", "ai_google", "ai_openai", "ai_ollama", "ai_lmstudio"]) {
    assert.ok(!isComingSoon(id), id);
  }
  // The local servers are connected through Settings → Local models, not a key.
  assert.deepEqual(pillDefinition("ai_ollama").connect, { kind: "server", field: "ollamaUrl" });
  assert.deepEqual(pillDefinition("ai_lmstudio").connect, { kind: "server", field: "lmstudioUrl" });
  assert.equal(pillDefinition("ai_google").connect.key, "google-api-key");
});

test("the main pill is a workspace tool that works here", () => {
  assert.deepEqual(mainPillChoices("linux").map((p) => p.id), [
    "integration_claude", "agent_cursor", "agent_antigravity", "agent_codex",
  ]);
  assert.equal(DEFAULT_MAIN_PILL, "integration_claude");
});

test("hook-driven pills are the workspace tools and the agents with hooks", () => {
  for (const id of ["integration_claude", "agent_cursor", "agent_codex", "agent_gemini", "agent_copilot", "agent_muse", "agent_antigravity", "agent_opencode", "agent_amp", "agent_hermes"]) {
    assert.ok(isHookPill(id), id);
  }
  for (const id of ["agent_claude-desktop", "ai_anthropic", "integration_stripe", "agent_unknown"]) {
    assert.ok(!isHookPill(id), id);
  }
});

test("a live session names its tool next to the project", () => {
  assert.equal(sessionSubtitle("integration_claude"), "Claude Code");
  assert.equal(sessionSubtitle("agent_cursor"), "Cursor");
  assert.equal(sessionSubtitle("agent_claude-desktop"), "Claude Desktop");
  assert.equal(sessionSubtitle("agent_gemini"), "Agent");
  assert.equal(sessionSubtitle("agent_whatever"), "Agent");
});

// ── Declaring pills ──────────────────────────────────────────────────────────

test("a declaration from an older or edited settings file is made usable", () => {
  assert.deepEqual(
    sanitizeDeclared({ mainPill: "integration_stripe", activeIntegrations: ["integration_claude", "x"] }, "linux"),
    { mainPill: "integration_claude", activeIntegrations: [] },
  );
  assert.deepEqual(
    sanitizeDeclared({ mainPill: "agent_cursor", activeIntegrations: ["agent_cursor", "integration_n8n", "integration_n8n", "integration_music"] }, "linux"),
    { mainPill: "agent_cursor", activeIntegrations: ["integration_n8n"] },
  );
  // No mainPill at all: a settings.json from before this version.
  assert.deepEqual(
    sanitizeDeclared({ activeIntegrations: ["integration_github"] }, "windows"),
    { mainPill: "integration_claude", activeIntegrations: ["integration_github"] },
  );
  assert.equal(sanitizeDeclared({ mainPill: "agent_claude-desktop", activeIntegrations: [] }, "windows").mainPill,
    "integration_claude");
});

test("up to four pills next to the main one, never the main one itself", () => {
  const d = {
    mainPill: "integration_claude",
    activeIntegrations: ["integration_n8n", "integration_github", "integration_stripe"],
  };
  const four = toggleDeclared(d, "agent_gemini", "linux");
  assert.equal(four.length, MAX_DECLARED);
  assert.equal(toggleDeclared({ ...d, activeIntegrations: four }, "ai_anthropic", "linux"), null);
  assert.equal(toggleDeclared(d, "integration_claude", "linux"), null);
  assert.equal(toggleDeclared(d, "integration_music", "linux"), null);
  assert.equal(toggleDeclared(d, "agent_claude-desktop", "linux"), null);
  assert.ok(toggleDeclared(d, "agent_claude-desktop", "windows").includes("agent_claude-desktop"));
  assert.deepEqual(toggleDeclared(d, "integration_github", "linux"), ["integration_n8n", "integration_stripe"]);
  // Every chat provider can be declared now that the chat talks to it.
  assert.ok(toggleDeclared(d, "ai_google", "linux").includes("ai_google"));
  assert.ok(toggleDeclared(d, "ai_ollama", "linux").includes("ai_ollama"));
});

test("picking a main pill takes it out of the declared ones, and only workspace tools qualify", () => {
  const d = { mainPill: "integration_claude", activeIntegrations: ["agent_cursor", "integration_n8n"] };
  assert.deepEqual(chooseMainPill(d, "agent_cursor", "linux"), {
    mainPill: "agent_cursor", activeIntegrations: ["integration_n8n"],
  });
  assert.equal(chooseMainPill(d, "integration_n8n", "linux"), null);
  assert.equal(chooseMainPill(d, "agent_gemini", "linux"), null);
});

test("pills are ordered main first, then other agents, then the catalog's order", () => {
  const ids = (list) => list.map((t) => t.id);
  const tasks = ["integration_stripe", "agent_mine", "integration_n8n", "agent_cursor", "integration_claude", "agent_gemini"]
    .map((id) => ({ id }));
  assert.deepEqual(ids(orderPills(tasks, "integration_claude")), [
    "integration_claude", "agent_mine", "agent_cursor", "agent_gemini", "integration_n8n", "integration_stripe",
  ]);
  assert.deepEqual(ids(orderPills(tasks, "agent_cursor")).slice(0, 3), [
    "agent_cursor", "agent_mine", "integration_claude",
  ]);
});

// ── In the app state ─────────────────────────────────────────────────────────

beforeEach(() => {
  State.tasks = [];
  State.focusId = null;
  State.os = "windows";
  State.settings = { ...DEFAULT_SETTINGS };
});

const ids = () => State.tasks.map((t) => t.id);

test("the main pill always loads, the declared ones join it, and focus starts on it", () => {
  State.settings.mainPill = "agent_cursor";
  State.settings.activeIntegrations = ["integration_github", "agent_gemini"];
  State.loadIntegrationTasks();
  assert.deepEqual(ids(), ["agent_cursor", "agent_gemini", "integration_github"]);
  assert.equal(State.focusId, "agent_cursor");
  assert.equal(State.tasks[1].name, "Gemini CLI");
  assert.equal(State.tasks[1].color, "#8AB4F8");
});

test("an old settings file gets Claude Code as its main pill and keeps its integrations", () => {
  State.settings = { ...DEFAULT_SETTINGS, mainPill: undefined };
  State.loadIntegrationTasks();
  assert.deepEqual(ids(), [
    "integration_claude", "integration_resend", "integration_n8n", "integration_vercel", "integration_github",
  ]);
  assert.equal(State.settings.mainPill, "integration_claude");
  assert.equal(State.tasks[0].name, "Claude Code");
});

test("switching the main pill frees its slot and the old main pill goes when idle", () => {
  State.loadIntegrationTasks();
  State.settings.mainPill = "agent_codex";
  State.loadIntegrationTasks();
  assert.equal(ids()[0], "agent_codex");
  assert.ok(!ids().includes("integration_claude"));
  assert.equal(State.focusId, "agent_codex");
});

test("a pill in the middle of a session stays until the session ends", () => {
  State.loadIntegrationTasks();
  State.tasks[0].state = "working";
  State.settings.mainPill = "agent_cursor";
  State.loadIntegrationTasks();
  assert.ok(ids().includes("integration_claude"));
  State.removeTask("integration_claude");
  assert.ok(!ids().includes("integration_claude"));
});

test("the end of a session puts a kept pill back as it was, and removes any other", () => {
  State.settings.activeIntegrations = ["agent_gemini"];
  State.loadIntegrationTasks();
  const gemini = State.tasks.find((t) => t.id === "agent_gemini");
  Object.assign(gemini, { name: "proj", state: "finished", steps: ["a"], pillBadge: "finished" });
  State.removeTask("agent_gemini");
  assert.deepEqual(
    [gemini.name, gemini.state, gemini.steps, gemini.pillBadge],
    ["Gemini CLI", "idle", [], null],
  );
  State.upsertExternalAgent("agent_mine", "mine", "#22C55E");
  State.setFocus("agent_mine");
  State.removeTask("agent_mine");
  assert.ok(!ids().includes("agent_mine"));
  assert.equal(State.focusId, "integration_claude");
});

test("a Claude Code session gets its pill even when it is not loaded", () => {
  State.settings.mainPill = "agent_codex";
  State.loadIntegrationTasks();
  const t = State.upsertWorkspacePill("integration_claude", "proj", "/p");
  assert.equal(ids()[1], "integration_claude");
  assert.equal(t.name, "proj");
  assert.equal(t.sessionCwd, "/p");
  assert.equal(State.upsertWorkspacePill("not_a_pill", "x", ""), null);
});

test("toggling declares up to four pills and never the main one", () => {
  State.settings.activeIntegrations = [];
  State.loadIntegrationTasks();
  for (const id of ["integration_n8n", "agent_gemini", "ai_anthropic", "integration_stripe", "integration_github"]) {
    State.toggleIntegration(id);
  }
  assert.deepEqual(State.settings.activeIntegrations, [
    "integration_n8n", "agent_gemini", "ai_anthropic", "integration_stripe",
  ]);
  State.toggleIntegration("integration_claude");
  assert.ok(ids().includes("integration_claude"));
  State.setFocus("agent_gemini");
  State.toggleIntegration("agent_gemini");
  assert.ok(!ids().includes("agent_gemini"));
  assert.equal(State.focusId, "integration_claude");
});

test("Claude Code is named after the agent in main-tool choices on both platforms", () => {
  for (const os of ["windows", "linux"]) {
    const choice = mainPillChoices(os).find((p) => p.id === "integration_claude");
    assert.equal(choice.name, "Claude Code");
    assert.equal(choice.source, "claudeCode");
  }
});

test("the Claude Code idle card keeps the agent title when the task has a project name", () => {
  State.loadIntegrationTasks();
  const task = State.tasks.find((t) => t.id === "integration_claude");
  task.name = "my-project";
  const card = renderIntegrationCard(task, { openSettings() {} });
  assert.ok(card.textContent.includes("Claude Code"));
  assert.ok(!card.textContent.includes("my-project"));
  assert.ok(card.textContent.includes("Open Visual Studio Code"));
});

test("the Alerts card lists what is still wrong: a click opens its page, ✕ takes it off", async () => {
  const { sent } = await import("./tauri.mjs");
  const id = "integration_alerts";
  const task = { id, name: "Alerts", color: "#F97316", steps: [], state: "idle" };
  const alerts = [
    { key: "zabbix:4012", source: "Zabbix", title: "Unavailable by ICMP ping", detail: "SW-CORE-01",
      severity: "critical", firing: true, url: "https://zabbix.example.com/zabbix.php?action=problem.view", at: Date.now() },
    { key: "webhook:/Backup late", source: "Webhook", title: "Backup late", detail: "",
      severity: "warning", firing: true, url: "javascript:alert(1)", at: Date.now() },
  ];
  State.integrations[id] = { data: { active: alerts, resolved: [], port: 9797 }, error: null, loaded: true, configured: true };
  const card = renderIntegrationCard(task, { openSettings() {} });
  assert.ok(card.textContent.includes("Unavailable by ICMP ping"));
  assert.ok(card.textContent.includes("Zabbix · SW-CORE-01"));
  assert.ok(card.textContent.includes("Monitoring"));

  const [first, second] = card.find(".int-row");
  first.fire("click");
  assert.deepEqual(sent("open_url").at(-1), { url: "https://zabbix.example.com/zabbix.php?action=problem.view" });
  const opened = sent("open_url").length;
  second.fire("click");
  assert.equal(sent("open_url").length, opened, "only a web page opens");

  second.find(".int-dismiss")[0].fire("click");
  assert.deepEqual(sent("alerts_dismiss").at(-1), { key: "webhook:/Backup late" });

  // Nothing wrong: all clear, and where Ciel listens.
  State.integrations[id] = { data: { active: [], resolved: [], port: 9797 }, error: null, loaded: true, configured: true };
  const clear = renderIntegrationCard(task, { openSettings() {} });
  assert.ok(clear.textContent.includes("All clear"));
  assert.ok(clear.textContent.includes("Listening on port 9797"));

  // The port taken: the idle card says so.
  State.integrations[id] = { data: {}, error: "Port 9797 is already in use", loaded: false, configured: true };
  assert.ok(renderIntegrationCard(task, { openSettings() {} }).textContent.includes("Port 9797 is already in use"));
  delete State.integrations[id];
});

test("the Link card says which computer has the keyboard, and shows the way back while another does", () => {
  const id = "integration_link";
  const task = { id, name: "Link", color: "#A78BFA", steps: [], state: "idle" };
  const peers = [{ name: "PC du salon", up: true }, { name: "Portable", up: false }];
  const show = (data) => {
    State.integrations[id] = { data, error: null, loaded: true, configured: true };
    return renderIntegrationCard(task, { openSettings() {} }).textContent;
  };

  // At home: no shortcut on screen, and each paired computer with whether it is connected.
  const home = show({ listening: true, state: "local", with: null, peers, shortcut: "Control+Option+Escape" });
  assert.ok(home.includes("The keyboard and mouse are on this computer"));
  assert.ok(!home.includes("Control+Option+Escape"));
  assert.ok(home.includes("PC du salon") && home.includes("Portable"));
  assert.ok(home.includes("Connected") && home.includes("Not connected"));
  assert.ok(home.includes("One keyboard and mouse"));

  // This computer's keyboard is on another one: its name, and how to come back.
  const away = show({ listening: true, state: "driving", with: "PC du salon", peers, shortcut: "Control+Option+Escape" });
  assert.ok(away.includes("Using PC du salon"));
  assert.ok(away.includes("Control+Option+Escape"));

  // Another computer's keyboard is on this one.
  const driven = show({ listening: true, state: "driven", with: "PC du salon", peers, shortcut: "Control+Alt+Escape" });
  assert.ok(driven.includes("PC du salon is using this computer"));
  assert.ok(driven.includes("Control+Alt+Escape"));

  // Not running (the port taken, no permission): the idle card says why.
  State.integrations[id] = { data: {}, error: "Port 47800 is already in use", loaded: false, configured: true };
  assert.ok(renderIntegrationCard(task, { openSettings() {} }).textContent.includes("Port 47800 is already in use"));
  delete State.integrations[id];
});
