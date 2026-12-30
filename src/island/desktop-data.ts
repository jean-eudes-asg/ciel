import { eventsOn } from "../core/calendar";
import { Sessions } from "../core/sessions";
import { State } from "../core/state";
import { skyOf, stale, temp, unitsFor } from "../core/weather";
import type { DesktopData } from "../desktop/layout";
import { language, systemLanguages, t } from "../i18n/i18n";
import type { WallpaperPrefs } from "../sky/prefs";
import { placeFor } from "../sky/sun";
import { Tools } from "../tools/store";
import { twelveHours } from "../views/clockformat";

// Read the island's existing snapshots. No pollers, prompts, approval
// payloads, session messages or file paths belong on a wallpaper.
export function desktopData(prefs: WallpaperPrefs, now: Date): DesktopData {
  const month = State.integrations.integration_calendar?.data?.month;
  const events = Array.isArray(month) ? month.filter(e =>
    e && typeof e.title === "string" && Number.isFinite(e.start) && Number.isFinite(e.end)) : [];
  const agenda = eventsOn(events, now).map(e => ({
    title: e.title.slice(0, 80),
    time: e.allDay ? t("All day") : new Date(e.start).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
  }));
  const agents = Sessions.rows(State.pendingApproval, now.getTime())
    .filter(row => row.phase !== "idle" || row.terminalRequest)
    .sort((a, b) => Number(!!b.terminalRequest || b.phase === "asking") - Number(!!a.terminalRequest || a.phase === "asking"))
    .slice(0, 2).map(row => ({
      name: row.agent,
      phase: row.terminalRequest ? "asking" : row.phase,
      status: row.terminalRequest || row.phase === "asking" ? t("Needs you") :
        row.phase === "working" ? t("Working") : row.phase === "error" ? t("Error") : t("Done"),
    }));
  const w = Tools.weather;
  const valid = w && !stale(w, now.getTime()) ? w : null;
  const { lat, lon } = placeFor(prefs.lat ?? valid?.lat ?? null, prefs.lon ?? valid?.lon ?? null, now);
  const units = unitsFor(Tools.prefs.weatherUnits, systemLanguages());
  if (!valid) return { lat, lon, agenda, agents };
  const lang = language();
  const degrees = (value: number) => temp(value, units).toLocaleString(lang) + "°";
  const clock = new Intl.DateTimeFormat(lang, {
    hour: "numeric", minute: "2-digit", hour12: twelveHours(State.settings.clockFormat, lang),
  });
  const hours = valid.hours.filter(h => h.t > now.getTime()).slice(0, 5).map(h => ({
    time: clock.format(h.t), temperature: degrees(h.temp), sky: skyOf(h.code), isDay: h.isDay,
  }));
  return { lat, lon, agenda, agents, weather: {
    place: valid.place, temperature: degrees(valid.now.temp) + units.toUpperCase(),
    sky: skyOf(valid.now.code), isDay: valid.now.isDay, hours,
  } };
}
