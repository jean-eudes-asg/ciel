import { onEvent } from "../core/bridge";

/** One subscription per event, even when a control appears several times or
 * is rebuilt in place. Removing a control releases its callback with it. */
export function mountedEvent<T>(name: string) {
  const handlers = new WeakMap<HTMLElement, (payload: T) => void>();
  const attribute = "data-event-" + name;
  let listening = false;
  return (el: HTMLElement, handler: (payload: T) => void) => {
    el.setAttribute(attribute, "");
    handlers.set(el, handler);
    if (listening) return;
    listening = true;
    void onEvent<T>(name, payload => {
      for (const node of document.querySelectorAll<HTMLElement>("[" + attribute + "]")) {
        handlers.get(node)?.(payload);
      }
    });
  };
}
