// Real desktop painter with example data. ?layout=weather|work|focus|explore|night
// or all widgets together. Add &empty, &style=1, &surface=ink or &lang=fr.
import "@fontsource-variable/nunito/wght.css";
import { wash } from "../src/desktop/art";
import type { Sky } from "../src/core/weather";
import { box, defaults, desktopFrame, refreshPeriod, widget, type DesktopData, type Kind } from "../src/desktop/layout";
import { drawBackground, drawWidgets, loadWidgetFont, wallpaperContrast } from "../src/desktop/paint";
import type { WidgetAnimation } from "../src/desktop/motion";
import { context, makeCanvas } from "../src/sky/canvas";
import { isLanguage, setLanguage, t } from "../src/i18n/i18n";

const params = new URLSearchParams(location.search || document.body.dataset.preview);
const canvas = document.querySelector("canvas")!;
const ctx = canvas.getContext("2d")!;
const lang = params.get("lang");
if (isLanguage(lang)) await setLanguage(lang);
await loadWidgetFont();
const now = new Date(2026, 8, 18, Number(params.get("hour") ?? (params.get("layout") === "night" ? 21 : 9)), 41, 22);
const studio = defaults();
const layouts = ["Work", "Focus", "Explore", "Night"];
const i = layouts.findIndex(name => name.toLowerCase() === params.get("layout"));
const gallery = params.get("layout") === "weather";
for (const title of ["Gallery", "Weather", ...layouts]) {
  const link = document.createElement("a");
  link.textContent = title;
  const query = new URLSearchParams(params);
  query.set("layout", title.toLowerCase());
  link.href = "?" + query;
  if (title.toLowerCase() === (params.get("layout") ?? "gallery")) link.setAttribute("aria-current", "page");
  document.querySelector("nav")!.append(link);
}
const quiet = document.querySelector<HTMLInputElement>("#quiet")!;
quiet.checked = params.has("empty");
quiet.onchange = () => {
  if (quiet.checked) params.set("empty", "");
  else params.delete("empty");
  location.search = params.toString();
};
studio.active = Math.max(0, i);
const layout = studio.layouts[studio.active];
for (const select of document.querySelectorAll("select")) {
  select.value = params.get(select.id) ?? "";
  select.onchange = () => {
    if (select.value) params.set(select.id, select.value);
    else params.delete(select.id);
    location.search = params.toString();
  };
}

function forecast(place: string, sky: Sky, temperature: number, isDay: boolean, skies: Sky[]): DesktopData["weather"] {
  const hour = isDay ? 10 : 21;
  return { place, sky, temperature: temperature + "°C", isDay,
    hours: skies.map((s, j) => ({ sky: s, isDay, time: String((hour + j) % 24).padStart(2, "0") + ":00",
      temperature: (temperature + (isDay ? [1, 2, 2, 3, 2] : [0, -1, -2, -2, -3])[j]) + "°" })),
  };
}
const data: DesktopData = { agenda: [], agents: [], lat: 46, lon: -now.getTimezoneOffset() / 4 };
if (!params.has("empty")) {
  data.agenda = [
    { time: "09:00", title: "Morning stand-up" },
    { time: "10:30", title: "Design review" },
    { time: "14:00", title: "Coffee with Ana" },
  ];
  data.agents = [{ name: "Codex", status: t("Working"), phase: "working" }, { name: "Cursor", status: t("Needs you"), phase: "asking" }];
  data.weather = forecast("Chamonix", "partly", 16, true, ["partly", "clear", "clear", "cloudy", "rain"]);
  studio.tasks = ["Review the sketches", "Polish the new icons", "Send the prototype"].map((text, i) => ({ text, done: i === 0 }));
  studio.note = "Bring the telescope tonight.\nMeet by the lake at 8.";
  studio.timer.remaining = 1070;
  studio.timer.end = +now + studio.timer.remaining * 1000;
  studio.zone = "Europe/London";
}
const narrow = matchMedia("(max-aspect-ratio: 6/5)");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const motion = document.querySelector<HTMLInputElement>("#motion")!;
motion.checked = !reduced.matches;
const animations: WidgetAnimation[] = [];
let refresh: (() => void) | undefined, due = 0;
let seconds = 0, last = 0, timer = 0, frame = 0;
function schedule() {
  clearTimeout(timer);
  cancelAnimationFrame(frame);
  if (document.hidden || !motion.checked || !animations.length) {
    last = 0;
    return;
  }
  timer = window.setTimeout(() => {
    frame = requestAnimationFrame(now => {
      if (last) seconds += Math.min(150, now - last) / 1000;
      last = now;
      const time = previewTime();
      if (refresh && due && time >= due) refresh();
      else animations.forEach(draw => draw(seconds, time));
      schedule();
    });
  }, 1000 / (data.weather && layout.items.some(item => item.kind === "weather") ? 15 : 10) - (performance.now() - last));
}
const previewTime = () => +now + seconds * 1000;
motion.onchange = schedule;
document.addEventListener("visibilitychange", schedule);
reduced.onchange = () => { motion.checked = !reduced.matches; schedule(); };

function render() {
  animations.length = 0;
  refresh = undefined;
  const portrait = narrow.matches && i < 0;
  const [w, h] = portrait ? [790, gallery ? 1350 : 1270] : gallery ? [1200, 842] : [i < 0 ? 1520 : 1300, 770];
  const zoom = Number(params.get("scale"));
  // Exercise the real pixel grid at fixed zoom. Fit gets extra resolution
  // because the browser scales that canvas down to the available space.
  const backing = zoom ? zoom * window.devicePixelRatio : 2;
  canvas.width = Math.round(w * backing);
  canvas.height = Math.round(h * backing);
  canvas.classList.toggle("fixed", zoom > 0);
  canvas.style.width = zoom > 0 ? w * zoom + "px" : "";
  if (params.get("backdrop") === "light") {
    ctx.fillStyle = wash(ctx, 0, 0, canvas.width * .32, canvas.height, "#b4d7dc", "#f7f4df", "#e7bb97");
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  } else drawBackground(ctx, layout, null);
  const at = (kind: Kind, x: number, y: number, scale = 1) => {
    const item = { ...widget(kind), size: scale / Math.min(w / 1300, h / 770) };
    const rect = box({ ...item, x: 0, y: 0 }, w, h);
    return { ...item, x: (x - rect.x) / rect.dx, y: (y - rect.y) / rect.dy };
  };
  if (i < 0 && !gallery) {
    layout.items = portrait ? [
      at("clock", 37, 34), at("agenda", 37, 220), at("agents", 37, 434),
      at("moon", 53, 608), at("audio", 53, 804), at("watch", 79, 954),
      at("weather", 409, 34), at("tasks", 409, 292), at("note", 425, 588),
      at("date", 426, 826), at("focus", 435, 897, .54),
    ] : [
      at("clock", 68, 92), at("agenda", 68, 294), at("agents", 68, 524),
      at("weather", 444, 53), at("audio", 460, 308), at("tasks", 444, 449),
      at("moon", 820, 104), at("note", 820, 326), at("date", 821, 586),
      at("watch", 1170, 93), at("focus", 1155, 367, .54),
    ];
  }
  function draw(date: Date, contrast?: ReturnType<typeof wallpaperContrast>) {
    for (const item of layout.items) {
      const surface = params.get("surface");
      if (surface === "ink" || surface === "clear" || surface === "glass") item.surface = surface;
      item.style = Number(params.get("style") ?? 0);
    }
    const animate = drawWidgets(ctx, desktopFrame(studio, data), date, undefined, true, contrast, seconds);
    if (animate) animations.push(animate);
  }
  if (!gallery) {
    // Keep the sample clock, watch and focus countdown in sync, including
    // when the gallery is paused. The wallpaper never needs regenerating.
    const backdrop = makeCanvas(canvas.width, canvas.height);
    const bg = context(backdrop);
    bg.drawImage(canvas, 0, 0);
    const contrast = wallpaperContrast(bg);
    refresh = () => {
      ctx.drawImage(backdrop, 0, 0);
      animations.length = 0;
      const time = previewTime();
      draw(new Date(time), contrast);
      const period = refreshPeriod(layout, studio.timer, time);
      due = period ? time - time % period + period : 0;
    };
    refresh();
  } else [
    forecast("Chamonix", "partly", 16, true, ["partly", "clear", "clear", "cloudy", "rain"]),
    forecast("Lisbon", "clear", 24, true, ["clear", "clear", "partly", "clear", "clear"]),
    forecast("Seoul", "clear", 11, false, ["clear", "clear", "partly", "partly", "cloudy"]),
    forecast("Oslo", "cloudy", 7, true, ["cloudy", "cloudy", "drizzle", "cloudy", "partly"]),
    forecast("Edinburgh", "fog", 5, true, ["fog", "fog", "cloudy", "cloudy", "partly"]),
    forecast("Kyoto", "drizzle", 13, true, ["drizzle", "rain", "rain", "cloudy", "cloudy"]),
    forecast("London", "rain", 8, true, ["rain", "rain", "drizzle", "cloudy", "partly"]),
    forecast("Montréal", "snow", -6, true, ["snow", "cloudy", "snow", "snow", "snow"]),
    forecast("Porto-Novo", "storm", 27, false, ["storm", "storm", "rain", "rain", "partly"]),
  ].forEach((reading, j) => {
    layout.items = [portrait
      ? at("weather", 37 + (j % 2) * 372, 36 + Math.floor(j / 2) * 262)
      : at("weather", 44 + (j % 3) * 384, 40 + Math.floor(j / 3) * 264)];
    data.weather = quiet.checked ? undefined : reading;
    draw(new Date(2026, 8, 18, quiet.checked ? [5, 7, 9, 11, 12, 14, 16, 18, 22][j] : 9));
  });
  motion.disabled = !animations.length;
  schedule();
}
narrow.onchange = render;
render();
