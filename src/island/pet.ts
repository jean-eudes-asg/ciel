import { petWeather } from "../core/pet-life";
import { focusGrowth } from "../core/pet-focus";
import { dailySwitch } from "../core/pet-options";
import { Tools } from "../tools/store";
import { Bridge, emitToWindow, onEvent } from "../core/bridge";
import { SPOTIFY_PLAYER, YTMUSIC_PLAYER } from "../core/player";
import { Sessions } from "../core/sessions";
import { Spotify } from "../core/spotify";
import { State } from "../core/state";
import { YtMusic } from "../core/ytmusic";
import { selectedPet } from "../pets/index";
import { quiet, snapshot, type PetAction, type PetMusic } from "../pet/snapshot";
import type { Island } from "./island";

type Host = Pick<Island, "alert" | "viewActions" | "petAudio" | "onPetAudio" | "onPetActivity" | "petLanded">;

// Sample a small version of the local cover. Prefer saturated pixels to
// blank borders. Reserve the id before decoding so hooks cannot start it twice.
function soundtrack(refresh: () => void) {
  const accents = new Map<string, string | null>();
  return () => {
    const players = [SPOTIFY_PLAYER, YTMUSIC_PLAYER].filter((p) => p.state.track && State.isKept(p.id));
    const player = players.find((p) => p.state.playing) ?? players[0];
    if (!player) return quiet.music;
    const track = player.state.track!;
    const trackId = track.id || [player.id, track.artist, track.title].join("/");
    const art = player.cover();
    if (!accents.has(trackId) && art?.startsWith("data:image/")) {
      if (accents.size >= 64) accents.delete(accents.keys().next().value!);
      accents.set(trackId, null);
      const image = new Image();
      image.onload = () => {
        if (!accents.has(trackId)) return;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 8;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(image, 0, 0, 8, 8);
        const data = ctx.getImageData(0, 0, 8, 8).data;
        let best = -1;
        for (let i = 0; i < data.length; i += 4) {
          const [r, g, b, a] = data.subarray(i, i + 4);
          const score = Math.max(r, g, b) - Math.min(r, g, b);
          if (a < 128 || score <= best) continue;
          best = score;
          accents.set(trackId, "#" + (r * 65536 + g * 256 + b).toString(16).padStart(6, "0"));
        }
        refresh();
      };
      image.src = art;
    }
    return { playing: player.state.playing, trackId, accent: accents.get(trackId) ?? null };
  };
}

// Resolve a terminal against our list. Never trust a path from the other page.
// For a card the check and the existing handler must run in the same turn.
export function handlePetAction(host: Host, action: PetAction) {
  if (!action) return;
  if (action.kind === "terminal") {
    if (!State.petVisible) return;
    const row = Sessions.list.find((s) => s.pillId === action.pillId && s.sessionId === action.sessionId);
    if (row) host.viewActions.openTerminal({ id: row.pillId, sessionId: row.sessionId, sessionCwd: row.cwd });
    return;
  }
  const current = State.pendingApproval;
  if (!State.petVisible || !current?.requestId || current.requestId !== action.requestId) {
    void Bridge.log("pet: ignored stale or unknown request");
    return;
  }
  switch (action.kind) {
    case "island":
      State.setFocus(current.pillId, current.sessionId);
      host.alert(current.questions ? "question" : "approval");
      break;
    case "allow":
    case "deny":
      if (!current.questions) host.viewActions.decide(action.kind);
      break;
    case "answerInTerminal":
      if (current.questions) host.viewActions.answerInTerminal();
      break;
    case "answer": {
      const { questions } = current;
      const { answers } = action;
      if (!questions?.length || !answers || typeof answers !== "object" || Array.isArray(answers) ||
          Object.keys(answers).length !== questions.length) break;
      const fits = questions.every(q => {
        if (!Object.hasOwn(answers, q.question)) return false;
        const value = answers[q.question];
        const labels = new Set(q.options.map(option => option.label));
        if (!q.multiSelect) return typeof value === "string" && labels.has(value);
        return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length &&
          value.every(label => labels.has(label));
      });
      if (fits) host.viewActions.answer(answers);
      break;
    }
  }
}

export async function registerPet(host: Host) {
  let last = "";
  let listening = false;
  let activity = false;
  let finished = false;
  let waiting: string | null = null;
  let playing = false;
  let music: PetMusic | undefined;
  let growthTimer = 0;
  const daily = dailySwitch(push);
  const track = soundtrack(push);
  function push() {
    const now = Date.now();
    const sprout = State.petVisible && selectedPet(State.settings.pet)?.id === "sprout";
    const focus = State.petVisible && Tools.timers.find(t => t.kind === "focus" && t.phase === "focus");
    const running = focus && !!focus.focusMs && focus.due > now;
    daily(State.settings.pet === "daily" && !!running);
    if (sprout && running) {
      if (!growthTimer) growthTimer = window.setTimeout(() => {
        growthTimer = 0;
        push();
      }, Math.min(60000, focus.due - now));
    } else if (growthTimer) {
      window.clearTimeout(growthTimer);
      growthTimer = 0;
    }
    if (!State.petVisible) {
      last = "";
      activity = finished = playing = false;
      waiting = null;
      listening = false;
      music = undefined;
      return;
    }
    const pending = State.pendingApproval;
    const data = snapshot(Sessions.rows(pending, now), pending, track(), host.petAudio);
    data.summary.error = State.effectiveState === "error";
    data.summary.busy = State.paused || !!focus;
    data.summary.weather = petWeather(Tools.weather, now);
    if (sprout) data.summary.growth = Math.round(focusGrowth(Tools.timers, now) * 100) / 100;
    // Repeated hooks still count as activity. Track refreshes and cover
    // colour changes should never keep a quiet pet awake.
    const request = pending && !pending.questions ? pending.requestId :
      data.summary.sessions.find((s) => s.state === "approval")?.key ?? null;
    if (activity || request !== waiting || (data.summary.music.playing && !playing)) {
      void Bridge.petActivity(finished, request);
    }
    waiting = request;
    playing = data.summary.music.playing;
    activity = finished = false;
    const key = JSON.stringify(data);
    if (key !== last) {
      last = key;
      void emitToWindow("pet", "pet-snapshot", data);
    }
    // Album art is sent only when requested by the visible player.
    if (listening && (music?.spotify !== Spotify.state || music.youtube !== YtMusic.state || music.artwork !== Spotify.artwork)) {
      music = { spotify: Spotify.state, youtube: YtMusic.state, artwork: Spotify.artwork };
      void emitToWindow("pet", "pet-music", music);
    }
  }

  host.onPetAudio = push;
  await onEvent<[number, number]>("pet-landed", (target) => host.petLanded(target));
  await onEvent<PetAction>("pet-action", (action) => handlePetAction(host, action));
  await onEvent<boolean>("pet-music-visible", (visible) => {
    listening = visible && State.petVisible;
    music = undefined;
    if (listening) push();
  });
  await onEvent("pet-ready", () => {
    last = "";
    listening = false;
    music = undefined;
    push();
  });
  // A hook updates the pill, its steps and the session list in that order.
  // Publish their final values together.
  let queued = false;
  function queue() {
    if (queued || (!State.petVisible && !last)) return;
    queued = true;
    queueMicrotask(() => { queued = false; push(); });
  }
  host.onPetActivity = (done) => {
    activity = true;
    finished ||= done;
    queue();
  };
  State.subscribe(queue);
  push();
}
