// Windows: another app's notification as a card in place of Windows' pop-up
// (src-tauri/src/popups.rs hides it and waits for the island's answer), the
// list under the dock's calendar beside it, and the switch in Settings.

import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { petDom } from "./pet-dom.mjs";

Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", language: "en" }, configurable: true });
installFakeDom();
const { buildNotificationCard } = await import("../src/island/notifications.ts");
const { POPUP_WAIT_MS } = await import("../src/core/notifications.ts");
const { listedWith } = await import("../src/core/dock.ts");
const { Bridge } = await import("../src/core/bridge.ts");
const { State } = await import("../src/core/state.ts");
const { Tools } = await import("../src/tools/store.ts");
const { notificationsSection } = await import("../src/settings/notifications.ts");

const popup = (n, over = {}) => ({
  id: `popup:${n}`, source: "desktop", app: "Mail", title: `Hello ${n}`, body: "Lunch?", icon: null, at: 1000 + n, tag: null, ...over,
});
const waited = () => new Promise((r) => setTimeout(r, POPUP_WAIT_MS + 60));
const settled = () => new Promise((r) => setImmediate(r));

/** An island's card, what it answered Rust, and `arrive` for what a notification does to the island. */
function island(arrive = () => {}) {
  State.notifications = [];
  State.paused = false;
  const answers = [];
  let deliver = () => {};
  const card = buildNotificationCard(() => {}, (n) => arrive(card, n), (d) => (deliver = d), () => {}, (id, taken) => answers.push([id, taken]));
  return { card, answers, deliver: (raw) => deliver(raw) };
}

test("a free island has the card, and says so at once", () => {
  const { card, answers, deliver } = island();
  card.sync(true);
  deliver(popup(1));
  assert.deepEqual(answers, [["popup:1", true]]);
  assert.match(card.pop.textContent, /Hello 1/);
  // A second while the first shows: the newest is up, the other counted.
  deliver(popup(2));
  assert.deepEqual(answers[1], ["popup:2", true]);
  assert.equal(State.notifications.length, 2);
  card.sync(false);
});

test("folded away, the island comes out for it before it answers", async () => {
  const { card, answers, deliver } = island((c) => setTimeout(() => c.sync(true), 100));
  deliver(popup(1));
  assert.deepEqual(answers, []);
  await waited();
  assert.deepEqual(answers, [["popup:1", true]]);
  assert.match(card.pop.textContent, /Hello 1/);
  card.sync(false);
});

test("open or in a dictation, the island keeps it: counted at once, its card as soon as it is free", (t) => {
  t.after(() => (State.mode = "hidden"));
  for (const mode of ["expanded", "compact"]) {
    const { card, answers, deliver } = island();
    State.mode = mode;
    card.sync(false);
    deliver(popup(1));
    deliver(popup(2));
    assert.deepEqual(answers, [["popup:1", true], ["popup:2", true]], mode);
    assert.equal(State.notifications.length, 2);
    assert.equal(card.active, false);
    State.mode = "compact";
    card.sync(true);
    assert.match(card.pop.textContent, /Hello 2/);
    card.sync(false);
  }
});

test("a pointer that only rests on the card, or left it unseen, doesn't make them pile up", async (t) => {
  const seconds = State.settings.notificationSeconds;
  t.after(() => (State.settings.notificationSeconds = seconds));
  State.settings.notificationSeconds = 0.03;
  const shownLongEnough = () => new Promise((r) => setTimeout(r, 90));
  const { card, deliver } = island();
  card.sync(true);
  // It comes up under a pointer nobody moves: whoever left it there is away.
  deliver(popup(1));
  card.pop.fire("mouseenter", { screenX: 5, screenY: 5 });
  card.pop.fire("mousemove", { screenX: 5, screenY: 5 });
  deliver(popup(2));
  deliver(popup(3));
  await shownLongEnough();
  assert.equal(card.active, false, "folded, with those that came with it");
  // Moved on the card: it is being read, and stays.
  deliver(popup(4));
  card.pop.fire("mousemove", { screenX: 6, screenY: 5 });
  await shownLongEnough();
  assert.match(card.pop.textContent, /Hello 4/);
  assert.doesNotMatch(card.el.textContent, /\+/, "none left from before");
  // Left there: the next one takes its place, and folds as any does.
  deliver(popup(5));
  await shownLongEnough();
  assert.equal(card.active, false);
  // The window lets the pointer through as it leaves, and the page may not be
  // told: the island, which always knows where the pointer is, says so.
  deliver(popup(6));
  card.pop.fire("mousemove", { screenX: 7, screenY: 5 });
  assert.equal(card.hovered, true);
  card.pointerAt(0, 0);
  assert.equal(card.hovered, true, "still on it");
  card.pointerAt(300, 300);
  assert.equal(card.hovered, false);
  await shownLongEnough();
  assert.equal(card.active, false);
  card.sync(false);
});

test("an island that stays away or records a call leaves it to Windows, and doesn't show it later", async (t) => {
  t.after(() => (State.mode = "hidden"));
  const { card, answers, deliver } = island();
  card.sync(false);
  deliver(popup(1));
  await waited();
  assert.deepEqual(answers, [["popup:1", false]]);
  assert.deepEqual(State.notifications, []);
  card.sync(true);
  assert.equal(card.active, false);
  // The same in a call the Notetaker records.
  State.mode = "compact";
  card.sync(true, true);
  deliver(popup(2));
  await waited();
  assert.deepEqual(answers[1], ["popup:2", false]);
  card.sync(false);
});

test("Ciel's own still wait for a busy island, and nothing is answered for them", async () => {
  const { card, answers, deliver } = island();
  card.sync(false);
  deliver(popup(1, { id: "gmail-1", source: "gmail" }));
  await waited();
  assert.deepEqual(answers, []);
  card.sync(true);
  assert.equal(card.active, true);
  card.sync(false);
});

test("paused, Windows shows it; with do not disturb, it is only listed", () => {
  const { card, answers, deliver } = island();
  card.sync(true);
  State.paused = true;
  deliver(popup(1));
  assert.deepEqual(answers, [["popup:1", false]]);
  assert.deepEqual(State.notifications, []);
  State.paused = false;
  const before = Tools.controls;
  Tools.controls = { ...before, dnd: true };
  deliver(popup(2));
  Tools.controls = before;
  assert.deepEqual(answers[1], ["popup:2", true]);
  assert.equal(card.active, false);
  assert.equal(State.notifications.length, 1);
  card.sync(false);
});

test("one the island has is listed once under the dock's calendar", () => {
  const toast = (id, at) => ({ id, app: "Mail", title: "Hello", body: "", icon: null, at });
  const own = [{ ...popup(7), buttons: [], until: null, time: null }];
  assert.deepEqual(listedWith(own, [toast(7, 1007), toast(8, 1)]).map((n) => n.id), ["popup:7", "windows:8"]);
});

test("Settings: each app's pop-ups are Ciel's or Windows', once it is on", async (t) => {
  petDom();
  t.mock.method(Bridge, "browserBridgeStatus", async () => ({ installed: false, places: [] }));
  const apps = t.mock.method(Bridge, "popupApps", async () => ({
    state: "on",
    list: [{ id: "alarms", name: "Clock", icon: null, windows: true }, { id: "mail", name: "Mail", icon: "data:image/png;base64,AA==", windows: false }],
  }));
  const calls = [];
  const section = await notificationsSection({
    seconds: 7, setSeconds: () => {}, desktop: false, setDesktop: (on) => calls.push(on), setPopupApp: (...c) => calls.push(c),
  });
  await settled();
  assert.equal(apps.mock.callCount(), 0, "off: Windows' list isn't read");
  assert.doesNotMatch(section.textContent, /Clock/);
  section.find(".switch")[0].fire("click");
  await settled();
  assert.match(section.textContent, /Clock.*Mail/s);
  const [, clock, mail] = section.find("select");
  assert.deepEqual([clock.value, mail.value], ["windows", "ciel"]);
  mail.value = "windows";
  mail.fire("change");
  assert.deepEqual(calls, [true, ["mail", "windows"]]);
  section.find(".switch")[0].fire("click");
  await settled();
  assert.doesNotMatch(section.textContent, /Clock/);
});

test("Settings: Windows can keep them from Ciel, and that is said", async (t) => {
  petDom();
  t.mock.method(Bridge, "browserBridgeStatus", async () => null);
  t.mock.method(Bridge, "popupApps", async () => ({ state: "refused", list: [] }));
  const opened = t.mock.method(Bridge, "systemAction", async () => {});
  const section = await notificationsSection({ seconds: 7, setSeconds: () => {}, desktop: true, setDesktop: () => {}, setPopupApp: () => {} });
  await settled();
  section.find("button").find((b) => /Windows keeps/.test(b.textContent)).fire("click");
  assert.deepEqual(opened.mock.calls[0].arguments, ["notificationSettings"]);
});
