import { weatherIcon } from "../tools/weather-icon";
import { buildFlipClock } from "../views/flipclock";
import { tl } from "../i18n/i18n";
import { h } from "../views/dom";
import type { PetFrame } from "./types";

// The host supplies live data. Each drawing supplies its two silhouettes.
export function petWidgets(kind: "cloud" | "friend") {
  const sky = h("div", { class: `${kind}-sky` });
  let minute: Date | undefined;
  const clock = buildFlipClock(`${kind}-clock`);
  const badge = h("span", { class: `${kind}-badge`, "aria-label": tl("Notifications") });
  const thought = h("div", { class: `${kind}-drop ${kind}-thought` }, badge);
  const time = h("div", { class: `${kind}-drop ${kind}-time`, dir: "ltr" }, clock.el);
  const status = h("span", { class: `${kind}-status` });

  function sync(el: HTMLElement, { now, count, weather, status: label, timer, reduced }: PetFrame, react: () => void) {
    syncSky(el, weather, react);
    if (now !== minute) {
      minute = now;
      clock.set(now);
    }
    if (status.textContent !== label) status.textContent = label;
    el.classList.toggle("has-label", !!label || timer);
    if (badge.textContent !== String(count)) {
      react();
      if (count && badge.textContent && !reduced) {
        badge.animate({ transform: ["scale(1)", "scale(1.18)", "scale(1)"] }, 380);
      }
      badge.textContent = String(count);
      badge.classList.toggle("waiting", count > 0);
    }
  }

  function syncSky(el: HTMLElement, now: PetFrame["weather"], react: () => void) {
    const condition = now?.sky ?? "";
    const night = now && !now.isDay ? "yes" : "no";
    if (condition === el.dataset.sky && night === el.dataset.night) return;
    react();
    el.dataset.sky = condition;
    el.dataset.night = night;
    sky.replaceChildren();
    if (!condition || !now) return;
    sky.append(weatherIcon(condition, now.isDay, 74));
    const drops = condition === "drizzle" ? 3 : ["rain", "snow", "storm"].includes(condition) ? 6 : 0;
    for (let i = 0; i < drops; i++) {
      sky.append(h("i", { style: `left:${25 + i * 9}px;animation-delay:-${i * 0.37}s` }));
    }
  }

  function decorate(badgeBody: HTMLCanvasElement, clockBody: HTMLCanvasElement) {
    thought.replaceChildren(badgeBody, badge);
    time.replaceChildren(clockBody, clock.el);
  }

  return { sky, thought, time, status, badge, decorate, sync, dispose: clock.dispose };
}
