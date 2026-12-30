import "./editor.css";
import { Bridge, emitToWindow, onEvent } from "../core/bridge";
import { icon, toggle } from "../hub/ui";
import { language, t } from "../i18n/i18n";
import { decodePhoto, WALLPAPER_EVENTS } from "../sky/live";
import { placeFor } from "../sky/sun";
import { h } from "../views/dom";
import {
  box, clamp, defaults, desktopFrame, desktopSpan, framing, layoutName, photoBox, primaryIndex, roman, source,
  studioPrefs, timeLeft, widget, widgets, zoneNames, zones,
  type DesktopData, type DesktopSpan, type Kind, type ScreenRect, type Studio, type Widget,
} from "./layout";
import { drawBackground, drawWidgets, sounds } from "./paint";
import { playSound } from "./sound";

const glyphs: Record<Kind, string> = {
  clock: "clock", date: "grid", weather: "sun", agenda: "book", agents: "terminal",
  audio: "wave", moon: "moon", tasks: "chart", note: "pencil", watch: "globe", focus: "timer",
};

function button(label: string, action: () => void, symbol?: string, onlyIcon = false) {
  return h("button", { type: "button", title: label, "aria-label": label, onclick: action },
    symbol && icon(symbol), onlyIcon ? null : label);
}

function group(...children: HTMLElement[]) {
  return h("div", { class: "ds-row" }, ...children);
}

function select(label: string, options: string[], current: number, change: (i: number) => void, values = options) {
  const el = h("select", { "aria-label": label }, ...options.map((text, i) => h("option", { text, value: values[i] })));
  el.selectedIndex = current;
  el.onchange = () => change(el.selectedIndex);
  return el;
}

const heading = (text: string) => h("strong", { text });
const hint = (text: string) => h("p", { text });
const percent = (n: number) => Math.round(100 * n) + "%";

export function editDesktop(raw: Studio | undefined, aspect: number, signal: AbortSignal, save: (s: Studio) => Promise<void>) {
  let draft = studioPrefs(raw);
  const current = () => draft.layouts[draft.active];
  let displays: DesktopSpan | undefined;
  let main = 0;
  let span: DesktopSpan | undefined;
  let width: number, height: number, primary: ScreenRect;
  const canvas = h("canvas");
  const ctx = canvas.getContext("2d", { alpha: false })!;
  const stage = h("div", { class: "ds-stage", dir: "ltr" }, canvas);
  const dock = h("div", { class: "ds-dock" });
  const side = h("aside", { class: "ds-side" });
  const top = h("div", { class: "ds-top" });
  const status = h("div", { class: "ds-status", role: "status" });
  const host = h("div", { class: "ds-host" }, stage);
  const dialog = h("dialog", { class: "ds-editor", "aria-label": t("Edit desktop") }, top, host, side, dock, status);
  const lifetime = new AbortController();
  const history: Studio[] = [], future: Studio[] = [];
  const thumbnails = new Map<string, string>();
  let selected: Widget | undefined;
  let data: DesktopData = { ...placeFor(null, null), agents: [], agenda: [] };
  let photo: ImageBitmap | null = null;
  let requested = "";
  let version = 0;
  const library = new Set<string>();
  let busy = false;
  let audio: AudioContext | null = null;
  let tick = 0;
  let poll = 0;
  let paused = document.hidden;
  let notifyTimer = 0;
  let preview = false;
  let timerRunning = false;
  const alive = () => !lifetime.signal.aborted;

  function notify(message: string) {
    status.textContent = message;
    window.clearTimeout(notifyTimer);
    notifyTimer = window.setTimeout(() => { status.textContent = ""; }, 4200);
  }

  function fitStage() {
    const scale = Math.min(host.clientWidth / width, host.clientHeight / height);
    stage.style.width = width * scale + "px";
    stage.style.height = height * scale + "px";
  }

  // Keep all positions in desktop pixels. Only the canvas backing the
  // preview is capped, even for a wide row of displays.
  function sizeStage() {
    span = current().span ? displays : undefined;
    const bounds = clamp(aspect, .45, 4);
    width = span?.width ?? Math.round(Math.min(2400, 1200 * bounds));
    height = span?.height ?? Math.round(width / bounds);
    primary = span?.screens[main] ?? { x: 0, y: 0, width, height };
    const scale = span ? Math.min(2400 / width, 1200 / height) : 1;
    const w = Math.round(width * scale), h = Math.round(height * scale);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    fitStage();
  }

  function paint() {
    if (!alive() || paused) return;
    ctx.save();
    if (span) {
      ctx.scale(canvas.width / width, canvas.height / height);
      ctx.fillStyle = "black";
      ctx.fillRect(0, 0, width, height);
      ctx.beginPath();
      for (const m of span.screens) ctx.rect(m.x, m.y, m.width, m.height);
      ctx.clip();
    }
    drawBackground(ctx, current(), photo, span);
    drawWidgets(ctx, desktopFrame(draft, data), new Date(), primary);
    ctx.restore();
  }

  function refreshClock() {
    window.clearTimeout(tick);
    if (!alive() || paused) return;
    paint();
    const running = draft.timer.end > Date.now();
    if (timerRunning && !running && selected?.kind === "focus") inspector();
    timerRunning = running;
    const fast = running && current().items.some(i => i.kind === "focus");
    const period = fast ? 1000 : 60_000;
    tick = window.setTimeout(refreshClock, period - Date.now() % period + 20);
  }

  function place(el: HTMLElement, x: number, y: number, w: number, h: number) {
    Object.assign(el.style, {
      left: (x / width * 100) + "%", top: (y / height * 100) + "%",
      width: (w / width * 100) + "%", height: (h / height * 100) + "%",
    });
  }

  function position(item: Widget, el: HTMLElement) {
    const r = box(item, primary.width, primary.height);
    place(el, primary.x + r.x, primary.y + r.y, r.w, r.h);
    el.classList.toggle("ds-selected", item === selected);
  }

  function arrange() {
    for (const node of stage.querySelectorAll<HTMLElement>("[data-kind]")) {
      const item = current().items.find(i => i.kind === node.dataset.kind);
      if (item) position(item, node);
    }
    paint();
  }

  function checkpoint(before = structuredClone(draft)) {
    history.push(before);
    if (history.length > 48) history.shift();
    future.length = 0;
    header();
  }

  function undo(back: boolean) {
    const from = back ? history : future, to = back ? future : history;
    const state = from.pop();
    if (!state) return;
    to.push(draft);
    draft = state;
    selected = undefined;
    render();
  }

  function choose(item?: Widget) {
    selected = item;
    arrange();
    inspector();
    shelf();
  }

  function move(start: PointerEvent, target: HTMLElement, item?: Widget) {
    if (start.button !== 0 || preview || !start.isPrimary) return;
    const layout = current();
    const r = item && box(item, primary.width, primary.height);
    const bg = photo && photoBox(layout, width, height, photo.width, photo.height);
    const resize = (start.target as HTMLElement).classList.contains("ds-resize");
    const old = structuredClone(draft);
    const scale = width / stage.clientWidth;
    if (item !== selected) choose(item);
    if (!r && (!bg || !layout.zoom)) return;
    start.preventDefault();
    target.setPointerCapture(start.pointerId);
    target.onpointermove = e => {
      const dx = (e.clientX - start.clientX) * scale, dy = (e.clientY - start.clientY) * scale;
      if (item && r) {
        if (resize) {
          const base = old.layouts[old.active].items.find(i => i.kind === item.kind)!;
          item.size = clamp(base.size * (1 + (dx * r.w + dy * r.h) / (r.w ** 2 + r.h ** 2)), .5, 2.2);
        }
        const next = box(item, primary.width, primary.height);
        const snap = (v: number) => Math.abs(v - .5) < .012 ? .5 : clamp(v);
        item.x = snap((r.x - primary.width * .045 + (resize ? 0 : dx)) / Math.max(1, next.dx));
        item.y = snap((r.y - primary.height * .085 + (resize ? 0 : dy)) / Math.max(1, next.dy));
        position(item, target);
      } else if (bg) {
        const x = width / (2 * bg.w), y = height / (2 * bg.h);
        layout.x = clamp((width / 2 - bg.x - dx) / bg.w, x, 1 - x);
        layout.y = clamp((height / 2 - bg.y - dy) / bg.h, y, 1 - y);
      }
      paint();
    };
    target.onlostpointercapture = () => {
      target.onpointermove = null;
      target.onlostpointercapture = null;
      if (JSON.stringify(draft) !== JSON.stringify(old)) {
        checkpoint(old);
        if (resize) inspector();
      }
    };
  }

  function sourceButton(slug: string) {
    return button(t("Open the source page"), () => void Bridge.openUrl("https://science.nasa.gov/asset/roman/" + slug + "/"));
  }

  // The marker belongs to the photograph. It follows the crop in preview
  // and stays off the actual desktop, where clicks go to the user's icons.
  function landmark() {
    const layout = current();
    const entry = source(layout.image);
    if (!photo || !entry || draft.active !== 2) return;
    const rect = photoBox(layout, width, height, photo.width, photo.height);
    const x = (rect.x + rect.w * entry.point[0]) / width;
    const y = (rect.y + rect.h * entry.point[1]) / height;
    if (x < .03 || x > .97 || y < .06 || y > .94) return;
    if (span && !span.screens.some(m => x * width >= m.x && x * width < m.x + m.width &&
      y * height >= m.y && y * height < m.y + m.height)) return;
    const card = h("section", { class: "ds-caption" }, heading(t(entry.name)), hint(t(entry.caption)), sourceButton(entry.slug));
    card.hidden = true;
    card.style[x > .5 ? "left" : "right"] = "4%";
    const mark = button(t(entry.name), () => {
      card.hidden = !card.hidden;
      mark.setAttribute("aria-expanded", String(!card.hidden));
    }, undefined, true);
    mark.className = "ds-marker";
    mark.setAttribute("aria-expanded", "false");
    mark.style.left = 100 * x + "%";
    mark.style.top = 100 * y + "%";
    stage.append(mark, card);
  }

  function handles() {
    stage.replaceChildren(canvas);
    for (const m of span?.screens ?? []) {
      const outline = h("div", { class: "ds-screen" });
      place(outline, m.x, m.y, m.width, m.height);
      stage.append(outline);
    }
    if (preview) return landmark();
    for (const item of current().items) {
      const name = t(widgets[item.kind][0]);
      const el = h("button", { class: "ds-hit", title: name, "aria-label": name, "data-kind": item.kind },
        h("span", { class: "ds-resize" }));
      position(item, el);
      el.onpointerdown = e => move(e, el, item);
      el.onclick = () => { if (selected !== item) choose(item); };
      el.onkeydown = e => {
        if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
        e.preventDefault();
        selected = item;
        checkpoint();
        const step = e.shiftKey ? .05 : .01;
        item.x = clamp(item.x + step * (Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft")));
        item.y = clamp(item.y + step * (Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp")));
        choose(item);
      };
      stage.append(el);
    }
  }
  canvas.onpointerdown = e => move(e, canvas);

  function changeLayout(index: number) {
    selected = undefined;
    draft.active = index;
    render();
  }

  function header() {
    const tabs = draft.layouts.map((l, i) => {
      const tab = button(layoutName(l, i), () => changeLayout(i));
      tab.setAttribute("aria-pressed", String(i === draft.active));
      return tab;
    });
    const add = button(t("New layout"), () => {
      checkpoint();
      draft.layouts.push({ ...structuredClone(current()), name: t("Desktop") + " " + (draft.layouts.length + 1) });
      changeLayout(draft.layouts.length - 1);
      side.querySelector("input[type=text]")?.scrollIntoView({ block: "nearest" });
    }, "plus", true);
    add.disabled = draft.layouts.length >= 24;
    const back = button(t("Undo"), () => undo(true));
    const redo = button(t("Redo"), () => undo(false));
    back.disabled = !history.length;
    redo.disabled = !future.length;
    const finish = button(t("Save layout"), async () => {
      if (busy) return;
      busy = dialog.inert = true;
      try {
        await save({ ...structuredClone(draft), enabled: true });
        dialog.close();
      } catch (error) {
        busy = dialog.inert = false;
        notify(t("Could not save settings: {error}", { error: String(error) }));
        finish.focus();
      }
    }, "check");
    finish.className = "ds-primary";
    finish.disabled = busy;
    const expand = button(preview ? t("Edit desktop") : t("Preview"), () => {
      preview = !preview;
      dialog.classList.toggle("ds-preview", preview);
      selected = undefined;
      render();
    }, "window");
    const nav = h("nav", {}, ...tabs, add);
    top.replaceChildren(group(back, redo), nav, group(expand, button(t("Cancel"), () => dialog.close()), finish));
    tabs[draft.active]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function shelf() {
    const previous = dock.scrollLeft;
    const controls = (Object.keys(widgets) as Kind[]).map(kind => {
      const b = button(t(widgets[kind][0]), () => {
        const existing = current().items.find(i => i.kind === kind);
        if (existing) return choose(existing);
        checkpoint();
        const item = widget(kind);
        current().items.push(item);
        selected = item;
        render();
      }, glyphs[kind]);
      b.setAttribute("aria-pressed", String(kind === selected?.kind));
      return b;
    });
    dock.replaceChildren(button(t("Background"), () => choose(), "image"), ...controls);
    dock.scrollLeft = previous;
  }

  function range(name: string, value: number, low: number, high: number, apply: (v: number) => void) {
    const input = h("input", { type: "range", min: low, max: high, value: Math.round(value * 100) });
    const out = h("output", { text: percent(value) });
    let before: Studio | undefined;
    input.oninput = () => {
      before ??= structuredClone(draft);
      apply(input.valueAsNumber / 100);
      out.value = input.value + "%";
      arrange();
    };
    input.onchange = () => {
      if (before) checkpoint(before);
      before = undefined;
    };
    return h("label", {}, group(heading(name), out), input);
  }

  function field(name: string, value: string, apply: (s: string) => void, multi = false) {
    const el = multi ? h("textarea", { maxlength: 240, rows: 5 }) : h("input", { type: "text", maxlength: 72 });
    el.value = value;
    el.setAttribute("aria-label", name);
    el.placeholder = name;
    let before: Studio | undefined;
    el.onfocus = () => { before = structuredClone(draft); };
    el.oninput = () => {
      if (before) checkpoint(before);
      before = undefined;
      apply(el.value);
      paint();
    };
    return el;
  }

  function options(item: Widget) {
    if (item.kind === "note") side.append(field(t("Note"), draft.note, value => draft.note = value, true));
    if (item.kind === "tasks") {
      draft.tasks.forEach((task, index) => {
        const check = h("input", { type: "checkbox", "aria-label": t("Done") });
        check.checked = task.done;
        check.onchange = () => { checkpoint(); task.done = check.checked; paint(); };
        side.append(group(check, field(t("Task"), task.text, value => task.text = value),
          button(t("Remove"), () => { checkpoint(); draft.tasks.splice(index, 1); inspector(); paint(); }, "x", true)));
      });
      if (draft.tasks.length < 5) side.append(button(t("Add a task"), () => {
        checkpoint(); draft.tasks.push({ text: "", done: false }); inspector(); paint();
        Array.from(side.querySelectorAll("input[type=text]")).at(-1)?.closest("input")?.focus();
      }, "plus"));
    }
    if (item.kind === "clock" || item.kind === "agenda") {
      const styles = item.kind === "clock" ? [t("Bold"), t("Split"), t("Outline")] : [t("List"), t("Timeline")];
      side.append(select(t("Styles"), styles, item.style, n => { checkpoint(); item.style = n; paint(); }));
    }
    if (item.kind === "watch") {
      side.append(select(t("City"), zones.map(z => t(zoneNames[z])), zones.indexOf(draft.zone), i => {
        checkpoint(); draft.zone = zones[i]; paint();
      }, zones));
    }
    if (item.kind === "audio") {
      side.append(select(t("Soundscape"), sounds.map(s => t(s)), draft.sound, n => {
        checkpoint(); stopSound(); draft.sound = n; inspector(); paint();
      }), button(audio ? t("Stop") : t("Preview"), () => {
        if (audio) stopSound();
        else audio = playSound(draft.sound);
        inspector();
      }, "wave"));
    }
    if (item.kind === "focus") {
      const timer = draft.timer;
      const reset = (minutes: number) => {
        checkpoint();
        draft.timer = { minutes, remaining: minutes * 60, end: 0 };
        inspector(); refreshClock();
      };
      const times = [1, 15, 25, 45, 50];
      const running = timer.end > Date.now();
      const minutes = new Intl.NumberFormat(language(), { style: "unit", unit: "minute", unitDisplay: "short" });
      side.append(select(t("Focus duration"), times.map(n => minutes.format(n)), times.indexOf(timer.minutes), i => reset(times[i])),
        group(button(running ? t("Pause") : t("Start"), () => {
          checkpoint();
          timer.remaining = timeLeft(timer, Date.now()) || timer.minutes * 60;
          timer.end = running ? 0 : Date.now() + timer.remaining * 1000;
          inspector(); refreshClock();
        }), button(t("Reset"), () => reset(timer.minutes))));
    }
  }

  function inspector() {
    observer.disconnect();
    const item = selected;
    side.replaceChildren();
    side.scrollTop = 0;
    if (!item) return background();
    side.append(group(h("h2", { text: t(widgets[item.kind][0]) }), button(t("Background"), () => choose(), "x", true)));
    options(item);
    const surfaces = ["glass", "ink", "clear"] as const;
    const colors = ["", "#ff854e", "#6bcaff", "#69debb", "#ff7981", "#ffda61"];
    const swatches = colors.map(color => {
      const el = button(color || t("Automatic"), () => { checkpoint(); item.accent = color; inspector(); paint(); });
      el.style.background = color || "conic-gradient(#ff854e,#ffda61,#69debb,#6bcaff,#ff7981,#ff854e)";
      if (item.accent === color) el.append(icon("check"));
      return el;
    });
    side.append(
      range(t("Size"), item.size, 50, 220, n => item.size = n),
      select(t("Background"), [t("Glass"), t("Ink"), t("Transparent")], surfaces.indexOf(item.surface),
        i => { checkpoint(); item.surface = surfaces[i]; paint(); }),
      range(t("Opacity"), item.opacity, 30, 100, n => item.opacity = n),
      h("div", { class: "ds-colors" }, ...swatches),
      button(t("Bring to front"), () => {
        checkpoint();
        current().items = current().items.filter(i => i !== item).concat(item);
        render();
      }, "copy"),
      button(t("Remove widget"), () => {
        checkpoint();
        current().items = current().items.filter(i => i !== item);
        selected = undefined; render();
      }, "trash"),
    );
  }

  function stopSound() {
    void audio?.close();
    audio = null;
  }

  function setImage(id: string) {
    checkpoint();
    Object.assign(current(), framing(id));
    render();
  }

  async function loadPhoto() {
    const id = library.has(current().image) ? current().image : "";
    if (id === requested) return;
    requested = id;
    const ticket = ++version;
    photo?.close(); photo = null;
    if (!id) return;
    const bitmap = await decodePhoto("desktop:" + id);
    if (!alive() || ticket !== version) {
      bitmap?.close();
      return;
    }
    if (!bitmap) {
      requested = "";
      notify(t("That file isn't one of Ciel's photos."));
      return;
    }
    photo = bitmap;
    paint();
    if (preview) handles();
    if (!selected) inspector();
  }

  async function acquire(action: () => Promise<string>) {
    if (busy) return;
    const layout = current();
    busy = true; header(); inspector();
    try {
      const id = await action();
      if (!alive()) return;
      library.add(id);
      if (current() === layout) setImage(id);
    } catch (err) {
      notify(t("Could not download: {error}", { error: String(err) }));
    } finally {
      busy = false;
      if (alive()) { header(); inspector(); }
    }
  }

  function pick(folder: boolean) {
    const input = h("input", { type: "file", multiple: true, accept: "image/jpeg,image/png" });
    if (folder) input.setAttribute("webkitdirectory", "");
    input.onchange = async () => {
      if (!input.files?.length || !alive() || busy) return;
      const layout = current();
      busy = true; header(); inspector();
      let first = "", skipped = 0, attempts = 0;
      for (const file of input.files) {
        if (!alive()) return;
        if (!/\.(png|jpe?g)$/i.test(file.name)) continue;
        if (file.size > 40 * 1024 * 1024 || attempts >= 50) { skipped++; continue; }
        attempts++;
        try {
          const id = await Bridge.importDesktopImage(file);
          library.add(id);
          first ||= id;
        } catch { skipped++; }
      }
      busy = false;
      if (!alive()) return;
      if (skipped) notify(t("Photos not imported ({count})", { count: skipped }));
      else if (!first) notify(t("Some photos could not be imported."));
      if (first && current() === layout) setImage(first);
      else { header(); inspector(); }
    };
    input.click();
  }

  function imageChoice(id: string) {
    const entry = source(id);
    const title = entry ? t(entry.name) : id.slice(22).replace(/\.[^.]+$/, "").replaceAll("_", " ");
    const cached = library.has(id);
    const el = button(title || t("Photos"), () => {
      if (entry && !cached) void acquire(() => Bridge.romanImage(entry.id));
      else setImage(id);
    }, cached ? "image" : "download");
    el.disabled = busy;
    el.setAttribute("aria-pressed", String(current().image === id));
    if (thumbnails.has(id)) el.prepend(h("img", { src: thumbnails.get(id)!, alt: "" }));
    else if (cached) observer.observe(el);
    el.dataset.photo = id;
    return el;
  }

  // Decode only visible thumbnails, one at a time. Never retain full camera
  // images for a scrolled-off gallery or let old work replace a newer view.
  let thumbs = Promise.resolve();
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      const id = (target as HTMLElement).dataset.photo!;
      thumbs = thumbs.then(async () => {
        if (!target.isConnected) return;
        if (!thumbnails.has(id)) {
          const bitmap = await decodePhoto("desktop:" + id);
          if (!bitmap) return;
          try {
            const thumb = h("canvas", { width: 260, height: 140 });
            const rect = photoBox({ ...current(), ...framing(id) }, thumb.width, thumb.height, bitmap.width, bitmap.height);
            thumb.getContext("2d")!.drawImage(bitmap, rect.x, rect.y, rect.w, rect.h);
            thumbnails.set(id, thumb.toDataURL("image/jpeg", .85));
          } finally { bitmap.close(); }
        }
        if (target.isConnected) target.prepend(h("img", { src: thumbnails.get(id)!, alt: "" }));
      }).catch(() => {});
    }
  }, { root: side });

  function background() {
    const layout = current();
    const index = draft.active;
    const title = field(t("Layout name"), layoutName(layout, index), name => {
      layout.name = name.slice(0, 32);
      header();
    });
    title.maxLength = 32;
    const reset = button(index < 4 ? t("Reset") : t("Delete"), () => {
      checkpoint();
      if (index < 4) draft.layouts[index] = defaults().layouts[index];
      else draft.layouts.splice(index, 1);
      changeLayout(Math.min(index, draft.layouts.length - 1));
    }, index < 4 ? "sliders" : "trash", true);
    const personal = [...library].filter(id => id.startsWith("user-"));
    const imports = group(button(t("Choose photo"), () => pick(false), "image"), button(t("Add folder"), () => pick(true), "plus"));
    for (const b of imports.querySelectorAll("button")) b.disabled = busy;
    side.append(group(title, reset));
    if (displays) {
      const name = t("One picture across screens");
      const control = toggle(layout.span, on => {
        checkpoint();
        layout.span = on;
        sizeStage();
        handles();
        paint();
      });
      control.setAttribute("aria-label", name);
      side.append(h("label", { class: "ds-row" }, heading(name), control));
    }
    side.append(heading(t("Background")), imports, hint(t("JPEG or PNG, up to 40 MB each. Copies are stored locally.")));
    if (personal.length) side.append(h("div", { class: "ds-gallery" }, ...personal.map(imageChoice)));
    const entry = source(layout.image);
    side.append(
      heading("NASA · Nancy Grace Roman"),
      busy ? hint(t("Loading…")) : roman.some(pic => !library.has(pic.id + ".jpg"))
        ? hint(t("Select a photo to download it. Stars appear until then.")) : "",
      h("div", { class: "ds-gallery" }, ...roman.map(pic => imageChoice(pic.id + ".jpg"))),
    );
    if (entry) {
      side.append(hint("NASA, STScI, Caltech/IPAC"), sourceButton(entry.slug));
    }
    if (photo) {
      side.append(heading(photo.width + " × " + photo.height),
        select(t("Photo fit"), [t("Fill screen"), t("Full image")], layout.zoom ? 0 : 1, i => {
          checkpoint();
          layout.zoom = i ? 0 : framing(layout.image).zoom;
          inspector(); paint();
        }));
      if (layout.zoom) side.append(range(t("Zoom"), layout.zoom, 100, 400, n => layout.zoom = n));
    }
    side.append(range(t("Dim background"), layout.dim, 0, 85, n => layout.dim = n),
      button(t("Stars"), () => setImage("")));
  }

  function render() {
    stopSound();
    sizeStage();
    void loadPhoto();
    header();
    shelf();
    inspector();
    handles();
    refreshClock();
  }

  async function refreshDisplays() {
    const monitors = await Bridge.wallpaperMonitors();
    if (!alive() || !monitors?.length) return;
    const index = primaryIndex(monitors);
    const next = desktopSpan(monitors);
    const ratio = monitors[index].width / monitors[index].height;
    if (main === index && aspect === ratio && JSON.stringify(displays) === JSON.stringify(next)) return;
    main = index;
    aspect = ratio;
    displays = next;
    sizeStage();
    handles();
    paint();
    if (!selected) inspector();
  }

  const resizer = new ResizeObserver(fitStage);
  resizer.observe(host);
  for (const el of [dock, top]) el.onwheel = event => {
    const strip = el === dock ? dock : top.querySelector("nav");
    if (strip && strip.scrollWidth > strip.clientWidth && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      event.preventDefault();
      strip.scrollLeft += event.deltaY;
    }
  };
  dialog.oncancel = event => { if (dialog.inert) event.preventDefault(); };
  dialog.onkeydown = event => {
    if ((event.target as Element).matches("input,textarea,select")) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault(); undo(!event.shiftKey);
    }
  };
  const listener = onEvent<DesktopData>(WALLPAPER_EVENTS.data, next => { data = next; paint(); });
  const request = () => { if (alive() && !paused) void emitToWindow("island", WALLPAPER_EVENTS.preview); };
  function pause() {
    paused = true;
    window.clearInterval(poll);
    window.clearTimeout(tick);
    if (audio) {
      stopSound();
      if (alive() && selected?.kind === "audio") inspector();
    }
  }
  function resume() {
    if (!paused || document.hidden || !alive()) return;
    paused = false;
    request();
    poll = window.setInterval(request, 60_000);
    refreshClock();
  }
  const hidden = onEvent("settings-hidden", pause);
  void listener.then(request);
  if (!paused) poll = window.setInterval(request, 60_000);
  const close = () => dialog.close();
  signal.addEventListener("abort", close, { once: true });
  document.addEventListener("visibilitychange", () => document.hidden ? pause() : resume(), { signal: lifetime.signal });
  window.addEventListener("focus", () => { resume(); void refreshDisplays(); }, { signal: lifetime.signal });
  dialog.onclose = () => {
    lifetime.abort();
    signal.removeEventListener("abort", close);
    pause();
    photo?.close();
    observer.disconnect();
    resizer.disconnect();
    window.clearTimeout(notifyTimer);
    void listener.then(unlisten => unlisten());
    void hidden.then(unlisten => unlisten());
    dialog.remove();
  };
  document.body.append(dialog);
  dialog.showModal();
  render();
  void refreshDisplays();
  void Bridge.desktopImages().then(images => {
    if (alive() && images) {
      for (const id of images) library.add(id);
      void loadPhoto();
      if (!selected) inspector();
    }
  });
  return dialog;
}
