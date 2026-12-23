// Small pieces the tools share: a text field that may take the keyboard (the
// island normally never does), a switch, a slider, a round icon button.

import { Bridge } from "../core/bridge";
import { h, svg } from "../views/dom";
import type { Msg } from "../i18n/i18n";

/**
 * A text field in the island. The island never takes the keyboard on its
 * own (the app you work in keeps it); a click in the field asks for it, and
 * leaving the field gives it back.
 */
export function typingField(input: HTMLInputElement): HTMLInputElement {
  input.addEventListener("mousedown", () => void Bridge.focusWindow(true));
  input.addEventListener("focus", () => void Bridge.focusWindow(true));
  input.addEventListener("blur", () => void Bridge.focusWindow(false));
  // Escape leaves the field first; a second one closes the island as usual.
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && input.value) {
      input.value = "";
      input.dispatchEvent(new Event("input"));
      e.stopPropagation();
    }
  });
  return input;
}

export function roundButton(icon: string, title: string | Msg, onClick: (e: MouseEvent) => void, stroke = 2): HTMLButtonElement {
  return h(
    "button",
    {
      class: "tool-round",
      title, "aria-label": title,
      onclick: (e: Event) => {
        e.stopPropagation();
        onClick(e as MouseEvent);
      },
    },
    svg(icon, 12, stroke ? { stroke } : {}),
  ) as HTMLButtonElement;
}

export interface Switch {
  el: HTMLButtonElement;
  set(on: boolean | null): void;
}

/** A switch; null shows it greyed out (not on this computer). */
export function toolSwitch(onChange: (on: boolean) => void): Switch {
  let state: boolean | null = false;
  const el = h("button", { class: "tool-switch", role: "switch" }) as HTMLButtonElement;
  el.addEventListener("click", (e) => {
    e.stopPropagation();
    if (state == null) return;
    state = !state;
    paint();
    onChange(state);
  });
  function paint() {
    el.classList.toggle("on", state === true);
    el.disabled = state == null;
    el.setAttribute("aria-checked", String(state === true));
  }
  paint();
  return {
    el,
    set(on) {
      state = on;
      paint();
    },
  };
}

export interface Slider {
  el: HTMLElement;
  set(value: number | null): void;
  /** Being dragged: the value shown is the hand's, not the computer's. */
  readonly active: boolean;
}

/** Throttle the drag, then send its final value once. A slow display may
 * still be applying the last change, so queue only the newest position. */
export function toolSlider(label: Msg, interval: number, write: (v: number) => Promise<number | null | void>): Slider {
  const fill = h("i", { class: "tool-slider-fill" });
  const el = h("div", { class: "tool-slider", role: "slider", "aria-label": label }, fill);
  let value: number | null = null;
  let pointer: number | null = null;
  let last = 0;
  let pending: number | null = null;
  let busy = false;
  let timer = 0;

  function paint() {
    const percent = Math.round((value ?? 0) * 100);
    el.classList.toggle("off", value == null);
    el.tabIndex = value == null ? -1 : 0;
    el.setAttribute("aria-disabled", String(value == null));
    el.setAttribute("aria-valuenow", String(percent));
    fill.style.width = percent + "%";
  }

  async function flush() {
    window.clearTimeout(timer);
    timer = 0;
    if (busy || pending == null) return;
    const next = pending;
    pending = null;
    last = performance.now();
    busy = true;
    try {
      const applied = await write(next);
      if (applied !== undefined && pointer == null && pending == null && value !== applied) {
        value = applied;
        paint();
      }
    } finally {
      busy = false;
      if (pending != null) schedule();
    }
  }

  function schedule() {
    if (busy) return;
    const delay = last + interval - performance.now();
    if (pointer == null || delay <= 0) void flush();
    else if (!timer) timer = window.setTimeout(flush, delay);
  }

  function change(next: number) {
    const bounded = Math.max(0, Math.min(1, next));
    if (value === bounded) return;
    value = pending = bounded;
    paint();
    schedule();
  }

  function drag(e: PointerEvent) {
    const r = el.getBoundingClientRect();
    change((e.clientX - r.left) / Math.max(1, r.width));
  }

  el.addEventListener("pointerdown", (e) => {
    if (value == null || pointer != null || e.button !== 0) return;
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    pointer = e.pointerId;
    drag(e);
  });
  el.addEventListener("pointermove", (e) => {
    if (pointer === e.pointerId) drag(e);
  });
  const end = (e: PointerEvent) => {
    if (pointer !== e.pointerId) return;
    // Cancellation may carry (0, 0), unrelated to the last drag position.
    if (e.type === "pointerup") drag(e);
    pointer = null;
    void flush();
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("lostpointercapture", end);
  el.addEventListener("wheel", (e) => {
    if (value == null || pointer != null || !e.deltaY) return;
    e.preventDefault();
    change(value + (e.deltaY < 0 ? 0.05 : -0.05));
  }, { passive: false });
  el.addEventListener("keydown", (e) => {
    if (value == null || pointer != null) return;
    let next: number;
    switch (e.key) {
      case "Home": next = 0; break;
      case "End": next = 1; break;
      case "ArrowLeft": case "ArrowDown": next = value - 0.05; break;
      case "ArrowRight": case "ArrowUp": next = value + 0.05; break;
      default: return;
    }
    e.preventDefault();
    change(next);
  });
  paint();
  return {
    el,
    set(v) {
      if (pointer != null || pending != null || busy || value === v) return;
      value = v;
      paint();
    },
    get active() {
      return pointer != null;
    },
  };
}

/** "2 min ago", "yesterday", in the language. */
export function ago(at: number, lang: string | undefined, now = Date.now()): string {
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto", style: "short" });
  const s = Math.round((at - now) / 1000);
  if (Math.abs(s) < 45) return rtf.format(0, "second");
  const m = Math.round(s / 60);
  if (Math.abs(m) < 60) return rtf.format(m, "minute");
  const hr = Math.round(m / 60);
  if (Math.abs(hr) < 24) return rtf.format(hr, "hour");
  return rtf.format(Math.round(hr / 24), "day");
}

/** "1.2 MB". */
export function size(bytes: number, lang: string | undefined): string {
  const units = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;
  let v = bytes;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return new Intl.NumberFormat(lang, { style: "unit", unit: units[i], unitDisplay: "short", maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 }).format(v);
}
