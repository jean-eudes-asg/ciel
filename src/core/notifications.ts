// Notifications from other apps, shown in the island (island/notifications.ts):
// new mail in Gmail (src-tauri/src/gmail.rs), and what websites in Chrome, Edge
// or Brave show (the Ciel for Chrome extension, through `ciel-hook --chrome`;
// src-tauri/src/notify.rs), the other apps' (notify.rs too on Linux,
// src-tauri/src/popups.rs on Windows), and what
// monitoring tools send the Alerts pill (alerts.rs). Pure rules here; nothing is stored, nothing is kept
// past the queue.

export type NotificationSource = "chrome" | "gmail" | "desktop" | "ciel" | "alerts" | "system" | "timers" | "weather";

export interface CielNotification {
  /** Unique, given by Rust. */
  id: string;
  source: NotificationSource;
  /** The app or site it comes from: "Gmail", "WhatsApp", "calendar.google.com". */
  app: string;
  title: string;
  body: string;
  /** A data: URL, or null. */
  icon: string | null;
  /** Unix ms. */
  at: number;
  /** A notification with the same tag replaces the older one (a site updating its own). */
  tag: string | null;
  /** The card's own buttons instead of Open (a meeting's Take notes and Join); the last is the white one. */
  buttons: NotificationButton[];
  /** Unix ms: the card stays in the island until then (a meeting's start), whatever the setting says. */
  until: number | null;
  /** A meeting's start and end, Unix ms. */
  time: { start: number; end: number } | null;
}

export interface NotificationButton {
  /** What comes back to Rust as the action. */
  id: string;
  label: string;
}

/** How long a notification shows in the island before it folds away (unless hovered), without a setting. */
export const SHOW_MS = 7000;
/** The choices for how long, in seconds (Settings); 0 is until opened or dismissed. */
export const SHOW_CHOICES = [5, 7, 10, 20, 0] as const;
/** The most kept waiting. */
export const MAX_QUEUED = 20;
/** The most kept in Ciel's list until seen (Rust keeps what Open needs for 64). */
export const MAX_UNSEEN = 50;

/** Longest title and body shown: a page can send a book. */
const MAX_TITLE = 160;
const MAX_BODY = 600;
/** An answer of the answer key's is read whole, scrolling in its card past a few lines. */
const MAX_ANSWER = 1500;
/** The answer key's tag (src-tauri/src/notes/answer.rs). */
const ANSWER_TAG = "meeting-answer";

const clip = (s: unknown, max: number) => {
  const text = typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/** Its lines kept: the answer key's sentence to say, then its detail. */
const clipLines = (s: unknown, max: number) => {
  const text = typeof s === "string" ? s.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n") : "";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/** What a card shown already says now: the answer key's, as the answer is written (src-tauri/src/notify.rs). */
export interface NotificationUpdate {
  id: string;
  title: string;
  body: string;
  /** Its buttons from now on (an answer's Copy, once it is whole); null: as they were. */
  buttons: NotificationButton[] | null;
  /** Until when it stays from now on, Unix ms; null: as long as any notification, from now; undefined: as it was. */
  until?: number | null;
}

/** An update as Rust sent it, checked and trimmed; null when it has nothing to show. */
export function parseNotificationUpdate(raw: unknown): NotificationUpdate | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const title = clip(r.title, MAX_TITLE);
  const body = clipLines(r.body, MAX_ANSWER);
  if (typeof r.id !== "string" || !r.id || (!title && !body)) return null;
  const update: NotificationUpdate = {
    id: r.id,
    title: title || body,
    body: title ? body : "",
    buttons: Array.isArray(r.buttons) ? parseButtons(r.buttons) : null,
  };
  // 0 from Rust (notify.rs AS_ANY): no end of its own any more.
  if (typeof r.until === "number" && Number.isFinite(r.until)) update.until = r.until > 0 ? r.until : null;
  return update;
}

/** The list with the update on its notification; unchanged when it isn't there. */
export function applyUpdate<T extends CielNotification>(list: readonly T[], u: NotificationUpdate): T[] {
  return list.map((n) => {
    if (n.id !== u.id) return n;
    // Only an answer is read whole.
    const body = isAnswerKeyCard(n) ? u.body : clipLines(u.body, MAX_BODY);
    return { ...n, title: u.title, body, ...(u.buttons ? { buttons: u.buttons } : {}), ...(u.until !== undefined ? { until: u.until } : {}) };
  });
}

/** A notification as Rust sent it, checked and trimmed; null when it has nothing to show. */
export function parseNotification(raw: unknown): CielNotification | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const source = r.source === "gmail" || r.source === "chrome" || r.source === "desktop" || r.source === "ciel" ||
    r.source === "alerts" || r.source === "system" || r.source === "timers" || r.source === "weather"
    ? r.source
    : null;
  const title = clip(r.title, MAX_TITLE);
  // An answer is read whole, its lines kept.
  const body = source === "ciel" && r.tag === ANSWER_TAG ? clipLines(r.body, MAX_ANSWER) : clip(r.body, MAX_BODY);
  if (!source || typeof r.id !== "string" || !r.id || (!title && !body)) return null;
  const icon = typeof r.icon === "string" && r.icon.startsWith("data:image/") ? r.icon : null;
  return {
    id: r.id,
    source,
    app: clip(r.app, 60) || { gmail: "Gmail", chrome: "Chrome", desktop: "", ciel: "Ciel", alerts: "Alerts", system: "System", timers: "Timers", weather: "Weather" }[source],
    title: title || body,
    body: title ? body : "",
    icon,
    at: typeof r.at === "number" && Number.isFinite(r.at) ? r.at : Date.now(),
    tag: typeof r.tag === "string" && r.tag ? r.tag : null,
    buttons: parseButtons(r.buttons),
    until: typeof r.until === "number" && Number.isFinite(r.until) ? r.until : null,
    time: parseTime(r.time),
  };
}

/** At most three, each with an id and a label. */
function parseButtons(raw: unknown): NotificationButton[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((b): b is Record<string, unknown> => !!b && typeof b === "object")
    .map((b) => ({ id: typeof b.id === "string" ? b.id : "", label: clip(b.label, 30) }))
    .filter((b) => b.id && b.id !== "dismiss" && b.label)
    .slice(0, 3);
}

function parseTime(raw: unknown): { start: number; end: number } | null {
  if (!raw || typeof raw !== "object") return null;
  const { start, end } = raw as Record<string, unknown>;
  if (typeof start !== "number" || !Number.isFinite(start)) return null;
  return { start, end: typeof end === "number" && Number.isFinite(end) && end >= start ? end : start };
}

/** "14:00 – 14:30" in the interface's language. */
export function timeSpan(time: { start: number; end: number }, lang?: string): string {
  const clock = (ms: number) => new Date(ms).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });
  return time.end > time.start ? `${clock(time.start)} – ${clock(time.end)}` : clock(time.start);
}

/**
 * How long the card shows, in ms; 0 is until opened or dismissed. A card
 * with an end of its own (a meeting) stays until then.
 */
export function showFor(n: CielNotification, seconds: unknown, now = Date.now()): number {
  if (n.until != null) return Math.max(1000, n.until - now);
  return typeof seconds === "number" && seconds >= 0 ? seconds * 1000 : SHOW_MS;
}

/**
 * The answer key's cards (src-tauri/src/notes/answer.rs): asked for with a key
 * press, so they show during the call the Notetaker records, and with do not
 * disturb on. Ciel's own, by their tag: a website's tag can't pass for one.
 */
export function isAnswerKeyCard(n: CielNotification): boolean {
  return n.source === "ciel" && n.tag === ANSWER_TAG;
}

/** Before a pop-up's number in Windows, in the id of the card that stands for it (src-tauri/src/popups.rs). */
export const POPUP_ID = "popup:";
/** How long the island may take to come out for one before Windows shows it (Rust waits a little longer). */
export const POPUP_WAIT_MS = 450;

/** Another app's on Windows: Rust hid Windows' pop-up for it, and waits to hear that the island has it. */
export function isPopup(n: CielNotification): boolean {
  return n.id.startsWith(POPUP_ID);
}

/**
 * The card to show next: the newest. During a call the Notetaker records, the
 * newest of the answer key's; the others wait for the call to end.
 */
export function nextToShow(queue: readonly CielNotification[], inCall: boolean): CielNotification | null {
  return (inCall ? queue.find(isAnswerKeyCard) : queue[0]) ?? null;
}

/**
 * The card's buttons beside Dismiss: its own, else Open. The answer key's
 * words (Ciel is thinking…) have nothing to open: Dismiss alone.
 */
export function cardButtons(n: CielNotification, open: string): NotificationButton[] {
  if (n.buttons.length) return n.buttons;
  return isAnswerKeyCard(n) ? [] : [{ id: "open", label: open }];
}

/** An answer's Copy leaves its card in the island: it is still being read. */
export function keepsCard(n: CielNotification, action: string): boolean {
  return isAnswerKeyCard(n) && action === "copy";
}

/** The queue with `n` in front: one with the same app and tag goes, and the oldest past the cap. */
export function addNotification(queue: readonly CielNotification[], n: CielNotification, max = MAX_QUEUED): CielNotification[] {
  const rest = queue.filter((q) => q.id !== n.id && !(n.tag && q.tag === n.tag && q.app === n.app));
  return [n, ...rest].slice(0, max);
}
