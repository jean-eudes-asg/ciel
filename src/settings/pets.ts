import { StrokeDetector } from "../core/pet-life";
import { dailySwitch, petOptions, setPetOption } from "../core/pet-options";
import type { Settings } from "../core/state";
import { t } from "../i18n/i18n";
import { hasPortrait, pets, selectedPet, portrait } from "../pets/index";
import { displayKeys, effective, SHORTCUTS } from "../core/shortcuts";
import type { PetDefinition, PetMoment, PetOptions } from "../pets/types";
import { h } from "../views/dom";
import { colorDot } from "./colors";
import { toggle } from "./parts";

// Keep at most one clean thumbnail per pet. Each card gets a copy so hover
// animations, opacity and replacement cannot affect another page or preview.
const thumbnails = new Map<string, { key: string; canvas: HTMLCanvasElement }>();

function renderPicture(pet: PetDefinition, options: PetOptions) {
  let canvas: HTMLCanvasElement;
  if (pet.id === "cloud" && options.accessory !== "none") {
    canvas = h("canvas", { width: 234, height: 196 });
    const c = canvas.getContext("2d")!;
    c.translate(117, 99);
    portrait(pet.id, options, true).draw(c, { t: 0, reduced: true });
  } else canvas = pet.preview(options);
  return canvas;
}

function thumbnail(pet: PetDefinition, options: PetOptions) {
  if (!hasPortrait(pet.id)) return pet.preview(options);
  const key = [options.shape, options.color, options.eyes, options.markings, options.accessory].join();
  let item = thumbnails.get(pet.id);
  if (item?.key !== key) {
    item = { key, canvas: renderPicture(pet, options) };
    thumbnails.set(pet.id, item);
  }
  const canvas = h("canvas", { width: item.canvas.width, height: item.canvas.height });
  canvas.getContext("2d")!.drawImage(item.canvas, 0, 0);
  return canvas;
}

function picture(pet: PetDefinition, options: PetOptions) {
  const canvas = thumbnail(pet, options);
  canvas.style.opacity = String(Number(options.opacity ?? 100) / 100);
  canvas.setAttribute("aria-hidden", "true");
  return canvas;
}

// Only animate the card being explored. Stopping leaves the static preview
// in place and releases its articulated parts when the card is removed.
function animateCard(card: HTMLElement, pet: PetDefinition, settings: () => Settings) {
  let pending = 0;
  let original: HTMLCanvasElement | null = null;
  let canvas: HTMLCanvasElement | undefined;
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  function stop() {
    cancelAnimationFrame(pending);
    pending = 0;
    if (original && canvas?.isConnected) canvas.replaceWith(original);
    original = null;
  }
  function start() {
    if (pending || reduced?.matches) return;
    original = card.querySelector("canvas");
    if (!original) return;
    const options = petOptions(pet, settings());
    const art = portrait(pet.id, options, true);
    const picture = canvas = h("canvas", { width: 234, height: 196, "aria-hidden": "true" });
    picture.style.opacity = original.style.opacity;
    original.replaceWith(picture);
    const c = picture.getContext("2d")!;
    const start = performance.now();
    function tick(now: number) {
      if (!picture.isConnected || reduced?.matches || now - start > 3000) return stop();
      c.resetTransform();
      c.clearRect(0, 0, 234, 196);
      c.save();
      c.translate(117, 99);
      const progress = (now - start) / 3000;
      art.draw(c, { t: progress * 3, moment: { kind: "habit", progress } });
      c.restore();
      pending = requestAnimationFrame(tick);
    }
    pending = requestAnimationFrame(tick);
  }
  card.addEventListener("pointerenter", start);
  card.addEventListener("focus", start);
  card.addEventListener("pointerleave", stop);
  card.addEventListener("blur", stop);
}

function row(label: string, ...controls: HTMLElement[]) {
  return h("div", { class: "row" }, h("label", { text: label }), ...controls);
}

function switchRow(label: string, on: boolean, change: (next: boolean) => void) {
  const button = toggle(on, change);
  button.setAttribute("aria-label", label);
  return row(label, button);
}

function studio(pet: PetDefinition, values: () => PetOptions) {
  const canvas = h("canvas", { width: 468, height: 392, "aria-hidden": "true" });
  const ctx = canvas.getContext("2d")!;
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let pending = 0;
  let art: ReturnType<typeof portrait>;
  function paint(moment?: PetMoment) {
    ctx.setTransform(2, 0, 0, 2, 234, 198);
    ctx.clearRect(-117, -99, 234, 196);
    art.draw(ctx, { t: (moment?.progress ?? 0) * 1.85, moment, reduced: !moment });
  }
  function refresh() {
    if (pending) cancelAnimationFrame(pending);
    const options = values();
    canvas.style.opacity = String(Number(options.opacity) / 100);
    art = portrait(pet.id, options, true);
    paint();
  }
  function play(kind: PetMoment["kind"]) {
    if (pending) cancelAnimationFrame(pending);
    if (reduced?.matches) return paint({ kind, progress: 0.45 });
    const start = performance.now();
    const duration = kind === "tickle" ? 1050 : 1850;
    function tick(now: number) {
      if (!canvas.isConnected) return;
      const progress = Math.max(0, (now - start) / duration);
      if (progress >= 1 || reduced?.matches) return paint();
      paint({ kind, progress });
      pending = requestAnimationFrame(tick);
    }
    pending = requestAnimationFrame(tick);
  }
  function tryIt(kind: PetMoment["kind"], label: string) {
    return h("button", { type: "button", text: label, onclick: () => play(kind) });
  }
  const strokes = new StrokeDetector();
  let pressed = 0;
  canvas.addEventListener("pointermove", (e) => {
    if (!e.buttons && strokes.sample(e.clientX, e.timeStamp, 14)) play("pet");
  });
  canvas.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    pressed = e.timeStamp;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointerup", (e) => {
    if (canvas.hasPointerCapture(e.pointerId)) play(e.timeStamp - pressed > 500 ? "tickle" : "pet");
  });
  refresh();
  const el = h("div", { class: "pet-studio" }, canvas,
    h("div", { class: "pet-scenes" },
      tryIt("habit", t("Preview")), tryIt("pet", t("Petting")), tryIt("rain", t("Rain")), tryIt("snow", t("Snow")),
      h("div", { class: "hint", text: t("Stroke your pet with the pointer or press and hold to tickle it.") })));
  return { el, refresh };
}

// A save can replace the settings object while these controls stay on screen.
function optionRows(pet: PetDefinition, settings: () => Settings, save: () => void, card: HTMLElement, refresh?: () => void) {
  const values = () => petOptions(pet, settings());
  const pictures: ((changed: string) => void)[] = [];
  return (pet.options ?? []).map(control => {
    const { key } = control;
    const label = t(control.label);
    const value = values()[key];
    const change = (next: PetOptions[string]) => {
      setPetOption(pet, settings(), key, next);
      const current = values();
      card.replaceChildren(picture(pet, current), String(current.nickname || t(pet.name)));
      refresh?.();
      for (const paint of pictures) paint(key);
      save();
    };
    switch (control.type) {
      case "text": {
        const input = h("input", { type: "text", value, maxlength: 24, placeholder: t(pet.name), "aria-label": label });
        input.onchange = () => {
          input.value = input.value.trim();
          change(input.value);
        };
        return row(label, input);
      }
      case "toggle":
        return switchRow(label, Boolean(value), change);
      case "range": {
        const slider = h("input", { type: "range", min: control.min, max: control.max, value, "aria-label": label });
        const unit = control.unit ?? "";
        const amount = h("output", { text: String(value) + unit });
        slider.oninput = () => { amount.textContent = slider.value + unit; };
        slider.onchange = () => change(slider.valueAsNumber);
        return row(label, slider, amount);
      }
      case "color":
        return row(label, colorDot({ id: key, name: label, color: control.default },
          "width:24px;height:24px;box-shadow:0 0 0 1px #8888", values, next => change(next[key] ?? control.default)));
      case "choice": {
        const group = h("div", { class: "pet-choices", "data-option": key, role: "group", "aria-label": label });
        for (const [id, name] of Object.entries(control.choices)) {
          const button = h("button", { type: "button", "aria-pressed": String(id === value) }, t(name));
          if (control.pictures) {
            const paint = () => button.replaceChildren(picture(pet, { ...values(), [key]: id }), t(name));
            paint();
            pictures.push(changed => { if (changed !== key) paint(); });
          }
          button.onclick = () => {
            for (const other of group.children) other.setAttribute("aria-pressed", String(other === button));
            change(id);
          };
          group.append(button);
        }
        return row(label, group);
      }
    }
  });
}

export function petsPage(settings: () => Settings, save: () => void, supported: boolean, signal?: AbortSignal) {
  const cards = h("div", { class: "pet-choices pet-cards", role: "group", "aria-label": t("Choose a pet") });
  const details = h("div", { class: "pet-details" });
  function select(pet: PetDefinition | undefined, card: HTMLElement) {
    for (const other of cards.children) other.setAttribute("aria-pressed", String(other === card));
    details.replaceChildren();
    if (!pet || !supported) return;
    if (pet.options?.length) {
      const preview = hasPortrait(pet.id) ? studio(pet, () => petOptions(pet, settings())) : null;
      const reset = h("button", { type: "button", text: t("Reset to defaults"), onclick: () => {
        const current = settings();
        for (const c of pet.options ?? []) setPetOption(pet, current, c.key, c.default);
        card.replaceChildren(picture(pet, petOptions(pet, current)), t(pet.name));
        if (current.pet === "daily") selectDaily();
        else select(pet, card);
        save();
      } });
      details.append(h("section", {}, h("h2", { text: t(pet.name) }), preview?.el,
        ...optionRows(pet, settings, save, card, preview?.refresh), h("div", { class: "pet-reset" }, reset)));
    }
    function behavior(key: "petOpenOnHover" | "petWander" | "petFollowsPointer" | "petMusicMeter", label: string) {
      return switchRow(label, settings()[key], next => { settings()[key] = next; save(); });
    }
    details.append(h("section", {}, h("h2", { text: t("Behavior") }),
      behavior("petOpenOnHover", t("Open the island on hover")),
      behavior("petWander", t("Let your pet wander")),
      behavior("petFollowsPointer", t("Follow the mouse")),
      behavior("petMusicMeter", t("Use system audio for the equalizer"))));
  }

  const selected = selectedPet(settings().pet);
  const daily = settings().pet === "daily";
  const schedule = dailySwitch(selectDaily);
  signal?.addEventListener("abort", () => schedule(false), { once: true });
  const buttons = new Map<string, HTMLElement>();
  for (const pet of [undefined, ...pets]) {
    const options = pet ? petOptions(pet, settings()) : {};
    const card = h("button", { type: "button", disabled: !supported, "aria-pressed": "false" },
      pet ? picture(pet, options) : h("span", { class: "pet-none", "aria-hidden": "true" }),
      pet ? String(options.nickname || t(pet.name)) : t("None"));
    card.onclick = () => {
      if (!supported) return;
      settings().pet = pet?.id ?? "";
      schedule(false);
      select(pet, card);
      save();
    };
    cards.append(card);
    if (pet) {
      buttons.set(pet.id, card);
      if (supported && hasPortrait(pet.id)) animateCard(card, pet, settings);
    }
    if (!daily && pet === selected) select(pet, card);
  }
  const shuffle = h("button", { type: "button", disabled: !supported, "aria-pressed": "false" },
    h("span", { class: "pet-daily", "aria-hidden": "true", text: "✦" }), t("Pet of the day"));
  function selectDaily() {
    schedule(supported && !signal?.aborted);
    const today = selectedPet("daily")!;
    select(today, buttons.get(today.id)!);
    buttons.get(today.id)!.setAttribute("aria-pressed", "false");
    shuffle.setAttribute("aria-pressed", "true");
  }
  shuffle.onclick = () => {
    if (!supported) return;
    settings().pet = "daily";
    selectDaily();
    save();
  };
  cards.append(shuffle);
  if (daily) selectDaily();
  const binding = effective(SHORTCUTS.find(s => s.id === "petToggle")!, settings().shortcuts);
  return [
    h("section", {}, h("h2", { text: t("Choose a pet") }), cards,
      h("div", { class: "hint", text: supported
        ? t("Drag your pet to move it. Flick it toward an edge to snap it there. Click to open the island.")
        : t("Pets are unavailable on Wayland with layer-shell.") }),
      supported && binding.enabled && binding.keys
        ? h("div", { class: "hint" }, t("Show or hide the pet"), " ", h("kbd", { text: displayKeys(binding.keys) }))
        : null),
    details,
  ];
}
