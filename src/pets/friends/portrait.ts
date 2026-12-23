import { gesture, particles } from "../moments";
import { adorn, iris, wearsPhones } from "../accessories";
import { model, type Expression, type Model } from "./models";
import {
  type Context,
  paint,
  rubber,
  sculpt,
  oval,
  line,
  shape,
  glow,
  ramp,
  star,
  heart,
  sin,
  abs,
  clamp,
} from "./surface";
import type { PetFrame, PetOptions } from "../types";

const leather = paint("4838a5", "7566e1", "b5a4ff", "c6c6ff", 0.29);
let cup: ReturnType<typeof sculpt>, pad: ReturnType<typeof sculpt>;

function headphones(c: Context, pet: Model, front: boolean) {
  cup ??= sculpt(rubber, [[0, 0, 13.7, 20, 14]], 0, 2);
  pad ??= sculpt(leather, [[0, 0, 9, 16, 10]], 0, 2);
  const [x, y, h] = pet.phones;
  if (front) {
    for (const d of [-1, 1]) {
      c.save();
      c.translate(d * x, y);
      c.rotate(-d * 0.13);
      cup(c);
      pad(c, d * 5, -1);
      line(c, "M" + 6 * d + " -6 v9", "#91f1ff", 2.6);
      c.restore();
    }
  } else {
    let band =
      "M-" +
      x +
      " " +
      y +
      " C-" +
      (x + 4) +
      " " +
      (y - h * 1.5) +
      " " +
      (x + 4) +
      " " +
      (y - h * 1.5) +
      " " +
      x +
      " " +
      y;
    line(c, band, "#232849", 11);
    c.save();
    c.translate(0, -2);
    line(c, band, "#647197", 7);
    c.translate(0, -2);
    line(c, band, "#a5b5e1", 2);
    c.restore();
  }
}
function expression(c: Context, pet: Model, s: Expression, id: string, eye?: string) {
  if (pet.display) return pet.display(c, s);
  const cat = id === "noir",
    boo = id === "boo",
    dragon = id === "ember";
  const ink = cat ? "#f0d7ce" : "#152f59";
  const ox = pet.spacing;
  const joy = !s.alert && !s.error && (s.joy || s.music);
  const open = 1 - 0.96 * s.blink;
  for (let d of [-1, 1]) {
    const x = d * ox;
    c.save();
    c.translate(x, 0);
    glow(c, 4 * d, 11, 13, 6.8, cat ? "#ff96abcf" : "#ff7994c2");
    if (s.sleep || joy) {
      c.scale(1, s.sleep ? -1 : 1);
      line(c, "M-6 2 C-4 -5 4 -5 6 2", ink, 3.5);
    } else {
      c.scale(1, open);
      if (cat || eye) {
        oval(c, 0, 0, 8.4, 10.1, eye ?? ramp(c, 0, -9, 0, 10, "#ffe590", "#ffc466"));
        oval(c, 0, 0, 5.8, 8.3, "#131832");
      } else {
        oval(c, 0, 0.9, 5.78, 7.9, "#ffffff86");
        oval(c, 0, 0, 5.72, 7.8, ramp(c, 0, 0, 0, 8, "#0a1a36", "#42619d"));
      }
      oval(c, -1.85, -3.75, 1.72, 1.84, "#fff");
      oval(c, 2.1, 3.4, 0.68, 0.68, "#ffffffbd");
    }
    c.restore();
  }
  if (s.error) {
    line(c, "M-7 10 Q0 2 7 10", ink, 3);
    return;
  }
  if (s.alert) {
    oval(c, 0, 7, 4, 5, ink);
    return;
  }
  if (pet.mouth) return pet.mouth(c, s);
  if (dragon) {
    pet.muzzle!(c);
    c.translate(0, 15);
  }
  if (cat) {
    shape(c, "M-3.6 3Q-3 1 0 1Q6 1 3 4L0 7Z", "#f9a4aa");
    line(c, "M0 6C-1 11 -6 11 -8 8M0 6C1 11 6 11 8 8", ink, 2.1);
  } else if (joy) {
    shape(c, "M-8 2Q0 3 8 2C8 16 -8 16 -8 2", ink);
    shape(c, "M-5 9Q0 5 5 9Q0 14 -5 9", "#fd91a3");
  } else if (s.sleep) {
    line(c, "M-4 7Q0 9 4 7", ink, 2.5);
  } else if (boo) {
    oval(c, 0, 7, 5.1, 6.5, ink);
    oval(c, 0, 10.5, 2.8, 1.8, "#f990a0");
  } else {
    line(c, "M-6 3C-5.6 11 5.6 11 6 3", ink, 3);
    if (dragon) {
      shape(c, "M-10 3L-6 5L-8 10Q-10 9 -10 3M10 3L6 5L8 10Q10 9 10 3", "#fffdf3");
    }
  }
}

export interface Pose {
  t: number;
  moment?: PetFrame["moment"];
  attention?: PetFrame["attention"];
  night?: boolean;
  music?: boolean;
  beat?: number;
  dictating?: boolean;
  walking?: boolean;
  flying?: boolean;
  held?: boolean;
  landed?: number;
  speed?: number;
  x?: number;
  y?: number;
  blink?: number;
  growth?: number;
  reduced?: boolean;
  perched?: boolean;
  hover?: boolean;
}

const rhythms: Record<string, [number, number]> = {
  cloud: [1.8, 4],
  blob: [2.4, 1.8],
  noir: [1.6, 1],
  lumi: [2.1, 5],
  boo: [1.76, 5],
  ember: [2, 2.5],
  pico: [3.1, 2.6],
  yuki: [1.6, 1.5],
  sprout: [2.2, 2.8],
  orbit: [1.6, 4],
  inky: [2.3, 3.7],
  byte: [2.5, 3.4],
  pip: [3.8, 4.5],
};

export function portrait(id: string, options: PetOptions, thumbnail = false) {
  const pet = model(id, options, thumbnail);
  const eye = iris(options);
  const [tempo, lift] = rhythms[id];
  const energy = options.personality === "calm" ? 0.58 : options.personality === "playful" ? 1.38 : 1;
  function draw(c: Context, pose: Pose) {
    const still = pose.reduced,
      t = still ? 0 : pose.t * energy,
      state = pose.attention;
    const alert = state === "approval" || state === "question";
    const error = state === "error" || state === "ratelimit";
    const sleep = Number(state === "sleeping" && !pose.music && !pose.dictating);
    const joy = Number(state === "finished" || !!(pose.hover && id === "inky"));
    const music = Number(!!pose.music && !alert && !error);
    const beat = still ? 0 : music * (pose.beat ?? sin(t * (9 + tempo)));
    const walking = !!pose.walking && !still,
      flying = !!pose.flying && !still;
    const working = state === "thinking" || state === "working" || state === "searching";
    const blink = still ? 0 : pose.blink ?? clamp(1 - abs((t % 4.8) - 2.2) * 12);
    const moment = !still && !alert && !error && !sleep ? pose.moment : undefined;
    const move = moment && gesture(id, moment);
    const s = {
      t,
      sleep,
      music,
      joy: move?.joy ? 1 : joy,
      beat: beat + (move?.beat ?? 0),
      night: !!pose.night,
      blink: Math.max(blink, move?.blink ?? 0),
      working,
      error,
      alert,
      walking,
      flying,
      growth: pose.growth ?? 0,
    };
    const floating = sin(t * tempo);
    const stride = walking ? sin(t * 8) : 0;
    const squash = still ? 0 : (id === "blob" ? 0.048 : 0.011) * sin(t * 3.2) + (pose.landed ?? 0) * 0.16;
    let jump = pose.perched || sleep ? 0 : lift * floating;
    if (!still) jump += joy * abs(sin(t * 4)) * 10 + beat * 4;
    let roll = (pet.sway ?? 0) * floating + 0.075 * beat + (sleep ? -0.085 : 0);
    c.save();
    if (move) {
      c.translate(move.x, move.y);
      c.rotate(move.roll);
      c.scale(1 - move.stretch * 0.6, 1 + move.stretch);
      if (id === "boo" && moment?.kind === "habit") c.globalAlpha *= 1 - 0.6 * sin(moment.progress * Math.PI) ** 2;
    }
    if (!still && music) {
      const rhythm = sin(t * (4 + tempo));
      if (id === "pip" || id === "pico" || id === "sprout") jump += abs(rhythm) * 6;
      if (id === "orbit" || id === "boo" || id === "lumi") c.translate(8 * rhythm, 0);
      if (id === "ember" || id === "inky" || id === "noir") roll += rhythm * 0.12;
    }
    if (!still) roll += clamp((pose.speed ?? 0) / 3500, -0.22, 0.22);
    switch (id) {
      case "sprout":
      case "blob":
        jump += abs(stride) * 13;
        break;
      case "noir":
      case "yuki":
        jump += abs(stride) * 3;
        roll += stride * 0.04;
        break;
      case "pico":
        roll += 0.18 * stride;
        if (flying) roll += Math.sign(pose.speed || 1) * 0.98;
        break;
      case "boo":
        if (walking) {
          c.globalAlpha *= 0.78 + 0.2 * sin(t * 3);
          jump += floating * 6;
        }
        if (pose.landed && !still) {
          c.globalAlpha *= 1 - 0.65 * pose.landed;
          c.translate(0, 22 * pose.landed);
        }
        break;
      case "lumi":
      case "orbit":
      case "ember":
        if (walking) jump += floating * 7;
        break;
      case "byte":
        if (flying || walking) for (const x of [-23, 23]) glow(c, x, 58, 13, 27, "#70eaffed");
        break;
      case "pip":
        if (walking) jump += abs(stride) * 7;
        break;
      case "inky":
        roll += stride * 0.08;
        break;
    }
    c.translate(0, -jump + sleep * 6 + (pose.held ? 4 : 0));
    c.rotate(roll);
    c.scale(1 + 0.68 * squash - 0.024 * beat, 1 - squash + 0.04 * beat - sleep * 0.095);
    pet.behind?.(c, s);
    const phones = music || wearsPhones(options);
    if (phones) headphones(c, pet, false);
    pet.body(c);
    pet.extra?.(c, s);
    c.save();
    c.translate((pose.x ?? 0) * (pet.mouth ? 3 : 6), pet.faceY + (pose.y ?? 0) * 4);
    expression(c, pet, s, id, eye);
    if (options.markings === "stars") {
      for (const d of [-1, 1]) star(c, d * (pet.spacing + 9), 12, 5, "#fff4a5");
    } else if (options.markings === "freckles") {
      for (const d of [-1, 1])
        for (const i of [-1, 0, 1]) {
          oval(
            c,
            d * (pet.spacing + 6 + i * 5),
            12 + abs(i) * 3,
            1.7,
            1.7,
            id === "noir" || id === "byte" ? "#ffe7ba" : "#b34d57"
          );
        }
    }
    c.restore();
    if (phones) headphones(c, pet, true);
    adorn(c, options, !!pose.dictating, pet.phones[0], pet.faceY, !!phones);
    if (music && !pet.display) {
      for (let i = -2; i <= 2; i++) {
        const height = 5 + (1 + (still ? 0 : sin(t * 10 + i * 1.5))) * 4;
        line(c, `M${i * 6} 38v-${height}`, id === "noir" ? "#ffeeaf" : "#2e4369", 3.5);
      }
    }
    if (joy && id === "ember") {
      for (let i = 0; i < 6; i++) star(c, 58 + i * 9, -5 - i * 6, 4 + 2 * sin(t * 9 + i), i % 2 ? "#ffac43" : "#ffdf68");
    } else if (joy) heart(c, 70, -48, 1);
    if (sleep || alert || error) {
      c.fillStyle = error ? "#a81740" : "#293c71";
      c.font = "bold 24px system-ui";
      c.lineWidth = 4;
      c.strokeStyle = "#fff";
      c.lineJoin = "round";
      const mark = sleep ? "zZ" : error ? "!" : "?";
      c.strokeText(mark, 65, -46);
      c.fillText(mark, 65, -46);
    }
    if (id === "blob" && pose.landed && !still) {
      for (const d of [-1, 1]) oval(c, d * 90, 48 - pose.landed * 26, 5, 7, "#42d9d5");
    }
    c.restore();
    if (moment) particles(c, id, moment);
  }
  return { draw, bubbles: pet.bubbles };
}
