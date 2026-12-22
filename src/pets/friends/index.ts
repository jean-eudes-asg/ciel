import { N_ } from "../../i18n/i18n";
import type { PetDefinition, PetOptions } from "../types";
import { portrait } from "./portrait";

export { portrait };
export type { Pose } from "./portrait";

const cast = [
  ["Blob", "#46DECB"],
  ["Noir", "#232844"],
  ["Lumi", "#AC98FF"],
  ["Boo", "#D6E4FF"],
  ["Ember", "#FA694C"],
  ["Pico", "#214675"],
  ["Yuki", "#D4E7FF"],
  ["Sprout", "#94E374"],
  ["Orbit", "#FFA466"],
  ["Inky", "#FF71A0"],
  ["Byte", "#DCECFF"],
  ["Pip", "#E9A266"],
];

function preview(id: string, options: PetOptions) {
  const canvas = document.createElement("canvas");
  canvas.width = 234;
  canvas.height = 196;
  const c = canvas.getContext("2d")!;
  c.translate(117, 99);
  portrait(id, options, true).draw(c, { t: 0, reduced: true });
  return canvas;
}

export const friends: PetDefinition[] = cast.map(([name, color]) => {
  const id = name.toLowerCase();
  return {
    id,
    name,
    size: { w: 176, h: 194 },
    options: [
      { key: "color", label: N_("Color"), type: "color", default: color },
      {
        key: "markings",
        label: N_("Markings"),
        type: "choice",
        default: "none",
        choices: {
          none: N_("None"),
          freckles: N_("Freckles"),
          stars: N_("Stars"),
        },
      },
      { key: "opacity", label: N_("Opacity"), type: "range", default: 100, min: 10, max: 100, unit: "%" },
    ],
    preview: (options) => preview(id, options),
    async load() {
      const { standby } = await import("./standby");
      return { create: () => standby(id) };
    },
  };
});
