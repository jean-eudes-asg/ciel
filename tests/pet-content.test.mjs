import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { calls, emit, sent } from "./tauri.mjs";
import { State } from "../src/core/state.ts";
import { Sessions } from "../src/core/sessions.ts";
import { makeDiffStep } from "../src/core/diff.ts";
import { handlePetAction, registerPet } from "../src/island/pet.ts";
import { snapshot } from "../src/pet/snapshot.ts";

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
  current("answer", { "Which ones?": ["injected"] });
  current("answer", { "Which ones?": ["A"] });
  current("answer", { "Which ones?": "something else" });
  current("answerInTerminal");
  State.pendingApproval = null;
  current("allow");
  assert.equal(sent("log_line").length, 16);
  assert.deepEqual(actions, [
    ["decide", "allow"], ["decide", "deny"], ["answer", { "Which ones?": ["A"] }],
    ["answer", { "Which ones?": "something else" }], ["terminal"],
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
