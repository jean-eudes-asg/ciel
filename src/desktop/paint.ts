import { language, N_, t } from "../i18n/i18n";
import { context, makeCanvas } from "../sky/canvas";
import { moonPhase } from "../sky/sun";
import {
  box, photoBox, source, timeLeft, widgets, zoneNames,
  type DesktopFrame, type DesktopSpan, type Layout, type ScreenRect, type Widget,
} from "./layout";
import {
  apricot, circle, cloud, display, dust, font, glow, hm, line, mint, moon, navy, pad, pill, ring, shape, star,
  stroke, sun, tau, text, wash, white, type Colors, type Ctx,
} from "./art";
import { foothills } from "./landscape";
import { motionLayers, still, type Detail } from "./motion";
import { SKY_HEIGHT, weather, weatherArt } from "./weather";

export const sounds = [N_("Soft rain"), N_("Deep space"), N_("Ocean waves")];

// Canvas doesn't repaint itself when a font finishes loading. A static
// desktop could otherwise keep the first frame's fallback font all day.
let fontReady: Promise<void> | undefined;
export function loadWidgetFont() {
  if (typeof document === "undefined" || !document.fonts) return;
  return fontReady ??= document.fonts.load('600 18px "Nunito Variable"').then(() => {}, () => {});
}

// A transparent face needs contrast with the local picture. Sample one
// narrow strip under the type, in backing pixels. The live overlay keeps
// the result until the picture or the widget's position changes.
export function wallpaperContrast(background: Ctx) {
  const cache = new Map<string, { x: number; y: number; w: number; bright: boolean }>();
  return (kind: Widget["kind"], x: number, y: number, w: number) => {
    const saved = cache.get(kind);
    if (saved && saved.x === x && saved.y === y && saved.w === w) return saved.bright;
    const pixels = background.getImageData(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), 1).data;
    let light = 0;
    for (let i = 0; i < pixels.length; i += 4) light += pixels[i] * .21 + pixels[i + 1] * .72 + pixels[i + 2] * .07;
    const bright = light > 142 * pixels.length / 4;
    cache.set(kind, { x, y, w, bright });
    return bright;
  };
}

const accents: Partial<Record<Widget["kind"], string>> = {
  weather: "#ffdc9d", agents: mint, audio: mint, tasks: mint, note: "#ffd193", moon: "#ffdb9c",
};
const tint: Partial<Record<Widget["kind"], string>> = {
  tasks: "#1d4646", note: "#42403b", moon: "#1a3e52", audio: "#16444a", agenda: "#2b3c44",
};

function panel(c: Ctx, item: Widget, w: number, h: number, scale: number) {
  const radius = Math.min(27, h / 2);
  c.beginPath();
  c.roundRect(0, 0, w, h, radius);
  if (item.surface !== "clear") {
    const base = item.surface === "ink" ? "#101e29" : "#102735f7";
    const top = item.surface === "ink" ? "#182a36" : tint[item.kind] ?? "#1e3946";
    c.save();
    c.shadowColor = "#0317213d";
    c.shadowBlur = 18 * scale;
    c.shadowOffsetY = 5 * scale;
    c.fillStyle = wash(c, 0, 0, w * .6, h, top, base);
    c.fill();
    c.restore();
  }
  return radius;
}

function clock(c: Ctx, item: Widget, now: Date, { fg, accent: ink }: Colors, detail: Detail) {
  const time = hm(now);
  if (item.style === 1) {
    [...time.replace(":", "")].forEach((digit, i) => {
      const x = 10 + i * 80 + (i >= 2 ? 10 : 0);
      pill(c, x, 9, 74, 103, 14, wash(c, x, 9, 0, 103, "#394244", "#171b1d", "#303638"));
      stroke(c, "#ffffff40", 1.2);
      display(c, digit, x + 36, 65, 87, 790, "#fffdf3", 63, "center");
      line(c, "#040805ef", 2, x, 60, x + 74, 60);
    });
  } else {
    const outline = item.style === 2;
    for (const [i, pair] of time.split(":").entries()) {
      const x = i === 0 ? 84 : 256;
      if (outline) {
        c.font = `840 126px ${font}`;
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.strokeStyle = ink;
        c.lineWidth = 2.8;
        c.strokeText(pair, x, 68, 140);
      } else display(c, pair, x, 68, 124, 835, fg, 140, "center");
    }
    detail(152, 25, 40, 75, seconds => {
      const radius = 9.5 - 1.65 * Math.sin(seconds * Math.PI / 3) ** 2;
      for (const y of [45, 80]) circle(c, 172, y, radius, ink);
    });
  }
  const date = now.toLocaleDateString(language(), { weekday: "long", day: "numeric", month: "long" });
  text(c, date, 172, 137, 22, 750, fg, 310, "center");
}

function agenda(c: Ctx, item: Widget, frame: DesktopFrame, now: Date, colors: Colors, detail: Detail) {
  const { fg, muted, accent: ink, bright, compact } = colors;
  const rows = frame.data.agenda;
  if (item.style === 1) {
    const timed = rows.filter(row => /^\d\d:\d\d$/.test(row.time));
    const next = timed.find(row => row.time >= hm(now));
    text(c, t("Today"), 24, 34, 24, 860, fg, 183);
    text(c, now.toLocaleDateString(language(), { day: "numeric", month: "short" }), 319, 34, 17, 740, muted, 88, "right");
    text(c, next ? next.time + "   " + next.title : t("No events"), 24, 69, 18, 660, fg);
    const x = 28 + (now.getHours() * 60 + now.getMinutes()) / 5;
    for (let i = 0; i <= 96; i++) {
      const px = 28 + 3 * i, height = i % 4 ? 5 : 12;
      line(c, px < x ? ink : muted + "70", 1.4, px, 119 - height, px, 119 + height);
      if (i % 24 === 0) text(c, pad(i / 4), px, 155, 14, 670, muted, 34, "center");
    }
    for (const row of timed) {
      const [hour, minute] = row.time.split(":").map(Number);
      const px = 28 + (hour * 60 + minute) / 5;
      line(c, "#24ae94", 6, px, 108, px, 130);
    }
    line(c, fg, 2, x, 99, x, 137);
    detail(x - 14, 85, 28, 28, seconds => circle(c, x, 99, 4 + Math.sin(seconds * 1.7), fg));
  } else if (rows.length) {
    // A vertical, illustrated calendar leaf. The accent marks the next
    // timed event, while all three times stay aligned and easy to scan.
    if (item.surface !== "clear") {
      c.save();
      c.beginPath();
      c.roundRect(10, 10, 96, 170, 19);
      c.clip();
      c.translate(10, 10);
      c.fillStyle = wash(c, 0, 0, 0, 170, "#533939", "#774237", "#8d4936", ink);
      c.fillRect(0, 0, 96, 170);
      circle(c, 48, 147, 18, "#ffdf9d");
      foothills(c, 96, 170, 43, "#8c5042", "#39343a");
      c.restore();
    }
    const card = bright ? navy : white;
    const day = now.toLocaleDateString(language(), { weekday: "short" }).toLocaleUpperCase(language());
    text(c, day, 58, 36, 17, 860, card, 82, "center");
    display(c, now.toLocaleDateString(language(), { day: "numeric" }), 56, 83, 62, 850, card, 81, "center");
    text(c, now.toLocaleDateString(language(), { month: "short" }), 58, 117, 18, 820, card, 82, "center");
    const upcoming = rows.find(row => /^\d\d:\d\d$/.test(row.time) && row.time >= hm(now));
    rows.slice(0, 3).forEach((row, i) => {
      const y = 94 + 56 * (i - (Math.min(rows.length, 3) - 1) / 2);
      const next = row === upcoming;
      if (i) line(c, muted + "36", 1, 125, y - 28, 322, y - 28);
      text(c, row.time, 125, y - 11, compact ? 19 : 17, 840, next ? ink : muted, 175);
      if (next) detail(298, y - 27, 32, 32, seconds => star(c, 314, y - 11, 8 + 1.8 * Math.sin(seconds * 1.6), ink));
      text(c, row.title, 125, y + 11, 18.5, 770, fg, 201);
    });
  } else {
    text(c, t("Today"), 23, 33, 23, 870, fg, 155);
    text(c, now.toLocaleDateString(language(), { month: "long" }), 320, 34, 18, 730, muted, 128, "right");
    for (let i = 0; i < 7; i++) {
      const day = new Date(now);
      day.setDate(now.getDate() + i - 2);
      const x = 43 + 43 * i;
      if (i === 2) pill(c, x - 19, 58, 38, 67, 19, ink);
      const color = i === 2 ? bright ? white : navy : i < 2 ? muted : fg;
      text(c, day.toLocaleDateString(language(), { weekday: "narrow" }), x, 76, 14, 800, color, 31, "center");
      text(c, String(day.getDate()), x, 104, 19, 820, color, 31, "center");
    }
    text(c, t("No events"), 172, 155, 17, 680, muted, 285, "center");
  }
}

function agents(c: Ctx, frame: DesktopFrame, { fg, muted, accent, bright, compact }: Colors, detail: Detail) {
  const rows = frame.data.agents;
  text(c, t("Agents"), 22, 29, 22, 820, fg, 200);
  if (!rows.length) {
    cloud(c, 248, 80, 43, accent, true);
    for (const [x, y, r] of [[192, 65, 7], [314, 88, 5], [214, 33, 4]]) star(c, x, y, r, accent);
    text(c, "z", 278, 42, 17, 800, accent);
    text(c, "Z", 292, 27, 21, 800, fg);
    text(c, t("All quiet"), 24, 90, 22, 730, muted, 156);
    return;
  }
  const active = rows.some(row => row.phase === "working" || row.phase === "asking");
  (active ? detail : still)(268, 5, 54, 46, seconds => cloud(c, 295, 29, 22, accent, false, seconds));
  star(c, 263, 21, 5, accent);
  line(c, muted + "36", 1, 22, 52, 322, 52);
  rows.forEach(({ name, status, phase }, i) => {
    const y = 97 + (i - (rows.length - 1) / 2) * 41;
    const alert = phase === "asking" || phase === "error";
    const color = phase === "error" ? "#ffac98" : alert ? "#ffce88" : accent;
    const size = compact ? 18 : 17;
    c.font = `815 ${size}px ${font}`;
    const w = Math.min(183, Math.max(125, 44 + c.measureText(status).width));
    const x = 324 - w;
    text(c, name, 22, y, 19, 780, fg, x - 34);
    const badge = bright ? (alert ? "#71361e" : navy) : alert ? color : "#103e40";
    const label = bright ? (alert ? "#ffe0ae" : white) : alert ? navy : color;
    pill(c, x, y - 16, w, 32, 16, badge);
    if (phase === "working") {
      detail(x + 6, y - 14, 26, 28, seconds => {
        [3, 7, 5, 3].forEach((height, j) => {
          const wave = Math.sin(seconds * 3.6 - j * 1.3 + i * 2);
          const h = height + Math.min(1, seconds * 2) * (4.9 + wave * 2.3 + Math.sin(seconds * 2 + j) - height);
          line(c, label, 2.4, x + 13 + 4 * j, y - h, x + 13 + 4 * j, y + h);
        });
      });
    } else if (alert) {
      // Pulse around the request without ever dimming the symbol or label.
      detail(x + 4, y - 15, 30, 30, seconds => {
        const beat = Math.sin(seconds * Math.PI / (phase === "error" ? 5 : 3.4)) ** 2;
        if (beat) ring(c, x + 19, y, 10.5 + 2.4 * beat, label + "8c", 1.8 * beat);
      });
      circle(c, x + 19, y, 8.5, label);
      text(c, "!", x + 19, y + 1, 14, 960, badge, 15, "center");
    } else line(c, label, 2.5, x + 12, y, x + 17, y + 4, x + 25, y - 5);
    // Keep the entire action label, even where it takes a few more letters.
    c.font = `815 ${size}px ${font}`;
    c.fillStyle = label;
    c.textAlign = "left";
    c.fillText(status, x + 34, y + .5, w - 44);
  });
}

function soundscape(c: Ctx, sound: number, { fg, accent, bright }: Colors, detail: Detail) {
  text(c, t(sounds[sound]), 22, 30, 22, 820, fg, 207);
  // Only the small waveform moves. The thirteen long contours stay cached.
  detail(247, 9, 50, 42, seconds => {
    [3, 7, 11, 6, 9, 3].forEach((height, i) => {
      const h = height + Math.sin(seconds * 1.85) * Math.cos(i * 1.3 - seconds) * Math.min(height / 2, 3);
      line(c, accent, 3, 257 + i * 6, 30 - h, 257 + i * 6, 30 + h);
    });
  });
  if (sound === 1) {
    dust(c, 312, 120, 45);
    circle(c, 173, 180, 111, wash(c, 0, 68, 0, 52, "#fffde6", accent, "#43352c", "#171819"));
    ring(c, 173, 180, 114, accent, 1.4);
    return;
  }
  // The wash separates each wave from the next at small sizes.
  const contour = wash(c, 0, 0, 312, 0, accent + "80", accent, fg, accent);
  for (let i = 0; i < 13; i++) {
    c.beginPath();
    for (let x = -2; x <= 316; x += 3) {
      const y = 81 + i * 3.8 + 14 * Math.sin(x / 45 + i * .17)
        + 11 * Math.sin(x / (sound ? 27 : 21) - .16 * i) + 4 * Math.cos(x / 20 + i * .21);
      c.lineTo(x, y);
    }
    stroke(c, contour, 1.5);
    c.lineTo(316, 122);
    c.lineTo(-2, 122);
    c.fillStyle = bright ? "#edf5f42e" : "#10253548";
    c.fill();
  }
}

function watch(c: Ctx, frame: DesktopFrame, now: Date, { fg: label, accent: ink }: Colors,
  live: boolean, opaque: boolean, detail: Detail) {
  const clock = now.toLocaleTimeString("en-GB", { timeZone: frame.zone || undefined, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const [hr, min] = clock.split(":").map(Number);
  const dark = opaque || hr < 6 || hr >= 18;
  const fg = dark ? white : navy;
  c.save();
  c.translate(130, 120);
  circle(c, 0, 0, 115, dark ? navy : "#ffeed0");
  c.shadowColor = "transparent";
  ring(c, 0, 0, 114, dark ? "#e1fbff33" : "#fff3dd", 1.5);
  c.lineCap = "butt";
  for (let i = 0; i < 60; i++) {
    const a = i / 60 * tau, dx = Math.cos(a), dy = Math.sin(a);
    const major = i % 5 === 0, inner = major ? 88 : 97;
    line(c, major ? fg : fg + "ad", major ? 4.5 : 1.6, inner * dx, inner * dy, 105 * dx, 105 * dy);
  }
  for (const n of [12, 3, 6, 9]) {
    const a = tau * n / 12;
    display(c, String(n), 70 * Math.sin(a), 1 - 70 * Math.cos(a), 26, 870, fg, 36, "center");
  }
  const hand = (turn: number, length: number, thickness: number, color: string, tail = 9) => {
    const x = Math.sin(turn * tau), y = -Math.cos(turn * tau);
    line(c, color, thickness, -tail * x, -tail * y, length * x, length * y);
  };
  hand((hr + min / 60) / 12, 54, 9, fg);
  hand(min / 60, 85, 6, fg);
  if (live) {
    detail(26, 16, 208, 208, (_, wallTime) => {
      c.translate(130, 120);
      c.lineCap = "butt";
      hand(wallTime % 60_000 / 60_000, 99, 2.4, ink, 25);
    });
  }
  circle(c, 0, 0, 8, ink);
  circle(c, 0, 0, 3, navy);
  c.restore();
  text(c, t(zoneNames[frame.zone]) + "   " + clock, 130, 253, 19, 800, label, 222, "center");
}

function focus(c: Ctx, frame: DesktopFrame, now: Date, accent: string, detail: Detail) {
  const left = timeLeft(frame.timer, now.getTime()), remaining = left / (frame.timer.minutes * 60);
  c.save();
  c.translate(270, 305);
  circle(c, 0, 0, 249, wash(c, -100, -249, 160, 485, "#1c4150", "#102635", "#152d38"));
  c.shadowColor = "transparent";
  c.save();
  c.beginPath();
  c.arc(0, 0, 220, 0, tau);
  c.clip();
  c.translate(-220, -220);
  foothills(c, 440, 440, 158, "#2a5666", "#193d4c");
  c.restore();

  // The colored distance from twelve o'clock to the bead is the time left.
  const radius = 222, start = -tau / 4, end = start + remaining * tau;
  ring(c, 0, 0, radius, "#42606a", 19);
  if (remaining > 0) {
    ring(c, 0, 0, radius, wash(c, -210, -160, 405, 380, "#ffe6a9", accent, accent), 19, start, end);
  }
  c.restore();
  c.save();
  c.shadowColor = "transparent";
  // Only a running session breathes. The actual deadline always determines
  // the arc, marker position and digits, including after a long pause.
  const active = frame.timer.end > +now ? detail : still;
  if (remaining > 0 && remaining < 1) {
    const x = 270 + radius * Math.cos(end), y = 305 + radius * Math.sin(end);
    active(x - 30, y - 30, 60, 60, seconds => {
      const pulse = Math.sin(seconds * 1.24) ** 2;
      if (pulse) glow(c, x, y, 16 + pulse * 13, "#ffe9acbd");
      circle(c, x, y, 15, navy);
      circle(c, x, y, 10 + pulse, white);
    });
  }
  active(160, 136, 232, 114, seconds => {
    for (const [x, y, r] of [[180, 172, 9], [351, 217, 7], [371, 161, 5]]) {
      star(c, x, y, r + 1.7 * Math.sin(seconds * r * .24), accent);
    }
    cloud(c, 270, 194, 49, accent, left > 0 && !frame.timer.end, seconds);
  });
  display(c, pad(Math.floor(left / 60)) + ":" + pad(left % 60), 267, 323, 123, 800, white, 365, "center");
  text(c, left ? t("Focus") : t("Done"), 270, 418, 32, 800, accent, 244, "center");
  c.restore();
}

function constellation(c: Ctx, { tasks }: DesktopFrame, { fg, muted, accent, bright, compact }: Colors, detail: Detail) {
  const count = tasks.length;
  const done = tasks.filter(task => task.done).length;
  text(c, t("Constellation"), 22, 32, 22, 820, fg, 223);
  if (count) text(c, done + " / " + count, 320, 32, 19, 830, accent, 74, "right");
  const n = count || 5;
  const points = Array.from({ length: n }, (_, i) => [
    172 + (i - (n - 1) / 2) * Math.min(115, 264 / (n - 1 || 1)),
    (count ? 0 : 55) + [82, 61, 83, 60, 82][i],
  ]);
  if (n > 1) line(c, muted + "90", 1.8, ...points.flat());
  for (const [x, y] of [[61, 65], [191, 89], [137, 83], [229, 61], [97, 88], [291, 60]]) {
    circle(c, x, y + (count ? 0 : 55), 1.3, muted + "b0");
  }
  points.forEach(([x, y], i) => {
    if (tasks[i]?.done ?? true) {
      (count ? detail : still)(x - 24, y - 24, 50, 48, seconds => {
        const glint = Math.sin(seconds * 1.5 + i) * Math.sin(seconds * .65);
        star(c, x, y, 15 + glint * 1.7, accent);
        star(c, x + 12, y - 10, 5 - glint * 2, accent);
      });
    } else {
      circle(c, x, y, 6, bright ? white : navy);
      ring(c, x, y, 5.5, muted, 2);
    }
  });
  if (!count) text(c, t("Add a task"), 172, 212, 19, 720, fg, 287, "center");
  tasks.forEach((task, i) => {
    const rowHeight = Math.min(46, 155 / count);
    const y = 180 + (i - (count - 1) / 2) * rowHeight;
    if (i) line(c, muted + "26", 1, 23, y - rowHeight / 2, 320, y - rowHeight / 2);
    if (task.done) {
      circle(c, 34, y, 11, accent);
      line(c, bright ? white : navy, 2.6, 29, y, 33, y + 4, 39, y - 4);
    } else ring(c, 34, y, 9.5, muted, 2);
    text(c, task.text, 58, y + .5, compact ? 20 : 19, task.done ? 680 : 780, task.done ? muted : fg, 264);
  });
}

function glider(c: Ctx, seconds: number, accent: string, muted: string) {
  c.save();
  const lift = 2.4 * Math.sin(seconds * 1.05);
  c.setLineDash([3, 5]);
  c.lineDashOffset = -seconds * 2;
  c.beginPath();
  c.moveTo(187, 39);
  c.bezierCurveTo(228, 15, 243, 47, 221, 39);
  c.bezierCurveTo(205, 31, 231, 20, 254, 33 - lift);
  stroke(c, accent + "be", 1.8);
  c.setLineDash([]);
  c.translate(265 + Math.sin(seconds * .84) * 2, 33 - lift);
  c.rotate(-.05 * Math.sin(seconds * 1.05));
  c.translate(-265, -33);
  shape(c, accent, 246, 26, 292, 13, 273, 47, 265, 33);
  shape(c, muted, 265, 33, 263, 44, 271, 40);
  line(c, navy, 1.5, 265, 33, 286, 17);
  c.restore();
}

function note(c: Ctx, value: string, { fg, muted, accent }: Colors, detail: Detail) {
  text(c, t("Note"), 22, 31, 22, 820, fg, 155);
  (value ? detail : still)(179, 6, 121, 51, seconds => glider(c, seconds, accent, muted));
  // Wrap in the body font, including languages without spaces. Reserve
  // room on the final line for an ellipsis instead of clipping the text.
  const lines: string[] = [];
  c.font = `660 18px ${font}`;
  for (const paragraph of value.split("\n")) {
    let row = "";
    for (const char of paragraph) {
      if (c.measureText(row + char).width > 263) {
        const split = row.lastIndexOf(" ") + 1 || row.length;
        lines.push(row.slice(0, split).trimEnd());
        row = row.slice(split);
      }
      row += char;
    }
    lines.push(row);
  }
  for (let i = 0; i < 5; i++) {
    const y = 70 + 27 * i;
    line(c, muted + "38", 1, 22, y + 14, 289, y + 14);
    if (lines[i]) text(c, lines[i] + (i === 4 && lines.length > 5 ? "…" : ""), 22, y, 18, 660, fg, 267);
  }
}

function lunar(c: Ctx, now: Date, { fg, accent }: Colors, clear: boolean, detail: Detail) {
  const phase = moonPhase(now);
  if (!clear) {
    glow(c, 80, 68, 109, "#78c1c440");
    dust(c, 152, 144, 50);
    c.save();
    c.translate(312, 0);
    c.scale(-1, 1);
    foothills(c, 312, 172, 38, "#34647a", "#112e3c");
    c.restore();
  }
  // Let the light and stars move around the real phase. The disk, craters,
  // percentage and phase strip are painted just once per clock update.
  detail(9, 10, 142, 145, seconds => {
    c.save();
    c.shadowColor = "transparent";
    const tide = Math.sin(seconds * .73);
    if (seconds) glow(c, 80, 82, 62 + tide * 7, "#ffebaa66");
    const pass = seconds % 13 / 5;
    if (pass < 1 && pass > 0) {
      c.save();
      c.globalAlpha *= Math.sin(pass * Math.PI) ** 2;
      const a = -2.95 + 2.1 * pass;
      ring(c, 80, 82, 61, accent + "66", 1.1, a - .31, a);
      star(c, 80 + 61 * Math.cos(a), 82 + 61 * Math.sin(a), 3.3, accent);
      c.restore();
    }
    c.restore();
    star(c, 127, 34, 8 + Math.sin(seconds * 1.65) * 2, accent);
    star(c, 28, 109, 5 - Math.sin(seconds * 1.2) * 1.6, accent);
  });
  moon(c, 80, 82, 51, phase);
  text(c, t("Moon"), 161, 35, 21, 820, fg, 128);
  display(c, Math.round((1 - Math.cos(tau * phase)) * 50) + "%", 159, 82, 52, 780, fg, 134);
  for (let i = 0; i < 7; i++) {
    const x = 168 + 20 * i;
    moon(c, x, 127, 6, i / 7);
    if (i === Math.round(phase * 7) % 7) ring(c, x, 127, 9.5, accent, 1.6);
  }
}

function face(c: Ctx, item: Widget, frame: DesktopFrame, now: Date, live: boolean, bright: boolean, compact: boolean,
  detail: Detail) {
  const colors: Colors = {
    fg: bright ? navy : white, muted: bright ? "#253f49" : "#cee0e3", bright, compact,
    accent: item.accent || (bright ? "#85401b" : accents[item.kind] ?? apricot),
  };
  switch (item.kind) {
    case "clock": return clock(c, item, now, colors, detail);
    case "date": {
      if (now.getHours() < 6 || now.getHours() >= 18) {
        moon(c, 31, 27, 11, moonPhase(now));
        detail(37, 6, 16, 20, seconds => star(c, 45, 16, 3.2 + Math.sin(seconds * 1.5), colors.accent));
      } else {
        detail(13, 9, 36, 36, seconds => {
          c.save();
          c.translate(31, 27);
          c.rotate(seconds * .08);
          sun(c, 0, 0, 7, bright);
          c.restore();
        });
      }
      text(c, hm(now), 56, 28, 21, 820, colors.accent, 62);
      line(c, colors.muted + "66", 1.2, 131, 17, 131, 37);
      const date = now.toLocaleDateString(language(), { weekday: "short", day: "numeric", month: "short" });
      text(c, date, 147, 28, 17, 730, colors.fg, 143);
      break;
    }
    case "agenda": return agenda(c, item, frame, now, colors, detail);
    case "agents": return agents(c, frame, colors, detail);
    case "weather": return weather(c, item, frame.data, now, colors, live);
    case "focus": return focus(c, frame, now, colors.accent, detail);
    case "watch": return watch(c, frame, now, { ...colors, accent: item.accent || "#ef7746" }, live, item.surface === "ink", detail);
    case "audio": return soundscape(c, frame.sound, colors, detail);
    case "moon": return lunar(c, now, colors, item.surface === "clear", detail);
    case "tasks": return constellation(c, frame, colors, detail);
    case "note": return note(c, frame.note, colors, detail);
  }
}

function stars(c: Ctx, w: number, h: number, ink: string) {
  c.fillStyle = "#09151d";
  c.fillRect(0, 0, w, h);
  for (const [x, y] of [[w * .72, h * .11], [w * .25, h * .96]]) {
    const g = c.createRadialGradient(x, y, 0, x, y, w * .6);
    g.addColorStop(0, "#4eb4b24d");
    g.addColorStop(1, "#437b9500");
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  }
  // Fixed seed keeps the same sky on redraws and across displays.
  let seed = 3128;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 1300; i++) {
    const x = random() * w, y = random() * h, r = (.36 + random() ** 8 * 1.5) * w / 1450;
    circle(c, x, y, r, i % 9 === 0 ? ink : "#ffffff71");
  }
}

export function drawBackground(c: Ctx, layout: Layout, photo: ImageBitmap | null,
  { width, height }: Pick<ScreenRect, "width" | "height"> = c.canvas) {
  if (photo) {
    c.fillStyle = "#0b1214";
    c.fillRect(0, 0, width, height);
    const rect = photoBox(layout, width, height, photo.width, photo.height);
    c.drawImage(photo, rect.x, rect.y, rect.w, rect.h);
  } else {
    stars(c, width, height, source(layout.image)?.color ?? "#90c7ff");
  }
  c.fillStyle = `rgba(0,0,8,${layout.dim})`;
  c.fillRect(0, 0, width, height);
}

// Crop after drawing so stars on an edge have the same pixels as in the
// still. The small Settings preview only needs a scaled-down picture.
export function drawBackgroundSlice(c: Ctx, layout: Layout, photo: ImageBitmap | null, span: DesktopSpan | undefined, index: number) {
  const screen = span?.screens[index];
  if (!layout.span || !span || !screen) return drawBackground(c, layout, photo);
  const { width, height } = c.canvas;
  const scale = Math.min(1, width / screen.width, height / screen.height);
  const picture = makeCanvas(span.width * scale, span.height * scale);
  drawBackground(context(picture), layout, photo);
  const sx = picture.width / span.width, sy = picture.height / span.height;
  c.drawImage(picture, screen.x * sx, screen.y * sy, screen.width * sx, screen.height * sy, 0, 0, width, height);
  picture.width = 0; // Release the temporary bitmap while the window sleeps.
}

export function drawWidgets(c: Ctx, frame: DesktopFrame, now: Date, screen?: ScreenRect, live = false,
  contrast = wallpaperContrast(c), seconds = 0) {
  const { width, height } = screen ?? c.canvas;
  const scale = c.getTransform()?.a ?? 1;
  const layers = live ? motionLayers(c) : undefined;
  for (const item of frame.layout.items) {
    const rect = box(item, width, height);
    const [, w, h] = widgets[item.kind];
    const x = (screen?.x ?? 0) + rect.x, y = (screen?.y ?? 0) + rect.y;
    const clear = item.surface === "clear";
    const bright = clear && item.kind !== "focus" && contrast(item.kind, (x + .1 * rect.w) * scale,
      (y + rect.h * (item.kind === "watch" ? .92 : .5)) * scale, rect.w * .8 * scale);
    c.save();
    c.translate(x, y);
    c.scale(rect.s, rect.s);
    c.globalAlpha = item.opacity;
    c.lineCap = c.lineJoin = "round";
    const radius = panel(c, item, w, h, rect.s * scale);
    const detail = layers?.widget(x * scale, y * scale, rect.s * scale, item.opacity) ?? still;
    const reading = frame.data.weather;
    if (live && item.kind === "weather" && reading) {
      detail(0, 0, w, SKY_HEIGHT, seconds => {
        c.beginPath();
        c.roundRect(0, 0, w, h, radius);
        c.clip();
        weatherArt(c, item, reading.sky, !reading.isDay, false, seconds);
      });
    }
    c.clip();
    if (clear) {
      c.shadowColor = bright ? "#ffffffb8" : "#04111dea";
      c.shadowBlur = 4 * rect.s * scale;
    }
    face(c, item, frame, now, live, bright, rect.s < .85, detail);
    if (!clear) {
      c.beginPath();
      c.roundRect(.7, .7, w - 1.4, h - 1.4, radius - .7);
      stroke(c, "#e1fbff26", 1.4);
    }
    c.restore();
  }
  const animate = layers?.finish();
  animate?.(seconds, +now);
  return animate;
}
