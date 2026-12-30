// Layout coordinates use the free space around a widget. A widget aligned
// to the right stays there when the monitor size or aspect ratio changes.
import { N_, t } from "../i18n/i18n";
import type { Sky } from "../core/weather";

export const widgets = {
  clock: [N_("Clock"), 344, 162],
  agenda: [N_("Today"), 344, 190],
  agents: [N_("Agents"), 344, 150],
  weather: [N_("Weather"), 344, 234],
  audio: [N_("Soundscape"), 312, 120],
  focus: [N_("Focus"), 540, 610],
  moon: [N_("Moon"), 312, 172],
  tasks: [N_("Constellation"), 344, 272],
  note: [N_("Note"), 312, 210],
  watch: [N_("World clock"), 260, 274],
  date: [N_("Date"), 310, 54],
} as const;

export type Kind = keyof typeof widgets;
export type Surface = "glass" | "ink" | "clear";
export interface Widget {
  kind: Kind;
  x: number;
  y: number;
  size: number;
  opacity: number;
  surface: Surface;
  accent: string;
  style: number;
}

export interface Layout {
  name: string;
  image: string;
  span: boolean;
  zoom: number;
  x: number;
  y: number;
  dim: number;
  items: Widget[];
}

export interface Studio {
  enabled: boolean;
  active: number;
  layouts: Layout[];
  note: string;
  tasks: { text: string; done: boolean }[];
  timer: { minutes: number; end: number; remaining: number };
  sound: number;
  zone: string;
}

export const roman = [
  { point: [.522, .504], caption: N_("The bright central region is a nursery for massive stars."),
    id: "orion", name: N_("Orion Nebula"), slug: "orion-nebula", zoom: 1.24, x: .44, y: .5, color: "#ffbf95" },
  { point: [.468, .456], caption: N_("Look for faint shells around the galaxy and its smaller neighbor, NGC 1317."),
    id: "fornax", name: N_("Fornax A"), slug: "fornax-a", zoom: 1.72, x: .468, y: .505, color: "#ffce92" },
  { point: [.455, .577], caption: N_("Massive stars carved the blue bubble of Gum 31 out of gas and dust."),
    id: "carina", name: N_("Carina Nebula"), slug: "carina-nebula-complex", zoom: 1.87, x: .43, y: .55, color: "#a6daff" },
  { point: [.513, .458], caption: N_("Look past the bright foreground stars to see hundreds of galaxies."),
    id: "abell", name: N_("Abell 3128"), slug: "abell-3128", zoom: 1.62, x: .5, y: .45, color: "#87e8cb" },
  { point: [.4, .622], caption: N_("This view of the center of the Milky Way combines 28 fields of view."),
    id: "milky", name: N_("Milky Way"), slug: "galactic-center", zoom: 1.16, x: .5, y: .54, color: "#ffbb88" },
  { point: [.431, .696], caption: N_("Roman used eight filters to reveal millions of stars in this neighboring galaxy."),
    id: "lmc", name: N_("Large Magellanic Cloud"), slug: "large-magellanic-cloud", zoom: 1.55, x: .48, y: .5, color: "#a7caff" },
];

export const clamp = (n: number, low = 0, high = 1) => Math.min(high, Math.max(low, n));
export const source = (id: string) => roman.find((image) => image.id + ".jpg" === id);
export const presetNames = [N_("Work"), N_("Focus"), N_("Explore"), N_("Night")];
export function layoutName(layout: Layout, i: number) {
  return layout.name || t(presetNames[i] ?? "Desktop");
}

export function widget(kind: Kind, x = .5, y = .5): Widget {
  const surface = ["watch", "clock", "focus"].includes(kind) ? "clear" : "glass";
  return { kind, x, y, size: 1, opacity: 1, surface, accent: "", style: 0 };
}

export function framing(image: string) {
  const item = source(image);
  return { image, x: item?.x ?? .5, y: item?.y ?? .5, zoom: item?.zoom ?? 1 };
}

export function defaults(): Studio {
  const layouts = [
    [widget("clock", 0, .07), widget("agenda", 0, .49), widget("agents", 0, .89), widget("weather", 1, .115), widget("audio", 1, .9)],
    [widget("focus")],
    [widget("date", 0, .03)],
    [widget("watch", .04, .11), widget("tasks", 0, .92), widget("moon", 1, .14), widget("note", 1, .87)],
  ].map((items, i) => ({ name: "", ...framing(roman[i].id + ".jpg"), span: false, dim: .06, items }));
  return {
    enabled: false, active: 0, layouts, note: "", tasks: [], sound: 0, zone: "",
    timer: { minutes: 25, end: 0, remaining: 1500 },
  };
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? value as Record<string, unknown> : {};
const num = (v: unknown, fallback: number, min = 0, max = 1) =>
  typeof v === "number" && Number.isFinite(v) ? clamp(v, min, max) : fallback;
const string = (v: unknown, n: number) => typeof v === "string" ? v.slice(0, n) : "";

function parseLayout(raw: unknown, fallback: Layout): Layout {
  const r = record(raw);
  if (!Array.isArray(r.items)) return fallback;
  const items = new Map<Kind, Widget>();
  for (const value of r.items) {
    const w = record(value);
    if (typeof w.kind !== "string" || !Object.hasOwn(widgets, w.kind)) continue;
    const kind = w.kind as Kind;
    const base = widget(kind);
    items.set(kind, {
      kind, x: num(w.x, .5), y: num(w.y, .5), size: num(w.size, 1, .5, 2.2), opacity: num(w.opacity, 1, .3),
      surface: w.surface === "clear" || w.surface === "glass" || w.surface === "ink" ? w.surface : base.surface,
      accent: typeof w.accent === "string" && /^#[\da-f]{6}$/i.test(w.accent) ? w.accent : "",
      style: Math.trunc(num(w.style, 0, 0, 2)),
    });
  }
  const image = string(r.image, 105);
  return {
    name: string(r.name, 32), items: [...items.values()], x: num(r.x, .5), y: num(r.y, .5),
    image: /^[a-z0-9_-]{1,100}\.(png|jpg)$/i.test(image) ? image : "",
    span: r.span === true, dim: num(r.dim, .06, 0, .85), zoom: r.zoom === 0 ? 0 : num(r.zoom, 1, 1, 4),
  };
}

export const zoneNames: Record<string, string> = {
  "": N_("Local time"),
  "Africa/Porto-Novo": N_("Porto-Novo"),
  "Europe/London": N_("London"),
  "America/New_York": N_("New York"),
  "Asia/Tokyo": N_("Tokyo"),
  "Asia/Nicosia": N_("Nicosia"),
};
export const zones = Object.keys(zoneNames);

export function studioPrefs(raw: unknown): Studio {
  const s = defaults(), r = record(raw);
  if (!Array.isArray(r.layouts) || !r.layouts.length) return s;
  r.layouts.slice(0, 24).forEach((l, i) => { s.layouts[i] = parseLayout(l, s.layouts[i] ?? structuredClone(s.layouts[0])); });
  s.active = Math.trunc(num(r.active, 0, 0, s.layouts.length - 1));
  s.enabled = r.enabled === true;
  s.note = string(r.note, 240);
  s.zone = typeof r.zone === "string" && zones.includes(r.zone) ? r.zone : "";
  s.sound = Math.trunc(num(r.sound, 0, 0, 2));
  if (Array.isArray(r.tasks)) {
    s.tasks = r.tasks.slice(0, 5).map(record).map(row => ({ text: string(row.text, 72), done: row.done === true }));
  }
  const timer = record(r.timer);
  const minutes = Math.round(num(timer.minutes, 25, 1, 120));
  s.timer = { minutes, remaining: num(timer.remaining, minutes * 60, 0, minutes * 60),
    end: num(timer.end, 0, 0, Number.MAX_SAFE_INTEGER) };
  return s;
}

export function timeLeft(timer: Studio["timer"], now: number) {
  return timer.end ? clamp(Math.ceil((timer.end - now) / 1000), 0, timer.minutes * 60) : timer.remaining;
}

/** Refresh the whole layout only for changing text. The watch hand moves independently. */
export function refreshPeriod(layout: Layout, timer: Studio["timer"], now: number) {
  if (timer.end > now && layout.items.some(i => i.kind === "focus")) return 1000;
  return layout.items.some(i => ["clock", "watch", "date", "agenda", "agents", "weather", "moon"].includes(i.kind))
    ? 60_000 : 0;
}

/** A widget edit leaves the picture underneath it alone. */
export function backgroundKey({ image, zoom, x, y, dim, span }: Layout) {
  return JSON.stringify([image, zoom, x, y, dim, span]);
}

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopSpan {
  width: number;
  height: number;
  screens: ScreenRect[];
}

export function primaryIndex(monitors: { primary: boolean }[]) {
  return Math.max(0, monitors.findIndex(m => m.primary));
}

// Keep the order of the live windows, even with screens left of or above
// the primary. Physical pixels line up only at a common scale. Mixed
// scale factors are not supported here.
export function desktopSpan(monitors: ScreenRect[]): DesktopSpan | undefined {
  if (monitors.length < 2) return;
  const x = Math.min(...monitors.map(m => m.x));
  const y = Math.min(...monitors.map(m => m.y));
  const width = Math.max(...monitors.map(m => m.x + m.width)) - x;
  const height = Math.max(...monitors.map(m => m.y + m.height)) - y;
  const screens = monitors.map(m => ({ x: m.x - x, y: m.y - y, width: m.width, height: m.height }));
  return { width, height, screens };
}

export function photoBox(l: Layout, width: number, height: number, iw: number, ih: number) {
  const scale = l.zoom ? Math.max(width / iw, height / ih) * l.zoom : Math.min(width / iw, height / ih);
  const w = iw * scale, h = ih * scale;
  const x = l.zoom ? clamp(width / 2 - w * l.x, width - w, 0) : (width - w) / 2;
  const y = l.zoom ? clamp(height / 2 - h * l.y, height - h, 0) : (height - h) / 2;
  return { x, y, w, h };
}

export function box(item: Widget, width: number, height: number) {
  const [, w, h] = widgets[item.kind];
  const left = width * .045, top = height * .085;
  const scale = Math.min(width / 1300, height / 770);
  const s = Math.min(item.size * scale, (width - 2 * left) / w, (height - 2 * top) / h);
  const dx = width - 2 * left - w * s, dy = height - 2 * top - h * s;
  return { x: left + dx * item.x, y: top + dy * item.y, w: w * s, h: h * s, dx, dy, s };
}

export interface DesktopData {
  agenda: { time: string; title: string }[];
  agents: { name: string; status: string; phase?: string }[];
  weather?: {
    place: string;
    temperature: string;
    sky: Sky;
    isDay: boolean;
    hours: { time: string; temperature: string; sky: Sky; isDay: boolean }[];
  };
  lat: number;
  lon: number;
}

export interface DesktopFrame {
  layout: Layout;
  data: DesktopData;
  timer: Studio["timer"];
  tasks: Studio["tasks"];
  sound: number;
  note: string;
  zone: string;
}

export function desktopFrame(s: Studio, data: DesktopData): DesktopFrame {
  const layout = s.layouts[s.active];
  const has = (kind: Kind) => layout.items.some(i => i.kind === kind);
  return {
    layout, data: { ...data, agenda: has("agenda") ? data.agenda : [], agents: has("agents") ? data.agents : [],
      weather: has("weather") ? data.weather : undefined },
    timer: s.timer, tasks: has("tasks") ? s.tasks : [], note: has("note") ? s.note : "", sound: s.sound, zone: s.zone,
  };
}
