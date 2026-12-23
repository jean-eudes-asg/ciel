// Home, the page the Ciel window opens on: your sky, right now, with Ciel in
// it. The real one (src/sky): the sun and the moon where they are for you,
// today's clouds drifting, the light of the hour, the same as his wallpaper.
// Over it, the greeting of the hour and what the sky does next, a line from
// sunrise to sunset with the sun on it, and the two things you do most here.
// Under it, your day: what you dictated, the time saved, the streak, the last
// dictations and the to-dos your calls left.
//
// The sky draws only while the page is on screen and the window visible, at
// a calm 24 frames a second; reduced motion keeps it still.

import { h, clear } from "../../views/dom";
import { t } from "../../i18n/i18n";
import { agentConnection } from "../../settings/agent-connection";
import { Bridge, emitToWindow } from "../../core/bridge";
import { DOCK_EVENTS } from "../../core/dock";
import { FlowBridge, type FlowEntry, type FlowStats, type Note, type Todo } from "../../core/flow";
import { SkyRenderer } from "../../sky/render";
import { toScreen } from "../../sky/draw";
import { lightFor, luma, mix } from "../../sky/palette";
import { DEFAULT_WALLPAPER, type WallpaperPrefs } from "../../sky/prefs";
import { sceneSpec, secondsOfDay, type SceneSpec } from "../../sky/scenes";
import { moonPhase, placeFor, sunTimes, type Place } from "../../sky/sun";
import type { HubContext } from "../shell";
import { icon, iconButton, keyLabel, number, shortCount } from "../ui";
import { watchVisibility } from "../visibility";
import { buildFlipClock } from "../../views/flipclock";
import { duration } from "./insights";

const FPS = 24;
/** Keep Ciel opposite the greeting, above the sea of clouds. */
const CIEL_SPOTS = [0.64, 0.84];

/** Ciel keeps his distance from the sun (or the moon), wherever it is in the day. */
function cielFor(spec: SceneSpec): SceneSpec["ciel"] {
  const light = spec.sun.elevation > -4 ? spec.sun : spec.moon;
  const lx = light ? toScreen(light.elevation, light.azimuth, spec.facing).x : 0;
  const spots = document.documentElement.dir === "rtl" ? CIEL_SPOTS.map(x => 1 - x) : CIEL_SPOTS;
  const x = spots.reduce((best, c) => (Math.abs(c - lx) > Math.abs(best - lx) ? c : best));
  return { size: 0.3, x, y: 0.52 };
}

const lang = () => document.documentElement.lang || undefined;
const hhmm = (d: Date) => d.toLocaleTimeString(lang(), { hour: "numeric", minute: "2-digit" });
const todayKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function greeting(hour: number): string {
  if (hour >= 5 && hour < 12) return t("Good morning");
  if (hour >= 12 && hour < 18) return t("Good afternoon");
  if (hour >= 18 && hour < 23) return t("Good evening");
  return t("Good night");
}

/** What the sky does next, in a sentence. */
function skyLine(now: Date, place: Place): string {
  const { sunrise, sunset } = sunTimes(now, place.lat, place.lon);
  if (!sunrise || !sunset) return "";
  if (now < sunrise) return t("The sun rises at {0}.", { 0: hhmm(sunrise) });
  if (now < sunset) {
    const left = (sunset.getTime() - now.getTime()) / 60_000;
    return left <= 75
      ? t("Golden hour: the sun sets at {0}.", { 0: hhmm(sunset) })
      : t("The sun sets at {0}.", { 0: hhmm(sunset) });
  }
  const lit = Math.round(((1 - Math.cos(2 * Math.PI * moonPhase(now))) / 2) * 100);
  return t("Tonight the moon is {0}% lit.", { 0: lit });
}

/** Sunrise, the sun now, sunset: where the day stands. */
function dayLine(now: Date, place: Place): HTMLElement | null {
  const { sunrise, sunset } = sunTimes(now, place.lat, place.lon);
  if (!sunrise || !sunset) return null;
  const k = (now.getTime() - sunrise.getTime()) / (sunset.getTime() - sunrise.getTime());
  const sun = h("i", { class: k < 0 || k > 1 ? "home-sun night" : "home-sun" });
  sun.style.left = `${Math.min(1, Math.max(0, k)) * 100}%`;
  const done = h("i", { class: "home-day-done" });
  done.style.width = `${Math.min(1, Math.max(0, k)) * 100}%`;
  return h("div", { class: "home-day" },
    h("span", { class: "home-day-time", text: hhmm(sunrise) }),
    h("div", { class: "home-day-track" }, done, sun),
    h("span", { class: "home-day-time", text: hhmm(sunset) }),
  );
}

// ── The sky ───────────────────────────────────────────────────────────────────

interface Sky {
  el: HTMLElement;
  stop(): void;
}

function buildSky(prefs: WallpaperPrefs, ctx: HubContext, main: string | undefined, onTone: (dark: boolean) => void): Sky {
  const canvas = h("canvas", { class: "home-sky-canvas" }) as HTMLCanvasElement;
  const renderer = new SkyRenderer();
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const date = h("div", { class: "home-date" });
  const hello = h("h1", { class: "home-hello" });
  const line = h("p", { class: "home-skyline" });
  const words = h("div", { class: "home-words" }, date, hello, line);
  const status = ctx.status;
  const key = keyLabel(status.keys === "wayland" ? "wayland" : status.prefs.key, status.platform);
  const dictate = h("button", { class: "home-glass", onclick: () => ctx.navigate("dictation") },
    icon("mic"),
    h("span", {
      text: !status.prefs.enabled
        ? t("Turn on dictation")
        : status.models.parakeet.state !== "ready"
          ? t("Download the voice model to dictate")
          : t("Hold {0} to dictate", { 0: key }),
    }),
  );
  const record = h("button", {
    class: "home-glass",
    onclick: () => void FlowBridge.startNote().then(() => ctx.navigate("notes"), () => ctx.navigate("notes")),
  }, icon("record"), h("span", { text: t("Record a call") }));

  const actions = h("div", { class: "home-actions" });
  if (main) {
    actions.append(h("button", {
      class: "home-glass",
      onclick: () => void emitToWindow("island", DOCK_EVENTS.open, "agents"),
    }, icon("island"), h("span", { text: t("Agents") })));
  }
  if (!main || status.prefs.enabled) actions.append(dictate);
  if (!main) actions.append(record);

  const flip = buildFlipClock("home-flip");
  const foot = h("div", { class: "home-sky-foot" }, actions);
  const el = h("section", { class: "home-sky" },
    canvas, h("div", { class: "home-sky-shade" }), words, flip.el, foot,
  );

  let visible = false;
  let frame = 0;
  let minute = 0;
  let last = -Infinity;
  let spec: SceneSpec;
  const draw = (now: number) => {
    frame = 0;
    if (!visible) return;
    if (now - last >= 1000 / FPS) {
      last = now;
      const c = canvas.getContext("2d");
      if (c) renderer.render(c, spec, secondsOfDay(new Date()), { still: motion.matches });
    }
    if (!motion.matches) frame = requestAnimationFrame(draw);
  };
  const repaint = () => {
    if (!visible) return;
    last = -Infinity;
    if (!frame) frame = requestAnimationFrame(draw);
  };
  const fit = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(canvas.clientWidth * dpr);
    const hgt = Math.round(canvas.clientHeight * dpr);
    if (w > 1 && hgt > 1 && (canvas.width !== w || canvas.height !== hgt)) {
      canvas.width = w;
      canvas.height = hgt;
      repaint();
    }
  };

  // Keep the clock, date, greeting and daylight position on the same minute,
  // including after sleep and when the sky itself is still.
  const refresh = () => {
    const now = new Date();
    const place = placeFor(prefs.lat, prefs.lon, now);
    const base = sceneSpec(now, "idle", prefs, { place });
    spec = { ...base, ciel: cielFor(base) };
    const l = lightFor(spec.theme, spec.sun.elevation, spec.afterglow);
    onTone(luma(mix(mix(l.upper, l.mid, 0.5), l.zenith, 0.3)) < 150);
    date.textContent = now.toLocaleDateString(lang(), { weekday: "long", day: "numeric", month: "long" });
    hello.textContent = greeting(now.getHours());
    line.textContent = skyLine(now, place);
    foot.querySelector(".home-day")?.remove();
    const day = dayLine(now, place);
    if (day) foot.append(day);
    flip.set(now);
    repaint();
    minute = window.setTimeout(refresh, 60_000 - now.getTime() % 60_000 + 20);
  };
  const resized = new ResizeObserver(fit);
  motion.addEventListener("change", repaint);
  const disconnect = watchVisibility(canvas, active => {
    visible = active;
    if (active) {
      refresh();
      fit();
      resized.observe(canvas);
    } else {
      resized.disconnect();
      window.clearTimeout(minute);
      cancelAnimationFrame(frame);
      frame = 0;
    }
  });
  return {
    el,
    stop() {
      disconnect();
      motion.removeEventListener("change", repaint);
      flip.dispose();
    },
  };
}

// ── Your day ──────────────────────────────────────────────────────────────────

function tile(cls: string, value: string, caption: string, extra?: HTMLElement): HTMLElement {
  return h("div", { class: `home-tile ${cls}` },
    h("b", { class: "home-tile-value", text: value }),
    h("span", { class: "home-tile-caption", text: caption }),
    ...(extra ? [extra] : []),
  );
}

/** The last seven days of words, today brightest. */
function spark(stats: FlowStats | null): HTMLElement {
  const days = (stats?.daily ?? []).slice(-7);
  const max = Math.max(1, ...days.map(([, w]) => w));
  const bars = h("div", { class: "home-spark" });
  days.forEach(([key, w], i) => {
    const bar = h("i", { class: i === days.length - 1 ? "today" : "", title: `${key} · ${number(w)}` });
    bar.style.height = `${Math.max(w ? 10 : 4, (w / max) * 100)}%`;
    bars.append(bar);
  });
  return bars;
}

function recent(entries: FlowEntry[]): HTMLElement {
  const list = h("div", { class: "home-list" });
  for (const e of entries.slice(0, 3)) {
    const when = new Date(e.date);
    const day = todayKey(when) === todayKey() ? hhmm(when) : when.toLocaleDateString(lang(), { day: "numeric", month: "short" });
    list.append(h("div", { class: "home-item" },
      h("div", { class: "home-item-text", text: e.text }),
      h("div", { class: "home-item-meta" },
        h("span", { text: [e.app, day].filter(Boolean).join(" · ") }),
        iconButton("copy", t("Copy"), () => void FlowBridge.copy(e.text)),
      ),
    ));
  }
  if (!entries.length) list.append(h("div", { class: "home-empty", text: t("Dictate in an app and it shows here.") }));
  return list;
}

function todos(notes: Note[]): HTMLElement {
  const open: [Note, Todo][] = [];
  for (const n of notes) for (const td of n.todos) if (!td.done) open.push([n, td]);
  const list = h("div", { class: "home-list" });
  for (const [note, td] of open.slice(0, 5)) {
    const box = h("input", { type: "checkbox" }) as HTMLInputElement;
    const item = h("label", { class: "home-todo" },
      box,
      h("span", { class: "home-todo-text" },
        h("span", { text: td.text }),
        h("small", { text: [note.title, td.owner, td.due].filter(Boolean).join(" · ") }),
      ),
    );
    box.addEventListener("change", () => {
      item.classList.add("done");
      void FlowBridge.toggleTodo(note.id, td.id);
    });
    list.append(item);
  }
  if (!open.length) list.append(h("div", { class: "home-empty", text: t("Nothing left to do from your calls.") }));
  return list;
}

function panel(title: string, more: () => void, body: HTMLElement): HTMLElement {
  return h("div", { class: "home-panel" },
    h("div", { class: "home-panel-head" },
      h("span", { text: title }),
      h("button", { class: "home-more", text: "→", title, onclick: more }),
    ),
    body,
  );
}

export async function homePage(page: HTMLElement, ctx: HubContext) {
  page.classList.add("home");
  let left = false;
  ctx.onLeave = () => { left = true; };
  const [boot, stats, history, notes] = await Promise.all([
    Bridge.boot().catch(() => null),
    FlowBridge.stats(),
    FlowBridge.history(),
    FlowBridge.notes(),
  ]);
  if (left) return;
  const prefs = boot?.settings?.wallpaper ?? DEFAULT_WALLPAPER;
  const main = boot?.settings.mainPill;
  const sky = buildSky(prefs, ctx, main, (dark) => page.classList.toggle("home-dark-sky", dark));
  ctx.onLeave = () => sky.stop();

  const today = (stats?.daily ?? []).find(([key]) => key === todayKey())?.[1] ?? 0;
  const tiles = h("div", { class: "home-tiles" },
    tile("words", shortCount(today), t("words dictated today"), spark(stats)),
    tile("saved", duration(stats?.week.minutesSaved ?? 0), t("saved this week")),
    tile("streak", number(stats?.streak ?? 0), t("days in a row")),
  );
  const panels = h("div", { class: "home-panels" },
    panel(t("Recent dictations"), () => ctx.navigate("dictation"), recent(history ?? [])),
    panel(t("To-dos from your calls"), () => ctx.navigate("notes"), todos((notes?.notes ?? []).filter((n) => n.status === "ready"))),
  );
  clear(page);
  page.append(sky.el);
  if (main) page.append(panel(t("Agents"), () => ctx.navigate("agents"), agentConnection(main)));
  if (!main || ctx.status.prefs.enabled || history?.length || notes?.notes.length) page.append(tiles, panels);
}
