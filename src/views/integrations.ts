// Integration cards shown in the overview's left card — DOM ports of
// IntegrationCardView and friends from IslandViewContent.swift.
//
// Cal.com is the one simplification: macOS shows a three-level calendar
// (month → day → booking); here it is the list of upcoming bookings.

import { h, svg, clear, dot } from "./dom";
import { ICONS } from "./icons";
import { State, type AgentTask } from "../core/state";
import { Bridge } from "../core/bridge";
import { isComingSoon, pillDefinition } from "../core/pills";
import { refreshHookPills } from "../island/integrations";
import { readActivity, readPulse, readStats } from "../core/github";
import { githubDetail, githubPulseCard } from "./github";
import { SYSTEM_ID, hasSystemData, renderSystem } from "./system";
import { N_, language, t } from "../i18n/i18n";

/** Same shape as the Swift `timeAgo` computed properties. */
export function timeAgo(value: unknown): string {
  const date = typeof value === "number" ? new Date(value) : new Date(String(value));
  const diff = (Date.now() - date.getTime()) / 1000;
  if (!Number.isFinite(diff)) return "";
  if (diff < 60) return t("just now");
  if (diff < 3600) return t("{n}m", { n: Math.floor(diff / 60) });
  if (diff < 86400) return t("{n}h", { n: Math.floor(diff / 3600) });
  return t("{n}d", { n: Math.floor(diff / 86400) });
}

function header(color: string, name: string, kind: string, extra?: Node): HTMLElement {
  const row = h("div", { class: "int-head" }, dot(color, 7), h("b", { text: name }), h("span", { text: kind }));
  if (extra) row.append(extra);
  return row;
}

/** Highlighted first row + plain rows, the layout every list card shares. */
function listRow(accent: string, first: boolean, ...children: Node[]): HTMLElement {
  const row = h("div", { class: first ? "int-row first" : "int-row" }, dot(accent, 5), ...children);
  if (first) row.style.background = `${accent}14`;
  return row;
}

function get(id: string): Record<string, unknown> {
  return (State.integrations[id]?.data ?? {}) as Record<string, unknown>;
}

function arr(id: string, key: string): Record<string, unknown>[] {
  const v = get(id)[key];
  return Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
}

// ── Not configured / idle ─────────────────────────────────────────────────────

const OPEN_URLS: Record<string, string> = {
  integration_resend: "https://resend.com/emails",
  integration_gmail: "https://mail.google.com",
  integration_vercel: "https://vercel.com/dashboard",
  integration_github: "https://github.com",
  integration_stripe: "https://dashboard.stripe.com/payments",
  integration_notion: "https://notion.so",
  integration_calcom: "https://app.cal.com/bookings",
};

/** IntegrationCardView.statusLabel on macOS. */
export function idleStatus(
  id: string,
  info: { configured: boolean; error: string | null } | undefined,
  chatModel: string,
): { label: string; color: string } {
  if (isComingSoon(id)) return { label: t("Coming soon"), color: "#6B7079" };
  if (info?.error) return { label: info.error, color: "#F4505E" };
  const configured = info?.configured ?? false;
  const def = pillDefinition(id);
  const ok = (label: string) => ({ label, color: "#22C55E" });
  const missing = (label: string) => ({ label, color: "#F4505E" });
  // Pills driven by hooks never have a key: they are connected once the hooks
  // are in place (Mac #183). A session replaces this card; nothing is loading.
  if (def?.connect.kind === "hooks") return configured ? ok(t("Hooks installed")) : missing(t("Hooks not installed"));
  if (def?.connect.kind === "none") return ok(t("Ready · no setup needed"));
  if (def?.connect.kind === "server") return configured ? ok(t("Connected")) : missing(t("Not connected"));
  if (id === "integration_calendar" && !configured) return missing(t("No calendar link yet"));
  if (def?.category === "ai") {
    if (!configured) return missing(t("Key not configured"));
    return ok(id === "ai_anthropic" ? t("Key configured · {model}", { model: chatModel }) : t("Key configured"));
  }
  return configured ? ok(t("Connected · loading…")) : missing(t("Key not configured"));
}

function idleCard(task: AgentTask, openSettings: () => void): HTMLElement {
  const info = State.integrations[task.id];
  const configured = info?.configured ?? false;
  const def = pillDefinition(task.id);
  const status = idleStatus(task.id, info, State.settings.model);

  const actions = h("div", { class: "int-actions" });
  if (task.id === "integration_claude") {
    actions.append(
      h("button", {
        class: "link-btn",
        style: `color:${task.color}b3`,
        text: t("Open Visual Studio Code"),
        onclick: () => void Bridge.openInVSCode(task.sessionCwd ?? null),
      }),
    );
  } else if (task.id === "agent_claude-desktop") {
    actions.append(
      h("button", {
        class: "link-btn",
        style: `color:${task.color}d9`,
        text: t("Open Claude"),
        onclick: () => void Bridge.openClaudeDesktop(),
      }),
    );
  } else if (task.id === "integration_n8n") {
    actions.append(
      h("button", {
        class: "link-btn",
        style: `color:${task.color}d9`,
        text: t("Open {name}", { name: "n8n" }),
        onclick: () => void Bridge.openN8n(),
      }),
    );
  } else if (OPEN_URLS[task.id]) {
    actions.append(
      h("button", {
        class: "link-btn",
        style: `color:${task.color}d9`,
        text: t("Open {name}", { name: task.name }),
        onclick: () => void Bridge.openUrl(OPEN_URLS[task.id]),
      }),
    );
  }
  const hookPill = def?.connect.kind === "hooks";
  if (isComingSoon(task.id) || def?.connect.kind === "none") {
    // Nothing to set up, and nothing to refresh.
  } else if (configured && (hookPill || def?.category !== "ai")) {
    actions.append(
      h("button", {
        class: "link-btn",
        style: `color:${task.color}d9`,
        text: t("Refresh"),
        // A hook pill has nothing to poll: look at its hooks again instead.
        onclick: () => void (hookPill ? refreshHookPills() : Bridge.refreshIntegration(task.id)),
      }),
    );
  } else if (!configured) {
    actions.append(
      h("button", { class: "link-btn", style: "color:var(--dim-2)", text: t("Settings…"), onclick: openSettings }),
    );
  }

  return h(
    "div",
    { class: "int-card" },
    header(
      task.color,
      task.id === "integration_claude" ? def!.name : task.name,
      t(def?.subtitle ?? N_("Integration")),
    ),
    h("div", { class: "int-status" }, dot(status.color, 5), h("span", { text: status.label })),
    actions,
  );
}

// ── Vercel ────────────────────────────────────────────────────────────────────

function vercelCard(onDetail: () => void): HTMLElement {
  const deployments = arr("integration_vercel", "deployments");
  const rows = h("div", { class: "int-rows" });
  deployments.slice(0, rowsShown()).forEach((d, i) => {
    const accent = d.state === "READY" ? "#22C55E" : "#F4505E";
    const name = h("span", { class: "int-name", text: String(d.projectName ?? "") });
    const ago = h("span", { class: "int-ago", text: timeAgo(d.createdAt) });
    if (i === 0) {
      const more = h(
        "button",
        { class: "int-more", title: t("Details"), onclick: onDetail },
        svg(ICONS.ellipsis, 8),
      );
      rows.append(listRow(accent, true, name, ago, more));
    } else {
      rows.append(listRow(accent, false, name, ago));
    }
  });
  return h("div", { class: "int-card" }, header("#7C5CFF", "Vercel", t("Deployments")), rows);
}

function vercelDetail(onBack: () => void): HTMLElement {
  const d = arr("integration_vercel", "deployments")[0] ?? {};
  const success = d.state === "READY";
  const accent = success ? "#22C55E" : "#F4505E";
  const status = success ? t("Ready") : d.state === "CANCELED" ? t("Canceled") : t("Error");
  const body = h("div", { class: "int-detail-body" });
  if (d.commitMessage) body.append(h("div", { class: "int-commit", text: String(d.commitMessage) }));
  const meta = h("div", { class: "int-meta" });
  if (d.branch) meta.append(h("span", { text: String(d.branch) }));
  meta.append(h("span", { text: t("{time} ago", { time: timeAgo(d.createdAt) }) }));
  body.append(meta);
  if (d.url) {
    body.append(
      h("button", {
        class: "int-link",
        text: String(d.url),
        onclick: () => void Bridge.openUrl(`https://${d.url}`),
      }),
    );
  }
  return h(
    "div",
    { class: "int-card detail" },
    h(
      "div",
      { class: "int-detail-head" },
      h("button", { class: "int-back", onclick: onBack }, svg(ICONS.chevronLeft, 10, { stroke: 2.4 })),
      dot(accent, 6),
      h("b", { text: String(d.projectName ?? t("Deployment")) }),
      h("span", { class: "int-badge", style: `color:${accent};background:${accent}24`, text: status }),
    ),
    body,
  );
}

// ── Resend ────────────────────────────────────────────────────────────────────

function resendCard(): HTMLElement {
  const emails = arr("integration_resend", "emails");
  const total = get("integration_resend").total;
  const extra =
    total != null
      ? h("span", { class: "int-total" }, h("i", { class: "pulse" }), h("span", { text: String(total) }))
      : undefined;
  const rows = h("div", { class: "int-rows" });
  emails.slice(0, rowsShown()).forEach((e, i) => {
    const delivered = e.lastEvent === "delivered";
    const accent = delivered ? "#22C55E" : "#F4505E";
    const to = Array.isArray(e.to) ? String(e.to[0] ?? "?") : "?";
    const short = to.split("@")[0];
    const cells: Node[] = [
      h("span", { class: "int-name", text: short }),
      h("span", { class: "int-ago", text: timeAgo(e.createdAt) }),
    ];
    if (i === 0 && e.subject) cells.push(h("span", { class: "int-sub", text: String(e.subject) }));
    rows.append(listRow(accent, i === 0, ...cells));
  });
  return h("div", { class: "int-card" }, header("#22C55E", "Resend", t("Emails"), extra), rows);
}

// ── Gmail ─────────────────────────────────────────────────────────────────────

/** The unread count, and the latest unread mails: a click opens one in Gmail. */
function gmailCard(): HTMLElement {
  const unread = get("integration_gmail").unread;
  const extra = h("span", { class: "int-total" }, h("i", { class: "pulse" }), h("span", { text: String(unread ?? 0) }));
  const rows = h("div", { class: "int-rows" });
  arr("integration_gmail", "mails").slice(0, rowsShown()).forEach((m, i) => {
    const row = listRow("#EA4335", i === 0,
      h("span", { class: "int-name", text: String(m.from ?? "") }),
      h("span", { class: "int-sub", text: String(m.subject ?? "") }),
    );
    row.style.cursor = "pointer";
    const url = typeof m.url === "string" && m.url.startsWith("https://mail.google.com/") ? m.url : "https://mail.google.com";
    row.addEventListener("click", () => void Bridge.openUrl(url));
    rows.append(row);
  });
  return h("div", { class: "int-card" }, header("#EA4335", "Gmail", t("Inbox"), extra), rows);
}

// ── Alerts ────────────────────────────────────────────────────────────────────

const SEVERITY_COLORS: Record<string, string> = { critical: "#F4505E", warning: "#F5A524", info: "#7FB4EA" };

/**
 * What monitoring tools say is still wrong, the worst first (src-tauri/src/alerts.rs):
 * a click opens the page its tool sent, ✕ takes it off the list. Nothing wrong: all clear.
 */
/** Which computer has the keyboard and mouse, and the paired computers. */
function linkCard(): HTMLElement {
  const id = "integration_link";
  const data = get(id);
  const name = typeof data.with === "string" ? data.with : "";
  const away = data.state === "driving" || data.state === "driven";
  const line = data.state === "driving" ? t("Using {name}", { name })
    : data.state === "driven" ? t("{name} is using this computer", { name })
    : t("The keyboard and mouse are on this computer");
  const rows = h("div", { class: "int-rows" });
  // While another computer is involved, the way back is on screen.
  rows.append(listRow("#A78BFA", true, h("span", { class: "int-name", text: line }),
    h("span", { class: "int-sub", text: away && typeof data.shortcut === "string" ? data.shortcut : "" })));
  arr(id, "peers").slice(0, rowsShown()).forEach((p) => {
    rows.append(listRow(p.up ? "#22C55E" : "#6B7079", false, h("span", { class: "int-name", text: String(p.name ?? "") }),
      h("span", { class: "int-sub", text: p.up ? t("Connected") : t("Not connected") })));
  });
  return h("div", { class: "int-card" }, header("#A78BFA", "Link", t("One keyboard and mouse")), rows);
}

function alertsCard(): HTMLElement {
  const id = "integration_alerts";
  const active = arr(id, "active");
  const extra = h("span", { class: "int-total" }, h("i", { class: "pulse" }), h("span", { text: String(active.length) }));
  const rows = h("div", { class: "int-rows" });
  if (active.length === 0) {
    const port = get(id).port;
    rows.append(listRow("#22C55E", true,
      h("span", { class: "int-name", text: t("All clear") }),
      h("span", { class: "int-sub", text: typeof port === "number" ? t("Listening on port {port}", { port }) : "" }),
    ));
  }
  active.slice(0, rowsShown()).forEach((a, i) => {
    const color = SEVERITY_COLORS[String(a.severity)] ?? SEVERITY_COLORS.warning;
    const sub = [a.source, a.detail].filter((s) => typeof s === "string" && s).join(" · ");
    const dismiss = h("button", {
      class: "int-dismiss",
      title: t("Dismiss"),
      text: "✕",
      onclick: (e: Event) => {
        e.stopPropagation();
        void Bridge.alertsDismiss(String(a.key));
      },
    });
    const row = listRow(color, i === 0,
      h("span", { class: "int-name", text: String(a.title ?? "") }),
      h("span", { class: "int-sub", text: sub }),
      h("span", { class: "int-ago", text: timeAgo(a.at) }),
      dismiss,
    );
    if (typeof a.url === "string" && /^https?:\/\//.test(a.url)) {
      const url = a.url;
      row.style.cursor = "pointer";
      row.addEventListener("click", () => void Bridge.openUrl(url));
    }
    rows.append(row);
  });
  return h("div", { class: "int-card" }, header("#F97316", "Alerts", t("Monitoring"), extra), rows);
}

// ── GitHub ────────────────────────────────────────────────────────────────────

function statRow(icon: string, color: string, label: string, value: string): HTMLElement {
  return h(
    "div",
    { class: "int-stat" },
    h("i", { class: "int-stat-icon", style: `color:${color}` }, svg(icon, 10)),
    h("span", { class: "int-stat-label", text: label }),
    h("span", { class: "int-stat-value", text: value }),
  );
}

function githubCard(): HTMLElement {
  const d = get("integration_github");
  const stars = Number(d.totalStars ?? 0);
  const repos = Number(d.totalRepos ?? 0);
  const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  return h(
    "div",
    { class: "int-card" },
    header("#F4505E", "GitHub", t("Overview")),
    h(
      "div",
      { class: "int-stats" },
      statRow(ICONS.star, "#F5A524", t("Total stars"), fmt(stars)),
      statRow(ICONS.stack, "#6B7079", t("Repositories"), String(repos)),
    ),
  );
}

// ── Stripe ────────────────────────────────────────────────────────────────────

function stripeCard(): HTMLElement {
  const d = get("integration_stripe");
  const balance = (Number(d.balance ?? 0) / 100).toFixed(2);
  const currency = String(d.currency ?? "eur").toUpperCase();
  const rows = h("div", { class: "int-rows tight" });
  for (const p of arr("integration_stripe", "payments")) {
    const success = p.status === "succeeded";
    const accent = success ? "#22C55E" : "#F4505E";
    rows.append(
      h(
        "div",
        { class: "int-row" },
        dot(accent, 5),
        h("span", { class: "int-name", text: String(p.description ?? t("Payment")) }),
        h("span", {
          class: "int-amount",
          style: "color:#22c55e",
          text: `+${(Number(p.amount ?? 0) / 100).toFixed(2)}`,
        }),
        h("span", { class: "int-ago", text: timeAgo(p.createdAt) }),
      ),
    );
  }
  return h(
    "div",
    { class: "int-card" },
    header("#0570DE", "Stripe", t("Payments")),
    h("div", { class: "int-balance" }, h("span", { text: balance }), h("i", { text: currency })),
    rows,
  );
}

// ── Notion ────────────────────────────────────────────────────────────────────

function notionCard(): HTMLElement {
  const rows = h("div", { class: "int-rows tight" });
  for (const p of arr("integration_notion", "pages").slice(0, rowsShown())) {
    rows.append(
      h(
        "button",
        {
          class: "int-page",
          onclick: () => {
            if (typeof p.url === "string") void Bridge.openUrl(p.url);
          },
        },
        p.emoji
          ? h("span", { class: "int-emoji", text: String(p.emoji) })
          : h("i", { class: "int-emoji" }, svg(ICONS.doc, 9)),
        h("span", { class: "int-name", text: String(p.title ?? t("Untitled")) }),
        h("span", { class: "int-ago", text: timeAgo(p.lastEditedAt) }),
      ),
    );
  }
  return h("div", { class: "int-card" }, header("#E8E8E8", "Notion", t("Recent")), rows);
}

// ── Cal.com ───────────────────────────────────────────────────────────────────

function calcomCard(): HTMLElement {
  const bookings = arr("integration_calcom", "bookings")
    .slice()
    .sort((a, b) => new Date(String(a.start)).getTime() - new Date(String(b.start)).getTime());
  const rows = h("div", { class: "int-rows tight" });
  if (bookings.length === 0) {
    rows.append(h("div", { class: "int-empty", text: t("No calls scheduled") }));
  }
  for (const b of bookings.slice(0, rowsShown())) {
    const when = new Date(String(b.start));
    const day = when.toLocaleDateString(language(), { day: "2-digit", month: "2-digit" });
    const time = when.toLocaleTimeString(language(), { hour: "2-digit", minute: "2-digit" });
    rows.append(
      h(
        "div",
        { class: "int-row" },
        dot("#C9956A", 4),
        h("span", { class: "int-time", text: `${day} ${time}` }),
        h("span", { class: "int-name", text: String(b.title ?? t("Meeting")) }),
      ),
    );
  }
  return h("div", { class: "int-card" }, header("#C9956A", "Cal.com", t("Schedule")), rows);
}

// ── Calendar ──────────────────────────────────────────────────────────────────

const CALENDAR = "#F472B6";

/** The meetings under way or to come, in order (src-tauri/src/calendar/). */
export function upcomingMeetings(now = Date.now()): Record<string, unknown>[] {
  return arr("integration_calendar", "events").filter((e) => Number(e.end) > now || Number(e.start) >= now);
}

/** "14:00"; "Thu 14:00" on another day; "All day". */
export function meetingWhen(e: Record<string, unknown>, now = Date.now()): string {
  if (e.allDay === true) return t("All day");
  const start = new Date(Number(e.start));
  const time = start.toLocaleTimeString(language(), { hour: "2-digit", minute: "2-digit" });
  if (start.toDateString() === new Date(now).toDateString()) return time;
  return `${start.toLocaleDateString(language(), { weekday: "short" })} ${time}`;
}

/** The next meetings; the one under way or coming within the quarter hour can be joined from here. */
function calendarCard(): HTMLElement {
  const now = Date.now();
  const meetings = upcomingMeetings(now);
  const rows = h("div", { class: "int-rows tight" });
  if (meetings.length === 0) rows.append(h("div", { class: "int-empty", text: t("No meetings coming up") }));
  meetings.slice(0, rowsShown()).forEach((e, i) => {
    const start = Number(e.start);
    const live = e.allDay !== true && start <= now;
    const soon = e.allDay !== true && start > now && start - now < 60 * 60_000;
    const cells: Node[] = [
      h("span", { class: "int-time", style: `color:${CALENDAR}`, text: meetingWhen(e, now) }),
      h("span", { class: "int-name", text: String(e.title || t("Untitled")) }),
    ];
    if (live || soon) {
      const minutes = Math.max(1, Math.round((start - now) / 60_000));
      cells.push(h("span", { class: "int-ago", text: live ? t("Now") : t("in {m} min", { m: minutes }) }));
    }
    const join = typeof e.join === "string" && e.join.startsWith("https://") ? e.join : null;
    if (join && (live || start - now < 15 * 60_000)) {
      cells.push(h("button", { class: "int-join", text: t("Join"), onclick: () => void Bridge.openUrl(join) }));
    }
    rows.append(listRow(CALENDAR, i === 0, ...cells));
  });
  // A link that couldn't be read, while the others could.
  const problem = arr("integration_calendar", "problems")[0];
  if (problem) {
    rows.append(h("div", {
      class: "int-empty",
      style: "color:#F4505E",
      text: t("Calendar {n}: {error}", { n: Number(problem.calendar), error: String(problem.error ?? "") }),
    }));
  }
  return h("div", { class: "int-card" }, header(CALENDAR, "Calendar", t("Meetings")), rows);
}

// ── n8n ───────────────────────────────────────────────────────────────────────

function n8nCard(task: AgentTask, onDetail: () => void, openSettings: () => void): HTMLElement {
  const hasActivity = task.steps.length > 0 && (task.state === "finished" || task.state === "error");
  if (!hasActivity) return idleCard(task, openSettings);
  const success = task.state === "finished";
  const accent = success ? "#22C55E" : "#F4505E";
  return h(
    "div",
    { class: "int-card" },
    header("#F29B38", "n8n", t("Workflow")),
    h(
      "div",
      { class: "int-actions" },
      h(
        "button",
        {
          class: "int-pill",
          style: `background:${accent}1a;border-color:${accent}38`,
          onclick: onDetail,
        },
        dot(accent, 5),
        h("span", { class: "int-name", text: task.steps[0] ?? t("Workflow") }),
        svg(ICONS.ellipsis, 8),
      ),
    ),
  );
}

function n8nDetail(task: AgentTask, onBack: () => void): HTMLElement {
  const success = task.state === "finished";
  const accent = success ? "#22C55E" : "#F4505E";
  const detail = task.steps[1];
  return h(
    "div",
    { class: "int-card detail" },
    h(
      "div",
      { class: "int-detail-head" },
      h("button", { class: "int-back", onclick: onBack }, svg(ICONS.chevronLeft, 10, { stroke: 2.4 })),
      dot(accent, 6),
      h("b", { text: task.steps[0] ?? t("Workflow") }),
      h("span", {
        class: "int-badge",
        style: `color:${accent};background:${accent}24`,
        text: success ? t("Success") : t("Failed"),
      }),
    ),
    detail
      ? h("pre", { class: "int-detail-text", text: detail })
      : h("div", {
          class: "int-status",
          text: success ? t("Completed successfully.") : t("No error details available."),
        }),
  );
}

// ── Dispatch ──────────────────────────────────────────────────────────────────

/** Set while a card that has the island to itself is drawn: its lists show twice the rows, in two columns. */
let roomy = false;
const rowsShown = () => (roomy ? 6 : 3);

/** A card and its detail side by side, when the card has the island to itself. */
function split(card: HTMLElement, detail: HTMLElement): HTMLElement {
  return h("div", { class: "int-split" }, card, detail);
}

export interface IntegrationCardHooks {
  detailOpen: boolean;
  /** The card has the island to itself: its detail beside it, or more rows. */
  wide?: boolean;
  openDetail(): void;
  closeDetail(): void;
  openSettings(): void;
}

/** True when this integration has data worth showing instead of the idle card. */
export function hasIntegrationData(id: string): boolean {
  const info = State.integrations[id];
  if (!info || info.error) return false;
  switch (id) {
    case "integration_vercel":
      return arr(id, "deployments").length > 0;
    case "integration_resend":
      return arr(id, "emails").length > 0;
    case "integration_gmail":
      return typeof get(id).unread === "number";
    case "integration_alerts":
      return Array.isArray(get(id).active);
    case "integration_link":
      return Array.isArray(get(id).peers);
    case SYSTEM_ID:
      return hasSystemData();
    case "integration_github":
      return get(id).totalRepos != null || readPulse(get(id)) != null;
    case "integration_stripe":
      return info.loaded;
    case "integration_notion":
      return arr(id, "pages").length > 0;
    case "integration_calcom":
    case "integration_calendar":
      return info.loaded;
    default:
      return false;
  }
}

export function renderIntegrationCard(task: AgentTask, hooks: IntegrationCardHooks): HTMLElement {
  // With the island to itself, a card with a detail shows both side by side
  // (its stats still pick what the detail lists, GitHub's for one).
  const wide = hooks.wide === true;
  if (task.id === "integration_n8n") {
    const hasActivity = task.steps.length > 0 && (task.state === "finished" || task.state === "error");
    if (wide && hasActivity) return split(n8nCard(task, hooks.openDetail, hooks.openSettings), n8nDetail(task, hooks.closeDetail));
    return hooks.detailOpen && hasActivity
      ? n8nDetail(task, hooks.closeDetail)
      : n8nCard(task, hooks.openDetail, hooks.openSettings);
  }
  if (task.id === SYSTEM_ID && hasSystemData()) return renderSystem(wide, hooks.detailOpen, hooks.openDetail, hooks.closeDetail);
  if (task.id === "integration_vercel" && hasIntegrationData(task.id)) {
    if (wide) return split(vercelCard(hooks.openDetail), vercelDetail(hooks.closeDetail));
    return hooks.detailOpen ? vercelDetail(hooks.closeDetail) : vercelCard(hooks.openDetail);
  }
  if (!hasIntegrationData(task.id)) return idleCard(task, hooks.openSettings);

  // With the pulse in, GitHub gets the Mac's richer card and its lists.
  if (task.id === "integration_github") {
    const d = get(task.id);
    const pulse = readPulse(d);
    if (pulse) {
      const card = () => githubPulseCard(pulse, readStats(d), readActivity(d), hooks.openDetail);
      const detail = () => githubDetail(pulse, readStats(d), readActivity(d), hooks.closeDetail);
      if (wide) return split(card(), detail());
      return hooks.detailOpen ? detail() : card();
    }
  }

  roomy = wide;
  try {
    return listCard(task, hooks);
  } finally {
    roomy = false;
  }
}

/** The cards that are a list and nothing more. */
function listCard(task: AgentTask, hooks: IntegrationCardHooks): HTMLElement {
  switch (task.id) {
    case "integration_resend":
      return resendCard();
    case "integration_gmail":
      return gmailCard();
    case "integration_alerts":
      return alertsCard();
    case "integration_link":
      return linkCard();
    case "integration_github":
      return githubCard();
    case "integration_stripe":
      return stripeCard();
    case "integration_notion":
      return notionCard();
    case "integration_calcom":
      return calcomCard();
    case "integration_calendar":
      return calendarCard();
    default:
      return idleCard(task, hooks.openSettings);
  }
}

export { clear };
