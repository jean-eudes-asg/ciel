import type { IslandMode } from "../core/layout";

export type IslandHover = "outside" | "over" | "aside" | "aside-at-edge";

export function isAside(hover: IslandHover): boolean {
  return hover === "aside" || hover === "aside-at-edge";
}

interface Rect { x: number; y: number; w: number; h: number }
interface Pointer { x: number; y: number; altPressed?: boolean; screenTop?: number }

// The native input region has the same entry margin and two-pixel top band.
const HIT_MARGIN = 14;
const LEAVE_MARGIN = 24;

export function islandHover(previous: IslandHover, rect: Rect, pointer: Pointer,
  mode: IslandMode, enabled: boolean, pendingApproval: boolean, notificationShowing = false): IslandHover {
  if (rect.w <= 0) return "outside";
  const { x, y, screenTop = 0 } = pointer;
  const across = x >= rect.x - HIT_MARGIN && x <= rect.x + rect.w + HIT_MARGIN;
  const bottom = rect.y + rect.h;
  const inside = across && y >= rect.y - HIT_MARGIN && y <= bottom + HIT_MARGIN;
  if (mode !== "compact" || !enabled || pendingApproval || notificationShowing) return inside ? "over" : "outside";

  const width = x >= rect.x && x < rect.x + rect.w;
  const edge = width && ((y >= 0 && y < 2) || (y >= screenTop && y < screenTop + 2));
  // A regular Linux window can sit below a panel. Keep the path down from the screen edge open.
  const above = width && y >= screenTop && y < 0;
  if (pointer.altPressed && (inside || edge) && !isAside(previous)) return edge ? "aside-at-edge" : "aside";
  if (edge) return previous === "aside-at-edge" ? previous : "over";
  if (isAside(previous) && across && y >= Math.min(0, screenTop) && y <= bottom + LEAVE_MARGIN) return "aside";
  if (previous === "over" && above) return "over";
  if (!inside) return "outside";
  return previous === "over" ? "over" : "aside";
}
