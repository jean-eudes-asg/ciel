import { Bridge, emitToWindow } from "../core/bridge";
import { HOST_OS, sanitizeDeclared } from "../core/pills";
import { SPOTIFY_PLAYER, YTMUSIC_PLAYER, type PlayerSource } from "../core/player";
import { Spotify, formatTime, spotifyPosition, volumeLevel } from "../core/spotify";
import type { Settings } from "../core/state";
import { t, tl } from "../i18n/i18n";
import { h, svg } from "../views/dom";
import { ICONS } from "../views/icons";
import type { PetMusic } from "./snapshot";

export class Music {
  readonly el = h("div", { class: "player" });
  private cover = h("img", { alt: "", draggable: "false" });
  private title = h("b", { class: "truncate" });
  private artist = h("span", { class: "truncate" });
  private time = h("span");
  private duration = h("span");
  private seek = h("input", { type: "range", min: 0, step: 1, "aria-label": tl("Seek") });
  private play = h("button", { class: "primary round" });
  private volume = h("div", { class: "volume" });
  private empty = h("div", { class: "empty" }, svg(ICONS.musicNote, 36), h("b"));
  private track = h("div", { class: "track" });
  private player?: PlayerSource;
  private sources: PlayerSource[] = [];
  private seeking = false;
  private swipe?: { x: number; y: number; id: number };
  private visible = false;
  private revision = 0;

  constructor() {
    const previous = h("button", { class: "round", title: tl("Previous"), "aria-label": tl("Previous"),
      onclick: () => this.player?.control("previous") }, svg(ICONS.backward, 18));
    const next = h("button", { class: "round", title: tl("Next"), "aria-label": tl("Next"),
      onclick: () => this.player?.control("next") }, svg(ICONS.forward, 18));
    this.play.onclick = () => this.player?.control("playPause");
    this.track.append(h("div", { class: "art" }, svg(ICONS.musicNote, 42), this.cover), this.title, this.artist,
      this.seek, h("div", { class: "times" }, this.time, this.duration),
      h("div", { class: "transport" }, previous, this.play, next), this.volume);
    this.el.append(this.track, this.empty);
    this.seek.onpointerenter = this.progress;
    this.seek.onfocus = this.progress;
    this.seek.oninput = () => {
      this.seeking = true;
      this.time.textContent = formatTime(this.seek.valueAsNumber);
    };
    this.seek.onchange = () => {
      this.seeking = false;
      if (this.player?.state.canSeek) this.player.control("seek", this.seek.valueAsNumber);
    };
    this.seek.onpointercancel = () => { this.seeking = false; };
    this.volume.onwheel = (e) => {
      const player = this.player;
      if (!player?.state.hasVolume || !e.deltaY) return;
      e.preventDefault();
      const volume = Math.max(0, Math.min(100, player.state.volume - Math.sign(e.deltaY) * 5));
      player.state = { ...player.state, volume };
      player.control("volume", volume);
      this.showVolume(volume);
    };
    this.track.onpointerdown = (e) => {
      if (e.button !== 0 || (e.target as Element).closest("button, input, .volume")) return;
      this.swipe = { x: e.clientX, y: e.clientY, id: e.pointerId };
      this.track.setPointerCapture(e.pointerId);
    };
    this.track.onpointerup = (e) => {
      const p = this.swipe;
      this.swipe = undefined;
      if (!p || e.pointerId !== p.id) return;
      const dx = e.clientX - p.x;
      if (Math.abs(dx) >= 50 && Math.abs(dx) > 1.5 * Math.abs(e.clientY - p.y)) {
        this.player?.control(dx < 0 ? "next" : "previous");
      }
    };
    this.track.onpointercancel = () => { this.swipe = undefined; };
  }

  configure(settings: Settings) {
    const declared = sanitizeDeclared(settings, HOST_OS);
    const ids = [declared.mainPill, ...declared.activeIntegrations];
    const sources = [SPOTIFY_PLAYER, YTMUSIC_PLAYER].filter((p) => ids.includes(p.id));
    if (sources.length === this.sources.length && sources.every((s, i) => s === this.sources[i])) return;
    const wasVisible = this.visible;
    if (wasVisible) this.show(false);
    this.sources = sources;
    if (wasVisible) this.show(true);
  }

  show(visible: boolean) {
    if (this.visible === visible) return;
    this.visible = visible;
    const revision = ++this.revision;
    if (this.sources.length) void emitToWindow("island", "pet-music-visible", visible);
    this.seeking = false;
    this.swipe = undefined;
    this.render();
    // Native changes and artwork already reach the island. Just refresh
    // on entry for seeks elsewhere. Sample the clock again on interaction.
    if (visible) for (const source of this.sources) {
      const read = source === SPOTIFY_PLAYER ? Bridge.spotifyRefresh() : Bridge.ytMusicState();
      void read.then((state) => {
        if (!state || revision !== this.revision) return;
        source.state = state;
        this.render();
      });
    }
  }

  update(data: PetMusic) {
    if (!this.visible) return;
    SPOTIFY_PLAYER.state = data.spotify;
    YTMUSIC_PLAYER.state = data.youtube;
    Spotify.artwork = data.artwork;
    this.render();
  }

  private showVolume(v: number) {
    this.volume.title = t("Volume {0}%", { 0: v });
    this.volume.replaceChildren(svg(ICONS[`volume${volumeLevel(v)}`], 16, { stroke: 1.6 }), Math.round(v) + "%");
  }

  private progress = () => {
    if (!this.player || this.seeking) return;
    const position = spotifyPosition(this.player.state, Date.now());
    this.time.textContent = formatTime(position);
    this.seek.value = String(position);
  };

  render() {
    if (!this.visible) return;
    this.player = this.sources.find((p) => p.state.track && p.state.playing) ?? this.sources.find((p) => p.state.track);
    const player = this.player;
    const s = player?.state;
    this.empty.hidden = !!s?.track;
    this.track.hidden = !s?.track;
    if (!player || !s?.track) {
      this.empty.querySelector("b")!.textContent = this.sources.length ? t("Not playing") : t("No music player is set up.");
      return;
    }
    const art = player.cover();
    this.cover.hidden = !art;
    if (art && this.cover.getAttribute("src") !== art) this.cover.src = art;
    this.title.textContent = this.title.title = s.track.title;
    this.artist.textContent = this.artist.title = s.track.artist;
    this.play.title = s.playing ? t("Pause") : t("Play");
    this.play.setAttribute("aria-label", this.play.title);
    this.play.replaceChildren(svg(s.playing ? ICONS.pause : ICONS.play, 21));
    this.seek.max = String(s.track.duration);
    this.seek.disabled = !s.canSeek || s.track.duration <= 0;
    this.duration.textContent = formatTime(s.track.duration);
    this.volume.hidden = !s.hasVolume;
    if (s.hasVolume) this.showVolume(s.volume);
    this.progress();
  }
}
