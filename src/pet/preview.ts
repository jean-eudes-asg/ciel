// A small fake desktop for dev/pet.html. Only this page supplies positions
// in JavaScript. The real webview gets each of these frames from Rust.
import { t } from "../i18n/i18n";
import { smooth, unit, zero, type Frame, type Gait, type Point } from "./motion";

export const small: Point = [64, 64];
export const panel: Point = [340, 420];
const seed: Point = [80, 80];
const pad = 80;

export function previewFrame(p: Point, state: Frame["state"] = "rest", size = small): Frame {
  const [w, h] = size;
  const x = Math.max(w / 2, Math.min(innerWidth - w / 2, p[0]));
  const y = Math.max(h / 2, Math.min(innerHeight - h / 2, p[1]));
  return {
    mode: "window", state, size, pad, scale: 1, centre: [x, y],
    offset: [x - w / 2 - pad, y - h / 2 - pad],
    edge: [x === w / 2 ? -1 : x === innerWidth - w / 2 ? 1 : 0, y === h / 2 ? -1 : y === innerHeight - h / 2 ? 1 : 0],
    part: null, progress: 0, impact: 0, velocity: zero, hit: zero,
  };
}

type Sample = (ms: number) => Frame | null;

interface Preview {
  label: string;
  sample: Sample;
  duration: number;
  scene?: "floor" | "down" | "up" | "dock" | "call" | "water";
}

export function previews(): Preview[] {
  const middle: Point = [innerWidth / 2, innerHeight / 2];
  const neck: Point = [middle[0], 64];
  const left: Point = [32, middle[1]];
  const right: Point = [innerWidth - 32, middle[1]];
  const mix = (a: Point, b: Point, p: number): Point => [a[0] + (b[0] - a[0]) * p, a[1] + (b[1] - a[1]) * p];
  const birth: Sample = (ms) => {
    if (ms < 320) return { ...previewFrame(neck, "arriving", seed), part: "bud", progress: ms / 320 };
    if (ms < 736) {
      const p = (ms - 320) / 416;
      const fall = 1 - (1 + 7 * p) * Math.exp(-7 * p);
      return { ...previewFrame(mix(neck, middle, fall), "arriving", seed), part: "fall", progress: p };
    }
    if (ms < 1088) return { ...previewFrame(middle, "arriving"), part: "open", progress: (ms - 736) / 352 };
    return previewFrame(middle);
  };
  const carry: Sample = (ms) => {
    if (ms < 240) return previewFrame(left);
    const p = unit((ms - 240) / 1350);
    const [x, y] = mix(left, middle, smooth(p) + 0.57 * Math.sin(p * Math.PI));
    const height = Math.min(85, middle[1] - 36);
    return previewFrame([x, y + height * Math.sin(2 * Math.PI * p)], ms < 2580 ? "carried" : "rest");
  };
  const toss: Sample = (ms) => {
    if (ms >= 450) return previewFrame(right);
    const p = ms / 450;
    const [x, y] = mix(left, right, p);
    return previewFrame([x, y - 66 * Math.sin(p * Math.PI)], "thrown");
  };
  const flick: Sample = (ms) => {
    const p = unit(ms / 580);
    const end = mix(middle, right, 0.54);
    const start = mix(left, middle, 0.46);
    const frame = previewFrame(mix(start, end, 1 - (1 - p) ** 5), ms < 580 ? "thrown" : "rest");
    // Keep the release fast enough to shed droplets even in a narrow tab.
    frame.velocity = [2800 * (1 - p) ** 4, 0];
    return frame;
  };
  const home: Sample = (ms) => {
    if (ms < 192) return { ...previewFrame(middle, "home"), part: "fold", progress: ms / 192 };
    if (ms < 576) {
      const p = (ms - 192) / 384;
      return { ...previewFrame(mix(middle, neck, smooth(p)), "home", seed), part: "pull", progress: p };
    }
    if (ms <= 1152) return { ...previewFrame(neck, "home", seed), part: "sip", progress: (ms - 576) / 576 };
    return null;
  };
  const ground = innerHeight - 26 - small[1] / 2;
  const floor: Point = [0, 1], wall: Point = [1, 0];
  const from: Point = [42, ground], end: Point = [innerWidth - 32, ground];
  function move(at: Point, edge: Point, distance: number, patch: Partial<Gait> = {}): Frame {
    const stride = patch.stride ?? 34;
    const gait: Gait = {
      kind: "walk", edge, next: edge, direction: 1, tiptoe: false, stride,
      phase: (distance / (2 * stride)) % 1, progress: 0, ...patch,
    };
    return { ...previewFrame(at, gait.kind === "paddle" ? "paddling" : "walking"), edge, gait };
  }
  function rest(at: Point, edge: Point, splash = false): Frame {
    return { ...previewFrame(at), edge, splash, impact: splash ? 0.4 : 0 };
  }
  const walk = (call: boolean): Sample => (ms) => {
    const progress = unit(ms / 1880);
    const stride = call ? 16 + 18 * progress : 34;
    const at = mix(from, end, call ? progress * (0.62 + 0.38 * progress) : progress);
    if (progress === 1) return rest(at, floor, call);
    const phase = call ? (progress * (end[0] - from[0]) / 50) % 1 : undefined;
    return move(at, floor, at[0] - from[0], phase === undefined ? {} : { stride, phase });
  };
  const turn: Sample = (ms) => {
    const start: Point = [middle[0], ground];
    if (ms < 900) {
      const at = mix(start, end, ms / 900);
      return move(at, floor, at[0] - start[0]);
    }
    if (ms < 1350) return move(end, floor, 0, { kind: "turn", next: wall, progress: (ms - 900) / 450 });
    const at = mix(end, [end[0], Math.max(32, ground - 200)], unit((ms - 1350) / 750));
    return ms < 2100 ? move(at, wall, ground - at[1]) : rest(at, wall);
  };
  const hop = (up: boolean): Sample => (ms) => {
    const a: Point = [middle[0] - 32, ground - (up ? 0 : 92)];
    const b: Point = [middle[0] + 32, ground - (up ? 92 : 0)];
    if (ms < 580) {
      const at = mix([from[0], a[1]], a, ms / 580);
      return move(at, floor, at[0] - from[0]);
    }
    if (ms < 1370) {
      const p = (ms - 580) / 790;
      const u = up ? unit((p - 0.38) / 0.62) : unit(p / 0.65);
      const v = up ? unit((p - 0.16) / 0.22) : unit((p - 0.65) / 0.35);
      const arc = Math.sin(Math.PI * unit((p - 0.16) / 0.84));
      const at: Point = [mix(a, b, u)[0], mix(a, b, v)[1] - 42 * arc];
      return move(at, zero, 0, { kind: up ? "up" : "down", ledge: b, progress: p, edge: floor });
    }
    const at = mix(b, [end[0], b[1]], unit((ms - 1370) / 680));
    return ms < 2050 ? move(at, floor, at[0] - b[0]) : rest(at, floor);
  };
  const paddle: Sample = (ms) => {
    const at = mix([72, middle[1] + 55], [innerWidth - 72, middle[1] - 55], unit(ms / 1700));
    return ms < 1700 ? move(at, zero, ms * 0.45, { kind: "paddle" }) : rest(at, zero);
  };
  const aside = (back: boolean): Sample => (ms) => {
    const a: Point = [Math.max(32, middle[0] - 50), ground];
    const b: Point = [Math.min(end[0], a[0] + 100), ground];
    const start = back ? b : a;
    const at = mix(start, back ? a : b, unit(ms / 880));
    return ms < 880 ? move(at, floor, Math.abs(at[0] - start[0]), { tiptoe: true, stride: 21, direction: back ? -1 : 1 }) : rest(at, floor);
  };
  const sit: Sample = () => previewFrame([middle[0], innerHeight - 92], "sitting");
  return [
    { label: t("Birth"), sample: birth, duration: 1088 },
    { label: t("Carry"), sample: carry, duration: 2580, scene: "water" },
    { label: t("Throw"), sample: toss, duration: 450, scene: "water" },
    { label: t("Flick"), sample: flick, duration: 580, scene: "water" },
    { label: t("Go home"), sample: home, duration: 1168 },
    { label: t("Walk"), sample: walk(false), duration: 1880, scene: "floor" },
    { label: t("Turn corner"), sample: turn, duration: 2100, scene: "floor" },
    { label: t("Hop down"), sample: hop(false), duration: 2050, scene: "down" },
    { label: t("Climb up"), sample: hop(true), duration: 2050, scene: "up" },
    { label: t("Paddle"), sample: paddle, duration: 1700, scene: "water" },
    { label: t("Come here"), sample: walk(true), duration: 1880, scene: "call" },
    { label: t("Excuse me (Alt down)"), sample: aside(false), duration: 880, scene: "floor" },
    { label: t("Return (Alt up)"), sample: aside(true), duration: 880, scene: "floor" },
    { label: t("Sit on dock"), sample: sit, duration: 0, scene: "dock" },
  ];
}

export const panelLabel = () => t("Open or close the panel");

export function poseControls() {
  return [
    ["Idle", t("Idle")], ["Waiting for approval", t("Waiting for approval")], ["Foot tap", t("Foot tap")],
    ["Asking", t("Asking")], ["Working", t("Working")], ["Rate limited", t("Rate limited")],
    ["Sleeping", t("Sleeping")], ["Play", t("Play")], ["Pause", t("Pause")], ["Stop", t("Stop")],
    ["Microphone", t("Microphone")], ["Socks", t("Socks")], ["Finished pearl", t("Finished pearl")],
    ["Heavy luggage", t("Heavy luggage")], ["Painted toes", t("Painted toes")],
    ["Copy", t("Copy")],
  ];
}
