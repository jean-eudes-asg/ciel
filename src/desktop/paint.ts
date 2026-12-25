import { language, N_, t } from "../i18n/i18n";
import { context, makeCanvas } from "../sky/canvas";
import { sunTimes } from "../sky/sun";
import {
  box, clamp, photoBox, source, timeLeft, widgets, zoneNames,
  type DesktopFrame, type DesktopSpan, type Layout, type ScreenRect, type Widget,
} from "./layout";

type Ctx = CanvasRenderingContext2D;
const tau = Math.PI * 2;
const soft = "#e4e3ec";
const font = '"Nunito Variable","Segoe UI",sans-serif';
const pad = (n: number) => String(n).padStart(2, "0");
export const sounds = [N_("Soft rain"), N_("Deep space"), N_("Ocean waves")];

function text(c: Ctx, str: string, x: number, y: number, size: number, weight = 600, color = "white",
  width = 290, align: CanvasTextAlign = "left") {
  c.font = `${weight} ${size}px ${font}`;
  c.fillStyle = color;
  c.textAlign = align;
  c.textBaseline = "middle";
  if (c.measureText(str).width > width * 1.25) {
    const chars = Array.from(str);
    while (chars.length && c.measureText(chars.join("") + "...").width > width) chars.pop();
    str = chars.join("") + "...";
  }
  c.fillText(str, x, y, width);
}

function circle(c: Ctx, x: number, y: number, r: number, color: string | CanvasGradient) {
  c.beginPath();
  c.arc(x, y, r, 0, tau);
  c.fillStyle = color;
  c.fill();
}

function line(c: Ctx, color: string, thickness: number, ...points: number[]) {
  c.beginPath();
  c.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]);
  c.strokeStyle = color;
  c.lineWidth = thickness;
  c.stroke();
}

function panel(c: Ctx, w: number, h: number, opaque: boolean) {
  const gradient = c.createLinearGradient(0, 0, w, h);
  gradient.addColorStop(0, opaque ? "#22222b" : "#252735ed");
  gradient.addColorStop(1, opaque ? "#17171f" : "#11121bdc");
  c.beginPath();
  c.roundRect(1, 1, w - 2, h - 2, 26);
  c.fillStyle = gradient;
  c.fill();
  c.lineWidth = 1;
  c.strokeStyle = "#ffffff44";
  c.stroke();
}

function stars(c: Ctx, w: number, h: number, ink: string) {
  c.fillStyle = "#080916";
  c.fillRect(0, 0, w, h);
  const glow = c.createRadialGradient(w * .55, h * .51, 0, w * .55, h * .51, w * .47);
  glow.addColorStop(0, ink + "90");
  glow.addColorStop(.28, "#57498794");
  glow.addColorStop(.62, "#1f305d86");
  glow.addColorStop(1, "#12142600");
  c.fillStyle = glow;
  c.fillRect(0, 0, w, h);
  // Fixed seed keeps the same sky on redraws and across displays.
  let seed = 3128;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 1300; i++) {
    const x = random() * w, y = random() * h, r = (.36 + random() ** 8 * 1.5) * w / 1450;
    circle(c, x, y, r, i % 9 === 0 ? ink : "#ffffff9d");
  }
}

function marks(c: Ctx, x: number, y: number, radius: number, n: number) {
  for (let i = 0; i < n; i++) {
    const a = i / n * tau, dx = Math.cos(a), dy = Math.sin(a);
    const large = i % (n / 12) === 0, inner = radius - (large ? 14 : 5);
    line(c, large ? "#fffe" : "#ffffff78", large ? 2 : 1,
      x + inner * dx, y + inner * dy, x + radius * dx, y + radius * dy);
  }
}

function face(c: Ctx, item: Widget, frame: DesktopFrame, now: Date, ink: string) {
  const { data, timer, tasks } = frame;
  const [, w, h] = widgets[item.kind];
  const time = pad(now.getHours()) + ":" + pad(now.getMinutes());
  const center = (str: string, y: number, size: number, weight = 620, color = "white") =>
    text(c, str, w / 2, y, size, weight, color, w - 16, "center");
  const header = (str: string) => text(c, str, 24, 34, 20, 775);
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (item.surface !== "clear") panel(c, w, h, item.surface === "ink");
  else {
    c.shadowColor = "#05050a8a";
    c.shadowBlur = 6;
  }
  c.lineCap = "round";
  switch (item.kind) {
    case "clock": {
      if (item.style === 1) {
        [...time.replace(":", "")].forEach((digit, i) => {
          c.save();
          c.translate(6 + i * 82 + (i >= 2 ? 8 : 0), 5);
          panel(c, 78, 109, true);
          text(c, digit, 39, 60, 82, 720, ink, 66, "center");
          line(c, "#000a", 2, 2, 54, 76, 54);
          c.restore();
        });
      } else if (item.style === 2) {
        c.font = `730 130px ${font}`;
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.strokeStyle = ink;
        c.lineWidth = 2;
        c.strokeText(time, w / 2, 70, 330);
      } else center(time, 69, 134, 285, item.accent || "white");
      center(now.toLocaleDateString(language(), { weekday: "long", day: "numeric", month: "long" }), 144, 21);
      break;
    }
    case "date":
      center(time + "    " + now.toLocaleDateString(language(), { weekday: "short", day: "numeric", month: "short" }), 28, 20, 680, item.accent || "white");
      break;
    case "agenda": {
      header(t("Today"));
      if (item.style === 1) {
        const timed = data.agenda.filter(row => /^\d\d:\d\d$/.test(row.time));
        const next = timed.find(row => row.time >= time);
        text(c, next ? next.time + "   " + next.title : t("No events"), 24, 75, 17);
        for (let i = 0; i <= 96; i++) {
          const x = 26 + 3 * i, height = i % 4 ? 6 : 12;
          line(c, "#ffffff87", 1, x, 119 - height, x, 119 + height);
          if (i % 24 === 0) text(c, pad(i / 4), x, 155, 14, 600, soft, 34, "center");
        }
        for (const row of timed) {
          const [hour, minute] = row.time.split(":").map(Number);
          const x = 26 + (hour * 60 + minute) / 5;
          line(c, ink, 7, x, 110, x, 129);
        }
        const x = 26 + minutes / 5;
        line(c, "white", 2, x, 100, x, 137);
        circle(c, x, 100, 4, "white");
      } else {
        if (!data.agenda.length) text(c, t("No events"), 25, 90, 17, 520, soft);
        data.agenda.slice(0, 3).forEach((row, i) => {
          const y = 78 + 37 * i;
          text(c, row.time, 24, y, 16, 580, soft, 55);
          line(c, [ink, "#a5caff", "#cebaff"][i], 3, 90, y - 8, 90, y + 8);
          text(c, row.title, 106, y, 17, 650, "white", 217);
        });
      }
      break;
    }
    case "agents":
      header(t("Agents"));
      if (!data.agents.length) text(c, t("All quiet"), 25, 86, 18, 570, soft);
      data.agents.slice(0, 2).forEach((row, i) => {
        text(c, row.name, 25, 78 + 37 * i, 17, 610, "white", 146);
        text(c, row.status, 318, 78 + 37 * i, 16, 670, ink, 138, "right");
      });
      break;
    case "weather": {
      const { sunrise, sunset } = sunTimes(now, data.lat, data.lon);
      text(c, data.weather?.temperature ?? t("Daylight"), 23, 41, data.weather ? 41 : 22, 620, ink, 137);
      text(c, data.weather?.place || "", 290, 42, 17, 675, "white", 133, "right");
      const span = sunrise && sunset ? sunset.getTime() - sunrise.getTime() : 0;
      const p = span > 0 ? clamp((now.getTime() - sunrise!.getTime()) / span) : minutes / 1440;
      const y = (n: number) => 126 - 190 * n * (1 - n);
      line(c, "#ffffff40", 1, 23, 126, 289, 126);
      for (let i = 0; i < 100; i++) {
        const k = i / 100;
        if (k < p || i % 3 === 0) line(c, k < p ? ink : "#fff9", 2, 29 + 254 * k, y(k), 29 + 254 * (k + .01), y(k + .01));
      }
      const hm = (d: Date | null) => d ? pad(d.getHours()) + ":" + pad(d.getMinutes()) : "-";
      text(c, hm(sunrise), 22, 150, 15);
      text(c, hm(sunset), 290, 150, 15, 600, "white", 88, "right");
      c.shadowColor = ink;
      c.shadowBlur = 15;
      circle(c, 29 + 254 * p, y(p), 7, "#fff6cf");
      break;
    }
    case "focus": {
      const left = timeLeft(timer, now.getTime());
      const angle = tau * (1 - left / (timer.minutes * 60)) - tau / 4;
      marks(c, 270, 240, 220, 120);
      c.strokeStyle = "#fff7";
      c.lineWidth = 1.6;
      c.beginPath();
      c.arc(270, 240, 230, 0, tau);
      c.stroke();
      c.strokeStyle = ink;
      c.lineWidth = 4;
      c.beginPath();
      c.arc(270, 240, 230, -tau / 4, angle);
      c.stroke();
      circle(c, 270 + 230 * Math.cos(angle), 240 + 230 * Math.sin(angle), 7, ink);
      center(pad(Math.floor(left / 60)) + ":" + pad(left % 60), 534, 82, 320);
      center(left ? t("Focus") : t("Done"), 591, 19, 700, ink);
      break;
    }
    case "watch": {
      const clock = now.toLocaleTimeString("en-GB", { timeZone: frame.zone || undefined, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      const [hr, min] = clock.split(":").map(Number);
      circle(c, 130, 121, 111, "#10111d80");
      marks(c, 130, 121, 108, 60);
      const hand = (turn: number, length: number, thickness: number, color: string) =>
        line(c, color, thickness, 130, 121, 130 + length * Math.sin(turn * tau), 121 - length * Math.cos(turn * tau));
      hand((hr + min / 60) / 12, 54, 8, "white");
      hand(min / 60, 86, 5, ink);
      circle(c, 130, 121, 5, ink);
      center(frame.zone ? t(zoneNames[frame.zone]) + "  " + clock : clock, 253, 19);
      break;
    }
    case "audio":
      circle(c, 62, 60, 43, "#0b0b0e");
      for (let r = 19; r <= 41; r += 3) {
        c.beginPath();
        c.arc(62, 60, r, 0, tau);
        c.strokeStyle = "#ffffff27";
        c.stroke();
      }
      circle(c, 62, 60, 16, ink);
      circle(c, 62, 60, 4, "#171727");
      text(c, t(sounds[frame.sound]), 126, 43, 19, 690, "white", 161);
      for (let i = 0; i < 32; i++) {
        const v = 4 + 11 * Math.abs(Math.sin(i * .42) * Math.cos(i * 1.3));
        line(c, ink, 2, 127 + 5 * i, 78 - v, 127 + 5 * i, 78 + v);
      }
      break;
    case "moon": {
      const phase = ((now.getTime() / 86400000 - 10962.7597) / 29.530588853 % 1 + 1) % 1;
      const f = Math.cos(tau * phase);
      circle(c, 83, 86, 58, "#101120");
      const pearl = c.createRadialGradient(92, 65, 2, 80, 85, 75);
      pearl.addColorStop(0, "#fffef4");
      pearl.addColorStop(1, "#8787a5");
      c.fillStyle = pearl;
      for (let j = -57; j < 58; j++) {
        const dx = Math.sqrt(58 * 58 - j * j);
        c.fillRect(83 + (phase > .5 ? -dx : f * dx), 86 + j, dx * (1 - f), 1.5);
      }
      text(c, t("Moon"), 165, 58, 18, 750, ink, 120);
      text(c, Math.round((1 - f) * 50) + "%", 165, 105, 35, 490);
      break;
    }
    case "tasks": {
      header(t("Constellation"));
      const points = tasks.map((_, i) => [tasks.length === 1 ? 172 : 36 + 270 * i / (tasks.length - 1), i % 2 ? 69 : 99]);
      if (points.length > 1) line(c, ink + "88", 1, ...points.flat());
      if (!tasks.length) center(t("Add a task"), 140, 17, 550, soft);
      tasks.forEach((task, i) => {
        const [x, y] = points[i];
        c.shadowColor = ink;
        c.shadowBlur = task.done ? 13 : 0;
        circle(c, x, y, task.done ? 7 : 5, task.done ? "white" : ink);
        if (!task.done) circle(c, x, y, 3.5, "#151625");
        c.shadowBlur = 0;
        text(c, (task.done ? "✓   " : "○   ") + task.text, 24, 137 + 26 * i, 16, 625, task.done ? ink : "white");
      });
      break;
    }
    case "note": {
      header(t("Note"));
      let y = 75;
      for (const paragraph of frame.note.split("\n")) {
        let row = "";
        for (const word of paragraph.split(" ")) {
          if (row && c.measureText(row + " " + word).width > 263) {
            text(c, row, 24, y, 17, 530, soft, 263);
            y += 24;
            row = "";
          }
          row = row ? row + " " + word : word;
        }
        text(c, row, 24, y, 17, 530, soft, 263);
        y += 24;
      }
      break;
    }
  }
}

export function drawBackground(c: Ctx, layout: Layout, photo: ImageBitmap | null,
  { width, height }: Pick<ScreenRect, "width" | "height"> = c.canvas) {
  if (photo) {
    c.fillStyle = "#0c0d15";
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

export function drawWidgets(c: Ctx, frame: DesktopFrame, now: Date, screen?: ScreenRect) {
  const { width, height } = screen ?? c.canvas;
  const ink = source(frame.layout.image)?.color ?? "#9ecbff";
  for (const item of frame.layout.items) {
    const rect = box(item, width, height);
    c.save();
    c.translate((screen?.x ?? 0) + rect.x, (screen?.y ?? 0) + rect.y);
    c.scale(rect.s, rect.s);
    c.globalAlpha = item.opacity;
    c.beginPath();
    c.roundRect(0, 0, widgets[item.kind][1], widgets[item.kind][2], 26);
    c.clip();
    face(c, item, frame, now, item.accent || ink);
    c.restore();
  }
}
