import { CLICK_GUARD_MS } from "../core/approval";
import { Bridge, emitToWindow } from "../core/bridge";
import { t, tl } from "../i18n/i18n";
import { h, svg } from "../views/dom";
import { ICONS } from "../views/icons";
import type { Answers, PetAction, PetApproval, PetSession, PetSnapshot } from "./snapshot";

function phase(row: PetSession) {
  if (row.terminalRequest && row.state !== "asking") return t("Answer in terminal");
  switch (row.state) {
    case "working": return t("Working");
    case "asking": return t("Asking");
    case "done": return t("Finished");
    case "error": return t("Error");
    case "idle": return t("Idle");
  }
}

function terminal({ pillId, sessionId }: PetSession) {
  return h("button", { class: "round", title: tl("Open terminal"), "aria-label": tl("Open terminal"),
    onclick: () => void emitToWindow("island", "pet-action", { kind: "terminal", pillId, sessionId } satisfies PetAction),
  }, svg(ICONS.arrowUpRight, 17));
}

function heading(row: PetSession) {
  const dot = h("i");
  dot.style.backgroundColor = row.color;
  return h("div", { class: "identity" }, dot, h("b", { text: row.agent }),
    h("span", { class: "truncate", text: row.project, title: row.project }),
    h("small", { text: row.state === "asking" ? tl("Asking") : phase(row) }), terminal(row));
}

// The pending row stays above the scrolling list. Its footer has a fixed
// position and its event handlers close over just the request on that card.
export function card(request: PetApproval, owner: PetSession | undefined, visible: () => boolean) {
  const { requestId, questions } = request;
  const title = h("div", { class: "prompt-text" });
  const body = h("div", { class: "request-body" });
  const controls = h("div", { class: "decisions" });
  const el = h("article", { class: questions ? "request questions" : "request" },
    owner ? heading(owner) : h("b", { text: request.tool }), title, body, controls);
  let shown = performance.now();
  let sent = false;
  let sending = false;
  function guarded(button: HTMLButtonElement, action: () => PetAction | undefined) {
    let pressed = false;
    button.onpointerdown = (event) => {
      pressed = event.isTrusted && event.button === 0 && visible() && performance.now() - shown >= CLICK_GUARD_MS;
    };
    button.onpointercancel = () => { pressed = false; };
    button.onclick = (event) => {
      const ready = pressed;
      pressed = false;
      if (!ready || sent || !event.isTrusted || event.detail < 1 || !visible() ||
          performance.now() - shown < CLICK_GUARD_MS || !button.isConnected ||
          !button.contains(document.elementFromPoint(event.clientX, event.clientY))) return;
      const reply = action();
      if (!reply) return;
      if (reply.kind !== "island") sent = true;
      sending = true;
      void emitToWindow("island", "pet-action", reply).finally(() => { sending = false; });
    };
    return button;
  }

  const open = guarded(h("button", { class: "link", text: tl("Open in the island") }),
    () => ({ kind: "island", requestId }));
  if (!questions?.length) {
    title.textContent = request.command || request.tool;
    controls.append(open,
      guarded(h("button", { text: tl("Deny") }), () => ({ kind: "deny", requestId })),
      guarded(h("button", { class: "primary", text: tl("Allow") }), () => ({ kind: "allow", requestId })));
  } else {
    const answers: Answers = Object.create(null);
    let index = 0;
    const input = h("input", { type: "text", placeholder: tl("Answer"), "aria-label": tl("Answer") });
    const picked = new Set<string>();
    const options = h("div", { class: "options" });
    body.append(options, input);
    const draw = () => {
      shown = performance.now();
      const q = questions[index];
      title.textContent = (questions.length > 1 ? (index + 1) + "/" + questions.length + "  " : "") + q.question;
      title.title = q.question;
      picked.clear();
      input.value = "";
      options.replaceChildren();
      for (const option of q.options) {
        const choice = h("button", { text: option.label, title: option.description || option.label, "aria-pressed": "false" });
        options.append(guarded(choice, () => {
          if (!q.multiSelect) return answer(option.label);
          if (picked.has(option.label)) picked.delete(option.label);
          else picked.add(option.label);
          choice.setAttribute("aria-pressed", String(picked.has(option.label)));
        }));
      }
      options.scrollTop = title.scrollTop = 0;
    };
    const answer = (value: string | string[]): PetAction | undefined => {
      if (!value.length) return;
      answers[questions[index].question] = value;
      if (++index === questions.length) return { kind: "answer", requestId, answers };
      draw();
    };
    controls.append(open,
      guarded(h("button", { class: "link", text: tl("Answer in terminal") }), () => ({ kind: "answerInTerminal", requestId })),
      guarded(h("button", { class: "primary", text: tl("Done") }), () => answer(input.value.trim() || [...picked])));
    draw();
  }
  return { el, get sending() { return sending; }, rearm: () => { shown = performance.now(); } };
}

export function dripCard(request: PetApproval, owner: PetSession | undefined, visible: () => boolean) {
  const { el } = card(request, owner, visible);
  return h("section", { class: "content approval-drip" }, el);
}

export function pearl(row: PetSession, open: () => void) {
  const label = tl("Open finished session: {name}", { name: [row.agent, row.project, row.title].filter(Boolean).join(" · ") });
  const button = h("button", { class: "pearl", title: label, "aria-label": label, onclick: open });
  button.style.setProperty("--pearl", row.color);
  return button;
}

function session(row: PetSession, bubble: (text: string) => void, visit: () => void) {
  const input = h("textarea", { rows: 1, placeholder: tl("Message"), "aria-label": tl("Message"), maxlength: 16000 });
  const send = h("button", { class: "round primary", title: tl("Send"), "aria-label": tl("Send") }, svg(ICONS.arrowUp, 18));
  const status = h("div", { class: "result", role: "status" });
  const summary = h("div", { class: "summary truncate" });
  const header = heading(row);
  const el = h("article", { class: "session", tabindex: -1 }, header, summary, h("div", { class: "compose" }, input, send), status);
  const mark = pearl(row, () => open());
  header.append(mark);
  function open() {
    el.classList.add("opened");
    el.scrollIntoView({ block: "nearest" });
    el.focus({ preventScroll: true });
    visit();
  }
  header.onclick = (event) => {
    if ((event.target as Element).closest("button")) visit();
    else open();
  };
  summary.onclick = open;
  input.onpointerdown = visit;
  let busy = false;
  let typed = "";
  const refresh = () => {
    send.disabled = busy || !typed.trim() || input.disabled;
  };
  input.oninput = (e) => {
    if (e.isTrusted) visit();
    typed = e.isTrusted ? input.value : "";
    status.textContent = "";
    refresh();
  };
  async function submit() {
    if (send.disabled || busy || !el.isConnected || !el.getClientRects().length || typed !== input.value || !typed.trim()) return;
    busy = true;
    refresh();
    const text = typed;
    const result = await Bridge.sessionType(row.sessionId, text);
    busy = false;
    if (result === "sent" || result === "copied") {
      if (text === input.value) typed = input.value = "";
      if (result === "sent" && el.getClientRects().length) bubble(text);
    }
    status.textContent = result === "sent" ? t("Sent") : result === "copied" ? t("Copied. Paste in the terminal.") :
      result === "refused" ? t("Answer the agent first.") : t("Send failed");
    refresh();
  }
  send.onclick = (e) => { if (e.isTrusted && e.detail > 0) void submit(); };
  input.onkeydown = (e) => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing || !e.isTrusted) return;
    e.preventDefault();
    if (!e.repeat) void submit();
  };
  function update(next: PetSession, pending: boolean, finished: boolean) {
    mark.hidden = !finished;
    const info = [next.title, next.subtitle || next.lastStep].filter(Boolean);
    summary.textContent = info.join(" · ");
    summary.title = info.join("\n");
    header.querySelector("small")!.textContent = phase(next);
    header.querySelector("i")!.style.backgroundColor = next.color;
    header.querySelector("b")!.textContent = next.agent;
    const folder = header.querySelector("span")!;
    folder.textContent = folder.title = next.project;
    // The pinned card is this session's row until the request closes.
    // Keep its draft here so a new request cannot erase unsent text.
    el.hidden = pending;
    input.disabled = pending || next.terminalRequest;
    refresh();
  }
  return { el, update, open, mark };
}

export class Agents {
  private list = h("div", { class: "scroll" });
  private empty = h("div", { class: "empty" }, svg(ICONS.prompt, 40, { stroke: 1.6 }),
    h("b", { text: tl("No agent is running.") }), h("span", { text: tl("Start one in your terminal and it shows here.") }));
  readonly el = h("div", { class: "agents" }, this.list, this.empty);
  private rows = new Map<string, ReturnType<typeof session>>();
  private current?: ReturnType<typeof card>;
  private request = "";
  private active = false;
  private reveal = false;

  private bubble: (text: string) => void;
  private visit: (key: string) => void;
  constructor(bubble: (text: string) => void, visit: (key: string) => void) {
    this.bubble = bubble;
    this.visit = visit;
  }

  get sending() {
    return this.current?.sending;
  }

  focusInput() {
    const field = this.current ? this.current.el.querySelector("input") : this.list.querySelector<HTMLTextAreaElement>("textarea:enabled");
    field?.focus();
  }

  open(key: string) {
    const row = this.rows.get(key);
    if (row && !row.el.hidden) return row.open();
    this.current?.el.scrollIntoView({ block: "nearest" });
    this.visit(key);
  }

  visited(key: string) {
    const row = this.rows.get(key);
    if (row) row.mark.hidden = true;
  }

  show(active: boolean) {
    if (active !== this.active) this.current?.rearm();
    this.active = active;
    this.el.classList.toggle("moving", !active);
    this.revealCard();
  }

  // A request can arrive on another tab or during a move. Scroll only
  // on its first visible layout, never on a later session update.
  private revealCard() {
    if (!this.active || !this.reveal || !this.current) return;
    this.current.el.scrollIntoView({ block: "nearest", behavior: "instant" });
    this.reveal = false;
  }

  update({ sessions, approval }: PetSnapshot, pearls: Set<string>) {
    const key = JSON.stringify(approval);
    if (this.request !== key) {
      this.request = key;
      this.reveal = !!approval;
      this.current?.el.remove();
      this.current = undefined;
      if (approval) {
        const owner = sessions.find((s) => s.pillId === approval.pillId && s.sessionId === approval.sessionId);
        this.current = card(approval, owner, () => this.active);
        this.el.prepend(this.current.el);
      }
    }
    for (const [id, row] of this.rows) {
      if (!sessions.some((s) => s.key === id)) {
        row.el.remove();
        this.rows.delete(id);
      }
    }
    // Keep a draft and its selection even when sibling sessions change.
    for (const data of sessions) {
      let row = this.rows.get(data.key);
      if (!row) {
        row = session(data, this.bubble, () => this.visit(data.key));
        this.rows.set(data.key, row);
        this.list.append(row.el);
      }
      row.update(data, data.state === "asking", pearls.has(data.key));
    }
    this.empty.hidden = !!sessions.length || !!approval;
    this.list.hidden = !sessions.some((s) => s.state !== "asking");
    this.revealCard();
  }
}
