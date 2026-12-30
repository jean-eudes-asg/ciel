// The sky is drawn from the existing forecast. Without a fresh reading the
// same space becomes a daylight clock calculated entirely on the device.
import { SKY_TEXT, type Sky } from "../core/weather";
import { language, t } from "../i18n/i18n";
import { sunTimes } from "../sky/sun";
import { clamp, type DesktopData, type Widget } from "./layout";
import {
  circle, crescent, display, font, hm, line, navy, ring, star, sun, tau, text, wash, type Colors, type Ctx,
} from "./art";
import { landscape } from "./landscape";

// At forecast size, give each silhouette and precipitation mark enough
// separation to stay recognizable when the widget is scaled down.
function icon(c: Ctx, x: number, y: number, sky: Sky, day: boolean, bright: boolean) {
  const cloud = bright ? navy : "#e1f4f4", gold = bright ? "#9a4500" : "#ffd083";
  const water = bright ? "#006490" : "#80d9ff";
  if (sky === "clear") {
    if (!day) {
      crescent(c, x, y, 11, gold);
      star(c, x + 5, y - 5, 3.8, gold);
    } else sun(c, x, y, 7, bright);
    return;
  }
  const cy = y + (sky === "partly" ? 6 : sky === "cloudy" ? 3 : -2);
  if (sky === "partly") {
    if (day) circle(c, x + 5, y - 5, 7.5, gold);
    else crescent(c, x + 5, y - 5, 8, gold);
  }
  c.beginPath();
  c.moveTo(x - 8, cy + 5);
  c.bezierCurveTo(x - 16, cy + 5, x - 16, cy - 6, x - 8, cy - 6);
  c.bezierCurveTo(x - 5, cy - 15, x + 6, cy - 14, x + 8, cy - 5);
  c.bezierCurveTo(x + 16, cy - 5, x + 15, cy + 5, x + 8, cy + 5);
  c.fillStyle = cloud;
  c.fill();
  if (sky === "storm") line(c, gold, 3, x + 2, y + 2, x - 2, y + 7, x + 2, y + 7, x - 2, y + 13);
  if (sky === "fog") line(c, cloud, 2.5, x - 9, y + 8, x + 9, y + 8);
  for (const dx of [-7, 0, 7]) {
    if (sky === "snow") circle(c, x + dx, y + 9, 2, cloud);
    if (sky === "drizzle" || sky === "rain") line(c, water, 2.6,
      x + dx + 1, y + 7, x + dx - 1, y + (sky === "rain" ? 12 : 9));
  }
}

export const SKY_HEIGHT = 140;

export function weatherArt(c: Ctx, item: Widget, sky: Sky, night: boolean, lowSun = false, seconds = 0) {
  const clear = item.surface === "clear";
  c.save();
  c.shadowColor = "transparent";
  c.beginPath();
  if (clear) c.arc(257, 69, 61, 0, Math.PI * 2);
  else c.rect(0, 0, 344, SKY_HEIGHT);
  c.clip();
  if (clear) c.translate(12, 0);
  landscape(c, sky, night, lowSun, seconds);
  if (!clear) {
    // Let the printed scene fade into the same dark surface as the strip.
    c.fillStyle = wash(c, 21, 0, 233, 0, "#102735", "#102735e6", "#1027353d", "#10273500");
    c.fillRect(0, 0, 344, 140);
    c.fillStyle = wash(c, 0, 100, 0, 40, "#10273500", "#102735");
    c.fillRect(0, 100, 344, 40);
    if (item.surface === "ink") {
      c.fillStyle = "#0e202d40";
      c.fillRect(0, 0, 344, 140);
    }
  }
  c.restore();
}

export function weather(c: Ctx, item: Widget, data: DesktopData, now: Date, colors: Colors, live: boolean) {
  const { fg, muted, bright, accent } = colors;
  const reading = data.weather;
  const { sunrise, sunset, polar } = sunTimes(now, data.lat, data.lon);
  const progress = sunrise && sunset && sunset > sunrise
    ? clamp((+now - +sunrise) / (+sunset - +sunrise)) : polar === "day" ? 1 : 0;
  // Live forecasts paint the lake separately, under the fixed lettering.
  if (!live || !reading) {
    const night = reading ? !reading.isDay : (sunrise && sunset ? now < sunrise || now >= sunset : polar === "night");
    weatherArt(c, item, reading?.sky ?? "clear", night, !reading && !polar && (progress < .12 || progress > .88));
  }
  if (reading) {
    text(c, reading.place.split(",")[0], 21, 26, 20, 800, fg, 161);
    const [degrees, unit] = reading.temperature.split("°");
    const len = display(c, degrees, 17, 74, 73, 760, fg, 114);
    text(c, "°" + unit, 23 + len, 57, 27, 760, accent);
    const condition = t(SKY_TEXT[reading.sky]);
    c.font = `730 18px ${font}`;
    const size = Math.min(18, 18 * 173 / c.measureText(condition).width);
    text(c, condition, 21, 118, size, 730, fg, 173);
  } else {
    const minutes = sunrise && sunset ? Math.round((+sunset - +sunrise) / 60000) : polar === "day" ? 1440 : 0;
    const unit = (value: number, unit: string) =>
      value.toLocaleString(language(), { style: "unit", unit, unitDisplay: "narrow" });
    text(c, t("Daylight"), 22, 38, 21, 810, fg, 162);
    display(c, unit(Math.floor(minutes / 60), "hour") + " " + unit(minutes % 60, "minute"), 20, 88, 44, 750, fg, 167);
  }

  line(c, muted + "40", 1.2, 20, 140, 324, 140);
  const hours = reading?.hours;
  if (hours?.length) {
    hours.forEach((hour, i) => {
      const x = 12 + 320 * (i + .5) / hours.length;
      const small = hour.time.length > 5;
      text(c, hour.time, x, 159, small ? 14 : colors.compact ? 18 : 16, 770, muted, 60, "center");
      icon(c, x, 184, hour.sky, hour.isDay, bright);
      text(c, hour.temperature, x, 213, 21, 850, fg, 57, "center");
    });
  } else {
    for (const [i, date] of [sunrise, sunset].entries()) {
      const x = 36 + i * 181;
      ring(c, x, 183, 8, fg, 2, Math.PI, tau);
      line(c, fg, 2, x - 12, 184, x + 12, 184);
      line(c, fg, 2, x, 170, x, 161);
      const y = i ? 170 : 161;
      line(c, fg, 2, x - 4, y + (i ? -4 : 4), x, y, x + 4, y + (i ? -4 : 4));
      text(c, date ? hm(date) : "—", x + 20, 176, 22, 800, fg, 86);
    }
    const x = 33 + 278 * progress;
    line(c, muted + "40", 7, 33, 204, 311, 204);
    const track = wash(c, 33, 204, 278, 0, accent, bright ? "#906410" : "#ffda88", accent);
    if (progress) line(c, track, 7, 33, 204, x, 204);
    if (progress > 0 && progress < 1) {
      circle(c, x, 204, 8, fg);
      circle(c, x, 204, 4, "#ffe9a7");
    }
  }
}
