import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { Bridge, emitLocal } from "../src/core/bridge.ts";
import { watchVisibility } from "../src/hub/visibility.ts";
import { mountedEvent } from "../src/hub/events.ts";
import { updatesSection } from "../src/settings/updates.ts";
import { linkLabels } from "../src/settings/parts.ts";
import { petDom } from "./pet-dom.mjs";
import { h } from "../src/views/dom.ts";
import { row, toggle } from "../src/hub/ui.ts";

test("drawing stops on scroll, hide and disposal, including late observer callbacks", t => {
  const { root } = installFakeDom();
  const el = root();
  const events = new EventTarget();
  let report, disconnected = false;
  document.addEventListener = events.addEventListener.bind(events);
  document.removeEventListener = events.removeEventListener.bind(events);
  globalThis.IntersectionObserver = class {
    constructor(fn) { report = fn; }
    observe(target) { assert.equal(target, el); }
    disconnect() { disconnected = true; }
  };
  t.after(() => { delete globalThis.IntersectionObserver; });
  const activity = [];
  const stop = watchVisibility(el, visible => activity.push(visible));
  const intersect = isIntersecting => report([{ isIntersecting }]);
  function hidden(value) {
    document.hidden = value;
    events.dispatchEvent(new Event("visibilitychange"));
  }
  intersect(true);
  intersect(true);
  hidden(true);
  intersect(false);
  hidden(false);
  assert.deepEqual(activity, [true, false]);
  intersect(true);
  intersect(false);
  intersect(true);
  stop();
  hidden(true);
  hidden(false);
  intersect(true);
  assert.equal(disconnected, true);
  assert.deepEqual(activity, [true, false, true, false, true, false]);
});

test("only controls still on the page hear model progress, including multiple controls together", () => {
  const { root } = installFakeDom();
  const watch = mountedEvent("model-test");
  const seen = [];
  const a = root(), b = root();
  document.querySelectorAll = selector => document.body.children.filter(n => n.getAttribute(selector.slice(1, -1)) !== null);
  watch(a, value => seen.push("a" + value));
  watch(b, value => seen.push("b" + value));
  document.body.append(a, b);
  emitLocal("model-test", 1);
  a.remove();
  emitLocal("model-test", 2);
  b.remove();
  emitLocal("model-test", 3);
  assert.deepEqual(seen, ["a1", "b1", "b2"]);
});

test("Updates hides an empty offer, and a late initial read cannot replace a new status", async t => {
  installFakeDom();
  const read = Promise.withResolvers();
  t.mock.method(Bridge, "updateStatus", () => read.promise);
  const section = updatesSection({ auto: false, setAuto() {} });
  document.querySelectorAll = () => [section];
  const install = section.querySelector(".primary");
  assert.equal(install.parentNode.style.display, "none");
  const status = { current: "1.0", ready: true, canInstall: true, busy: false, available: "1.1" };
  emitLocal("update-status", status);
  assert.equal(install.parentNode.style.display, "");
  read.resolve({ ...status, available: null });
  await read.promise;
  assert.equal(install.parentNode.style.display, "");
  assert.equal(install.textContent, "Install and restart");
});

test("switches expose their initial state and row title without changing HTML boolean attributes", () => {
  installFakeDom();
  const control = toggle(false, () => {});
  row("Dictation", null, control);
  assert.equal(control.getAttribute("aria-label"), "Dictation");
  assert.equal(control.getAttribute("aria-pressed"), "false");
  control.fire("click");
  assert.equal(control.getAttribute("aria-pressed"), "true");
  const b = h("button", { "aria-pressed": true, hidden: false, disabled: true });
  assert.equal(b.getAttribute("aria-pressed"), "true");
  assert.equal(b.getAttribute("hidden"), null);
  assert.equal(b.getAttribute("disabled"), "");
});

test("settings captions label one field and preserve explicit names and multi-field rows", () => {
  const { root } = petDom();
  const page = root();
  const add = (...fields) => {
    const label = h("label", { text: "Preference" });
    page.append(h("div", { class: "row" }, label, ...fields));
    return label;
  };
  const button = h("button", { class: "switch" });
  const single = add(button);
  const named = add(h("select", { "aria-label": "Model" }));
  const multiple = add(h("input"), h("input"));
  linkLabels(page);
  assert.ok(button.id);
  assert.equal(single.htmlFor, button.id);
  assert.ok(!named.htmlFor);
  assert.ok(!multiple.htmlFor);
});
