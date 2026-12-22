import { dailySwitch, petOptions, setPetOption } from "../core/pet-options";
import type { Settings } from "../core/state";
import { t } from "../i18n/i18n";
import { hasPortrait, pets, selectedPet, portrait } from "../pets/index";
import { displayKeys, effective, SHORTCUTS } from "../core/shortcuts";
import type { PetDefinition, PetOptions } from "../pets/types";
import { h } from "../views/dom";
import { colorDot } from "./colors";
import { toggle } from "./parts";

function picture(pet: PetDefinition, options: PetOptions) {
  let canvas: HTMLCanvasElement;
  if (pet.id === "cloud" && options.accessory !== "none") {
    canvas = h("canvas", { width: 234, height: 196 });
    const c = canvas.getContext("2d")!;
    c.translate(117, 99);
    portrait(pet.id, options, true).draw(c, { t: 0, reduced: true });
  } else canvas = pet.preview(options);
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
      art.draw(c, { t: (now - start) / 1000, hover: true, walking: true, growth: (now - start) / 3000 });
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

// A save can replace the settings object while these controls stay on screen.
function optionRows(pet: PetDefinition, settings: () => Settings, save: () => void, card: HTMLElement) {
  const values = () => petOptions(pet, settings());
  const pictures: ((changed: string) => void)[] = [];
  return (pet.options ?? []).map(control => {
    const { key } = control;
    const label = t(control.label);
    const value = values()[key];
    const change = (next: PetOptions[string]) => {
      setPetOption(pet, settings(), key, next);
      card.replaceChildren(picture(pet, values()), t(pet.name));
      for (const paint of pictures) paint(key);
      save();
    };
    switch (control.type) {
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
        const group = h("div", { class: "pet-choices", role: "group", "aria-label": label });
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
      details.append(h("section", {}, h("h2", { text: t(pet.name) }), ...optionRows(pet, settings, save, card)));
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
    const card = h("button", { type: "button", disabled: !supported, "aria-pressed": "false" },
      pet ? picture(pet, petOptions(pet, settings())) : h("span", { class: "pet-none", "aria-hidden": "true" }),
      pet ? t(pet.name) : t("None"));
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
