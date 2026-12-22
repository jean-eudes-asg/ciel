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

export function toggle(on: boolean, onChange: (v: boolean) => void): HTMLElement {
  const el = h("button", { class: on ? "switch on" : "switch", "aria-pressed": String(on) });
  el.addEventListener("click", () => {
    const next = !el.classList.contains("on");
    el.classList.toggle("on", next);
    el.setAttribute("aria-pressed", String(next));
    onChange(next);
  });
  return el;
}

let nextId = 0;

/** A row's caption labels its single field. Leave multi-control rows and
 * explicit accessible names alone. */
export function linkLabels(root: HTMLElement) {
  for (const row of root.querySelectorAll(".row")) {
    const children = [...row.children];
    const labels = children.filter(el => el.tagName === "LABEL") as HTMLLabelElement[];
    const [label] = labels;
    if (labels.length !== 1 || label.htmlFor || label.control || !label.textContent?.trim()) continue;
    const fields = children.filter(el => el.tagName === "SELECT"
      || (el.tagName === "INPUT" && el.getAttribute("type") !== "hidden")
      || (el.tagName === "BUTTON" && el.classList.contains("switch")));
    const [field] = fields;
    if (fields.length !== 1 || field.getAttribute("aria-label") !== null || field.getAttribute("aria-labelledby") !== null) continue;
    field.id ||= "preference-" + ++nextId;
    label.htmlFor = field.id;
  }
}
