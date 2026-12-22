import { Bridge, emitToWindow, onEvent } from "../core/bridge";
import type { Settings } from "../core/state";
import { wallpaperPrefs } from "../sky/prefs";
import { Content } from "./content";
import { PetView, type Frame, type Point } from "./view";

const view = new PetView();
const content = new Content(view);
view.onPhew = () => void emitToWindow("island", "pet-cue", "phew");
const DRAG_DISTANCE = 5;
let press: { id: number; time: number; screen: Point; client: Point; grab: Point } | null = null;
let dragged = false;

view.root.addEventListener("pointerenter", () => void Bridge.petHover(true));
view.root.addEventListener("pointerleave", () => void Bridge.petHover(false));

view.root.addEventListener("pointerdown", (e) => {
  if ((e.target as Element).closest(".content, .pearls, button") || !view.frame || view.frame.part || e.button !== 0 || press) return;
  const rect = view.root.getBoundingClientRect();
  const scale = window.devicePixelRatio;
  press = {
    id: e.pointerId, time: e.timeStamp, screen: [e.screenX * scale, e.screenY * scale], client: [e.clientX, e.clientY],
    grab: [e.clientX - rect.left - rect.width / 2, e.clientY - rect.top - rect.height / 2],
  };
  dragged = false;
  view.root.setPointerCapture(e.pointerId);
});

function pointer(e: PointerEvent, phase: "move" | "end" | "cancel") {
  const frame = view.frame;
  const down = press;
  if (!frame || !down || e.pointerId !== down.id) return;
  if (phase !== "move") press = null;
  const layer = frame.mode === "layer";
  const ms = e.timeStamp - down.time;
  // Each sample uses its own scale. The press may be a monitor away by now.
  const scale = layer ? 1 : window.devicePixelRatio;
  const dx = layer ? e.clientX - down.client[0] : e.screenX * scale - down.screen[0];
  const dy = layer ? e.clientY - down.client[1] : e.screenY * scale - down.screen[1];
  if (!dragged) {
    if (phase === "cancel") return;
    if (Math.hypot(dx, dy) < DRAG_DISTANCE * scale) {
      if (phase === "end" && view.small && !(ms > 500 && view.tickle())) void Bridge.petPanel(true);
      return;
    }
    dragged = true;
    void Bridge.petPointer("start", down.grab, false, ms);
  }
  // Windows' poll carries him and sees the release even outside the window.
  if (frame.mode === "poll" && phase !== "cancel") return;
  // Until the compositor has stretched the layer surface, the first events
  // are still relative to the little window that received the press.
  const overlay = layer && frame.state === "carried" && window.innerWidth > frame.size[0] + 2 * frame.pad + 1;
  void Bridge.petPointer(phase, overlay ? [e.clientX, e.clientY] : [dx, dy], overlay, ms);
}

view.root.addEventListener("pointermove", (e) => pointer(e, "move"));
view.root.addEventListener("pointerup", (e) => pointer(e, "end"));
view.root.addEventListener("lostpointercapture", (e) => pointer(e, "cancel"));
view.root.addEventListener("pointercancel", (e) => pointer(e, "cancel"));
document.addEventListener("contextmenu", (e) => e.preventDefault());

function present(frame: Frame | null) {
  if (!frame || frame.part) press = null;
  view.show(frame);
  content.show(frame);
}

function configure(settings: Settings) {
  view.configure(settings);
  view.wallpaper(wallpaperPrefs(settings.wallpaper));
  content.configure(settings);
}

async function start() {
  await onEvent<Frame | null>("pet-frame", present);
  document.addEventListener("visibilitychange", () => content.show(view.frame));
  await onEvent("pet-hop", () => view.hop());
  await onEvent<Point>("pet-look", ([x, y]) => view.look(x, y));
  await content.listen();
  await onEvent<Settings>("settings-changed", configure);
  view.reduced.addEventListener("change", async () => present(await Bridge.petFrame()));
  const boot = await Bridge.boot();
  if (boot) configure(boot.settings);
  present(await Bridge.petFrame());
}

void start();
