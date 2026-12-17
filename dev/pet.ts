import { resolveLanguage, setLanguage, systemLanguages } from "../src/i18n/i18n";
import { previewContent } from "./pet-content";
import { panel, panelLabel, small, poseControls, previewFrame, previews } from "../src/pet/preview";
import { PetView, type Frame, type Point } from "../src/pet/view";

const pet = new PetView();
const toggle = document.querySelector<HTMLButtonElement>(".toggle-panel")!;
let demo: Awaited<ReturnType<typeof previewContent>>;
function present(frame: Frame | null) {
  const fresh = !pet.frame;
  if (frame?.size === small && !frame.part && (frame.state === "rest" || frame.state === "sitting")) {
    const [x, y] = frame.centre;
    frame.bubble = [x < innerWidth / 2 ? 69 : -295, Math.max(32 - y, Math.min(-51, innerHeight - y - 134)), 290, 166];
  }
  pet.show(frame);
  toggle.setAttribute("aria-expanded", String(pet.panel && frame?.part !== "shrink"));
  if (fresh && frame) demo?.refresh();
  demo?.content.show(frame);
}

let playing = 0;
let grab: Point | null = null;
let origin: Frame | null = null;
let last = 0;

function show(frame: Frame | null, now: number) {
  const previous = pet.frame;
  if (frame && previous && !pet.reduced.matches) {
    const dt = Math.max(8, now - last) / 1000;
    if (!frame.velocity.some(Boolean) && frame.state !== "rest") {
      const [x, y] = previous.centre;
      frame.velocity = [(frame.centre[0] - x) / dt, (frame.centre[1] - y) / dt];
    }
    if ((previous.gait?.kind === "up" || previous.gait?.kind === "down") && frame.gait?.kind === "walk") {
      frame.splash = true;
      frame.impact = 0.4;
    }
    if (frame.part === "open" && previous.part === "fall") {
      frame.impact = 0.72;
      frame.hit = [0, 1];
    }
    if (frame.state === "rest" && previous.state === "thrown" && frame.edge[0] === 1) {
      frame.impact = 0.94;
      frame.hit = [1, 0];
    }
  }
  last = now;
  present(frame);
}

function stop() {
  cancelAnimationFrame(playing);
  playing = 0;
  grab = origin = null;
}

function reset() {
  stop();
  delete document.body.dataset.scene;
  present(null);
  present(previewFrame([innerWidth / 2, innerHeight / 2]));
}

function play(i: number) {
  stop();
  present(null);
  const { sample, duration, scene } = previews()[i];
  if (scene) document.body.dataset.scene = scene;
  else delete document.body.dataset.scene;
  const start = performance.now();
  function tick(time: number) {
    const ms = pet.reduced.matches ? duration : Math.min(duration, Math.max(0, time - start));
    const frame = sample(ms);
    show(frame, time);
    playing = ms < duration ? requestAnimationFrame(tick) : 0;
  }
  tick(start);
  if (scene === "dock") pet.balance();
}

function setPanel(open: boolean) {
  if (!pet.frame || grab || (pet.panel && pet.frame.part !== "shrink") === open) return;
  cancelAnimationFrame(playing);
  if (!pet.panel) origin = pet.frame.state === "sitting" ? pet.frame : previewFrame(pet.frame.centre);
  const start = origin ?? previewFrame(pet.frame.centre);
  const large = previewFrame(start.centre, start.state, panel);
  large.anchor = [start.centre[0] - large.centre[0], start.centre[1] - large.centre[1]];
  const from = pet.frame.part ? pet.frame.progress : Number(pet.panel);
  const time = performance.now();
  function tick(now: number) {
    const step = pet.reduced.matches ? 1 : Math.max(0, now - time) / 224;
    const progress = from + (open ? step : -step);
    if (open ? progress >= 1 : progress <= 0) {
      present(open ? large : start);
      playing = 0;
    } else {
      present({ ...large, part: open ? "expand" : "shrink", progress });
      playing = requestAnimationFrame(tick);
    }
  }
  tick(time);
}

async function controls() {
  await setLanguage(resolveLanguage("", systemLanguages()));
  const fixture = new URLSearchParams(location.search).get("content");
  demo = await previewContent(pet, fixture ?? "", setPanel);
  demo?.content.show(pet.frame);
  toggle.textContent = panelLabel();
  toggle.onclick = () => {
    if (!pet.frame || (pet.frame.part && !pet.panel)) reset();
    setPanel(toggle.getAttribute("aria-expanded") !== "true");
  };
  for (const [id, label] of poseControls()) {
    const button = document.createElement("button");
    button.textContent = label;
    button.onclick = () => {
      if (!pet.frame || pet.frame.part) reset();
      demo?.choose(id);
    };
    document.querySelector(".poses")!.append(button);
  }
  previews().forEach(({ label }, i) => {
    const button = document.createElement("button");
    button.textContent = label;
    button.onclick = () => play(i);
    document.querySelector("body > nav")!.append(button);
  });
}

document.addEventListener("pointerdown", (e) => {
  if (!(e.target as Element).closest("#pet, .poses, nav")) setPanel(false);
});
pet.root.addEventListener("pointerdown", (e) => {
  if (!pet.frame || pet.frame.part || e.button !== 0 || (e.target as Element).closest(".content, .pearls, button")) return;
  cancelAnimationFrame(playing);
  const [x, y] = pet.frame.centre;
  grab = [e.clientX - x, e.clientY - y];
  last = e.timeStamp;
  pet.root.setPointerCapture(e.pointerId);
});
pet.root.addEventListener("pointermove", (e) => {
  if (!grab || !pet.frame) return;
  const [x, y] = pet.frame.centre;
  const target: Point = [e.clientX - grab[0], e.clientY - grab[1]];
  if (pet.frame.state !== "carried" && Math.hypot(target[0] - x, target[1] - y) < 5) return;
  origin = null;
  show(previewFrame(target, "carried", pet.frame.size), e.timeStamp);
});
pet.root.addEventListener("pointerup", (e) => {
  if (!grab || !pet.frame) return;
  grab = null;
  const { state, centre, size, velocity } = pet.frame;
  if (state !== "carried") {
    if (pet.small) setPanel(true);
    return;
  }
  if (e.timeStamp - last < 80 && Math.hypot(...velocity) >= 850) {
    const start = e.timeStamp;
    function fly(time: number) {
      const t = Math.max(0, (time - start) / 1000);
      const distance = (1 - Math.exp(-t * 5)) / 5;
      const point: Point = [centre[0] + velocity[0] * distance, centre[1] + velocity[1] * distance];
      const frame = previewFrame(point, "thrown");
      const done = t >= 0.85 || frame.edge.some(Boolean);
      show(done ? previewFrame(point) : frame, time);
      playing = done ? 0 : requestAnimationFrame(fly);
    }
    fly(start);
  } else show(previewFrame(centre, "rest", size), e.timeStamp);
});
pet.root.addEventListener("lostpointercapture", () => {
  if (!grab || !pet.frame) return;
  grab = null;
  present(previewFrame(pet.frame.centre, "rest", pet.frame.size));
});
window.addEventListener("resize", reset);
pet.reduced.addEventListener("change", reset);
void controls();
reset();
