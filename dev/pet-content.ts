// Browser fixtures for dev/pet.html?content, ?content=approval and ?content=question.
import { IS_TAURI, emitLocal, setBridgeGate } from "../src/core/bridge";
import { DEFAULT_SETTINGS } from "../src/core/state";
import { IDLE_SPOTIFY, SPOTIFY_ID } from "../src/core/spotify";
import { t } from "../src/i18n/i18n";
import { Content } from "../src/pet/content";
import { quiet, type Mood, type PetSnapshot } from "../src/pet/snapshot";
import type { PetView } from "../src/pet/view";

export async function previewContent(view: PetView, fixture: string, setPanel: (open: boolean) => void) {
  if (IS_TAURI) return;
  const snapshot: PetSnapshot = {
    sessions: ["Codex", "Claude Code"].map((agent, i) => ({
      key: agent, agent, pillId: agent, sessionId: agent, color: i ? "#d97444" : "#1b68ed",
      project: i ? "sky" : "ciel", state: i ? "done" : "working", terminalRequest: false,
      title: i ? "src/sky/palette.ts" : "cargo test --workspace", subtitle: "", lastStep: "",
    })),
    approval: null,
    summary: { ...quiet },
  };
  if (fixture === "approval" || fixture === "question") {
    snapshot.sessions[0].state = "asking";
    snapshot.approval = {
      pillId: "Codex", sessionId: "Codex", requestId: "preview", tool: "Bash", command: "Bash · npm test",
      questions: fixture === "question" ? [{
        question: "Ciel", multiSelect: true,
        options: [t("Music"), t("Shelf"), t("Clipboard")].map((label) => ({ label, description: "" })),
      }] : undefined,
    };
  }
  const track = { id: "demo", title: "Sky", artist: "Ciel", album: "", duration: 196, artUrl: null };
  const state = { ...IDLE_SPOTIFY, track, position: 31, positionAt: Date.now(), hasVolume: true, canSeek: true };
  function refresh() {
    const sessions = snapshot.sessions.map(({ key, state, color }) => ({ key, state: state as Mood, color }));
    if (snapshot.approval && !snapshot.approval.questions) sessions[0].state = "approval";
    else if (rateLimited) sessions[0].state = "ratelimit";
    snapshot.summary = { ...snapshot.summary, sessions };
    emitLocal("pet-snapshot", structuredClone(snapshot));
  }
  let rateLimited = false;
  let request = 0;
  function music(playing: boolean, id: string | null) {
    state.playing = playing;
    snapshot.summary.music = { playing, trackId: id, accent: id === "demo" ? "#bb75fa" : "#e3a033" };
    emitLocal("pet-music", { spotify: { ...state, track: id ? { ...track, id } : null }, youtube: IDLE_SPOTIFY, artwork: null });
    refresh();
  }
  setBridgeGate({
    event: () => false,
    command(cmd, args) {
      if (cmd === "pet_panel") setPanel(!!args?.open);
      if (cmd === "session_type") return { value: "sent" };
      if (cmd === "clipboard_state") return { value: { on: true, watching: true, items: [
        { id: 1, kind: "text", text: "cargo test --workspace", pinned: true },
        { id: 2, kind: "text", text: "#5bb4f6" },
      ] } };
      if (cmd === "shelf_list") return { value: [{ name: "Sky.png", size: 102400, path: "/demo/Sky.png" }] };
      if (cmd === "spotify_refresh") return { value: state };
      if (cmd === "spotify_control") {
        if (args?.action === "playPause") state.playing = !state.playing;
        if (args?.action === "seek") state.position = Number(args.value);
        if (args?.action === "volume") state.volume = Number(args.value);
        state.positionAt = Date.now();
        music(state.playing, snapshot.summary.music.trackId ?? "demo");
      }
      return { value: null };
    },
  });
  const content = new Content(view);
  await content.listen();
  content.configure({ ...DEFAULT_SETTINGS, activeIntegrations: [SPOTIFY_ID], tools: { ...DEFAULT_SETTINGS.tools, clipboard: true } });
  refresh();

  function choose(label: string) {
    const [first, second] = snapshot.sessions;
    switch (label) {
      case "Play": return music(true, snapshot.summary.music.trackId === "demo" ? "sky" : "demo");
      case "Pause": return music(false, snapshot.summary.music.trackId ?? "demo");
      case "Stop": return music(false, null);
      case "Microphone": snapshot.summary.dictating = !snapshot.summary.dictating; break;
      case "Heavy luggage": return view.swallow(3);
      case "Painted toes": return view.copy("#fe4d8a");
      case "Copy": return view.copy();
      case "Foot tap": view.tap(); return;
      default: {
        snapshot.approval = null;
        rateLimited = label === "Rate limited";
        first.state = second.state = "idle";
        if (label === "Waiting for approval" || label === "Asking") {
          first.state = "asking";
          snapshot.approval = {
            pillId: first.pillId, sessionId: first.sessionId, requestId: "preview-" + ++request,
            tool: "Bash", command: "Bash · npm test",
            questions: label === "Asking" ? [{ question: "Ciel", multiSelect: false,
              options: [t("Music"), t("Shelf")].map((name) => ({ label: name, description: "" })) }] : undefined,
          };
        } else if (label === "Sleeping") {
          snapshot.summary.dictating = false;
          music(false, null);
        } else if (!rateLimited && label !== "Idle") {
          first.state = "working";
          if (label !== "Working") second.state = "working";
          if (label === "Finished pearl") {
            refresh();
            first.state = "done";
          }
        }
      }
    }
    refresh();
  }
  return { content, choose, refresh };
}
