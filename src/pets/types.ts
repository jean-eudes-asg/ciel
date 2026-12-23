import type { BotStateName } from "../core/layout";
import type { Sky } from "../core/weather";

export type PetOptions = Record<string, string | number | boolean>;
export type PetControl = { key: string; label: string } & (
  | { type: "choice"; default: string; choices: Record<string, string>; pictures?: boolean }
  | { type: "color" | "text"; default: string }
  | { type: "range"; default: number; min: number; max: number; unit?: string }
  | { type: "toggle"; default: boolean }
);

export interface PetDefinition {
  readonly id: string;
  name: string;
  size: { w: number; h: number };
  options?: PetControl[];
  preview(options: PetOptions): HTMLCanvasElement;
  load(): Promise<{ create(): Pet }>;
}

export interface PetMoment {
  kind: "habit" | "glance" | "pet" | "tickle" | "rain" | "snow" | "cold" | "hot" | "dawn" | "dusk";
  progress: number;
}

export interface PetFrame {
  moment?: PetMoment;
  now: Date;
  count: number;
  notifying: boolean;
  weather: { sky: Sky; isDay: boolean; feels?: number } | null;
  playing: boolean;
  bands: readonly number[];
  attention: BotStateName;
  status: string;
  timer: boolean;
  growth?: number;
  velocity: { x: number; y: number };
  dragging: boolean;
  flying: boolean;
  strolling: boolean;
  landed: boolean;
  look: { x: number; y: number }; // -1 to 1, positive right and up
  hovered: boolean;
  reduced: boolean;
  devicePixelRatio: number;
  options: PetOptions;
}

export interface Pet {
  readonly el: HTMLElement;
  dispose?(): void;
  /** Seconds since the last frame. Return true while another frame is needed. */
  step(dt: number, frame: PetFrame): boolean;
}
