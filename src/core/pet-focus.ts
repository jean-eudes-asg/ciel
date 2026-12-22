import type { TimerItem } from "./tools";

export function focusGrowth(timers: TimerItem[], now: number) {
  const focus = timers.find(t => t.kind === "focus" && t.phase === "focus");
  if (!focus || !focus.focusMs) return 0;
  const left = focus.due ? focus.due - now : focus.left ?? focus.focusMs;
  return Math.max(0, Math.min(1, 1 - left / focus.focusMs));
}
