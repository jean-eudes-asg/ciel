import { Bridge, emitToWindow, onDragDrop, onEvent } from "../core/bridge";
import { parseColor, colorForms } from "../core/clip";
import { HOST_OS } from "../core/pills";
import type { Settings } from "../core/state";
import type { ClipState, ShelfFile } from "../core/tools";
import { language, onLanguageChange, resolveLanguage, setLanguage, systemLanguages, t, tl } from "../i18n/i18n";
import { fileUri } from "../tools/shelf";
import { size } from "../tools/ui";
import { h, svg } from "../views/dom";
import { ICONS } from "../views/icons";
import { Agents, dripCard, pearl } from "./agents";
import { Music } from "./music";
import type { PetMusic, PetSnapshot } from "./snapshot";
import type { Frame, PetView } from "./view";
import "./content.css";

const tabs = [
  ["agents", tl("Agents"), ICONS.prompt],
  ["music", tl("Music"), ICONS.musicNote],
  ["clipboard", tl("Clipboard"), ICONS.clipboard],
  ["shelf", tl("Shelf"), ICONS.shelf],
] as const;
type Tab = typeof tabs[number][0];

export class Content {
  private agents = new Agents((text) => this.bubble(text), (key) => this.visit(key));
  private pearls = h("div", { class: "pearls" });
  private opening?: string;
  private drip?: HTMLElement;
  private dripKey = "";
  private expanded = false;
  private copiedAt = 0;
  private music = new Music();
  private clipboard = h("div", { class: "scroll" });
  private shelf = h("div", { class: "scroll" });
  private pages = { agents: this.agents.el, music: this.music.el, clipboard: this.clipboard, shelf: this.shelf };
  private buttons = h("nav");
  private active: Tab = "agents";
  private visible = false;
  private stable = false;
  private clipEnabled = false;
  private clipRead = 0;
  private shelfRead = 0;
  private dragging = false;
  private snapshot?: PetSnapshot;
  private deciding = false;

  constructor(private view: PetView) {
    const { content } = view;
    content.classList.add("content");
    view.root.append(this.pearls);
    for (const [tab, label, icon] of tabs) {
      this.buttons.append(h("button", { title: label, "aria-label": label, onclick: () => this.select(tab) },
        svg(icon, 19, tab === "music" ? {} : { stroke: 1.9 }), h("span", { text: label })));
    }
    content.replaceChildren(this.buttons, ...Object.values(this.pages));
    this.select("agents");
    // Focus can move between the press and the guarded click, before
    // the reply has even reached the island.
    content.addEventListener("pointerdown", (e) => {
      this.deciding = !!(e.target as Element).closest(".request button");
    }, true);
    window.addEventListener("pointercancel", () => { this.deciding = false; });
    window.addEventListener("pointerup", () => {
      if (this.deciding) window.setTimeout(() => { this.deciding = false; }, 0);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !e.isComposing) this.dismiss();
    });
    window.addEventListener("blur", () => this.dismiss());
    onLanguageChange(() => {
      if (this.snapshot) this.agents.update(this.snapshot, this.view.mood.pearls);
      this.music.render();
      this.read();
    });
  }

  private dismiss() {
    if (!this.view.panel || this.view.frame?.part === "shrink" || this.view.frame?.state === "carried" ||
        this.dragging || this.deciding || this.agents.sending) return;
    void Bridge.petPanel(false);
  }

  private release() {
    if (document.activeElement instanceof HTMLElement && this.view.content.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }

  async listen() {
    await onEvent("pet-blur", () => this.dismiss());
    await onEvent<PetSnapshot>("pet-snapshot", (snapshot) => {
      this.snapshot = snapshot;
      this.view.update(snapshot);
      this.agents.update(snapshot, this.view.mood.pearls);
      this.renderPearls();
      this.approval();
      this.buttons.firstElementChild?.classList.toggle("waiting", !!snapshot.approval);
    });
    await onEvent<string>("pet-visited", (key) => this.visit(key));
    await onEvent<PetMusic>("pet-music", (music) => this.music.update(music));
    await onEvent<ClipState>("clipboard", (state) => {
      if (this.clipEnabled && state.on && this.view.frame) {
        // Pins sort first. Re-pinning, removing and clearing are not copies.
        const newest = state.items.reduce<typeof state.items[number] | undefined>(
          (a, b) => !a || b.at > a.at ? b : a, undefined);
        if (newest && newest.at > this.copiedAt) {
          this.copiedAt = newest.at;
          const color = newest.kind === "text" && parseColor(newest.text);
          this.view.copy(color ? colorForms(color).hex.slice(0, 7) : undefined);
        }
      }
      if (!this.showing("clipboard")) return;
      ++this.clipRead;
      this.clips(state);
    });
    await onEvent("shelf-changed", () => {
      if (this.showing("shelf")) this.read();
    });
    await onDragDrop((e) => {
      if (this.dragging || !this.view.frame || this.view.frame.part) return;
      this.view.root.classList.toggle("receiving", e.type === "enter" || e.type === "over");
      if (e.type === "drop" && e.paths?.length) void this.drop(e.paths);
    });
    await emitToWindow("island", "pet-ready");
  }

  configure(settings: Settings) {
    void setLanguage(resolveLanguage(settings.language ?? "", systemLanguages()));
    this.music.configure(settings);
    this.clipEnabled = !!settings.tools?.clipboard;
    if (this.showing("clipboard")) this.read();
  }

  show(frame: Frame | null) {
    const visible = !!frame && !this.view.content.hidden && !document.hidden;
    this.stable = frame?.state === "rest" || frame?.state === "sitting";
    const opened = visible && !this.visible;
    if (visible !== this.visible) {
      this.visible = visible;
      if (!visible) {
        this.release();
        this.view.root.classList.remove("receiving");
        this.view.root.querySelectorAll(".pet-bubble, .ripple").forEach((el) => el.remove());
      }
      this.read();
    }
    this.agents.show(this.showing("agents") && this.stable);
    if (frame && !this.copiedAt) this.copiedAt = Date.now();
    if (!frame) {
      this.snapshot = undefined;
      this.opening = undefined;
      this.pearls.replaceChildren();
      this.copiedAt = 0;
    }
    this.pearls.hidden = !this.stable || !(this.view.small || visible);
    if (this.opening && visible && this.stable) {
      const key = this.opening;
      this.opening = undefined;
      this.select("agents");
      this.agents.open(key);
    } else if (opened && this.showing("agents")) {
      this.agents.focusInput();
    }
    this.approval();
  }

  private visit(key: string) {
    if (!this.view.mood.visit(key)) return;
    this.agents.visited(key);
    this.renderPearls();
  }

  private renderPearls() {
    const rows = this.snapshot?.sessions.filter((s) => this.view.mood.pearls.has(s.key)) ?? [];
    this.pearls.replaceChildren(...rows.map((row) => pearl(row, () => {
      if (this.view.small) {
        this.opening = row.key;
        void Bridge.petPanel(true);
      } else {
        this.select("agents");
        this.agents.open(row.key);
      }
    })));
  }

  private approval() {
    const request = this.snapshot?.approval;
    const wanted = this.view.small && this.stable && !!request && !request.questions && !document.hidden;
    if (wanted !== this.expanded) {
      this.expanded = wanted;
      void Bridge.petApproval(wanted);
    }
    const box = this.view.frame?.bubble;
    const key = wanted && box ? JSON.stringify([request, box]) : "";
    if (key === this.dripKey) return;
    this.dripKey = key;
    this.drip?.remove();
    this.drip = undefined;
    if (!wanted || !box || !request) return;
    const owner = this.snapshot?.sessions.find((s) => s.pillId === request.pillId && s.sessionId === request.sessionId);
    const drip = dripCard(request, owner, () => this.drip === drip && this.view.small && !document.hidden);
    this.drip = drip;
    const [x, y, w, h] = box;
    Object.assign(drip.style, {
      left: x + "px", top: y + "px", width: w + "px", height: h + "px",
      transformOrigin: Math.max(0, Math.min(w, 32 - x)) + "px " + Math.max(0, Math.min(h, 32 - y)) + "px",
    });
    drip.classList.toggle("night", this.view.content.classList.contains("night"));
    this.view.root.append(drip);
  }

  private showing(tab: Tab) {
    return this.visible && this.active === tab;
  }

  private select(tab: Tab) {
    this.release();
    this.active = tab;
    tabs.forEach(([id], i) => {
      this.buttons.children[i].setAttribute("aria-pressed", String(id === tab));
      this.pages[id].hidden = id !== tab;
    });
    this.agents.show(this.showing("agents") && this.stable);
    this.read();
  }

  private read() {
    this.music.show(this.showing("music"));
    const clip = ++this.clipRead;
    const shelf = ++this.shelfRead;
    // Remove clipboard text, previews and tooltips from the DOM on close.
    this.clipboard.replaceChildren();
    this.shelf.replaceChildren();
    if (this.showing("clipboard")) {
      if (!this.clipEnabled) this.clips(null);
      else void Bridge.clipboardState().then((data) => { if (clip === this.clipRead) this.clips(data); });
    } else if (this.showing("shelf")) {
      void Bridge.shelfList().then((files) => { if (shelf === this.shelfRead) this.files(files ?? []); });
    }
  }

  private clips(state: ClipState | null) {
    const list = this.clipboard;
    if (!this.clipEnabled || !state?.on || !state.items.length) {
      const line = !this.clipEnabled || !state?.on ? t("Turn on clipboard history in Settings.") : t("Copy something: it shows here.");
      list.replaceChildren(h("div", { class: "empty", text: line }));
      return;
    }
    list.replaceChildren(...state.items.map((item) => {
      const text = item.kind === "image" ? t("Picture · {width}×{height}", { width: item.width, height: item.height }) : item.text;
      const row = h("button", { class: "clip", title: text, draggable: item.text ? "true" : "false" },
        item.thumb ? h("img", { src: item.thumb, alt: "", draggable: "false" }) : svg(ICONS.clipboard, 17, { stroke: 1.7 }),
        h("span", { text }), item.pinned && h("i", { title: tl("Pinned") }, svg(ICONS.pin, 15, { stroke: 1.7 })));
      row.ondragstart = (e) => {
        if (!e.dataTransfer) return;
        this.dragging = true;
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData("text/plain", item.text);
      };
      row.ondragend = () => { this.dragging = false; };
      row.onclick = (e) => {
        void Bridge.clipboardUse(item.id, false);
        if (this.view.reduced.matches) return;
        const rect = this.view.content.getBoundingClientRect();
        const ripple = h("i", { class: "ripple" });
        ripple.style.left = e.clientX - rect.left + "px";
        ripple.style.top = e.clientY - rect.top + "px";
        ripple.onanimationend = () => ripple.remove();
        this.view.content.append(ripple);
      };
      return row;
    }));
  }

  private files(files: ShelfFile[]) {
    if (!files.length) {
      this.shelf.replaceChildren(h("div", { class: "empty" }, svg(ICONS.shelf, 36, { stroke: 1.4 }),
        h("b", { text: tl("Drop files on Ciel") })));
      return;
    }
    this.shelf.replaceChildren(...files.map((file) => {
      const row = h("div", { class: "file", draggable: "true", title: file.name },
        file.preview ? h("img", { src: file.preview, alt: "", draggable: "false" }) : svg(ICONS.doc, 22),
        h("div", { class: "truncate" }, h("b", { class: "truncate", text: file.name }), h("small", { text: size(file.size, language()) })),
        h("button", { class: "round", title: tl("Open"), "aria-label": tl("Open"), onclick: () => void Bridge.shelfOpen(file.path) },
          svg(ICONS.arrowUpRight, 18)),
        h("button", { class: "round", title: tl("Show in folder"), "aria-label": tl("Show in folder"),
          onclick: () => void Bridge.shelfReveal(file.path) }, svg(ICONS.folder, 18, { stroke: 1.7 })));
      row.ondragstart = (e) => {
        if (!e.dataTransfer) return;
        this.dragging = true;
        if (HOST_OS === "windows") {
          e.preventDefault();
          void Bridge.shelfDrag([file.path]).finally(() => { this.dragging = false; });
        } else {
          e.dataTransfer.effectAllowed = "copy";
          e.dataTransfer.setData("text/uri-list", fileUri(file.path));
          e.dataTransfer.setData("text/plain", file.path);
        }
      };
      if (HOST_OS !== "windows") row.ondragend = () => { this.dragging = false; };
      return row;
    }));
  }

  private async drop(paths: string[]) {
    const results = await Promise.allSettled(paths.map((path) => Bridge.ingestFile(path)));
    if (!results.some((r) => r.status === "fulfilled")) return;
    void emitToWindow("island", "pet-cue", "gulp");
    this.view.swallow(results.filter((r) => r.status === "fulfilled").length);
  }

  private bubble(text: string) {
    if (this.view.reduced.matches || !this.showing("agents")) return;
    const bubble = h("div", { class: "pet-bubble", text });
    bubble.onanimationend = () => bubble.remove();
    this.view.root.append(bubble);
  }
}
