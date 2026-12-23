import { t } from "../i18n/i18n";
import { clamp } from "./anim";
import { normalizeHex, withPillColor } from "./pill-colors";
import type { Settings } from "./state";
import type { PetDefinition, PetOptions } from "../pets/types";

export function petName(pet: PetDefinition | undefined, options: PetOptions) {
  return String(options.nickname || (pet ? t(pet.name) : ""));
}

// Cloud appearance predates pets. Keep one source of truth for old and new builds.
export function petOptions(pet: PetDefinition, settings: Settings): PetOptions {
  const stored: PetOptions = pet.id === "cloud"
    ? { ...settings.petOptions.cloud, shape: settings.cloudShape, color: settings.pillColors?.floating_cloud, opacity: settings.cloudOpacity }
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
      case "text":
        options[control.key] = typeof value === "string" ? value.trim().slice(0, 24) : control.default;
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
  if (pet.id === "cloud" && ["shape", "color", "opacity"].includes(key)) {
    if (key === "shape") settings.cloudShape = value as Settings["cloudShape"];
    if (key === "opacity") settings.cloudOpacity = Number(value);
    if (key === "color") settings.pillColors = withPillColor(settings.pillColors, "floating_cloud", String(value), "#F5F6F8");
  } else {
    const options = settings.petOptions;
    settings.petOptions = { ...options, [pet.id]: { ...options[pet.id], [key]: value } };
  }
}

// Midnight in local time can be 23 or 25 hours away across a clock change.
export function dailySwitch(refresh: () => void) {
  let timer = 0;
  function schedule(enabled: boolean) {
    if (!enabled) {
      window.clearTimeout(timer);
      timer = 0;
    } else if (!timer) {
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = window.setTimeout(() => {
        timer = 0;
        schedule(true);
        refresh();
      }, midnight.getTime() - now.getTime());
    }
  }
  return schedule;
}
