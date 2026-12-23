import { test } from "node:test";
import assert from "node:assert/strict";
import { Sound } from "../src/core/sound.ts";

test("idle audio sleeps after startup, after overlapping effects, and after a silent resume", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sources = [];
  let context;
  globalThis.AudioContext = class {
    state = "running";
    constructor() { context = this; }
    createGain() { return { connect() {}, disconnect() {}, gain: {} }; }
    decodeAudioData() { return {}; }
    createBufferSource() {
      const source = { connect() {}, start() {}, playbackRate: {} };
      sources.push(source);
      return source;
    }
    async suspend() { this.state = "suspended"; this.onstatechange?.(); }
    async resume() { this.state = "running"; this.onstatechange?.(); }
  };
  t.after(() => { delete globalThis.AudioContext; });
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) }));
  await Sound.preload();
  const settle = () => t.mock.timers.tick(2000);
  settle();
  assert.equal(context.state, "suspended");
  Sound.play("open");
  Sound.play("open");
  Sound.play("blip");
  assert.equal(context.state, "running");
  Sound.idle();
  settle();
  sources[0].onended();
  sources[2].onended();
  settle();
  assert.equal(context.state, "running");
  sources[1].onended();
  settle();
  assert.equal(context.state, "suspended");
  Sound.setEnabled(false);
  Sound.resume();
  assert.equal(context.state, "suspended");
  Sound.setEnabled(true);
  Sound.resume();
  assert.equal(context.state, "running");
  settle();
  assert.equal(context.state, "suspended");
});
