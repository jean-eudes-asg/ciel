// A little printed landscape. All skies share the same lake, light from
// the upper left and cut-paper silhouettes, including the small vignettes.
import type { Sky } from "../core/weather";
import { rng } from "../sky/noise";
import { circle, crescent, glow, line, ring, shape, star, wash, type Ctx } from "./art";

function pine(c: Ctx, x: number, y: number, h: number, color: string) {
  const b = h * .21;
  shape(c, color, x, y - h, x + b * .6, y - h * .56, x + b * .31, y - h * .62,
    x + b * .84, y - h * .33, x + b * .47, y - h * .4, x + b, y, x, y - h * .05,
    x - b, y, x - b * .49, y - h * .4, x - b * .88, y - h * .31, x - b * .31, y - h * .61,
    x - b * .6, y - h * .54);
}

// Short, overlapping ridges. The top edge stays quiet under the text.
export function foothills(c: Ctx, w: number, h: number, depth: number, far: string, near: string) {
  c.save();
  c.translate(0, h);
  c.scale(w / 300, depth / 50);
  shape(c, far, 0, -34, 24, -31, 72, -15, 137, -9, 185, -19, 212, -29, 238, -34, 276, -48, 300, -51, 300, 1, 0, 1);
  shape(c, near, 0, -21, 33, -19, 103, -6, 148, -4, 170, -10, 219, -18, 251, -22, 300, -35, 300, 1, 0, 1);
  c.restore();
  for (const [x, y, size] of [[221, -17, 12], [232, -17, 21], [243, -18, 13], [279, -27, 21]]) {
    pine(c, w * x / 300, h + depth * y / 50, size * depth / 50, near);
  }
}

// Long tapered banks of cloud with a narrow, sunlit upper edge.
function bank(c: Ctx, x: number, y: number, scale: number, base: string, edge: string) {
  c.save();
  c.translate(x, y);
  c.scale(scale, scale);
  c.beginPath();
  c.moveTo(-57, 0);
  c.quadraticCurveTo(-52, -4, -35, -5);
  c.quadraticCurveTo(-26, -16, -12, -12);
  c.bezierCurveTo(0, -41, 28, -34, 35, -16);
  c.quadraticCurveTo(53, -20, 59, -8);
  c.quadraticCurveTo(70, -9, 85, 0);
  c.fillStyle = base;
  c.fill();
  shape(c, edge, -50, 0, 57, -1.6, 91, 0, 48, 1);
  c.beginPath();
  c.moveTo(-35, -5);
  c.quadraticCurveTo(-26, -16, -12, -12);
  c.quadraticCurveTo(-3, -33, 15, -31);
  c.quadraticCurveTo(-2, -28, -10, -9);
  c.quadraticCurveTo(-23, -13, -35, -5);
  c.fill();
  c.restore();
}

function birds(c: Ctx, x: number, y: number, ink: string, t: number) {
  x += 10 * Math.sin(t * .31);
  y -= 3 * Math.sin(t * .67);
  for (const [dx, dy, r] of [[0, 0, 6], [14, -8, 4], [23, 3, 3]]) {
    const wing = r * .34 * Math.sin(t * (4.3 + r * .28)) * Math.cos(t * .83 + dy);
    line(c, ink, 1.6, x + dx - r, y + dy - r / 2 + wing, x + dx, y + dy, x + dx + r, y + dy - r * .78 + wing);
  }
}

// Zenith, horizon, backlit ridge, shaded face, lit face, lake and pines.
const skies = {
  alpine: ["#4796ae", "#ffdbab", "#779694", "#34596a", "#ffe4c5", "#5a9c9b", "#102e3b"],
  sun:    ["#e77552", "#ffdb87", "#d48054", "#934f41", "#ffc381", "#d6875f", "#372f35"],
  night:  ["#0a283f", "#478ca0", "#356477", "#193d54", "#68aec0", "#245974", "#0a2335"],
  rain:   ["#28556a", "#b2ddd3", "#699a9e", "#326072", "#78aaac", "#497b82", "#0b2936"],
  snow:   ["#628ea6", "#e4f2ee", "#99bac4", "#61849a", "#f7f8e9", "#cadae1", "#254457"],
  storm:  ["#0b1c2a", "#516775", "#374757", "#142f3e", "#8ba6a2", "#2f4851", "#091c29"],
};

// t is visible time in seconds. Zero is also the original still illustration.
// Keep the seed and sample order fixed so the scenery never jumps between frames.
export function landscape(c: Ctx, sky: Sky, night: boolean, lowSun = false, t = 0) {
  const snow = sky === "snow", storm = sky === "storm";
  const wet = sky === "rain" || sky === "drizzle" || storm;
  const clear = sky === "clear", partly = sky === "partly";
  const palette = storm ? skies.storm : night ? skies.night : snow ? skies.snow :
    clear ? skies.sun : partly ? skies.alpine : skies.rain;
  const [top, horizon, far, shade, lit, lake, forest] = palette;
  const random = rng(391);
  const x = 230, y = lowSun ? 74 : clear ? 52 : 42;
  const breeze = Math.sin(t * .24), drift = Math.sin(t * .17);
  c.fillStyle = wash(c, 0, 0, 0, 96, top, horizon);
  c.fillRect(0, 0, 344, 140);
  if (clear || partly) {
    if (night) {
      for (let i = 0; i < 54; i++) {
        const shimmer = 1 + .26 * Math.sin(t * (1 + i % 5 * .24)) * Math.cos(i * 7 + t * .6);
        circle(c, 135 + random() * 208, random() * 77, (random() + .3) * shimmer, "#e4ffffaa");
      }
      glow(c, x, y, 65, "#bdeaff41");
      crescent(c, x, y, 22, "#fff0ce");
      for (const [sx, sy, r] of [[188, 19, 4], [258, 37, 5], [314, 54, 4]]) {
        star(c, sx, sy, r + Math.sin(t * sy * .045) * .9, "#fff3d4");
      }
      // One quiet streak every sixteen seconds, fading out before it resets.
      const pass = (t + 1) % 16 - 1;
      if (pass < 1) {
        c.save();
        c.globalAlpha *= 1 - pass * pass;
        c.translate(-42 * pass, 16.8 * pass);
        line(c, wash(c, 272, 0, 45, 0, "#fffde6", "#fffde600"), 1.2, 272, 28, 317, 10);
        c.restore();
      }
    } else {
      const r = clear ? 33 : 25;
      const warmth = Math.sin(t * .85);
      glow(c, x, y, 99 + 5 * warmth, "#ffeb93a6");
      for (const dr of [8, 17]) ring(c, x, y, r + dr * (1 + warmth * .12), "#fff6d84a", 1.1);
      circle(c, x, y, r, wash(c, 0, y - r, 0, r * 2, "#fffde3", "#ffe396"));
      if (clear) birds(c, 280, 36, "#6a423b", t);
    }
    if (partly) {
      bank(c, 201 - 13 * breeze, 65, .71, night ? "#648fa3" : "#f7e2c6", "#fff7e2");
      bank(c, 317 - 17 * drift, 35, .76, night ? "#437187" : "#e4f3e7", "#fff9e6");
      line(c, "#fffbe1ad", 1.4, 248 - 8 * drift, 46, 303 - 8 * drift, 46);
    }
  } else {
    bank(c, 204 - 9 * drift, 41, 1.12, top + "92", "#cfecee50");
    bank(c, 311 - 16 * breeze, 54, 1.06, top + "ab", "#cfecee59");
    bank(c, 305 - 13 * drift, 29, 1.32, top, "#cfecee5a");
    if (storm) {
      // A slow, local swell of light, never a full-sky flash.
      const pulse = ((1 + Math.cos(t * .92)) / 2) ** 6;
      c.save();
      c.globalAlpha *= .7 + pulse * .3;
      glow(c, 242, 68, 69 + pulse * 11, "#ffc66da1");
      glow(c, 246, 47, 34 + pulse * 8, "#ffe89ca1");
      shape(c, "#fffbda", 269, 11, 243, 50, 261, 46, 216, 101, 242, 58, 229, 61);
      line(c, "#fffad8", 1.7, 248, 40, 221, 47, 209, 62, 197, 66);
      line(c, "#fffad8", 1.3, 240, 73, 255, 74, 268, 88);
      c.restore();
    }
  }

  // The peak has a lit western slope. Distant hills disappear into mist.
  shape(c, far, 75, 110, 150, 70, 177, 80, 207, 72, 218, 79, 234, 84, 279, 73, 344, 66, 344, 112);
  const peak = clear ? 61 : 48;
  shape(c, shade, 88, 108, 157, 73, 216, 99, 254, peak + 28, 269, peak + 18, 292, peak,
    310, peak + 19, 316, peak + 15, 344, peak + 37, 344, 110);
  shape(c, lit, 216, 99, 254, peak + 28, 269, peak + 18, 292, peak, 282, peak + 17, 287, peak + 15,
    266, peak + 34, 272, peak + 23, 254, peak + 34, 258, peak + 29);
  shape(c, lit, 292, peak, 299, peak + 7, 311, peak + 25, 296, peak + 12);
  if (sky === "fog" || (wet && !storm)) {
    for (let i = 0; i < 3; i++) {
      const shift = Math.sin(t * (.29 + i * .09)) * (sky === "fog" ? 33 : 12);
      const mist = wash(c, 158 - shift, 0, 180, 0, "#eefef900", "#eefef957", "#eefef900");
      c.fillStyle = mist;
      c.fillRect(124, 73 + i * 10 + shift * .06, 220, 3 + i * 1.6);
    }
  }
  shape(c, forest + "a8", 95, 109, 136, 84, 184, 96, 220, 106, 262, 100, 304, 87, 344, 86, 344, 115);
  c.fillStyle = wash(c, 0, 106, 0, 34, lake, shade);
  c.fillRect(0, 106, 344, 34);
  for (let i = 0; i < 24; i++) {
    const sx = x + (random() - .5) * 55, sy = 107 + random() * 29;
    const glint = (clear || partly) && !night ? "#ffebadcf" : "#dafaf588";
    const ripple = Math.sin(t * (1.1 + (sy - 107) * .04)) * Math.cos(i * 4 + t * .7);
    line(c, glint, 1 + random(), sx - ripple * 2, sy, sx + 3 + random() * 14 + ripple * 3, sy);
  }

  // Dark foreground on both banks frames the light reflected on the water.
  shape(c, forest, 0, 100, 140, 96, 181, 111, 218, 132, 272, 120, 310, 110, 344, 92, 344, 142, 0, 142);
  for (let i = 0; i < 26; i++) {
    const px = 264 + i * 3.4;
    pine(c, px, 126 - (px - 264) * .32, 7 + random() * 19, forest);
  }
  for (const [px, py, h] of [[296, 119, 32], [313, 117, 45], [331, 110, 57], [174, 114, 28]]) {
    pine(c, px, py, h, forest);
    if (snow) pine(c, px, py - h * .2, h * .82, "#e5f4ed");
  }
  if (snow) {
    shape(c, "#e2f2ef", 220, 132, 292, 114, 344, 99, 344, 140, 205, 140);
    c.fillStyle = "#324c55";
    c.fillRect(269, 102, 20, 17);
    shape(c, "#213641", 265, 104, 279, 92, 294, 104);
    line(c, "#fffff2", 3, 264, 104, 279, 91, 294, 104);
    glow(c, 274, 110, 13, "#ffbe5861");
    c.fillStyle = "#ffd583";
    c.fillRect(273, 107, 5, 6);
    for (let i = 0; i < 77; i++) {
      const px = 154 + random() * 194, py = random() * 136, r = .6 + random() ** 2 * 1.7;
      const sway = 6 * (Math.sin(t * .83 + i) - Math.sin(i)) - 4 * breeze;
      circle(c, px + sway, (py + 4 + t * (5 + r * 6)) % 148 - 4, r, "#fffef3");
    }
  }
  if (wet) {
    const speed = sky === "drizzle" ? 28 : storm ? 68 : 48;
    for (let i = 0; i < (sky === "drizzle" ? 22 : storm ? 29 : 61); i++) {
      // Follow the stroke's slope. Each drop wraps outside the clipped sky.
      const travel = t * speed * (.8 + i % 7 * .065);
      const startX = 162 + random() * 196, startY = random() * 124;
      const py = (startY + 14 + travel) % 156 - 14;
      const px = startX - (py - startY) * 5 / 11;
      line(c, i % 3 ? "#cdfcfb66" : "#e7fffcbb", i % 4 ? .9 : 1.5, px, py, px - 5, py + 11);
    }
  }
}
