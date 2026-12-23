import { Bridge } from "../core/bridge";
import type { Place } from "../core/tools";
import { language } from "../i18n/i18n";

/** Invalidate the previous search on input, before the debounce. Clearing
 * the field or leaving the picker also discards any answer on its way. */
export function placeSearch(field: HTMLInputElement, results: HTMLElement,
  show: (places: Place[] | null) => void, loading?: () => void) {
  let timer = 0;
  let revision = 0;
  function reset() {
    revision++;
    window.clearTimeout(timer);
    results.replaceChildren();
  }
  field.addEventListener("input", () => {
    reset();
    const query = field.value.trim();
    if (query.length < 2) return;
    const current = revision;
    timer = window.setTimeout(async () => {
      if (!field.isConnected) return;
      loading?.();
      const places = await Bridge.weatherSearch(query, language()).catch(() => null);
      if (field.isConnected && current === revision && query === field.value.trim()) show(places);
    }, 350);
  });
  return reset;
}
