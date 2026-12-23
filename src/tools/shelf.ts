// Tools → Shelf: the files dropped on Ciel, kept a week — a drop is how they
// get here (island.ts swallow). Ask the chat about one, drag one (or the ones
// picked) out into any app, show it in its folder, copy it; a double click
// opens it.
// Windows drags them itself (src-tauri/src/shelf.rs); on Linux the page hands
// WebKitGTK a text/uri-list, which the desktop takes like any file drag.

import { Bridge } from "../core/bridge";
import { HOST_OS } from "../core/pills";
import { State } from "../core/state";
import type { ShelfFile } from "../core/tools";
import { h, svg } from "../views/dom";
import { ICONS } from "../views/icons";
import type { ViewActions } from "../views/views";
import { language, t, tl, tn } from "../i18n/i18n";
import { Tools } from "./store";
import { ago, roundButton, size } from "./ui";
import type { ToolPanel } from "./view";

/** ".pdf" → "PDF", what the tile shows when there is no picture. */
function ext(name: string): string {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name);
  return m ? m[1].toUpperCase() : "";
}

/** file:///C:/a%20b.png, file:///home/me/a.png */
export function fileUri(path: string): string {
  const slashed = path.replace(/\\/g, "/");
  const abs = /^[a-zA-Z]:\//.test(slashed) ? `/${slashed}` : slashed;
  return `file://${abs.split("/").map((s) => encodeURIComponent(s).replace(/%3A/gi, ":")).join("/")}`;
}

/** The island and the pet share the same list, but only need pixels in view. */
export class ShelfPreviews {
  private observer?: IntersectionObserver;
  private paths = new WeakMap<Element, string>();

  art(file: ShelfFile, fallback: Element): Element {
    if (file.preview) return h("img", { class: "shelf-art", src: file.preview, alt: "", draggable: "false" });
    if (!file.previewable) return fallback;
    this.observer ??= new IntersectionObserver((entries, observer) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting || !target.isConnected) continue;
        observer.unobserve(target);
        const path = this.paths.get(target);
        if (!path) continue;
        void Bridge.shelfPreview(path).then((src) => {
          if (!src || !target.isConnected) return;
          const img = h("img", { class: "shelf-art", alt: "", draggable: "false" });
          img.onload = () => target.replaceWith(img);
          img.src = src;
        });
      }
    });
    this.paths.set(fallback, file.path);
    this.observer.observe(fallback);
    return fallback;
  }

  reset() {
    this.observer?.disconnect();
  }
}

export function buildShelf(actions: ViewActions): ToolPanel {
  const previews = new ShelfPreviews();
  const picked = new Set<string>();
  const count = h("span", { class: "tool-count" });
  const copyAll = h("button", { class: "tool-link", text: tl("Copy"), onclick: () => copy(picked.size ? selection() : Tools.shelf.map(f => f.path)) });
  const removePicked = h("button", { class: "tool-link", text: tl("Remove"), onclick: () => remove(selection()) });
  const removeAll = h("button", { class: "tool-link", text: tl("Remove all"), onclick: confirmRemoval });
  const confirm = h("div", { class: "tool-row shelf-confirm", role: "group" });
  const head = h("div", { class: "tool-row shelf-head" },
    h("span", { class: "tool-label", text: tl("Shelf") }), count, h("div", { class: "grow" }), copyAll, removePicked, removeAll);
  const grid = h("div", { class: "shelf-grid" });
  const empty = h("div", { class: "tool-intro small" },
    h("div", { class: "shelf-drop-art" }, svg(ICONS.shelf, 26, { stroke: 1.6 })),
    h("div", { class: "tool-intro-text", text: tl("Drop files on Ciel: they wait here for a week, to ask him about or drag into any app.") }),
  );
  const toast = h("div", { class: "tool-toast", role: "status" });
  const el = h("div", { class: "tool tool-shelf" }, head, confirm, grid, empty, toast);

  let toastTimer = 0;
  function flash(msg: string) {
    toast.textContent = msg;
    toast.classList.add("on");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("on"), 1300);
  }

  function selection() {
    return Tools.shelf.map(f => f.path).filter(path => picked.has(path));
  }

  function confirmRemoval() {
    const paths = Tools.shelf.map(f => f.path);
    const cancel = h("button", { class: "tool-link", text: t("Cancel"), onclick: () => {
      confirm.replaceChildren();
      removeAll.focus();
    } });
    confirm.replaceChildren(
      h("span", { class: "tool-label grow", text: t("Empty the Shelf? ({count})", { count: paths.length }) }),
      cancel,
      h("button", { class: "tool-link", text: t("Remove all"), onclick: () => remove(paths) }),
    );
    cancel.focus();
  }

  function copy(paths: string[]) {
    actions.blip();
    void Bridge.shelfCopy(paths).then((ok) => flash(ok ? tn("File copied", "{count} files copied", paths.length) : t("Not available")));
  }

  let removing = false;
  async function remove(paths: string[]) {
    if (removing || !paths.length) return;
    actions.blip();
    removing = true;
    updateCount();
    try {
      const removed = await Bridge.shelfRemove(paths);
      if (removed !== paths.length) flash(t("Not available"));
      await Tools.refreshShelf();
    } finally {
      removing = false;
      updateCount();
    }
  }

  /** The chat, with this file to talk about (as right after its drop). */
  function ask(file: ShelfFile) {
    actions.blip();
    State.droppedFile = { name: file.name, path: file.path };
    State.droppedMore = 0;
    State.promptContext = { kind: "file", name: file.name, path: file.path };
    State.chatHistory = [];
    void Bridge.chatReset();
    actions.setView("prompt");
  }

  let dragTimer = 0;
  function finishDrag() {
    window.clearTimeout(dragTimer);
    Tools.draggingOut = false;
  }

  function startDrag(e: DragEvent, file: ShelfFile) {
    const paths = picked.has(file.path) ? selection() : [file.path];
    const dt = e.dataTransfer;
    if (HOST_OS !== "windows" && !dt) return;
    window.clearTimeout(dragTimer);
    Tools.draggingOut = true;
    dragTimer = window.setTimeout(finishDrag, 30_000);
    if (HOST_OS === "windows") {
      // Windows' own drag carries real files; the page's would carry a link.
      e.preventDefault();
      void Bridge.shelfDrag(paths).finally(finishDrag);
      return;
    }
    if (dt) {
      dt.effectAllowed = "copy";
      dt.setData("text/uri-list", paths.map(fileUri).join("\r\n"));
      dt.setData("text/plain", paths.join("\n"));
    }
  }

  function updateCount() {
    const total = Tools.shelf.length;
    count.textContent = picked.size ? t("{picked} of {count}", { picked: picked.size, count: total }) : String(total);
    copyAll.textContent = picked.size ? t("Copy") : t("Copy all");
    removePicked.disabled = removing || !picked.size;
    removeAll.disabled = removing;
    confirm.replaceChildren();
  }

  function tile(file: ShelfFile): HTMLElement {
    const art = previews.art(file, h("div", { class: "shelf-art doc" }, svg(ICONS.doc, 18), h("b", { text: ext(file.name) })));
    const actionsRow = h("div", { class: "shelf-actions" },
      roundButton(ICONS.bubble, tl("Ask a question about it"), () => ask(file), 0),
      roundButton(ICONS.folder, tl("Show in folder"), () => void Bridge.shelfReveal(file.path)),
      roundButton(ICONS.copy, tl("Copy"), () => copy([file.path]), 0),
      roundButton(ICONS.trash, tl("Remove"), () => void remove([file.path])),
    );
    const selected = picked.has(file.path);
    const bytes = size(file.size, language());
    const pick = h("button", {
      class: "shelf-pick", "aria-pressed": String(selected),
      title: `${file.name}\n${bytes} · ${ago(file.at, language())}\n${t("Drag it into any app")}`,
    }, art, h("span", { class: "shelf-name", text: file.name, dir: "auto" }), h("span", { class: "shelf-size", text: bytes }));
    const tile = h("div", { class: selected ? "shelf-tile picked" : "shelf-tile", draggable: "true" }, pick, actionsRow);
    pick.addEventListener("click", () => {
      if (picked.has(file.path)) picked.delete(file.path);
      else picked.add(file.path);
      tile.classList.toggle("picked", picked.has(file.path));
      pick.setAttribute("aria-pressed", String(picked.has(file.path)));
      updateCount();
    });
    pick.addEventListener("dblclick", () => void Bridge.shelfOpen(file.path));
    pick.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      if (!e.repeat) void Bridge.shelfOpen(file.path);
    });
    tile.addEventListener("dragstart", (e) => startDrag(e, file));
    tile.addEventListener("dragend", finishDrag);
    return tile;
  }

  const pageSize = 24;
  let limit = pageSize;
  const more = h("button", { class: "tool-link shelf-more", text: tl("More") });
  more.addEventListener("click", () => {
    const start = limit;
    limit += pageSize;
    more.remove();
    appendFiles(start);
    grid.children[start]?.querySelector<HTMLButtonElement>(".shelf-pick")?.focus();
  });

  function appendFiles(start: number) {
    grid.append(...Tools.shelf.slice(start, limit).map(tile));
    if (Tools.shelf.length > limit) grid.append(more);
  }

  let lastFiles: ShelfFile[] | undefined;
  let lastLanguage: string | undefined;
  return {
    el,
    shown() {
      void Tools.refreshShelf();
    },
    hidden() {
      confirm.replaceChildren();
      previews.reset();
      grid.replaceChildren();
      lastFiles = undefined;
    },
    sync() {
      const files = Tools.shelf;
      if (lastLanguage === language() && lastFiles) {
        if (lastFiles === files) return;
        const previous = lastFiles;
        if (previous.length === files.length && files.every((file, i) =>
          file.path === previous[i].path && file.at === previous[i].at && file.size === previous[i].size)) {
          lastFiles = files;
          return;
        }
      }
      lastFiles = files;
      lastLanguage = language();
      const paths = new Set(files.map(f => f.path));
      for (const p of picked) if (!paths.has(p)) picked.delete(p);
      empty.style.display = files.length ? "none" : "";
      head.style.display = files.length ? "" : "none";
      grid.style.display = files.length ? "" : "none";
      updateCount();
      previews.reset();
      grid.replaceChildren();
      appendFiles(0);
    },
  };
}
