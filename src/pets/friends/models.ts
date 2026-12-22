import {
  rubber,
  heart,
  type Context,
  type Part,
  type Material,
  paint,
  tint,
  piece as raster,
  sculpt as volume,
  oval,
  line,
  shape,
  glow,
  ramp,
  dots,
  star,
  place,
  pivot,
  spine,
  PI,
  TAU,
  abs,
  sin,
  cos,
} from "./surface";
import { iris } from "../accessories";
import { renderCloud, type CloudShape } from "../../cloud/render-cloud";
import type { PetOptions } from "../types";

export interface Expression {
  t: number;
  night: boolean;
  sleep: number;
  joy: number;
  music: number;
  beat: number;
  blink: number;
  growth: number;
  alert: boolean;
  error: boolean;
  working: boolean;
  walking: boolean;
  flying: boolean;
}
type Layer = (c: Context, s: Expression) => void;
interface BubbleStyle {
  tone: Material;
  ink: string;
  count: string;
  cy: number;
  ny: number;
  dotX?: number;
}
export interface Model {
  faceY: number;
  spacing: number;
  phones: [number, number, number];
  sway?: number;
  body: Part;
  behind?: Layer;
  extra?: Layer;
  muzzle?: Part;
  mouth?: Layer;
  display?: Layer;
  bubbles?: { style: BubbleStyle; draw: (c: Context, clock: boolean) => void };
}
function makeBubbles(style: BubbleStyle, draw: (c: Context, clock: boolean) => void) {
  return { style, draw };
}

// Keep the gallery lightweight. Only the active pet needs high resolution
// parts. No canvas is allocated until a portrait is requested.
export function model(id: string, options: PetOptions, thumbnail: boolean): Model {
  const color = String(options.color);
  const resolution = thumbnail ? 1 : 2;
  function piece(x: number, y: number, w: number, h: number, draw: Part, res = 3) {
    return raster(x, y, w, h, draw, Math.min(res, resolution));
  }
  function sculpt(material: Material, forms: number[][], blend = 0, res = 3) {
    return volume(material, forms, blend, Math.min(res, resolution));
  }
  const aqua = tint(paint("1496b3", "46decb", "bbffe5", "c4fff7", 0.55), id === "blob" ? color : undefined);
  const dark = tint(paint("0b1025", "232844", "4d5375", "9eacf0", 0.12), id === "noir" ? color : undefined);
  const ear = paint("bc5c87", "f690ac", "ffd2c6", "eba8ce", 0.14);
  const uv = tint(paint("7356d9", "ac98ff", "ebe0ff", "e2deff", 0.44), id === "lumi" ? color : undefined);
  const coral = tint(paint("ba4051", "fa694c", "ffc084", "ffd496", 0.23), id === "ember" ? color : undefined);
  const gold = paint("ec8025", "ffbd43", "fff19c", "fffad1", 0.22);
  const cream = paint("f59548", "ffda96", "fff1cf", "fffbcc", 0.16);
  const snow = tint(paint("929ce3", "d6e4ff", "fffefe", "eefaff", 0.22), id === "boo" ? color : undefined);
  function slimeModel(): Model {
    const belly = sculpt(
      aqua,
      [
        [0, 1, 66, 55, 52, 0, 0.19, -3],
        [-55, 30, 27, 22, 22, 630],
        [57, 32, 26, 21, 21, 610],
        [1, 36, 61, 23, 30, 725],
      ],
      0,
      4
    );
    const body = piece(
      -91,
      -70,
      182,
      144,
      (c) => {
        belly(c);
        glow(c, 6, 35, 46, 22, "#acffd452");
        dots(
          c,
          [
            [-32, -35, 11, 5, -0.51],
            [-46, -22, 4, 3.3, -0.62],
          ],
          "#ffffffcc"
        );
        dots(
          c,
          [
            [35, -28, 3],
            [43, -21, 1.9],
            [-63, 31, 3],
            [58, 34, 4.7],
            [66, 24, 2.6],
          ],
          "#e3fff8ac"
        );
      },
      4
    );
    const bigDrop = sculpt(aqua, [[0, 0, 10, 9.7, 10]], 0, 4);
    const littleDrop = sculpt(aqua, [[0, 0, 5.3, 5.4, 5.1]], 0, 4);
    return {
      bubbles: makeBubbles({ tone: aqua, ink: "#063f52", count: "#592354", cy: 2, ny: 2 }, (c, clock) => {
        place(c, body, 0, 1.5, 0, clock ? 0.64 : 0.278, clock ? 0.3 : 0.238);
        const x = clock ? 28 : 12,
          y = clock ? -14 : -12;
        place(c, bigDrop, x, y, 0, 0.35, 0.35);
        place(c, littleDrop, x + 6, y - 2, 0, 0.35, 0.35);
      }),
      faceY: 6,
      spacing: 31,
      phones: [68, 2, 57],
      body,
      extra(c, s) {
        const y = -59 + 3 * sin(s.t * 2.9);
        bigDrop(c, 36, y);
        oval(c, 33, y - 4, 2.5, 1.6, "#ffffffe0", -0.65);
        littleDrop(c, 54, -69 + 3.5 * sin(s.t * 2.9 - 0.9));
      },
    };
  }
  function catModel(): Model {
    const tail = sculpt(dark, [
      ...spine([24, 47, 14], [87, 64, 12], [85, 5, 11]),
      ...spine([85, 5, 11], [84, -17, 11], [98, -19, 11]),
    ]);
    const earBase = sculpt(dark, spine([41, -22, 25], [54, -45, 19], [55, -68, 6], 30, 1, 1.03));
    const inside = sculpt(ear, spine([44, -34, 12], [51, -47, 9], [54, -57, 3], 24, 0.98, 0.8));
    const outer = piece(9, -80, 70, 88, (c) => {
      earBase(c);
      inside(c);
    });
    const head = sculpt(
      dark,
      [
        [0, 0, 68, 56, 53, 0, 0.1],
        [-45, 16, 25, 24, 19, 530],
        [45, 16, 25, 24, 19, 530],
        [0, 30, 48, 32, 38, 560],
      ],
      0,
      4
    );
    const foot = sculpt(dark, [[0, 0, 16.2, 13.6, 15]], 0, 4);
    const paw = piece(
      -20,
      -18,
      40,
      38,
      (c) => {
        foot(c);
        line(c, "M-5 6l.6 6 M2 6l.5 6", "#10183377", 1.6);
      },
      4
    );
    const bell = sculpt(gold, [[0, 0, 6.6, 6.6, 6.6]], 0, 4);
    const body = piece(
      -83,
      -65,
      166,
      141,
      (c) => {
        head(c);
        c.save();
        c.globalAlpha = 0.42;
        dots(
          c,
          [
            [-15, -43, 4, 9, -0.25],
            [0, -43, 4.7, 12],
            [15, -43, 4, 9, 0.25],
          ],
          "#151938"
        );
        c.restore();
        for (let d of [-1, 1]) {
          c.save();
          c.scale(d, 1);
          line(c, "M48 9Q61 6 74 7 M48 16Q65 17 72 22", "#9cadd4", 1.9);
          c.restore();
        }
        line(c, "M-24 46 Q0 55 24 46", "#9b2f47", 6);
        line(c, "M-24 45 Q0 54 24 45", "#fb6763", 4.5);
        bell(c, 0, 54);
        line(c, "M-3 55Q0 54 3 55M0 55v4", "#b8582c", 1.5);
        oval(c, -2, 51, 1.8, 1, "#fff6ce", -0.5);
      },
      4
    );
    return {
      bubbles: makeBubbles({ tone: dark, ink: "#fff4d1", count: "#ffda75", cy: 1, ny: 2 }, (c, clock) => {
        for (const d of [-1, 1]) {
          place(c, outer, d * (clock ? 19 : 1), 2, 0.17 * d, d * (clock ? 0.36 : 0.29), clock ? 0.365 : 0.297);
        }
        place(c, head, 0, 1, 0, clock ? 0.69 : 0.296, clock ? 0.257 : 0.236);
        for (const d of [-1, 1]) {
          c.save();
          c.scale(d, 1);
          c.translate(clock ? 37 : 15, 3);
          if (!clock) c.scale(0.52, 0.68);
          line(c, "M0 0Q7 -2 15 -1 M1 4Q8 4 14 7", "#8794bd", 1.6);
          c.restore();
        }
        const w = clock ? 13 : 7;
        line(c, "M-" + w + " 14 Q0 17 " + w + " 14", "#f96a6a", 1.75);
        place(c, bell, 0, 15.3, 0, clock ? 0.43 : 0.32, clock ? 0.43 : 0.32);
      }),
      faceY: 0,
      spacing: 26,
      phones: [66, 0, 60],
      body,
      behind(c, s) {
        pivot(c, tail, 65, 47, (s.sleep ? 0.65 : 0.17 * sin(s.t * 1.9)) + 0.025 * s.beat);
        for (const d of [-1, 1]) {
          c.save();
          c.scale(d, 1);
          pivot(c, outer, 45, -32, 0.06 + 0.06 * sin(s.t * 2.1 + d * 0.6) + s.sleep * 0.22 + s.blink * 0.18);
          c.restore();
        }
      },
      extra(c, s) {
        for (const d of [-1, 1]) {
          glow(c, 26 * d, 48, 20, 14, "#0d102990");
          place(c, paw, d * 27, 53 + s.beat * d * 4 + (s.walking ? 6 * d * sin(s.t * 8) : 0), -0.14 * d, d, 1);
        }
      },
    };
  }
  function jellyModel(): Model {
    const cap = sculpt(
      uv,
      [
        [0, -19, 67, 52, 51, 0, 0.18],
        [-51, 11, 22, 20, 21, 565],
        [51, 11, 22, 20, 21, 565],
        [-25, 17, 21, 18, 26, 490],
        [25, 17, 21, 18, 26, 490],
        [0, 20, 17, 17, 24, 420],
      ],
      0,
      4
    );
    const body = piece(
      -85,
      -80,
      170,
      130,
      (c) => {
        cap(c);
        glow(c, -10, -52, 42, 18, "#f8dcff80");
        dots(
          c,
          [
            [-29, -53, 10.5, 5, -0.44],
            [-43, -42, 3.8, 3.2],
            [-53, -10, 3],
            [45, -34, 3.6],
            [54, -24, 2.4],
            [34, -41, 2.1],
          ],
          "#fffaffc9"
        );
        dots(
          c,
          [
            [-51, -24, 3.8],
            [-44, -18, 2.2],
            [52, -12, 2.4],
          ],
          "#fae5ffb5"
        );
        for (const d of [-1, 1]) glow(c, 49 * d, 15, 17, 11, "#ffabedaa");
      },
      4
    );
    const ribbonPaint = paint("6460cf", "a899ff", "e7cbff", "c8ebff", 0.47);
    const pinkPaint = paint("a567ce", "de9aef", "ffe4fb", "fff1ff", 0.4);
    const tendril = (ink: Material, h: number, w: number, dx: number) =>
      sculpt(
        ink,
        [
          ...spine([0, 0, w], [-12, h * 0.3, w], [dx * 0.4, h * 0.5, w * 0.96]),
          ...spine([dx * 0.4, h * 0.5, w * 0.96], [dx + 8, h * 0.8, w * 0.92], [dx, h, w * 0.72]),
        ],
        0,
        3
      );
    const middle = tendril(ribbonPaint, 61, 8, 4),
      arm = tendril(pinkPaint, 54, 7, 5),
      side = tendril(ribbonPaint, 43, 7.4, 9);
    return {
      bubbles: makeBubbles({ tone: uv, ink: "#251853", count: "#461555", cy: -1, ny: -1.5 }, (c, clock) => {
        for (let i = -2; i <= 2; i++) {
          const n = abs(i),
            d = i > 0 ? 1 : -1;
          place(
            c,
            [middle, arm, side][n],
            i * (clock ? 15 : 6.4),
            4,
            -i * 0.1,
            (clock ? 0.43 : 0.3) * d,
            clock ? 0.225 : 0.19
          );
        }
        place(c, body, 0, 1, 0, clock ? 0.667 : 0.292, clock ? 0.277 : 0.23);
      }),
      body,
      faceY: -12,
      spacing: 28,
      phones: [66, -10, 61],
      behind(c, s) {
        glow(c, 0, 10, 106, 93, s.night ? "#b290ffcf" : "#c48bff40");
        for (let i = -2; i <= 2; i++) {
          const w = abs(i),
            d = i >= 0 ? 1 : -1;
          const wave = sin(s.t * 2.2 + i * 0.62) * 0.16;
          place(
            c,
            [middle, arm, side][w],
            i * 22,
            11 - w * 2,
            wave - i * 0.054,
            d,
            1 + 0.06 * cos(s.t * 2.8 + i) + s.beat * 0.09
          );
        }
      },
      extra(c, s) {
        star(c, 78, -41, 5 + 1.5 * sin(s.t * 2), "#ffffff");
        star(c, -76, 21, 3.6 + sin(s.t * 2 + 1), "#ffffff");
      },
    };
  }
  function ghostModel(): Model {
    const side = sculpt(snow, spine([0, 0, 16.6], [16, 1, 14], [25, -13, 9], 25, 1, 1));
    const main = sculpt(
      snow,
      [
        [0, -9, 58, 56, 49, 0, 0.07],
        [0, 22, 58, 37, 43, 1060, 0.035],
        [-43, 45, 18, 21, 24, 590],
        [0, 46, 19, 22, 28, 583],
        [43, 44, 18, 21, 24, 590],
      ],
      0,
      4
    );
    const tuft = sculpt(
      snow,
      [
        ...spine([-12, -49, 14], [-7, -70, 12], [13, -74, 4], 32, 1, 0.94),
        ...spine([13, -74, 4], [7, -70, 4], [7, -58, 10]),
      ],
      0,
      4
    );
    return {
      bubbles: makeBubbles({ tone: snow, ink: "#233867", count: "#a21c52", cy: 0, ny: 0.4, dotX: 12 }, (c, clock) => {
        for (const d of [-1, 1])
          place(c, side, d * (clock ? 41 : 16), 4, -0.3 * d, d * (clock ? 0.48 : 0.33), clock ? 0.4 : 0.32);
        place(c, tuft, 0, 0, 0, clock ? 0.48 : 0.26, clock ? 0.26 : 0.216);
        place(c, main, 0, 0.5, 0, clock ? 0.737 : 0.3, clock ? 0.261 : 0.22);
      }),
      body: main,
      faceY: -5,
      spacing: 26,
      phones: [57, -6, 59],
      behind(c, s) {
        pivot(c, tuft, 0, -51, 0.16 * sin(s.t * 1.4));
        for (const d of [-1, 1]) {
          place(
            c,
            side,
            49 * d,
            15 + sin(s.t * 2.1 + d) * 2,
            -d * (0.22 * sin(s.t * 2.1 + d) + 0.12 + s.beat * 0.35 + s.joy * 0.4),
            d,
            1
          );
        }
      },
    };
  }
  function dragonModel(): Model {
    const flameTail = sculpt(coral, [...spine([18, 41, 17], [89, 77, 13], [101, 37, 5], 36, 1, 0.98)]);
    const horn = sculpt(gold, spine([28, -40, 13], [42, -57, 10], [40, -72, 3], 32, 1, 0.85), 0, 4);
    const fin = sculpt(coral, spine([45, -19, 14], [59, -30, 15], [69, -42, 3], 32, 0.88));
    const crest = sculpt(coral, [[0, -52, 11, 14, 10, 0, 0.2, -2]], 0, 4);
    const ridge = sculpt(coral, spine([2, 2, 6], [22, -35, 4], [51, -32, 2.8], 32));
    const spar = sculpt(coral, spine([33, -27, 3.6], [20, -16, 3], [27, 15, 2.2], 32));
    const wing = piece(
      -6,
      -41,
      68,
      78,
      (c) => {
        const web = "M1 2Q21 -33 51 -32Q38 -11 51 2Q33 -1 27 15Q14 11 7 25Z";
        shape(c, web, ramp(c, 25, -25, 34, 23, "#ef6743", "#ffaf53", "#dd5750"));
        line(c, web, ramp(c, 0, -24, 5, 20, "#ff8853", "#ca4350"), 3.6);
        spar(c);
        ridge(c);
      },
      4
    );
    const head = sculpt(
      coral,
      [
        [0, -7, 57, 48, 49, 0, 0.08],
        [-39, 8, 21, 18, 20, 458],
        [39, 8, 21, 18, 20, 458],
        [0, 10, 46, 33, 37, 740],
      ],
      0,
      4
    );
    const back = sculpt(coral, [[0, 35, 41, 35, 39]]);
    const tummy = sculpt(cream, [[0, 44, 26, 24, 24]]);
    const foot = sculpt(coral, [[0, 0, 16, 13, 16]]);
    const hand = sculpt(coral, [[0, 0, 10, 14, 13]]);
    const muzzle = sculpt(cream, [[0, 0, 25, 15, 17, 0, 0.02]], 0, 4);
    const body = piece(
      -72,
      -63,
      144,
      140,
      (c) => {
        back(c);
        tummy(c);
        line(c, "M-17 50 Q0 57 17 50 M-14 59Q0 64 14 59", "#e390528f", 1.7);
        for (const d of [-1, 1]) {
          place(c, foot, d * 29, 58, -0.28 * d);
          dots(
            c,
            [
              [d * 31, 62, 2.1, 3, 0.2 * d],
              [d * 37, 60, 2, 2.7, 0.3 * d],
              [d * 25, 64, 2, 2.8],
            ],
            "#ffe6ac"
          );
          place(c, hand, d * 29, 38, 0.45 * d);
        }
        glow(c, 0, 32, 39, 19, "#b4463280");
        head(c);
        dots(
          c,
          [
            [0, -34, 4.7, 6.5],
            [-10, -32, 2.4, 3.4, -0.35],
            [10, -32, 2.4, 3.4, 0.35],
          ],
          "#ffda79"
        );
      },
      4
    );
    return {
      bubbles: makeBubbles({ tone: coral, ink: "#561528", count: "#5e102a", cy: 2, ny: 2 }, (c, clock) => {
        for (const d of [-1, 1]) {
          place(c, wing, d * (clock ? 35 : 15), 3, -0.05 * d, d * (clock ? 0.48 : 0.28), clock ? 0.468 : 0.34);
          place(c, horn, d * (clock ? 17 : 2), 0.5, 0, d * (clock ? 0.44 : 0.316), clock ? 0.286 : 0.24);
          place(c, fin, d * (clock ? 15 : 0), 3, 0, d * (clock ? 0.51 : 0.317), clock ? 0.337 : 0.29);
        }
        place(c, crest, 0, 2, 0, clock ? 0.29 : 0.24, clock ? 0.31 : 0.26);
        place(c, head, 0, 4, 0, clock ? 0.72 : 0.319, clock ? 0.322 : 0.275);
        if (clock)
          dots(
            c,
            [
              [0, -10.5, 1.7, 2.2],
              [-4, -9, 1, 1.4],
              [4, -9, 1, 1.4],
            ],
            "#ffe59e"
          );
      }),
      body,
      faceY: -6,
      spacing: 27,
      phones: [57, -6, 53],
      behind(c, s) {
        const t = s.t;
        pivot(c, flameTail, 56, 49, 0.06 * sin(3 * t));
        c.save();
        c.translate(102 + 0.8 * sin(3 * t), 36 + 2.5 * sin(3 * t));
        c.scale(1 + sin(8 * t) * 0.11, 1.08 + 0.11 * sin(9 * t));
        c.rotate(0.12 * sin(4 * t));
        glow(c, 0, -8, 24, 27, "#ffaf3199");
        shape(
          c,
          "M0 6C-16 4 -12 -10 -2 -23Q-2 -18 3 -13Q7 -15 8 -19Q15 2 0 6",
          ramp(c, 0, -24, 0, 6, "#ff6028", "#ff9617", "#ffda40")
        );
        shape(c, "M0 5Q-7 2 0 -11Q9 2 0 5", "#fff29a");
        c.restore();
        for (const d of [-1, 1]) {
          c.save();
          c.scale(d, 1);
          c.translate(39, 19);
          pivot(
            c,
            wing,
            3,
            5,
            0.11 * sin(t * (s.flying || s.walking ? 9 : 3.8)) + s.sleep * 0.32 + 0.14 * s.beat - 0.05,
            0.91 - 0.04 * abs(s.beat),
            0.96
          );
          c.restore();
          place(c, fin, 0, -2, 0, d, 1);
          place(c, horn, 0, 0, 0, d, 1);
        }
        crest(c);
      },
      muzzle(c) {
        muzzle(c, 0, 19);
        dots(
          c,
          [
            [-7, 12, 2, 2.1, 0.28],
            [7, 12, 2, 2.1, -0.28],
          ],
          "#b5633a"
        );
      },
    };
  }

  const featherWhite = paint("9db0d8", "eff5ff", "ffffff", "fffdfc", 0.15);
  const deepBlue = tint(paint("0e224b", "214675", "558cc5", "93ddff", 0.15), id === "pico" ? color : undefined);
  const orange = paint("d95425", "ff992c", "ffdb65", "ffdeb1", 0.21);
  function littleBill(ink: Material, w: number, h: number): Layer {
    const upper = sculpt(ink, [[0, 0, w, h, w * 0.7, 0, -0.32]], 0, 4);
    const lower = sculpt(orange, [[0, 0, w * 0.83, h, w * 0.75, 0, -0.24]], 0, 4);
    return (c, s) => {
      const open = s.joy || s.music;
      glow(c, 0, 10, w * 1.6, h * 1.9, "#8e524050");
      lower(c, 0, open ? 13 : 8.5);
      if (open) oval(c, 0, 9, w * 0.78, 4.5, "#963d28");
      upper(c, 0, 5.5);
    };
  }
  function penguinModel(): Model {
    const coat = sculpt(deepBlue, [[0, 2, 59, 66, 57, 0, 0.16]], 0, 4);
    const down = sculpt(
      featherWhite,
      [
        [-21, -7, 28, 35, 31],
        [21, -7, 28, 35, 31, 420],
        [0, 18, 47, 42, 46, 900, 0.04],
      ],
      0,
      4
    );
    const tuft = sculpt(deepBlue, spine([-2, -53, 10], [3, -70, 7], [17, -71, 2.6]));
    const wing = sculpt(deepBlue, spine([0, 0, 13.5], [15, 9, 12], [21, 29, 6], 28, 1.04));
    const foot = sculpt(orange, [
      [0, 0, 18, 10, 15],
      [-10, 2, 8, 8, 8, 70],
      [9, 3, 8, 8, 8, 70],
    ]);
    const body = piece(
      -67,
      -73,
      134,
      150,
      (c) => {
        coat(c);
        down(c);
      },
      4
    );
    return {
      bubbles: makeBubbles(
        { tone: deepBlue, ink: "#163757", count: "#9f2247", cy: 1.4, ny: 1.8, dotX: -7 },
        (c, clock) => {
          for (const d of [-1, 1]) {
            place(c, wing, d * (clock ? 41 : 15.4), 1, d * 0.03, d * (clock ? 0.5 : 0.33), clock ? 0.37 : 0.33);
            place(
              c,
              foot,
              d * (clock ? 23 : 8),
              clock ? 15.6 : 14,
              -0.08 * d,
              d * (clock ? 0.51 : 0.312),
              clock ? 0.322 : 0.24
            );
          }
          place(c, tuft, 0, 1, 0, clock ? 0.36 : 0.245, clock ? 0.3 : 0.247);
          place(c, coat, 0, -0.5, 0, clock ? 0.794 : 0.312, clock ? 0.263 : 0.224);
          place(c, down, 0, 1, 0, clock ? 0.792 : 0.303, clock ? 0.228 : 0.209);
        }
      ),
      body,
      faceY: -7,
      spacing: 23,
      phones: [57, -10, 55],
      mouth: littleBill(gold, 10.5, 6.1),
      sway: 0.05,
      behind(c, s) {
        const march = sin(s.t * (s.walking ? 7 : 3.1)) * (1 - s.sleep);
        pivot(c, tuft, 0, -54, 0.12 * march);
        for (const d of [-1, 1]) {
          place(c, wing, 51 * d, 5, d * (0.04 + 0.14 * march - 0.55 * s.joy - 0.29 * s.beat), d, 1);
          place(c, foot, d * 25, 62 + d * march * 3.5, -0.14 * d, d, 1);
        }
      },
    };
  }
  const frost = tint(paint("849ad2", "d4e7ff", "ffffff", "effaff", 0.22), id === "yuki" ? color : undefined);
  const blueSilk = paint("2c63c9", "549ffa", "a1ddff", "99eeff", 0.21);
  function foxModel(): Model {
    const tailBase = sculpt(frost, spine([22, 39, 17], [93, 57, 39], [88, -26, 3], 48, 0.99));
    const tail = piece(0, -40, 118, 125, (c) => {
      tailBase(c);
      c.globalCompositeOperation = "source-atop";
      shape(c, "M62 4L78 13L75 4L87 10L86 1L97 7L107 -35H57Z", ramp(c, 65, -25, 90, 15, "#ffffff", "#fdfdff", "#cee7ff"));
    });
    const outer = sculpt(frost, spine([35, -24, 23], [48, -43, 21], [45, -75, 5.3], 32, 1, 1));
    const inner = sculpt(ear, spine([37, -34, 13], [45, -48, 11], [44, -63, 3]));
    const earPart = piece(8, -85, 66, 90, (c) => {
      outer(c);
      inner(c);
    });
    const ruff = sculpt(featherWhite, [
      [0, 38, 37, 30, 29],
      [0, 45, 19, 24, 16, 315],
    ]);
    const scarf = sculpt(blueSilk, [[0, 36, 43, 12, 25]], 0, 4);
    const end = sculpt(blueSilk, spine([-22, 36, 11], [-21, 57, 10], [-40, 63, 6]));
    const face = sculpt(
      frost,
      [
        [0, -7, 56, 46, 47],
        [-42, 8, 19, 20, 19, 420],
        [42, 8, 19, 20, 19, 420],
      ],
      0,
      4
    );
    const fluff = sculpt(
      featherWhite,
      [
        [-36, 15, 27, 16, 23, 0, -0.25, 4],
        [36, 15, 27, 16, 23, 380, -0.25, -4],
        [0, 19, 35, 20, 32, 380],
      ],
      0,
      4
    );
    const paw = sculpt(frost, [[0, 0, 13, 10, 12]]);
    const body = piece(
      -76,
      -62,
      152,
      142,
      (c) => {
        ruff(c);
        for (const d of [-1, 1]) place(c, paw, 23 * d, 60, -d * 0.12);
        end(c);
        scarf(c);
        line(c, "M-38 58l7 9M-34 55l8 9", "#c2f3ff", 1.9);
        glow(c, 0, 32, 46, 17, "#27498770");
        face(c);
        fluff(c);
        for (const d of [-1, 1]) {
          oval(c, 26 * d, -17, 6, 2.1, "#99acd7", 0.29 * d);
          oval(c, 24 * d, 64, 1.2, 3, "#95abdb8c");
          oval(c, 19 * d, 64, 1.2, 3, "#95abdb8c");
        }
      },
      4
    );
    return {
      bubbles: makeBubbles({ tone: frost, ink: "#22406c", count: "#a01b52", cy: 1, ny: 1 }, (c, clock) => {
        for (const d of [-1, 1]) {
          place(c, earPart, d * (clock ? 18 : 1), 3, d * 0.26, d * (clock ? 0.365 : 0.272), clock ? 0.342 : 0.294);
        }
        place(c, scarf, 0, clock ? 3 : 3.5, 0, clock ? 0.795 : 0.356, clock ? 0.32 : 0.26);
        place(c, end, clock ? -11 : -3, 3, 0.1, clock ? 0.48 : 0.237, clock ? 0.26 : 0.219);
        place(c, face, 0, 1, 0, clock ? 0.73 : 0.327, clock ? 0.306 : 0.25);
        place(c, fluff, 0, 2, 0, clock ? 0.76 : 0.345, clock ? 0.324 : 0.29);
      }),
      body,
      faceY: -3,
      spacing: 24,
      phones: [55, -7, 51],
      behind(c, s) {
        if (!s.sleep) pivot(c, tail, 43, 43, 0.14 * sin(s.t * 2) + s.beat * 0.1);
        for (const d of [-1, 1]) {
          c.save();
          c.scale(d, 1);
          pivot(
            c,
            earPart,
            37,
            -30,
            0.18 + 0.045 * sin(s.t * 2.5 + d) + s.sleep * 0.33 + Number(s.error) * 0.38 + s.blink * 0.16
          );
          c.restore();
        }
      },
      extra(c, s) {
        if (s.sleep) {
          c.save();
          c.translate(64, 22);
          c.rotate(-0.34);
          c.scale(-1, 1);
          tail(c, -37, -16);
          c.restore();
        }
      },
      mouth(c, s) {
        shape(c, "M-5 3Q-5 0 0 0Q5 0 5 3Q5 5 0 8Q-5 5 -5 3", ramp(c, 0, 0, 1, 8, "#435786", "#132649"));
        oval(c, -1.5, 2.4, 1.4, 0.67, "#aebcde");
        if (s.joy || s.music) shape(c, "M-5 10Q0 23 5 10L0 7Z", "#fd8493");
        line(c, "M0 7Q-3 14 -9 9M0 7Q3 14 9 9", "#1d3157", 2.3);
      },
    };
  }
  const young = tint(paint("3d9d65", "94e374", "edffac", "c5ffc7", 0.24), id === "sprout" ? color : undefined);
  const foliage = paint("14825c", "4fc45f", "b9f668", "cdffbd", 0.23);
  const clay = paint("b14c41", "ed8152", "ffbd85", "ffcc99", 0.12);
  function sproutModel(): Model {
    const head = sculpt(young, [[0, -3, 53, 41, 44, 0, 0.12]], 0, 4);
    const pot = sculpt(clay, [[0, 31, 47, 40, 40, 0, -0.23]], 0, 4);
    const band = sculpt(clay, [[0, 33, 54, 12, 37]], 0, 4);
    const base = piece(
      -62,
      16,
      124,
      62,
      (c) => {
        c.beginPath();
        c.moveTo(-51, 29);
        c.lineTo(51, 29);
        c.lineTo(39, 62);
        c.bezierCurveTo(37, 75, -37, 75, -39, 62);
        c.closePath();
        c.clip();
        c.fillStyle = ramp(c, -45, 35, 46, 45, "#da6337", "#ffa773", "#ed8350", "#c7553b");
        c.fillRect(-60, 25, 120, 55);
        c.globalAlpha = 0.18;
        pot(c);
        c.globalAlpha = 1;
        glow(c, 0, 37, 80, 17, "#7b3622bd");
        for (let i = 0; i < 5; i++) {
          const a = (TAU * i) / 5;
          oval(c, sin(a) * 5.1, 57 - cos(a) * 5.1, 3.1, 3.8, "#fff7d8", a);
        }
        oval(c, 0, 57, 3.4, 3.4, "#ffc242");
      },
      4
    );
    const body = piece(
      -65,
      -54,
      130,
      132,
      (c) => {
        base(c);
        band(c);
        oval(c, 0, 28, 49, 7, "#884526");
        head(c);
        glow(c, 0, -41, 10, 4, "#197f4750");
        dots(
          c,
          [
            [-29, -26, 5.3, 2.7, -0.48],
            [-37, -18, 2.3],
          ],
          "#ffffffad"
        );
      },
      4
    );
    const hand = sculpt(young, [[0, 0, 10, 9, 10]]);
    const leaf = (material: Material) => {
      const front = sculpt(material, spine([1, 0, 3], [24, -25, 29], [50, -22, 2], 45, 0.89));
      return piece(
        -4,
        -47,
        62,
        56,
        (c) => {
          front(c);
          line(c, "M2 0Q19 -19 39 -20", "#e8ffb58c", 2);
        },
        4
      );
    };
    const big = leaf(foliage),
      small = leaf(young);
    return {
      bubbles: makeBubbles({ tone: young, ink: "#16482d", count: "#553041", cy: 1, ny: 1.5, dotX: -22 }, (c, clock) => {
        const y = clock ? -10.5 : -9.2;
        place(c, big, 0, y, 0, clock ? 0.425 : 0.295, clock ? 0.364 : 0.276);
        place(c, small, 0, y, 0.04, clock ? -0.365 : -0.25, clock ? 0.307 : 0.243);
        const w = clock ? 36 : 16;
        const bottom = clock ? 18.5 : 16.8;
        const potInk = ramp(c, -w, 8, w, 14, "#ce5332", "#ffac73", "#ec7842", "#c14f34");
        shape(
          c,
          "M-" +
            w +
            " 11H" +
            w +
            "L" +
            w * 0.87 +
            " " +
            (bottom - 3) +
            "Q" +
            w * 0.86 +
            " " +
            (bottom + 2) +
            " 0 " +
            bottom +
            "Q-" +
            w * 0.86 +
            " " +
            (bottom + 2) +
            " -" +
            w * 0.87 +
            " " +
            (bottom - 3) +
            "Z",
          potInk
        );
        place(c, band, 0, 5, 0, clock ? 0.744 : 0.324, clock ? 0.228 : 0.2);
        place(c, head, 0, 1.7, 0, clock ? 0.808 : 0.352, clock ? 0.303 : 0.285);
        for (const d of [-1, 1])
          place(c, hand, d * (clock ? 34.5 : 15), 10, -0.26 * d, d * (clock ? 0.42 : 0.29), clock ? 0.4 : 0.29);
        oval(c, clock ? -26 : -10, -5.5, clock ? 4.7 : 2.3, 1.45, "#ffffff90", -0.3);
        if (clock) {
          for (let i = 0; i < 5; i++)
            oval(c, sin((i * TAU) / 5) * 2, 15.7 - cos((i * TAU) / 5) * 2, 1.3, 1.42, "#fff3d4");
          oval(c, 0, 15.7, 1.26, 1.26, "#ffbf27");
        }
      }),
      body,
      faceY: -1,
      spacing: 22,
      phones: [51, -1, 46],
      behind(c, s) {
        const wave = 0.11 * sin(2.65 * s.t) + 0.11 * s.beat;
        line(c, "M0 -35Q-1 -47 3 -54", "#29974f", 5.2);
        const size = 0.84 + s.growth * 0.3;
        place(c, big, 1, -48, wave - 0.12, size, size);
        if (s.growth >= 0.95) {
          for (let i = 0; i < 5; i++) oval(c, 8 * sin((i * TAU) / 5), -62 + 8 * cos((i * TAU) / 5), 6, 6, "#fff2f4");
          oval(c, 0, -62, 6, 6, "#ffc345");
        }
        place(c, small, 1, -47, wave + 0.02, -0.87, 0.82);
      },
      extra(c, s) {
        for (const d of [-1, 1]) place(c, hand, d * 36, 26 + d * s.beat * 4, -0.24 * d, 1, 1);
      },
    };
  }

  function planetModel(): Model {
    const amber = tint(paint("c75b64", "ffa466", "ffed9f", "ffd5a8", 0.18), color);
    const globe = sculpt(amber, [[0, 0, 59, 59, 59]], 0, 4);
    const body = piece(
      -65,
      -65,
      130,
      130,
      (c) => {
        globe(c);
        c.globalCompositeOperation = "source-atop";
        line(c, "M-53 -42Q-15 -19 54 -50", "#ff8a526e", 9);
        line(c, "M-56 -35Q-15 -12 54 -43", "#fff3b7a3", 3);
        line(c, "M-62 8Q-23 33 66 7", "#ff6b5766", 6);
        line(c, "M-62 24Q-14 45 64 21", "#ffd8a37a", 8);
        line(c, "M-64 30Q-13 53 64 27", "#ffd8a386", 3);
        oval(c, -28, -40, 8, 3, "#fff4cfa1", -0.48);
      },
      4
    );
    const moon = sculpt(uv, [[0, 0, 12.8, 12.8, 13]], 0, 4);
    const satellite = piece(-18, -18, 36, 36, (c) => {
      moon(c);
      dots(
        c,
        [
          [-6, -3, 3.1],
          [3, -7, 1.9],
          [3, 4, 3.3],
        ],
        "#7758b967"
      );
    });
    function ring(c: Context, front: boolean, s: Expression) {
      c.save();
      c.rotate(-0.32 + 0.052 * sin(s.t * 1.55));
      for (const [radius, ink, w] of [
        [90, ramp(c, -72, 12, 76, 25, "#cf63a7", "#fe99ba", "#f8b3ce", "#dc78b3", "#b95999"), 12.5],
        [90, ramp(c, -89, 10, 83, 25, "#ffaad8", "#ffefdb", "#fff6cf", "#ffccbf", "#ff96bb"), 7.5],
        [102, "#f7b671", 2.3],
      ] as const) {
        c.beginPath();
        c.ellipse(0, 0, radius, radius * 0.397, 0, front ? 0 : PI, front ? PI : TAU);
        c.lineWidth = w;
        c.strokeStyle = ink;
        c.stroke();
      }
      c.restore();
    }
    function orbit(c: Context, s: Expression, front: boolean) {
      const phase = s.t * (s.working ? 2.4 : 0.81) + 0.62;
      if (sin(phase) >= 0 !== front) return;
      const x = 86 * cos(phase),
        y = 64 * sin(phase);
      const k = 0.77 + 0.16 * sin(phase);
      place(c, satellite, x * 0.94 + y * 0.34, y * 0.94 - x * 0.34, s.t * 0.2, k, k);
    }
    return {
      bubbles: makeBubbles({ tone: amber, ink: "#551f34", count: "#6e1533", cy: 0, ny: 0, dotX: -9 }, (c, clock) => {
        const tilt = clock ? -0.093 : -0.225;
        function band(front: boolean) {
          c.save();
          c.rotate(tilt);
          for (const [ink, w] of [
            ["#de70a6", clock ? 5.5 : 3.6],
            ["#ffe6ab", clock ? 3 : 1.9],
          ] as const) {
            c.beginPath();
            c.ellipse(0, 0, clock ? 59 : 26, clock ? 14.4 : 11, 0, front ? 0 : PI, front ? PI : TAU);
            c.lineWidth = w;
            c.strokeStyle = ink;
            c.stroke();
          }
          c.restore();
        }
        band(false);
        place(c, body, 0, 0, 0, clock ? 0.761 : 0.296, clock ? 0.32 : 0.249);
        band(true);
        place(c, satellite, clock ? 42 : 18, clock ? -13 : -11, 0, clock ? 0.315 : 0.199, clock ? 0.315 : 0.199);
      }),
      body,
      faceY: -4,
      spacing: 24,
      phones: [57, -6, 54],
      behind(c, s) {
        glow(c, 0, 0, 94, 80, s.night ? "#ffa06675" : "#ffb6723d");
        ring(c, false, s);
        orbit(c, s, false);
      },
      extra(c, s) {
        ring(c, true, s);
        orbit(c, s, true);
        star(c, -69, -30, 6 + sin(s.t * 2), "#fffdf3");
        star(c, 68, 48, 5 + sin(s.t * 2 + 1), "#fffdf3");
      },
    };
  }

  const pink = tint(paint("be336f", "ff71a0", "ffbfcd", "ffdbe2", 0.31), id === "inky" ? color : undefined);
  function octopusModel(): Model {
    const dome = sculpt(pink, [[0, -12, 58, 54, 56, 0, 0.015]], 0, 4);
    const body = piece(
      -62,
      -73,
      124,
      128,
      (c) => {
        dome(c);
        dots(
          c,
          [
            [-28, -49, 9, 4, -0.59],
            [-39, -38, 3.1],
            [31, -39, 4.4],
            [40, -31, 2.5],
          ],
          "#ffe4ece0"
        );
        dots(
          c,
          [
            [-45, 8, 2.4],
            [43, 10, 2.4],
            [-40, 13, 1.7],
            [38, 15, 1.8],
          ],
          "#ffdfbfdb"
        );
      },
      4
    );
    const wave = sculpt(pink, [
      ...spine([0, 0, 14], [15, 25, 13], [34, 17, 10]),
      ...spine([34, 17, 10], [48, 11, 9], [40, -1, 6]),
    ]);
    const curl = piece(-15, -16, 71, 49, (c) => {
      wave(c);
      dots(
        c,
        [
          [22, 23, 3.6, 2.5, 0.22],
          [33, 21, 3.3, 2.2, -0.5],
          [41, 15, 2.45, 1.9, -0.84],
        ],
        "#ffdbd3"
      );
    });
    const middle = sculpt(pink, spine([0, 0, 13], [5, 24, 12], [26, 23, 8]));
    const front = sculpt(pink, spine([0, 0, 13], [-9, 23, 13], [3, 29, 8.8]));
    const raspberry = paint("a63070", "ed5483", "ff98a9", "ff96c5", 0.22);
    const back = sculpt(raspberry, spine([0, 0, 12], [6, 21, 10], [13, 31, 7.3]));
    return {
      bubbles: makeBubbles({ tone: pink, ink: "#520d3a", count: "#5d0934", cy: -1, ny: -1 }, (c, clock) => {
        for (const d of [-1, 1]) {
          place(c, curl, d * (clock ? 37 : 14), 1, -0.2 * d, d * (clock ? 0.51 : 0.29), clock ? 0.51 : 0.357);
          place(c, back, d * (clock ? 22 : 8), 4, 0.08 * d, d * (clock ? 0.52 : 0.26), clock ? 0.35 : 0.29);
          place(c, middle, d * (clock ? 31 : 12), 4, 0.15 * d, d * (clock ? 0.48 : 0.28), clock ? 0.36 : 0.28);
          place(c, front, d * (clock ? 9 : 4), 4, 0.04 * d, d * (clock ? 0.614 : 0.326), clock ? 0.39 : 0.32);
        }
        place(c, body, 0, 1, 0, clock ? 0.74 : 0.308, clock ? 0.267 : 0.235);
      }),
      body,
      faceY: -9,
      spacing: 25,
      phones: [56, -12, 56],
      behind(c, s) {
        for (const d of [-1, 1]) {
          const wave = sin(s.t * 2.6 + d * 1.2);
          place(c, back, 21 * d, 28, -0.08 * d * wave, d, 1 + 0.05 * wave);
          place(c, curl, 42 * d, 11, d * (-0.14 + 0.23 * wave - 0.32 * s.joy + s.beat * 0.25), d, 1);
          place(c, middle, 33 * d, 25, d * (0.045 + 0.16 * wave + s.beat * 0.11), d, 1);
          place(c, front, 12 * d, 32, d * (0.03 - 0.11 * wave), d, 1 + 0.05 * wave);
        }
      },
    };
  }

  function robotModel(): Model {
    const ceramic = tint(paint("7796c9", "dcecff", "ffffff", "defbff", 0.32), color);
    const screen = paint("09152a", "112642", "304868", "75dcea", 0.08);
    const casing = sculpt(ceramic, [[0, -13, 60, 44, 38, 0, 0, 0, 3.4]], 0, 4);
    const glass = sculpt(screen, [[0, -12, 49, 32, 22, 0, 0, 0, 3.3]], 0, 4);
    const headphone = sculpt(blueSilk, [[0, 0, 11, 19, 11, 0, 0, 0, 3.2]]);
    const ball = sculpt(gold, [[0, 0, 8, 8, 8]]);
    const joint = sculpt(rubber, [[0, 0, 10, 9, 10]]);
    const hand = sculpt(ceramic, [[0, 0, 9, 14, 10]]);
    const torso = sculpt(ceramic, [[0, 41, 29, 21, 23, 0, 0, 0, 3.4]]);
    const shoe = sculpt(blueSilk, [[0, 0, 12, 9, 13, 0, 0, 0, 3]]);
    const body = piece(
      -77,
      -66,
      154,
      145,
      (c) => {
        for (const d of [-1, 1]) {
          headphone(c, 57 * d, -12);
          shoe(c, 15 * d, 62);
        }
        torso(c);
        glow(c, 0, 29, 36, 17, "#5475b2b0");
        oval(c, 0, 44, 12, 11, "#b8cef0");
        oval(c, 0, 45, 11, 10, "#254777");
        heart(c, 0, 46, 0.66);
        casing(c);
        glass(c);
        shape(c, "M-41 -29Q-33 -43 -2 -40Q-29 -36 -41 -29", "#a8dcff5c");
      },
      4
    );
    return {
      bubbles: makeBubbles({ tone: blueSilk, ink: "#86fff5", count: "#90fff5", cy: 3, ny: 2.6, dotX: 13 }, (c, clock) => {
        line(c, "M0 -9V-17", "#5879a7", 1.9);
        place(c, ball, 0, clock ? -18.2 : -14.8, 0, clock ? 0.38 : 0.317, clock ? 0.38 : 0.317);
        for (const d of [-1, 1])
          place(c, headphone, d * (clock ? 46 : 19), 3, 0, d * (clock ? 0.623 : 0.414), clock ? 0.524 : 0.45);
        place(c, casing, 0, clock ? 8 : 6.6, 0, clock ? 0.786 : 0.32, clock ? 0.352 : 0.304);
        place(c, glass, 0, clock ? 7.5 : 6.1, 0, clock ? 0.797 : 0.317, clock ? 0.371 : 0.315);
      }),
      body,
      faceY: -12,
      spacing: 22,
      phones: [61, -12, 47],
      behind(c, s) {
        const x = sin(s.t * 2.8) * 4 + s.beat * 4;
        line(c, "M0 -51L" + x + " -71", "#4f73b6", 4.5);
        glow(c, x, -71, 17, 17, "#ffd74cbd");
        ball(c, x, -71);
        for (const d of [-1, 1]) {
          joint(c, d * 30, 33);
          const a = d * (0.48 + 0.19 * cos(s.t * 3 + d) + 0.42 * s.beat + 0.99 * s.joy);
          place(c, hand, 30 * d + sin(a) * 16, 33 + cos(a) * 16, -a);
        }
      },
      display(c, s) {
        if (s.alert || s.error || s.working) {
          c.fillStyle = s.error ? "#ff94aa" : "#7dfff8";
          c.textAlign = "center";
          c.font = "bold 31px monospace";
          c.fillText(s.error ? "!" : s.alert ? "?" : "...", 0, 9);
          return;
        }
        const light = s.sleep ? "#7ebcff" : iris(options) ?? "#7dfff8";
        c.save();
        for (const d of [-1, 1]) {
          glow(c, 24 * d, 10, 10, 5, "#ff6dbdc4");
          c.save();
          c.translate(21 * d, 0);
          glow(c, 0, 0, 15, 16, "#37d9ff52");
          if (s.sleep) line(c, "M-6 0Q0 5 6 0", light, 3.6);
          else if (s.music || s.joy) line(c, "M-6 1L0 -5L6 1", light, 3.6);
          else line(c, "M0 " + -5 * (1 - s.blink) + "V" + 5 * (1 - s.blink), light, 6.9);
          c.restore();
        }
        if (s.music) {
          for (let i = -2; i <= 2; i++) {
            const h = 3.5 + 2 * sin(9 * s.t + i * 2.1);
            line(c, "M" + i * 4 + " " + (7 - h) + "v" + 2 * h, light, 2.3);
          }
        } else line(c, s.sleep ? "M-4 7H4" : "M-6 4Q0 12 6 4", light, 3);
        c.restore();
      },
    };
  }

  function sparrowModel(): Model {
    const tan = tint(paint("a55939", "e9a266", "ffdf9f", "ffdeae", 0.18), color);
    const chestnut = paint("62372d", "a06239", "e7a466", "ffd09b", 0.13);
    const vanilla = paint("de985f", "ffeac0", "fff9ec", "fff5ef", 0.13);
    const back = sculpt(tan, [[0, 3, 63, 60, 54, 0, 0.09]], 0, 4);
    const bib = sculpt(
      vanilla,
      [
        [-24, 1, 28, 22, 25],
        [24, 1, 28, 22, 25, 300],
        [0, 23, 49, 39, 46, 660],
      ],
      0,
      4
    );
    const wing = sculpt(
      chestnut,
      [
        ...spine([0, 1, 15], [18, 9, 14], [27, -6, 5.8]),
        ...spine([4, 10, 12], [10, 28, 9], [25, 10, 6]),
        ...spine([0, 14, 13], [0, 32, 8], [16, 28, 5]),
      ],
      0,
      3
    );
    const feathers = piece(-22, -20, 62, 64, (c) => {
      wing(c);
      line(c, "M0 -3Q9 4 18 0M1 5Q10 12 17 9", "#f1b16fe3", 3.4);
    });
    const hair = sculpt(chestnut, [
      ...spine([-9, -44, 10], [1, -64, 10], [20, -68, 3]),
      ...spine([-8, -45, 9], [-8, -62, 7], [-1, -67, 3]),
    ]);
    const plume = sculpt(chestnut, spine([0, 0, 8], [21, 0, 13], [40, -9, 5]));
    const toes = sculpt(orange, [[0, 0, 13, 7, 12]]);
    const body = piece(
      -70,
      -75,
      140,
      154,
      (c) => {
        back(c);
        c.save();
        c.globalCompositeOperation = "source-atop";
        shape(
          c,
          "M-66 -72H66V-26Q32 -48 0 -22Q-32 -48 -66 -26Z",
          ramp(c, -22, -62, 18, -9, "#d8935b", "#b76c3d", "#73372a")
        );
        c.restore();
        bib(c);
        for (const d of [-1, 1]) {
          c.save();
          c.scale(d, 1);
          shape(
            c,
            "M14 -16 Q37 -26 59 -17 Q52 -14 43 -15 Q27 -18 14 -16",
            ramp(c, 13, -21, 56, -17, "#ffffec", "#fff4cc")
          );
          shape(c, "M31 -2 Q42 -10 60 -8 Q46 -4 43 1 Q38 5 31 -2", ramp(c, 39, -10, 46, 4, "#975635", "#d5844b"));
          dots(
            c,
            [
              [39, 12, 2.3],
              [35, 16, 1.6],
            ],
            "#e59760"
          );
          c.restore();
        }
        for (const x of [-13, 0, 13]) line(c, "M" + (x - 3.5) + " 32q3.5 5 7 0", "#efb875", 2.5);
        line(c, "M-10 39q3.5 5 7 0M3 39q3.5 5 7 0", "#efb875", 2.4);
      },
      4
    );
    return {
      bubbles: makeBubbles({ tone: tan, ink: "#592c1b", count: "#89203a", cy: 3, ny: 2, dotX: -7 }, (c, clock) => {
        for (const d of [-1, 1]) {
          place(
            c,
            toes,
            d * (clock ? 19 : 7.5),
            clock ? 16 : 14,
            0.07 * d,
            d * (clock ? 0.491 : 0.32),
            clock ? 0.357 : 0.27
          );
          place(c, feathers, d * (clock ? 40 : 16), -1, d * 0.32, d * (clock ? 0.54 : 0.317), clock ? 0.47 : 0.34);
        }
        place(c, hair, 0, 1, 0, clock ? 0.33 : 0.27, clock ? 0.31 : 0.26);
        place(c, back, 0, 0, 0, clock ? 0.745 : 0.31, clock ? 0.28 : 0.24);
        c.save();
        c.beginPath();
        c.ellipse(0, 0.4, clock ? 46.8 : 19.4, clock ? 16.2 : 14, 0, 0, TAU);
        c.clip();
        const w = clock ? 52 : 22;
        shape(
          c,
          "M-" + w + " -7 Q-" + w / 2 + " -13 0 -7 Q" + w / 2 + " -13 " + w + " -7V-25H-" + w + "Z",
          ramp(c, 0, -15, 0, -7, "#cb8353", "#975027")
        );
        c.restore();
        place(c, bib, 0, 1, 0, clock ? 0.784 : 0.323, clock ? 0.234 : 0.211);
      }),
      body,
      faceY: -2,
      spacing: 24,
      phones: [60, -4, 55],
      mouth: littleBill(orange, 8.5, 6.1),
      sway: 0.028,
      behind(c, s) {
        pivot(c, hair, 0, -44, 0.085 * sin(s.t * 3));
        const wag = 0.13 * sin(3 * s.t);
        place(c, plume, 44, 34, 0.48 + wag, 1, 1);
        place(c, plume, 40, 34, 0.81 + wag, 0.9, 0.94);
        for (const d of [-1, 1]) {
          place(c, toes, d * 18, 62, d * 0.1);
          const flap = sin(s.t * (s.joy || s.music || s.alert || s.flying ? 11 : 4.7));
          place(c, feathers, d * 53, 7, d * (0.41 - 0.24 * flap + s.sleep * 0.42 - 0.62 * s.joy - 0.45 * s.beat), d, 1);
        }
      },
    };
  }
  switch (id) {
    case "blob":
      return slimeModel();
    case "noir":
      return catModel();
    case "lumi":
      return jellyModel();
    case "boo":
      return ghostModel();
    case "ember":
      return dragonModel();
    case "pico":
      return penguinModel();
    case "yuki":
      return foxModel();
    case "sprout":
      return sproutModel();
    case "orbit":
      return planetModel();
    case "inky":
      return octopusModel();
    case "byte":
      return robotModel();
    case "pip":
      return sparrowModel();

    case "cloud": {
      const cloud = renderCloud(0, options.shape as CloudShape, color, resolution);
      return { body: (c) => c.drawImage(cloud, -94, -57, 188, 114), faceY: 0, spacing: 29, phones: [76, -4, 56] };
    }
  }
  throw new Error("Unknown pet: " + id);
}
