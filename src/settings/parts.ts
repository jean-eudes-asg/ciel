// Small pieces every settings section draws with.

import { h } from "../views/dom";

export function statusDot(ok: boolean): HTMLElement {
  return h("i", { class: "dot", style: `background:${ok ? "#22c55e" : "#f4505e"}` });
}

export function renderDiff(text: string): HTMLElement {
  const box = h("div", { class: "diff" });
  for (const line of text.split("\n")) {
    const cls = line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx";
    box.append(h("div", { class: cls, text: line }));
  }
  return box;
}

export function toggle(on: boolean, onChange: (v: boolean) => void) {
  const el = h("button", { class: "switch" });
  const set = (value: boolean) => {
    el.classList.toggle("on", value);
    el.setAttribute("aria-pressed", String(value));
  };
  set(on);
  el.addEventListener("click", () => {
    const next = !el.classList.contains("on");
    set(next);
    onChange(next);
  });
  return Object.assign(el, { set });
}

let nextId = 0;

/** Link the caption only when exactly one control still needs a name. */
export function linkLabels(root: HTMLElement) {
  for (const row of root.querySelectorAll(".row")) {
    const children = [...row.children];
    const labels = children.filter(el => el.tagName === "LABEL") as HTMLLabelElement[];
    const [label] = labels;
    if (labels.length !== 1 || label.htmlFor || label.control || !label.textContent?.trim()) continue;
    const fields = children.filter(el => {
      if (el.getAttribute("aria-label") !== null || el.getAttribute("aria-labelledby") !== null) return false;
      return el.tagName === "SELECT" || (el.tagName === "INPUT" && el.getAttribute("type") !== "hidden")
        || (el.tagName === "BUTTON" && el.classList.contains("switch"));
    });
    if (fields.length !== 1) continue;
    const [field] = fields;
    field.id ||= "preference-" + ++nextId;
    label.htmlFor = field.id;
  }
}
