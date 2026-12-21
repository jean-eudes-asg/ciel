import { N_ } from "../i18n/i18n";
import { cloud } from "./cloud/index";
import { friends } from "./friends/index";
import type { PetControl, PetDefinition } from "./types";

export { portrait, type Pose } from "./friends/index";

export function hasPortrait(id: string) {
  return id === cloud.id || friends.some(pet => pet.id === id);
}

const controls: PetControl[] = [
  { key: "accessory", label: N_("Accessory"), type: "choice", default: "none", choices: {
    none: N_("None"), scarf: N_("Scarf"), hat: N_("Hat"), phones: N_("Headphones"),
  } },
  { key: "personality", label: N_("Personality"), type: "choice", default: "balanced", choices: {
    calm: N_("Calm"), balanced: N_("Balanced"), playful: N_("Playful"),
  } },
];

export const pets: readonly PetDefinition[] = [cloud, ...friends].map(pet => ({
  ...pet, options: [...(pet.options ?? []), ...controls],
}));

// Each window picks the same pet for the local day, even after a restart.
export function selectedPet(id: string, now = new Date()) {
  if (id !== "daily") return pets.find(p => p.id === id);
  const day = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000;
  const hash = Math.imul(day ^ (day >>> 16), 0x45d9f3b);
  return pets[((hash ^ (hash >>> 16)) >>> 0) % pets.length];
}
