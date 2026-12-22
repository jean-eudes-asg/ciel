import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { calls, emit, sent } from "./tauri.mjs";
import { State } from "../src/core/state.ts";
import { Sessions } from "../src/core/sessions.ts";
import { makeDiffStep } from "../src/core/diff.ts";
import { handlePetAction, registerPet } from "../src/island/pet.ts";
import { snapshot } from "../src/pet/snapshot.ts";
import { Tools } from "../src/tools/store.ts";

const pending = {
  requestId: "r2", pillId: "agent_codex", sessionId: "two", tool: "Bash", command: "Bash · npm test",
};
const question = { question: "Which ones?", options: [{ label: "A" }, { label: "B" }], multiSelect: true };
const actions = [];
const host = {
  alert: (view) => actions.push(["island", view]),
  viewActions: {
    decide: (decision) => actions.push(["decide", decision]),
    answer: (answer) => actions.push(["answer", answer]),
    answerInTerminal: () => actions.push(["terminal"]),
    openTerminal: (target) => actions.push(["open", target]),
  },
};

function observe(sessionId) {
  Sessions.observe({
    event: "UserPromptSubmit", pillId: "agent_codex", sessionId, agent: "Codex", color: "#2277ff",
    project: sessionId, cwd: "/projects/" + sessionId, prompt: "Fix it", now: Date.now(),
    task: { steps: ["Running tests", makeDiffStep("main.ts", 1, 0, 42)] },
  });
}

afterEach(() => {
  Sessions.swap();
  State.pendingApproval = null;
  State.petVisible = false;
  actions.length = calls.length = 0;
});

test("the snapshot carries each session's own card, title and last text step without rules or raw paths", () => {
  observe("one");
  observe("two");
  const data = snapshot(Sessions.rows(pending, Date.now()), { ...pending, questions: [question], remember: { rule: true } });
  assert.deepEqual(data.sessions[0], {
    key: "agent_codex:two", pillId: "agent_codex", sessionId: "two", agent: "Codex", color: "#2277ff",
    title: "Fix it", subtitle: "", project: "two", state: "asking", lastStep: "Running tests", terminalRequest: false,
  });
  assert.equal(data.sessions[1].state, "working");
  assert.deepEqual(data.approval, { ...pending, questions: [question] });
  assert.equal(snapshot([], null).approval, null);
});

test("only the current request can be decided, answered or handed back, never remembered", () => {
  State.petVisible = true;
  State.pendingApproval = pending;
  for (const kind of ["allow", "deny", "answer", "answerInTerminal", "island"]) {
    for (const requestId of ["r1", "unknown", undefined]) handlePetAction(host, { kind, requestId });
  }
  assert.equal(sent("log_line").length, 15);
  const current = (kind, answers) => handlePetAction(host, { kind, requestId: "r2", answers });
  current("always");
  current("answer", {});
  current("answerInTerminal");
  assert.deepEqual(actions, []);
  current("allow");
  current("deny");
  State.pendingApproval = { ...pending, questions: [question] };
  current("allow");
  current("deny");
  current("answer", {});
  for (const value of [[], ["injected"], ["A", "A"], "A", "something else"]) {
    current("answer", { "Which ones?": value });
  }
  current("answer", { "Which ones?": ["A"] });
  State.pendingApproval = { ...pending, questions: [{ ...question, multiSelect: false }] };
  current("answer", { "Which ones?": "something else" });
  current("answer", { "Which ones?": ["A"] });
  current("answer", { "Which ones?": "A", extra: "B" });
  current("answer", { "Which ones?": "B" });
  current("answerInTerminal");
  State.pendingApproval = null;
  current("allow");
  assert.equal(sent("log_line").length, 16);
  assert.deepEqual(actions, [
    ["decide", "allow"], ["decide", "deny"], ["answer", { "Which ones?": ["A"] }],
    ["answer", { "Which ones?": "B" }], ["terminal"],
  ]);
});

test("a terminal target comes from the exact session on the island", () => {
  State.petVisible = true;
  observe("one");
  observe("two");
  for (const sessionId of ["unknown", "two"]) {
    handlePetAction(host, { kind: "terminal", pillId: "agent_codex", sessionId, cwd: "/other" });
  }
  assert.deepEqual(actions, [["open", { id: "agent_codex", sessionId: "two", sessionCwd: "/projects/two" }]]);
});

test("a ready pet gets the current snapshot, changes coalesce and home is silent", async () => {
  await registerPet(host);
  const pushes = () => sent("plugin:event|emit_to").filter((e) => e.event === "pet-snapshot");
  observe("one");
  emit("pet-ready", null);
  State.notify();
  await Promise.resolve();
  assert.equal(pushes().length, 0);
  State.petVisible = true;
  State.notify();
  observe("two");
  State.notify();
  await Promise.resolve();
  assert.equal(pushes().length, 1);
  assert.equal(pushes()[0].payload.sessions.length, 2);
  host.onPetActivity(false);
  host.onPetActivity(true);
  State.notify();
  await Promise.resolve();
  assert.deepEqual(sent("pet_activity"), [{ finished: true, waiting: null }]);
  host.onPetActivity(false);
  State.notify();
  await Promise.resolve();
  assert.equal(pushes().length, 1);
  emit("pet-ready", null);
  assert.equal(pushes().length, 2);
  assert.deepEqual(sent("pet_activity").at(-1), { finished: false, waiting: null });
  State.pendingApproval = pending;
  State.notify();
  await Promise.resolve();
  assert.deepEqual(sent("pet_activity").at(-1), { finished: false, waiting: "r2" });
  const count = sent("pet_activity").length;
  State.notify();
  await Promise.resolve();
  assert.equal(sent("pet_activity").length, count);
  State.petVisible = false;
  State.pendingApproval = pending;
  State.notify();
  await Promise.resolve();
  emit("pet-ready", null);
  assert.equal(pushes().length, 3);
  assert.equal(sent("pet_activity").length, count);
});

test("a quiet Sprout gets minute snapshots only during a running focus session away from home", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const minute = 60000;
  const scheduled = t.mock.method(window, "setTimeout");
  const cancelled = t.mock.method(window, "clearTimeout");
  const stopped = () => {
    const timer = scheduled.mock.calls.at(-1).result;
    assert.ok(cancelled.mock.calls.some(call => call.arguments[0] === timer));
  };
  const focus = { kind: "focus", phase: "focus", focusMs: 25 * minute, due: Date.now() + 25 * minute };
  const original = State.settings.pet;
  t.after(() => { Tools.timers = []; State.settings.pet = original; });
  Tools.timers = [focus];
  State.settings.pet = "sprout";
  State.petVisible = true;
  const growth = () => sent("plugin:event|emit_to").filter(e => e.event === "pet-snapshot")
    .map(e => e.payload.summary.growth);
  let changed;
  t.mock.method(State, "subscribe", fn => { changed = fn; });
  const notify = async () => { changed(); await Promise.resolve(); };
  await registerPet(host);
  t.mock.timers.tick(minute);
  assert.deepEqual(growth(), [0, .04]);
  focus.left = focus.due - Date.now();
  focus.due = 0;
  await notify();
  stopped();
  t.mock.timers.tick(minute);
  assert.equal(growth().length, 2);
  focus.due = Date.now() + focus.left;
  await notify();
  for (let i = 0; i < 24; ++i) t.mock.timers.tick(minute);
  assert.equal(growth().length, 26);
  assert.equal(growth().at(-1), 1);
  const ticks = scheduled.mock.callCount();
  t.mock.timers.tick(minute);
  assert.equal(growth().length, 26);
  assert.equal(scheduled.mock.callCount(), ticks);
  focus.due = Date.now() + focus.focusMs;
  await notify();
  State.settings.pet = "noir";
  await notify();
  stopped();
  assert.equal(growth().at(-1), undefined);
  State.settings.pet = "sprout";
  await notify();
  State.petVisible = false;
  await notify();
  stopped();
  const count = growth().length;
  t.mock.timers.tick(minute);
  assert.equal(growth().length, count);
});
