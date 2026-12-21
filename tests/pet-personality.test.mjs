import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { State } from "../src/core/state.ts";
import { Spotify, SPOTIFY_ID } from "../src/core/spotify.ts";
import { registerPet } from "../src/island/pet.ts";
import { calls, emit, sent } from "./tauri.mjs";
import { CLICK_GUARD_MS } from "../src/core/approval.ts";
import { dripCard, card } from "../src/pet/agents.ts";
import { Personality, dance, finish, pose } from "../src/pet/personality.ts";
import { quiet, snapshot } from "../src/pet/snapshot.ts";

const colors = ["#e23c59", "#17b9bb", "#e4dc31"];
function scene(states, music = quiet.music, approval = null) {
  const sessions = states.map((state, i) => ({ key: "session-" + i, color: colors[i], state }));
  return { sessions: [], summary: { ...quiet, sessions, music }, approval };
}
const request = { requestId: "current", tool: "Bash", command: "npm test", pillId: "p", sessionId: "a" };

test("the summary follows individual sessions and distinguishes questions, rate limits and permissions", () => {
  const rows = ["thinking", "working", "ratelimit", "question"].map((state, i) => ({
    key: "p:" + i, pillId: "p", phase: i === 1 ? "asking" : "working", task: { state, steps: [] },
  }));
  const music = { trackId: "1", playing: true, accent: "#ffaabb" };
  const result = snapshot(rows, request, music, { recording: true, dictating: false }).summary;
  assert.deepEqual(result.sessions.map((s) => s.state), ["thinking", "approval", "ratelimit", "asking"]);
  assert.equal(snapshot(rows, { ...request, questions: [{}] }).summary.sessions[1].state, "asking");
  assert.equal(result.recording, true);
  assert.equal(result.dictating, false);
  assert.deepEqual(result.music, music);
  assert.deepEqual(snapshot([], null).summary, quiet);
});

test("the highest priority pose wins regardless of session order", () => {
  const states = ["approval", "asking", "thinking", "working", "ratelimit", "idle"];
  for (const expected of ["attention", "lean", "balance", "balance", "sit", "sleep"]) {
    assert.equal(pose(states), expected);
    assert.equal(pose([...states].reverse()), expected);
    states.shift();
  }
  assert.equal(pose(["done", "error"]), "stand");
  const p = new Personality();
  p.update(scene([], undefined, request), 100);
  assert.equal(p.stance, "attention");
  p.update(scene([], undefined, request), 200);
  assert.equal(p.heart, 100);
  assert.equal(p.active(1000, true), false);
  p.update(scene(["idle"]), 2000);
  assert.equal(p.blend(2000), 0);
  assert.equal(p.active(6000, true), false);
});

test("a new pose blinks once and a single cursor sample settles without an idle loop", () => {
  const p = new Personality();
  p.update(scene(["done"]), 0);
  p.update(scene(["asking"]), 10);
  assert.ok(p.eyes(90, false).open < 0.1);
  p.update(scene(["asking"]), 200);
  assert.equal(p.eyes(280, false).open, 1);
  p.look(400, -300, 1000);
  assert.ok(p.eyes(1200, false).x > 0 && p.eyes(1200, false).y < 0);
  assert.equal(p.eyes(1200, true).x, 0);
  assert.equal(p.active(1799, true), true);
  assert.equal(p.active(1800, true), false);
  assert.equal(p.eyes(1800, false).x, 0);
  p.update(scene(["idle"]), 2000);
  assert.equal(p.eyes(5600, false).open, 0);
  p.look(0, 24, 6000);
  assert.equal(p.eyes(6200, false).open, 1);
  assert.equal(p.active(6800, true), false);
});

test("native rest poses keep quiet eyes open until bedtime and each movement stops", () => {
  const p = new Personality();
  p.settle("awake", 0);
  p.update(scene(["idle"]), 0);
  assert.equal(p.eyes(4000, false).open, 1);
  p.settle("look", 5000);
  assert.ok(p.eyes(5350, false).x > 2);
  assert.equal(p.eyes(5350, true).x, 0);
  assert.equal(p.active(6500, true), false);
  p.settle("yawn", 7000);
  assert.ok(p.yawn(7750) > 0.99);
  assert.ok(p.eyes(7750, false).open < 0.01);
  assert.equal(p.active(8500, true), false);
  p.settle("sit", 9000);
  assert.equal(p.stance, "sit");
  p.settle("sleep", 10000);
  assert.equal(p.eyes(14000, false).open, 0);
  assert.equal(p.active(14000, true), false);
  p.settle("awake", 14500);
  p.hop = 14500;
  assert.ok(p.jump(14760) > 0.99);
  assert.equal(p.jump(15020), 0);
  assert.equal(p.active(15020, true), false);
});

test("a song has a repeatable eight second dance with one restart per hover and a finite pause", () => {
  assert.deepEqual(dance("song-a"), dance("song-a"));
  assert.notDeepEqual(dance("song-a"), dance("song-b"));
  const p = new Personality();
  const music = { trackId: "song-a", playing: true, accent: null };
  p.update(scene([], music), 100);
  p.update(scene([], { ...music, accent: "#33dc84" }), 7000);
  assert.ok(p.step(8099));
  assert.equal(p.active(8100, true), false);
  p.hover(9000);
  assert.deepEqual(p.step(9000), { move: dance("song-a")[0], phase: 0, side: -1 });
  p.update(scene([], { ...music, playing: false }), 9800);
  assert.equal(p.pause, 9800);
  assert.equal(p.step(9801), null);
  assert.equal(p.active(11300, true), false);
  p.hover(12000);
  assert.equal(p.step(12000), null);
});

test("copies coalesce for two seconds but a new colour can still repaint both toes", () => {
  const p = new Personality();
  p.update(scene(["working"]), 0);
  p.copy(100);
  p.copy(2099, "#0011ff");
  assert.equal(p.drip, 100);
  assert.equal(p.sock(0, 2099), "#0011ff");
  assert.equal(p.sock(1, 2099), "#0011ff");
  p.copy(2100);
  assert.equal(p.drip, 2100);
  assert.equal(p.sock(0, 5600), colors[0]);
  assert.equal(p.sock(1, 5600), undefined);
});

test("the first two workers wear socks and the finishing colour climbs before the star pops", () => {
  const p = new Personality();
  p.update(scene(["working", "thinking", "working"]), 0);
  assert.deepEqual([p.sock(0, 0), p.sock(1, 0)], colors.slice(0, 2));
  p.update(scene(["working", "done", "working"]), 100);
  assert.equal(p.sock(1, 100), colors[2]);
  assert.deepEqual(p.stars.get(1), { color: colors[1], at: 100 });
  assert.equal(p.stars.has(0), false);
  assert.deepEqual(finish(245), { climb: 0.5, star: 0 });
  assert.deepEqual(finish(735), { climb: 1, star: 1 });
  assert.equal(finish(980), null);
  assert.equal(p.bubbles, 0);
  assert.equal(p.active(2100, true), false);
});

test("only finishes during the visit make pearls, kept across turns until that row is visited", () => {
  const p = new Personality();
  p.update(scene(["working", "done", "working"]), 0);
  assert.equal(p.pearls.size, 0);
  p.update(scene(["done", "done", "done"]), 200);
  p.update(scene(["idle", "done", "working"]), 300);
  assert.deepEqual([...p.pearls], ["session-0", "session-2"]);
  assert.equal(p.visit("session-0"), true);
  assert.equal(p.visit("session-0"), false);
  assert.deepEqual([...p.pearls], ["session-2"]);
  p.update(scene([]), 400);
  assert.equal(p.pearls.size, 0);
});

test("tab and drip both require a fresh trusted press on the same guarded decision and send its request id once", (t) => {
  installFakeDom();
  let time = 0;
  t.mock.method(performance, "now", () => time);
  const click = { button: 0, detail: 1, isTrusted: true };
  for (const build of [card, dripCard]) {
    for (const [index, kind] of ["island", "deny", "allow"].entries()) {
      calls.length = 0;
      let visible = true;
      const node = build(request, undefined, () => visible);
      const button = (node.el ?? node).querySelector(".decisions").children[index];
      button.contains = (target) => target === button;
      button.isConnected = true;
      document.elementFromPoint = () => button;
      button.onpointerdown(click);
      time += CLICK_GUARD_MS;
      button.onclick(click);
      button.onpointerdown({ ...click, isTrusted: false });
      button.onclick(click);
      button.onpointerdown(click);
      visible = false;
      button.onclick(click);
      visible = true;
      button.onpointerdown(click);
      document.elementFromPoint = () => null;
      button.onclick(click);
      assert.equal(calls.length, 0);
      document.elementFromPoint = () => button;
      button.onpointerdown(click);
      button.onclick(click);
      if (kind !== "island") {
        button.onpointerdown(click);
        button.onclick(click);
      }
      assert.deepEqual(sent("plugin:event|emit_to").map(({ event, payload }) => [event, payload]),
        [["pet-action", { kind, requestId: request.requestId }]]);
    }
  }
});

test("question cards accept only option clicks and require a nonempty multi-selection", t => {
  installFakeDom();
  calls.length = 0;
  let time = 0;
  t.mock.method(performance, "now", () => time);
  const options = [{ label: "A" }, { label: "B" }];
  const questions = [{ question: "One?", options }, { question: "Many?", options, multiSelect: true }];
  const build = () => card({ ...request, questions }, undefined, () => true).el;
  const el = build();
  const press = button => {
    time += CLICK_GUARD_MS;
    button.isConnected = true;
    button.contains = target => target === button;
    document.elementFromPoint = () => button;
    const click = { button: 0, detail: 1, isTrusted: true };
    button.onpointerdown(click);
    button.onclick(click);
  };
  assert.equal(el.find("input").length, 0);
  const done = el.querySelector(".decisions").children.at(-1);
  const choices = el.querySelector(".options");
  assert.equal(done.hidden, true);
  press(choices.children[0]);
  assert.equal(done.hidden, false);
  press(done);
  assert.equal(calls.length, 0);
  press(choices.children[1]);
  press(choices.children[0]);
  press(done);
  press(build().querySelector(".decisions").children[1]);
  const replies = sent("plugin:event|emit_to").map(e => e.payload);
  assert.deepEqual({ ...replies[0].answers }, { "One?": "A", "Many?": ["B", "A"] });
  assert.equal(replies[1].kind, "answerInTerminal");
});

test("one local decode per song, no cover in summaries, and audio changes without the Music tab", async (t) => {
  const { state, artwork } = Spotify;
  const settings = State.settings;
  const doc = globalThis.document;
  const Image = globalThis.Image;
  t.after(() => {
    State.petVisible = false;
    State.settings = settings;
    Object.assign(Spotify, { state, artwork });
    globalThis.document = doc;
    globalThis.Image = Image;
  });
  calls.length = 0;
  const images = [];
  globalThis.Image = class {
    set src(url) { images.push(this); }
  };
  globalThis.document = { createElement: () => ({ getContext: () => ({
    drawImage() {},
    getImageData: () => ({ data: Uint8Array.from([128, 128, 128, 255, 54, 154, 204, 255]) }),
  }) }) };
  State.settings = { ...settings, activeIntegrations: [SPOTIFY_ID] };
  State.petVisible = true;
  Spotify.state = { ...state, track: { id: "a", artUrl: "url" }, playing: true };
  Spotify.artwork = { artUrl: "url", dataUrl: "data:image/png;base64,AA==" };
  const host = { petAudio: { dictating: false, recording: false } };
  await registerPet(host);
  const events = () => sent("plugin:event|emit_to");
  const last = () => events().filter((e) => e.event === "pet-snapshot").at(-1).payload;
  assert.equal(last().summary.music.accent, null);
  assert.deepEqual(sent("pet_activity"), [{ finished: false, waiting: null }]);
  host.petAudio.recording = true;
  host.onPetAudio();
  assert.equal(last().summary.recording, true);
  assert.equal(images.length, 1);
  assert.equal(sent("pet_activity").length, 1);
  Spotify.state = { ...Spotify.state, track: { id: "b", artUrl: "url" } };
  State.notify();
  await Promise.resolve();
  assert.equal(images.length, 2);
  images[0].onload();
  assert.deepEqual(last().summary.music, { trackId: "b", playing: true, accent: null });
  images[1].onload();
  assert.equal(last().summary.music.accent, "#369acc");
  assert.equal(images.length, 2);
  assert.equal(JSON.stringify(events()).includes("data:image"), false);
  emit("pet-music-visible", true);
  assert.equal(events().at(-1).payload.artwork.dataUrl, Spotify.artwork.dataUrl);
});
