import type { PetOptions } from "./types";

const eyes: Record<string, string> = { blue: "#2589ed", green: "#159c7d", amber: "#de9032", violet: "#9065ea" };

export function iris(options: PetOptions) {
  return eyes[String(options.eyes)];
}

export function wearsPhones(options: PetOptions) {
  return options.accessory === "phones" || options.accessory === "cozy";
}

export function adorn(
  c: CanvasRenderingContext2D,
  options: PetOptions,
  mic: boolean,
  width: number,
  y: number,
  phones: boolean
) {
  function line(c: CanvasRenderingContext2D, path: string, color: string, width: number) {
    c.lineCap = "round";
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke(new Path2D(path));
  }
  function oval(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string) {
    c.fillStyle = color;
    c.beginPath();
    c.ellipse(x, y, w, h, 0, 0, 2 * Math.PI);
    c.fill();
  }
  if (["scarf", "winter", "cozy"].includes(String(options.accessory))) {
    line(c, "M-41 33 Q-4 53 39 33 M24 39 Q27 51 37 59", "#b23761", 15);
    line(c, "M-41 31 Q-4 51 39 31 M24 37 Q27 49 37 57", "#ff7191", 11);
  }
  if ((options.accessory === "hat" || options.accessory === "winter") && !phones) {
    c.save();
    c.translate(-14, y - 49);
    c.rotate(-0.16);
    const fill = c.createLinearGradient(0, -31, 0, 1);
    fill.addColorStop(0, "#ffe997");
    fill.addColorStop(1, "#fc7b49");
    c.fillStyle = fill;
    c.fill(new Path2D("M-30 0 Q-29 -34 0 -32 Q29 -32 30 0Z"));
    oval(c, 0, -32, 7, 7, "#fff6db");
    line(c, "M-30 0H30", "#ffb64a", 11);
    c.restore();
  }
  if (mic) {
    line(c, "M" + width + " 0 Q" + width + " 25 24 20", "#273658", 5);
    oval(c, 23, 20, 10, 6, "#22304d");
    oval(c, 19, 19, 2.5, 2.5, "#fd6a7d");
  }
}
