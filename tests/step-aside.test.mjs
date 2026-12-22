import assert from "node:assert/strict";
import { test } from "node:test";
import { islandHover } from "../src/island/step-aside.ts";

const rect = { x: 200, y: 0, w: 240, h: 32 };
const move = (previous, x, y, extras = {}) =>
  islandHover(previous, rect, { x, y, ...extras }, "compact", true, false);

test("entering the compact hit margin from below or either side steps aside", () => {
  assert.equal(move("outside", 300, 47), "outside");
  assert.equal(move("outside", 300, 46), "aside");
  assert.equal(move("outside", 186, 15), "aside");
  assert.equal(move("outside", 454, 15), "aside");
});

test("the two-pixel edge admits a hover that can move down into either shape", () => {
  for (const previous of ["outside", "aside"]) {
    assert.equal(move(previous, 200, 0), "over");
    assert.equal(move(previous, 439, 1.9), "over");
    assert.equal(move(previous, 300, 2), "aside");
    assert.equal(move(previous, 199, 1), "aside");
  }
  assert.equal(move("over", 300, 16), "over");
  assert.equal(move("aside", 300, -28, { screenTop: -28 }), "over");
  assert.equal(move("over", 300, -15, { screenTop: -28 }), "over");
});

test("the island stays aside across the lower margin, then returns on leave", () => {
  assert.equal(move("aside", 300, 54), "aside");
  assert.equal(move("aside", 300, 57), "outside");
  assert.equal(move("aside", 455, 12), "outside");
  assert.equal(move("outside", 300, 40), "aside");
});

test("Alt over the island steps aside through key release, including at a stationary edge", () => {
  assert.equal(move("over", 305, 12, { altPressed: true }), "aside");
  assert.equal(move("aside", 305, 12), "aside");
  assert.equal(move("over", 305, 0, { altPressed: true }), "aside-at-edge");
  assert.equal(move("aside-at-edge", 305, 1), "aside-at-edge");
  assert.equal(move("aside-at-edge", 305, 8), "aside");
  assert.equal(move("aside", 305, 1), "over");
  assert.equal(move("outside", 100, 12, { altPressed: true }), "outside");
});

test("disabling the setting, a waiting card, or leaving compact mode restores ordinary hover", () => {
  for (const [mode, enabled, pending] of [
    ["compact", false, false], ["compact", true, true], ["expanded", true, false], ["hidden", true, false],
  ]) {
    for (const previous of ["outside", "aside", "over"]) {
      assert.equal(islandHover(previous, rect, { x: 300, y: 32, altPressed: true }, mode, enabled, pending), "over");
      assert.equal(islandHover(previous, rect, { x: 300, y: 60 }, mode, enabled, pending), "outside");
    }
  }
});

test("a visible notification brings the island back and keeps it clickable until the card expires", async (t) => {
  const { installFakeDom } = await import("./fakedom.mjs");
  installFakeDom();
  const { buildNotificationCard } = await import("../src/island/notifications.ts");
  const { State } = await import("../src/core/state.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let deliver;
  const card = buildNotificationCard(() => {}, () => {}, (send) => { deliver = send; }, () => {});
  const hover = (previous, altPressed = false) =>
    islandHover(previous, rect, { x: 300, y: 32, altPressed }, "compact", true, false, card.active);

  deliver({ id: "mail", source: "desktop", title: "New mail" });
  assert.equal(hover("outside"), "aside", "queued while the island is busy");
  card.sync(true);
  assert.equal(hover("aside"), "over");
  assert.equal(hover("outside"), "over");
  assert.equal(hover("over", true), "over", "Alt leaves the card in place");
  t.mock.timers.tick(State.settings.notificationSeconds * 1000);
  assert.equal(State.notifications.length, 1);
  assert.equal(hover("outside"), "aside", "the inbox alone does not block step-aside");
});
