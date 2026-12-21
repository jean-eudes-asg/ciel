import { clamp } from "./anim";
import { normalizeHex, withPillColor } from "./pill-colors";
import type { Settings } from "./state";
import type { PetDefinition, PetOptions } from "../pets/types";

// Cloud appearance predates pets. Keep one source of truth for old and new builds.
export function petOptions(pet: PetDefinition, settings: Settings): PetOptions {
  const stored: PetOptions = pet.id === "cloud"
    ? { shape: settings.cloudShape, color: settings.pillColors?.floating_cloud, opacity: settings.cloudOpacity }
    : settings.petOptions[pet.id] ?? {};
  const options: PetOptions = {};
  for (const control of pet.options ?? []) {
    const value = stored[control.key];
    switch (control.type) {
      case "choice":
        options[control.key] = typeof value === "string" && Object.hasOwn(control.choices, value) ? value : control.default;
        break;
      case "range":
        options[control.key] = typeof value === "number" ? clamp(value, control.min, control.max) : control.default;
        break;
      case "color":
        options[control.key] = normalizeHex(value) ?? control.default;
        break;
      case "toggle":
        options[control.key] = typeof value === "boolean" ? value : control.default;
    }
  }
  return options;
}

export function setPetOption(pet: PetDefinition, settings: Settings, key: string, value: PetOptions[string]) {
  if (pet.id === "cloud") {
    if (key === "shape") settings.cloudShape = value as Settings["cloudShape"];
    if (key === "opacity") settings.cloudOpacity = Number(value);
    if (key === "color") settings.pillColors = withPillColor(settings.pillColors, "floating_cloud", String(value), "#F5F6F8");
  } else {
    const options = settings.petOptions;
    settings.petOptions = { ...options, [pet.id]: { ...options[pet.id], [key]: value } };
  }
}
