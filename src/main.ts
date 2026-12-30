// Entry point: boot the bridge, wire the island, start the greeting.

// The island renders still desktop widgets into a canvas.
import "@fontsource-variable/nunito/wght.css";
import "./settings/save-error.css";
import "./style.css";
import { receivePreferences, Bridge, IS_TAURI, onEvent } from "./core/bridge";
import { Sound } from "./core/sound";
import { State, type Settings } from "./core/state";
import { Island, type PetCue } from "./island/island";
import { registerPet } from "./island/pet";
import { registerHookHandlers } from "./island/hooks";
import { registerCanvas } from "./island/canvas";
import { registerIntegrationHandlers, refreshConfigured } from "./island/integrations";
import { registerShortcutHandlers } from "./island/shortcuts";
import { registerVoiceHandlers } from "./island/voice";
import { applySpotify, registerSpotifyHandlers } from "./island/spotify";
import { SPOTIFY_ID } from "./core/spotify";
import { registerFinanceHandlers } from "./island/finance";
import { registerWallpaper } from "./island/wallpaper";
import { registerDock } from "./island/dock";
import { Tools } from "./tools/store";
import { registerDemo } from "./demo/app";
import { Recap } from "./recap/recap";
import { onLanguageChange, resolveLanguage, setLanguage, systemLanguages } from "./i18n/i18n";

/** Shows the language Settings asks for ("" = the system's, when Ciel has it). */
function applyLanguage() {
  return setLanguage(resolveLanguage(State.settings.language, systemLanguages()));
}

async function main() {
  const root = document.getElementById("root");
  if (!root) return;

  void Sound.preload(Bridge);

  // Before the island exists: its canvases size their bitmaps from the pixel
  // ratio once, so the zoom correction has to land first. If zoom was adjusted,
  // wait until the ratio updates (or up to 500ms) so nothing is sized against
  // the stale value.
  const dprBefore = window.devicePixelRatio || 1;
  const zoomChanged = await Bridge.fitZoom(dprBefore);
  if (zoomChanged) {
    for (let i = 0; i < 20 && window.devicePixelRatio === dprBefore; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  const island = new Island(root);

  const boot = await Bridge.boot();
  if (boot) {
    island.floatingSupported = boot.floatingSupported;
    State.petVisible = boot.petVisible;
    State.settings = receivePreferences({ ...State.settings, ...boot.settings });
  }
  // A language change redraws the island in place: the texts given as tl(…)
  // relabel themselves (views/dom.ts) and the views redraw the rest on this
  // sync. Nothing is rebuilt, so tasks, steps and the chat stay as they are.
  onLanguageChange(() => State.notify());
  await applyLanguage();
  // Rust shows the tray and its errors in the same language as the webview.
  void Bridge.setSystemLanguages(systemLanguages());
  island.applySettings();
  State.loadIntegrationTasks();
  if (boot && !boot.cursorPoll) island.followPageCursor();
  if (boot) island.setClicksOutside(boot.clicksOutside);
  await island.desktop.init();

  await onEvent<{ x: number; y: number; altPressed?: boolean; screenTop?: number }>("cursor",
    ({ x, y, altPressed, screenTop }) => island.onCursor(x, y, altPressed, screenTop));
  await onEvent("pressed-outside", () => island.pressedOutside());
  await onEvent<boolean>("pointer-inside", (inside) => island.setPointerInside(inside));

  /** Pause has to reach Rust too, or the pollers keep calling out. */
  const setPaused = (on: boolean) => {
    if (State.paused === on) return;
    State.paused = on;
    void Bridge.setPaused(on);
  };

  await onEvent<PetCue>("pet-cue", (cue) => island.petCue(cue));

  await onEvent<string>("tray", (what) => {
    switch (what) {
      case "settings":
        setPaused(false);
        island.alert("settings");
        break;
      case "open":
        setPaused(false);
        island.alert(State.defaultView());
        break;
      case "recap":
        setPaused(false);
        void Recap.open(island);
        break;
      case "pause":
        setPaused(!State.paused);
        if (State.paused) island.fsm.forceHidden();
        else island.reveal();
        break;
    }
  });

  const checkZoom = async () => {
    const dpr = window.devicePixelRatio || 1;
    await Bridge.fitZoom(dpr);
  };

  await onEvent<null>("work-area-changed", () => island.refreshScreens());
  await onEvent<null>("screen-changed", async () => {
    island.refreshScreens();
    await checkZoom();
    void Bridge.reposition();
  });

  const mediaQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  mediaQuery.addEventListener?.("change", () => void checkZoom());

  window.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey) e.preventDefault();
    },
    { passive: false }
  );
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey && (e.key === "+" || e.key === "-" || e.key === "=" || e.key === "0")) {
      e.preventDefault();
    }
  });

  // Settings → Reload sounds: read the sounds folder again, and let them hear it.
  await onEvent<null>("sounds-changed", () => {
    void Sound.reload().then(() => Sound.play("pop"));
  });

  // The settings window writes preferences; apply them here without a restart.
  await onEvent<Settings>("settings-changed", (s) => {
    const previousMain = State.mainPillId;
    State.settings = receivePreferences({ ...State.settings, ...s });
    Tools.syncWeather(s.tools);
    applyLanguage();
    island.applySettings();
    State.loadIntegrationTasks();
    // A new main tool comes to the front, as on macOS.
    if (State.mainPillId !== previousMain) State.setFocus(State.mainPillId);
    void refreshConfigured();
  });

  // « OK Ciel » answers out loud (src-tauri/src/voice say_piece): Ciel's mouth moves with it.
  await onEvent<boolean>("voice-speaking", (on) => island.setTalking(on));

  await registerPet(island);
  registerHookHandlers(island);
  registerCanvas(island);
  registerIntegrationHandlers(island);
  // Timers, the clipboard, the controls, the weather (src/tools).
  Tools.start();
  registerShortcutHandlers(island, () => setPaused(false));
  registerVoiceHandlers();
  registerSpotifyHandlers(island);
  // The dock at the bottom of the screen hears of the agents and the music from here.
  registerDock(island);
  registerFinanceHandlers();
  // Settings → General → Try demo mode plays here (src/demo).
  registerDemo(island);
  // Ciel's wallpapers: nothing at all happens while they are off.
  void registerWallpaper();
  // Rust may have read Spotify before this page listened: ask once.
  if (State.settings.activeIntegrations.includes(SPOTIFY_ID)) {
    void Bridge.spotifyRefresh().then((s) => s && applySpotify(island, s));
  }

  // Monday recap: app start (greeting over), an agent starting work, waking up.
  const checkRecap = () => void Recap.check(island);
  island.onGreetingDone = checkRecap;
  island.onWake = checkRecap;
  await onEvent<null>("recap-check", checkRecap);

  island.launch();

  // In a plain browser there is no wake strip behind the cursor: make the whole
  // page wake the island so the visuals can be checked with `npm run dev`.
  if (!IS_TAURI) {
    document.addEventListener("click", () => Sound.resume(), { once: true });
  }
}

void main();
