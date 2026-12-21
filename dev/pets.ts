import { petGaze } from "../src/island/floating";
import { pets } from "../src/pets/index";
import type { Pet, PetFrame, PetOptions } from "../src/pets/types";
import type { Sky } from "../src/core/weather";
import { h } from "../src/views/dom";

const input = (name: string) => document.getElementById(name) as HTMLInputElement;
const form = document.querySelector("form")!;
const stage = document.querySelector("main")!;
const drawing = document.getElementById("drawing")!;
const picker = document.querySelector<HTMLSelectElement>("#pet")!;
const output = document.querySelector("output")!;
const timer = h("span", { id: "timer" });
const bands = [50, 75, 90, 54, 76, 36, 51, 48, 23].map((value, i) =>
  h("input", { type: "range", min: 0, max: 100, value, "aria-label": "Band " + (i + 1) }));
document.getElementById("bands")!.append(...bands);
input("reduced").checked = matchMedia("(prefers-reduced-motion: reduce)").matches;

let pet: Pet | undefined;
let frame: PetFrame;
let options: PetOptions;
let running = false;
let last = 0;

function step(now: number) {
  const busy = pet!.step(Math.min(.05, (now - last) / 1000), frame);
  frame.landed = false;
  last = now;
  running = busy;
  if (busy) requestAnimationFrame(step);
  else output.value = "Frame loop asleep";
}

function sync(landed = false) {
  const motion = input("motion").value;
  const reduced = input("reduced").checked;
  const still = motion === "still";
  const looking = !reduced && (still || motion === "strolling");
  const playing = input("playing").checked;
  const sky = input("sky").value as Sky;
  const status = input("status").value;
  const now = new Date();
  const [hours, minutes] = input("time").value.split(":").map(Number);
  now.setHours(hours || 0, minutes || 0);
  frame = {
    now, count: Number(input("count").value), notifying: input("notifying").checked,
    weather: sky ? { sky, isDay: !input("night").checked } : null,
    playing, bands: playing && !reduced && input("meter").checked ? bands.map(n => Number(n.value) / 100) : [],
    attention: input("attention").value as PetFrame["attention"], status, timer: !status && input("timerOn").checked,
    velocity: still ? { x: 0, y: 0 } : { x: Number(input("vx").value), y: Number(input("vy").value) },
    dragging: motion === "dragging", flying: motion === "flying", strolling: motion === "strolling", landed,
    look: looking ? { x: Number(input("x").value) / 100, y: Number(input("y").value) / 100 } : { x: 0, y: 0 },
    hovered: still && input("hover").checked, reduced, devicePixelRatio: window.devicePixelRatio, options,
  };
  timer.textContent = frame.timer ? "04:12" : "";
  stage.classList.toggle("reduced", reduced);
  if (running || !pet) return;
  running = true;
  last = performance.now();
  output.value = "Animating";
  requestAnimationFrame(step);
}

async function choose() {
  const def = pets[picker.selectedIndex];
  const module = await def.load();
  if (def !== pets[picker.selectedIndex]) return;
  pet = module.create();
  pet.el.dataset.pet = def.id;
  drawing.style.width = def.size.w + "px";
  drawing.style.height = def.size.h + "px";
  drawing.replaceChildren(pet.el, timer);
  options = {};
  const fields = document.getElementById("options")!;
  fields.replaceChildren(h("legend", { text: def.name }));
  for (const c of def.options ?? []) {
    options[c.key] = c.default;
    const control = c.type === "choice"
      ? h("select", {}, ...Object.entries(c.choices).map(([value, text]) => h("option", { value, text })))
      : c.type === "range" ? h("input", { type: "range", min: c.min, max: c.max })
      : h("input", { type: c.type === "toggle" ? "checkbox" : "color" });
    if (control instanceof HTMLInputElement && c.type === "toggle") control.checked = c.default;
    else control.value = String(c.default);
    control.oninput = () => {
      options[c.key] = control instanceof HTMLInputElement && c.type === "toggle" ? control.checked
        : c.type === "range" ? Number(control.value) : control.value;
    };
    fields.append(h("label", {}, c.label, control));
  }
  sync();
}

for (const pet of pets) picker.append(h("option", { text: pet.name }));
picker.onchange = choose;
form.oninput = () => sync();
form.onsubmit = e => e.preventDefault();
input("land").onclick = () => {
  input("motion").value = "still";
  sync(true);
};
stage.onpointermove = e => {
  if (!input("follow").checked) return;
  const rect = drawing.getBoundingClientRect();
  const dx = e.clientX - rect.left - rect.width / 2;
  const dy = rect.top + rect.height / 2 - e.clientY;
  const look = petGaze(dx, dy);
  const x = Math.round(look.x * 100), y = Math.round(look.y * 100);
  const hover = Math.abs(dx) <= rect.width / 2 && Math.abs(dy) <= rect.height / 2;
  if (x === Number(input("x").value) && y === Number(input("y").value) && input("hover").checked === hover) return;
  input("x").value = String(x);
  input("y").value = String(y);
  input("hover").checked = hover;
  sync();
};
void choose();
