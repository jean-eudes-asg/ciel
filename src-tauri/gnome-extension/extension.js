// Ciel's door into GNOME Shell's notifications (src-tauri/src/gnome_ext.rs
// writes this file). Ciel sees the notifications on the bus but cannot speak
// for the notification server: only GNOME Shell can tell an app its
// notification was clicked, which is what takes Discord to the very chat or
// Chrome to the very tab. This finds GNOME's own notification by the id GNOME
// gave it and activates or dismisses it, exactly as a click in GNOME's list.
//
// It also hides GNOME's top bar when Ciel's settings say so (Settings →
// General), so the island has the top of the screen: the bar's room goes to
// the windows, and it still shows in the Activities overview. The choice is
// read from Ciel's settings.json when GNOME starts the extension, so it holds
// before Ciel runs; Ciel tells it at once when the switch moves. Locked, or
// with the extension off, the bar is back.
//
// And it gives the lock screen Ciel's picture (Settings → Wallpaper → Lock
// screen). GNOME draws its lock screen from the desktop's background, blurred;
// while Ciel's option is on, it is drawn from org.gnome.desktop.screensaver
// instead, the picture Ciel sets there (and saved the user's before), unblurred
// and without GNOME's time and date.
// Option off, GNOME's own. That is why it also runs while the screen is locked.
//
// And it opens GNOME's own screenshot tool, for the island's Screenshot
// button: nothing else can, on Wayland.
//
// And it tells Ciel's dock (src-tauri/src/dock/linux.rs) the apps open and
// their windows as the Shell sees them, on X11 and Wayland alike, and does
// what a click on the dock asks: an app started or brought forward, a window
// minimized or closed, the app grid, the overview, an app's own menu. It
// listens to the Shell only between DockWatch(true) and DockWatch(false):
// nothing runs while the dock is off. With the dock's auto-hide on, Ciel
// gives the screens with a bar (DockArea): the pointer reaching the bottom
// of one brings that screen's bar up ("reveal x y"), and Ciel is told while
// an app's menu from the dock is open, so the bar under it stays.
//
// And it tells Ciel where the pointer is, for his eyes in the island to follow
// it across the screen: on Wayland an app only sees the pointer over its own
// windows. Only between PointerWatch(true) and PointerWatch(false), only when
// it moved, never while the screen is locked, and it stops by itself should
// Ciel go without saying.
//
// Nothing else is exposed: these calls, on the session bus.

import Cogl from 'gi://Cogl';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as UnlockDialog from 'resource:///org/gnome/shell/ui/unlockDialog.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import {AppMenu} from 'resource:///org/gnome/shell/ui/appMenu.js';
import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import St from 'gi://St';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

const PATH = '/io/github/jeaneudesasg/Ciel/Shell';
const IFACE = `<node>
  <interface name="io.github.jeaneudesasg.Ciel.Shell">
    <method name="Activate"><arg type="u" name="id" direction="in"/><arg type="b" direction="out"/></method>
    <method name="Dismiss"><arg type="u" name="id" direction="in"/><arg type="b" direction="out"/></method>
    <method name="ActivateGtk"><arg type="s" name="app" direction="in"/><arg type="s" name="id" direction="in"/><arg type="b" direction="out"/></method>
    <method name="DismissGtk"><arg type="s" name="app" direction="in"/><arg type="s" name="id" direction="in"/><arg type="b" direction="out"/></method>
    <method name="SetPanelHidden"><arg type="b" name="hidden" direction="in"/><arg type="b" direction="out"/></method>
    <method name="Screenshot"><arg type="b" direction="out"/></method>
    <method name="DockWatch"><arg type="b" name="on" direction="in"/><arg type="b" direction="out"/></method>
    <method name="DockApps"><arg type="s" direction="out"/></method>
    <method name="DockWindow"><arg type="t" name="id" direction="in"/><arg type="s" name="action" direction="in"/><arg type="b" direction="out"/></method>
    <method name="DockLaunch"><arg type="s" name="app" direction="in"/><arg type="b" name="newWindow" direction="in"/><arg type="b" direction="out"/></method>
    <method name="DockShell"><arg type="s" name="what" direction="in"/><arg type="b" direction="out"/></method>
    <method name="DockMenu"><arg type="s" name="app" direction="in"/><arg type="b" direction="out"/></method>
    <method name="DockArea"><arg type="s" name="areas" direction="in"/><arg type="b" direction="out"/></method>
    <method name="DockAnimations"><arg type="b" name="on" direction="in"/><arg type="b" direction="out"/></method>
    <method name="DockIcons"><arg type="s" name="layout" direction="in"/><arg type="b" direction="out"/></method>
    <method name="PointerWatch"><arg type="b" name="on" direction="in"/><arg type="b" direction="out"/></method>
    <signal name="DockChanged"><arg type="s" name="what"/></signal>
    <signal name="Pointer"><arg type="i" name="x"/><arg type="i" name="y"/></signal>
    <signal name="Alt"><arg type="b" name="down"/></signal>
    <property name="Version" type="u" access="read"/>
  </interface>
</node>`;

/** A notification sent to org.freedesktop.Notifications, by the id its sender got back. */
const fdo = id => Main.notificationDaemon?._fdoNotificationDaemon?._notifications?.get(id) ?? null;
/** One sent to org.gtk.Notifications, by its app and its own id. */
const gtk = (app, id) => Main.notificationDaemon?._gtkNotificationDaemon?._sources?.[app]?._notifications?.[id] ?? null;

/** Ciel's settings, as saved: settings.json under the user's config folder. */
function cielSettings() {
    try {
        const path = GLib.build_filenamev([GLib.get_user_config_dir(), 'ciel', 'settings.json']);
        const [, bytes] = GLib.file_get_contents(path);
        return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return {};
    }
}

const panelWanted = () => cielSettings().hideGnomePanel === true;
const lockWanted = () => cielSettings().wallpaper?.lockScreen === true;

/**
 * The lock screen's background, as unlockDialog.js makes it, from Ciel's
 * picture when the option is on: org.gnome.desktop.screensaver, no blur.
 * Drawn here, not by GNOME's BackgroundManager: in the dark style that reads
 * picture-uri-dark, a key the screensaver's settings don't have, and the
 * lock then fails halfway with the screen stuck.
 */
function cielLockBackground(original) {
    return function (monitorIndex) {
        if (!lockWanted())
            return original.call(this, monitorIndex);
        const monitor = Main.layoutManager.monitors[monitorIndex];
        const widget = new St.Widget({
            style_class: 'screen-shield-background',
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
        });
        const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.screensaver'});
        const paint = () => widget.set_style(
            `background-image: url("${settings.get_string('picture-uri')}"); background-size: cover; background-position: center;`);
        const changed = settings.connect('changed::picture-uri', paint);
        paint();
        this._bgManagers.push({destroy: () => settings.disconnect(changed)});
        this._backgroundGroup.add_child(widget);
    };
}

/**
 * The lock screen made as GNOME makes it, without GNOME's time and date while
 * Ciel's picture is on: the picture is the lock screen. Its animations only
 * fade and hide the clock as a whole, so these two labels stay hidden, and
 * the hint to press a key still comes.
 */
function cielLockClock(original) {
    return function (...args) {
        original.apply(this, args);
        if (lockWanted()) {
            this._clock._time.hide();
            this._clock._date.hide();
        }
    };
}

/** The top bar out of the way: no room kept for it, shown only in the overview. */
class PanelHider {
    constructor() {
        this._hidden = false;
        this._overview = [];
    }

    set(hidden) {
        if (hidden === this._hidden)
            return;
        this._hidden = hidden;
        const layout = Main.layoutManager;
        const box = layout.panelBox;
        // As layout.js adds it, but without the room kept for it when hidden.
        layout.removeChrome(box);
        layout.addChrome(box, {affectsStruts: !hidden, trackFullscreen: !hidden});
        if (hidden) {
            this._overview = [
                Main.overview.connect('showing', () => box.show()),
                Main.overview.connect('hidden', () => box.hide()),
            ];
            if (!Main.overview.visible)
                box.hide();
        } else {
            this._overview.forEach(id => Main.overview.disconnect(id));
            this._overview = [];
            box.show();
        }
    }
}

/** A running app, or one GNOME knows by its .desktop id. */
function lookupApp(id) {
    const apps = Shell.AppSystem.get_default();
    return apps.lookup_app(id) ?? apps.get_running().find(a => a.get_id() === id) ?? null;
}

const windowById = id => global.display.list_all_windows().find(w => w.get_id() === id) ?? null;

/** The pointer at the bottom edge is enough: a pixel of push (GNOME's hot corner asks 100). */
const PRESSURE = 1;
const PRESSURE_MS = 1000;

/** Windows a dock shows: not Ciel's island and the like, which skip the taskbar. */
const shownWindows = app => app.get_windows().filter(w => !w.skip_taskbar);

const windowEffects = new Set(['map', 'destroy', 'minimize', 'unminimize']);
const motionTuning = {
    frequency: 18, damping: 0.78, restDistance: 0.001, restSpeed: 0.018,
    inPlaceScale: 0.85, corner: 0.24, crossfadeStart: 0.52,
    funnelLead: 0.85, funnelRows: 24,
};
const unit = value => Math.max(0, Math.min(1, value));

// Exact damped spring step. A dropped frame takes the same path as several short ones.
function stepSpring(spring, target, seconds) {
    const {frequency, damping, restDistance, restSpeed} = motionTuning;
    const decay = frequency * damping;
    const wave = frequency * Math.sqrt(1 - damping * damping);
    const offset = spring.x - target;
    const phase = (spring.v + decay * offset) / wave;
    const sin = Math.sin(wave * seconds);
    const cos = Math.cos(wave * seconds);
    const envelope = Math.exp(-decay * seconds);
    spring.x = target + envelope * (offset * cos + phase * sin);
    spring.v = envelope * (spring.v * cos - (decay * phase + wave * offset) * sin);
    return Math.abs(spring.x - target) < restDistance && Math.abs(spring.v) < restSpeed;
}

let cornerType;
function cornerMask() {
    cornerType ??= GObject.registerClass(class CielMorphCorners extends Shell.GLSLEffect {
        vfunc_build_pipeline() {
            this.add_glsl_snippet((Shell.SnippetHook ?? Cogl.SnippetHook).FRAGMENT,
                'uniform vec3 bounds;', `
                vec2 p = (abs(cogl_tex_coord_in[0].st - 0.5) - 0.5) * bounds.xy + bounds.z;
                float edge = length(max(p, 0.0)) + min(max(p.x, p.y), 0.0) - bounds.z;
                cogl_color_out *= 1.0 - smoothstep(-0.75, 0.75, edge);
                `, false);
        }
    });
    return new cornerType();
}

let funnelType;
function funnelMesh() {
    funnelType ??= GObject.registerClass(class CielWindowFunnel extends Clutter.DeformEffect {
        vfunc_deform_vertex(w, h, vertex) {
            const row = vertex.ty;
            const bend = this.bend * (2 * row * row * (3 - 2 * row) - 1);
            vertex.x += w * bend * (this.shiftX - (vertex.tx - 0.5) * this.taperX);
            vertex.y += h * bend * (this.shiftY - (row - 0.5) * this.taperY);
        }

        // The leading rows can paint outside the actor on the way to the dock.
        vfunc_modify_paint_volume() {
            return false;
        }
    });
    return new funnelType({x_tiles: 2, y_tiles: motionTuning.funnelRows});
}

// Shell 45 through 50 binds its signal handlers at startup. Each asks
// _shouldAnimateActor, then calls completed_* immediately if it gets false.
// Keep that handler's window setup and defer just its completion.
class Condense {
    constructor(dock) {
        this._dock = dock;
        this._hooks = new InjectionManager();
        this._pending = new Map();
        this._running = new Map();
        this._signals = [];
        this._launches = new Map();
    }

    set(on) {
        if (!on) {
            this._hooks.clear();
            for (const [object, id] of this._signals)
                object.disconnect(id);
            this._signals = [];
            this._pending.clear();
            this._launches.clear();
            this._finishAll();
            return;
        }
        const major = parseInt(Config.PACKAGE_VERSION, 10);
        if (this._signals.length || !(major >= 45 && major <= 50))
            return;

        const wm = global.window_manager;
        const motion = St.Settings.get();
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const enabled = () => motion.enable_animations && motion.slow_down_factor > 0 && desktop.get_boolean('enable-animations');
        const motionChanged = () => {
            if (!enabled()) {
                this._launches.clear();
                this._finishAll();
            }
        };
        this._signals = [
            [wm, wm.connect('kill-window-effects', (_wm, actor) => this._running.get(actor)?.finish())],
            [motion, motion.connect('notify::enable-animations', motionChanged)],
            [motion, motion.connect('notify::slow-down-factor', motionChanged)],
            [desktop, desktop.connect('changed::enable-animations', motionChanged)],
        ];
        for (const kind of windowEffects) {
            this._hooks.overrideMethod(wm, 'completed_' + kind, original => actor => {
                const pending = this._pending.get(actor);
                if (pending?.kind !== kind)
                    return original.call(wm, actor);
                this._pending.delete(actor);
                let completed = false;
                const complete = () => {
                    if (completed) return;
                    completed = true;
                    original.call(wm, actor);
                };
                try {
                    this._play(actor, kind, pending, complete);
                } catch (error) {
                    console.warn(`Ciel: ending ${kind} effect: ${error}`);
                    const run = this._running.get(actor);
                    if (run) run.finish();
                    else complete();
                }
            });
        }
        this._hooks.overrideMethod(Main.wm, '_shouldAnimateActor', original => (actor, types) => {
            const hint = GObject.signal_get_invocation_hint(wm);
            const kind = hint && GObject.signal_name(hint.signal_id);
            const previous = this._running.get(actor);
            previous?.finish();
            const stock = original.call(Main.wm, actor, types);
            if (!stock || !windowEffects.has(kind) || !enabled() || Main.sessionMode.isLocked)
                return stock;
            const win = actor.meta_window;
            if (!this._dock._layout || win.get_pid() === this._dock._layout.pid ||
                win.get_window_type() !== Meta.WindowType.NORMAL || win.skip_taskbar ||
                win.is_override_redirect() || win.is_monitor_sized() || win.get_transient_for() ||
                (Main.wm._getAnimationWindowType && Main.wm._getAnimationWindowType(actor) !== Meta.WindowType.NORMAL))
                return stock;
            const app = Shell.WindowTracker.get_default().get_window_app(win);
            if (!app || !actor.width || !actor.height)
                return stock;
            const id = app.get_id();
            const monitor = win.get_monitor();
            let icon = this._dock.iconRect(id, monitor);
            if (kind === 'map') {
                const launch = this._launches.get(id);
                this._launches.delete(id);
                if (!launch || launch.monitor !== monitor || launch.until < GLib.get_monotonic_time())
                    icon = null;
            } else if ((kind === 'minimize' || kind === 'unminimize') && !icon) {
                return stock;
            }
            this._pending.set(actor, {kind, icon, app, previous, label: this._dock._screens.get(monitor)?.bar.label});
            return false;
        });
    }

    launch(id) {
        if (!this._signals.length)
            return;
        const now = GLib.get_monotonic_time();
        for (const [app, hint] of this._launches) {
            if (hint.until <= now)
                this._launches.delete(app);
        }
        this._launches.set(id, {monitor: global.display.get_current_monitor(), until: now + 2500000});
    }

    _finishAll() {
        for (const run of [...this._running.values()])
            run.finish();
    }

    _play(actor, kind, {icon, app, previous, label}, complete) {
        const opening = kind === 'map' || kind === 'unminimize';
        const closed = opening ? 0 : 1;
        const docked = icon ? closed : 0;
        const pouring = kind === 'minimize' || kind === 'unminimize' ? 1 : 0;
        const base = actor.meta_window.get_buffer_rect();
        const pivot = actor.get_pivot_point();
        const [tx, ty, sx, sy, opacity] = [actor.translation_x, actor.translation_y,
            actor.scale_x, actor.scale_y, actor.opacity];
        const anchor = icon ?? previous?.anchor;
        const iconSize = anchor ? 2 * Math.max(anchor.width, anchor.height) : 0;
        const w = actor.width, h = actor.height;
        const dx = anchor ? anchor.x + anchor.width / 2 - base.x - w / 2 : 0;
        const dy = anchor ? anchor.y + anchor.height / 2 - base.y - h / 2 : 0;
        const springs = previous?.springs ?? {
            shape: {x: pouring, v: 0}, size: {x: 1 - closed, v: 0}, pull: {x: icon ? 1 - closed : 0, v: 0},
        };
        const slow = St.Settings.get().slow_down_factor;
        const timeline = new Clutter.Timeline({actor, duration: Math.max(1, Math.ceil(2000 * slow))});
        let mesh, mask, bounds, face, destroyed = 0;
        const finish = (landed = false) => {
            if (this._running.get(actor)?.finish !== finish)
                return;
            this._running.delete(actor);
            try {
                if (destroyed)
                    actor.disconnect(destroyed);
                timeline.stop();
                if (mesh) actor.remove_effect(mesh);
                if (mask) actor.remove_effect(mask);
                face?.destroy();
                actor.set_scale(sx, sy);
                actor.set_pivot_point(...pivot);
                actor.translation_x = tx;
                actor.translation_y = ty;
                actor.opacity = opacity;
            } finally {
                complete();
            }
            if (landed === true && icon && closed && label)
                this._dock._emit(`landed ${label} ${app.get_id()}`);
        };
        this._running.set(actor, {finish, springs, anchor});
        destroyed = actor.connect('destroy', () => finish());
        actor.set_pivot_point(0.5, 0.5);
        if (opening) {
            actor.set_position(base.x, base.y);
            actor.show();
        }
        if (anchor) {
            face = app.create_icon_texture(iconSize);
            face.set_size(iconSize, iconSize);
            face.set_pivot_point(0, 0);
            actor.get_parent().insert_child_above(face, actor);
            try {
                mask = cornerMask();
                actor.add_effect(mask);
                bounds = mask.get_uniform_location('bounds');
            } catch (error) {
                if (mask?.get_actor()) actor.remove_effect(mask);
                mask = null;
                console.warn(`Ciel: corner mask unavailable: ${error}`);
            }
        }
        if (anchor && (pouring || springs.shape.x || springs.shape.v)) {
            try {
                mesh = funnelMesh();
                actor.add_effect(mesh);
            } catch (error) {
                if (mesh?.get_actor()) actor.remove_effect(mesh);
                mesh = null;
                console.warn(`Ciel: window funnel unavailable: ${error}`);
            }
        }
        const draw = () => {
            const size = Math.min(1, springs.size.x);
            const pull = Math.min(1, springs.pull.x);
            const rest = motionTuning.inPlaceScale;
            const scale = 1 - (1 - rest) * size;
            const width = Math.max(1, w * scale + pull * ((anchor?.width ?? w) - rest * w));
            const height = Math.max(1, h * scale + pull * ((anchor?.height ?? h) - rest * h));
            actor.set_scale(width / w, height / h);
            actor.translation_x = tx + dx * pull;
            actor.translation_y = ty + dy * pull;
            if (mesh) {
                // Each row follows the same path to its place inside the icon.
                // The lower rows arrive first, drawing the sides into a soft neck.
                mesh.bend = unit(springs.shape.x) * unit(pull) * (1 - unit(pull)) * motionTuning.funnelLead;
                mesh.shiftX = dx / width;
                mesh.shiftY = dy / height;
                mesh.taperX = (w - anchor.width) / width;
                mesh.taperY = (h - anchor.height) / height;
                mesh.invalidate();
            }
            const fade = motionTuning.crossfadeStart;
            const mix = unit((pull - fade) / (1 - fade));
            actor.opacity = Math.round(opacity * unit(1 - size + pull) * (1 - mix));
            if (face) {
                const side = Math.min(width, height);
                face.set_scale(side / iconSize, side / iconSize);
                face.set_position(base.x + (w - side) / 2 + actor.translation_x,
                    base.y + (h - side) / 2 + actor.translation_y);
                face.opacity = Math.round(opacity * mix);
            }
            if (mask)
                mask.set_uniform_float(bounds, 3, [width, height, Math.min(width, height) * motionTuning.corner * unit(pull)]);
        };
        let elapsed = 0;
        draw();
        timeline.connect('new-frame', (_timeline, now) => {
            if (this._running.get(actor)?.finish !== finish) return;
            const dt = (now - elapsed) / (1000 * slow);
            elapsed = now;
            const sizeDone = stepSpring(springs.size, closed, dt);
            const pullDone = stepSpring(springs.pull, docked, dt);
            const shapeDone = stepSpring(springs.shape, pouring, dt);
            draw();
            if (sizeDone && pullDone && shapeDone) finish(true);
        });
        timeline.connect('completed', () => finish(true));
        timeline.start();
    }
}

/** Ciel's dock: what is open, and what its clicks ask. */
class Dock {
    constructor(emit) {
        this._emit = emit;
        this._owner = 0;
        this._signals = [];
        this._sink = null;
        this._menu = null;
        /** The windows "show desktop" minimized, for the next click to bring back. */
        this._minimized = [];
        /** Auto-hide: the screens with a bar, by their corner [x, y]. */
        this._areas = [];
        this._pressure = null;
        this._barriers = [];
        this._layout = null;
        this._screens = new Map();
        this.animations = new Condense(this);
        this._iconIdle = 0;
        this._applied = new Map();
    }

    ready() {
        this._emit('ready');
    }

    watch(on, sender = null) {
        if (this._owner) {
            Gio.DBus.session.unwatch_name(this._owner);
            this._owner = 0;
        }
        this._signals.forEach(([obj, id]) => obj.disconnect(id));
        this._signals = [];
        this._watchSink(false);
        if (!on) {
            this.animations.set(false);
            this._layout = null;
            if (this._iconIdle) {
                GLib.source_remove(this._iconIdle);
                this._iconIdle = 0;
            }
            this._applyIcons();
            this._closeMenu();
            this.area('[]');
            return;
        }
        // Give GNOME its window animations back if Ciel goes away.
        this._owner = Gio.DBus.session.watch_name(sender, Gio.BusNameWatcherFlags.NONE, null, () => this.watch(false));
        const apps = () => this._emit('apps');
        const listen = (obj, name, fn) => this._signals.push([obj, obj.connect(name, fn)]);
        listen(Shell.AppSystem.get_default(), 'app-state-changed', apps);
        listen(Shell.WindowTracker.get_default(), 'tracked-windows-changed', () => {
            apps();
            this._queueIcons();
        });
        const update = () => this._queueIcons();
        listen(global.display, 'window-created', update);
        listen(global.display, 'window-entered-monitor', update);
        listen(global.display, 'window-left-monitor', update);
        listen(global.window_manager, 'map', update);
        listen(global.window_manager, 'destroy', update);
        listen(global.display, 'notify::focus-window', apps);
        listen(global.display, 'window-demands-attention', apps);
        listen(global.display, 'window-marked-urgent', apps);
        listen(global.display, 'in-fullscreen-changed', () => this._emit('fullscreen'));
        listen(Main.layoutManager, 'monitors-changed', () => this._emit('monitors'));
        listen(global.settings, 'changed::favorite-apps', apps);
        listen(Volume.getMixerControl(), 'default-sink-changed', () => {
            this._watchSink(true);
            this._emit('system');
        });
        this._watchSink(true);
    }

    icons(json) {
        if (!this._signals.length)
            return false;
        this._layout = JSON.parse(json);
        this._applyIcons();
        return true;
    }

    _queueIcons() {
        if (!this._layout || this._iconIdle)
            return;
        this._iconIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._iconIdle = 0;
            this._applyIcons();
            return GLib.SOURCE_REMOVE;
        });
    }

    _applyIcons() {
        const windows = new Set(global.get_window_actors().map(actor => actor.meta_window));
        for (const win of this._applied.keys()) {
            if (!windows.has(win))
                this._applied.delete(win);
        }
        this._screens.clear();
        for (const dock of windows) {
            if (!this._layout || dock.get_pid() !== this._layout.pid)
                continue;
            const bar = this._layout.bars[dock.get_title()];
            if (!bar?.frame)
                continue;
            this._screens.set(dock.get_monitor(), {bar, stage: dock.get_frame_rect()});
        }
        const tracker = Shell.WindowTracker.get_default();
        for (const win of windows) {
            const id = !win.skip_taskbar && tracker.get_window_app(win)?.get_id();
            const rect = this.iconRect(id, win.get_monitor());
            const previous = this._applied.get(win);
            if (!rect) {
                if (previous) {
                    const [set, current] = win.get_icon_geometry();
                    if (set && previous.equal(current))
                        win.set_icon_geometry(null);
                    this._applied.delete(win);
                }
                continue;
            }
            if (!previous || !previous.equal(rect)) {
                win.set_icon_geometry(rect);
                this._applied.set(win, rect);
            }
        }
    }

    iconRect(id, monitor) {
        const screen = this._screens.get(monitor);
        const icon = id && screen?.bar.icons[id];
        if (!Array.isArray(icon))
            return null;
        // XWayland pixels and Shell stage coordinates can have different scales.
        const {bar, stage} = screen;
        const [x, y, w, h] = bar.frame;
        const sx = stage.width / w;
        const sy = stage.height / h;
        return new Mtk.Rectangle({
            x: stage.x + Math.round((icon[0] - x) * sx),
            y: stage.y + Math.round((icon[1] - y) * sy),
            width: Math.max(1, Math.round(icon[2] * sx)),
            height: Math.max(1, Math.round(icon[3] * sy)),
        });
    }

    /** The speakers' volume and mute, as the Shell's own slider hears them. */
    _watchSink(on) {
        if (this._sink) {
            const [sink, ids] = this._sink;
            ids.forEach(id => sink.disconnect(id));
            this._sink = null;
        }
        const sink = on ? Volume.getMixerControl().get_default_sink() : null;
        if (!sink)
            return;
        const system = () => this._emit('system');
        this._sink = [sink, [sink.connect('notify::volume', system), sink.connect('notify::is-muted', system)]];
    }

    apps() {
        const focus = global.display.focus_window;
        const apps = Shell.AppSystem.get_default().get_running().map(app => {
            const windows = shownWindows(app);
            return {
                id: app.get_id(),
                name: app.get_name(),
                // Most recently used first.
                windows: windows.map(w => w.get_id()),
                attention: windows.some(w => w.demands_attention || w.urgent),
            };
        }).filter(a => a.windows.length > 0);
        return JSON.stringify({
            apps,
            // The dock's pins.
            favorites: global.settings.get_strv('favorite-apps'),
            focus: focus ? focus.get_id() : 0,
            // The screens a full-screen app is in front on, by their corner.
            fullscreen: Main.layoutManager.monitors
                .filter(m => global.display.get_monitor_in_fullscreen(m.index))
                .map(m => [m.x, m.y]),
        });
    }

    /**
     * Auto-hide, from Ciel: the screens with a bar, or none to stop. A failure
     * here only leaves the bars up: the rest of the extension goes on.
     */
    area(json) {
        try {
            this._areas = JSON.parse(json);
            this._setBarriers();
        } catch (e) {
            console.warn(`Ciel: auto-hide is off: ${e}`);
            this._areas = [];
        }
        return true;
    }

    /** The pointer at the bottom of a screen with a bar: "reveal x y", that screen's corner. */
    _setBarriers() {
        this._barriers.forEach(b => b.destroy());
        this._barriers = [];
        this._pressure?.destroy();
        this._pressure = null;
        if (!this._areas.length)
            return;
        this._pressure = new Layout.PressureBarrier(PRESSURE, PRESSURE_MS, Shell.ActionMode.NORMAL);
        this._pressure.connect('trigger', () => {
            const [px] = global.get_pointer();
            const area = this._areas.find(([mx, my]) => {
                const m = Main.layoutManager.monitors.find(s => s.x === mx && s.y === my);
                return m && px >= m.x && px < m.x + m.width;
            });
            if (area)
                this._emit(`reveal ${area[0]} ${area[1]}`);
        });
        for (const [mx, my] of this._areas) {
            const m = Main.layoutManager.monitors.find(s => s.x === mx && s.y === my);
            if (!m)
                continue;
            const y = m.y + m.height;
            // Not the screen's corners: GNOME's hot corner and the next screen keep them.
            const at = {x1: m.x + 1, x2: m.x + m.width - 1, y1: y, y2: y, directions: Meta.BarrierDirection.NEGATIVE_Y};
            let barrier;
            try {
                barrier = new Meta.Barrier({backend: global.backend, ...at});
            } catch {
                // GNOME 45.
                barrier = new Meta.Barrier({display: global.display, ...at});
            }
            this._pressure.addBarrier(barrier);
            this._barriers.push(barrier);
        }
    }

    window(id, action) {
        if (Main.sessionMode.isLocked)
            return false;
        const win = windowById(id);
        if (!win)
            return false;
        if (action === 'front')
            Main.activateWindow(win);
        else if (action === 'minimize')
            win.minimize();
        else if (action === 'close')
            win.delete(global.get_current_time());
        else
            return false;
        return true;
    }

    launch(id, newWindow) {
        if (Main.sessionMode.isLocked)
            return false;
        const app = lookupApp(id);
        if (!app)
            return false;
        if (!app.get_windows().length || (newWindow && app.can_open_new_window()))
            this.animations.launch(id);
        if (newWindow && app.can_open_new_window())
            app.open_new_window(-1);
        else
            app.activate();
        return true;
    }

    shell(what) {
        if (Main.sessionMode.isLocked)
            return false;
        switch (what) {
        case 'apps':
            if (Main.overview.visible)
                Main.overview.hide();
            else
                Main.overview.showApps();
            return true;
        case 'overview':
            Main.overview.toggle();
            return true;
        case 'desktop':
            this._showDesktop();
            return true;
        }
        return false;
    }

    /** Every window of this workspace minimized; the next click brings them back. */
    _showDesktop() {
        const workspace = global.workspace_manager.get_active_workspace();
        const shown = workspace.list_windows().filter(w =>
            !w.minimized && !w.skip_taskbar && w.get_window_type() === Meta.WindowType.NORMAL);
        if (shown.length > 0) {
            this._minimized = shown.map(w => w.get_id());
            shown.forEach(w => w.minimize());
            return;
        }
        this._minimized.map(windowById).filter(w => w?.minimized).forEach(w => w.unminimize());
        this._minimized = [];
    }

    /** The app's own menu, as GNOME's dash has it, where the pointer is. */
    menu(id) {
        if (Main.sessionMode.isLocked)
            return false;
        const app = lookupApp(id);
        if (!app)
            return false;
        this._closeMenu();
        const [x, y] = global.get_pointer();
        const anchor = new St.Widget({x, y, width: 1, height: 1});
        Main.uiGroup.add_child(anchor);
        const menu = new AppMenu(anchor, St.Side.BOTTOM, {favoritesSection: true, showSingleWindows: true});
        menu.setApp(app);
        Main.uiGroup.add_child(menu.actor);
        const manager = new PopupMenu.PopupMenuManager(anchor);
        manager.addMenu(menu);
        this._menu = {menu, anchor};
        // An auto-hidden bar stays under its menu.
        this._emit('menu-open');
        menu.connect('open-state-changed', (_menu, open) => {
            // Once the item chosen has done its work.
            if (!open)
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => this._closeMenu(menu));
        });
        menu.open(BoxPointer.PopupAnimation.FULL);
        return true;
    }

    _closeMenu(which = null) {
        if (!this._menu || (which && this._menu.menu !== which))
            return GLib.SOURCE_REMOVE;
        const {menu, anchor} = this._menu;
        this._menu = null;
        menu.destroy();
        anchor.destroy();
        this._emit('menu-closed');
        return GLib.SOURCE_REMOVE;
    }
}

/** How often the pointer is read while Ciel watches it. */
const POINTER_MS = 33;

/** Where the pointer is, told to Ciel each time it moved. */
class Pointer {
    constructor(emit, emitAlt) {
        this._emit = emit;
        this._emitAlt = emitAlt;
        this._timer = 0;
        this._owner = 0;
        this._sender = null;
    }

    watch(on, sender = null) {
        if (on && this._timer && sender === this._sender)
            return;
        if (this._timer)
            GLib.source_remove(this._timer);
        if (this._owner)
            Gio.DBus.session.unwatch_name(this._owner);
        this._timer = 0;
        this._owner = 0;
        this._sender = null;
        if (!on)
            return;
        this._sender = sender;
        // Ciel gone without saying so: nothing goes on running here.
        this._owner = Gio.DBus.session.watch_name(sender, Gio.BusNameWatcherFlags.NONE, null, () => this.watch(false));
        let last = null;
        const m = Clutter.ModifierType;
        const others = m.SHIFT_MASK | m.CONTROL_MASK | m.MOD3_MASK | m.MOD4_MASK | m.MOD5_MASK |
            m.SUPER_MASK | m.HYPER_MASK | m.META_MASK;
        let altWasDown = true;
        let alone = false;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, POINTER_MS, () => {
            const [x, y, mask] = global.get_pointer();
            const alt = !!(mask & m.MOD1_MASK);
            if (Main.sessionMode.isLocked) {
                altWasDown = alt;
                alone = false;
                last = null;
                return GLib.SOURCE_CONTINUE;
            }
            if (x !== last?.[0] || y !== last?.[1]) {
                last = [x, y];
                this._emit(x, y);
            }
            const pressedAlone = alt && !(mask & others) && (!altWasDown || alone);
            if (pressedAlone !== alone)
                this._emitAlt(pressedAlone);
            alone = pressedAlone;
            altWasDown = alt;
            return GLib.SOURCE_CONTINUE;
        });
    }
}

function activate(notification) {
    if (!notification)
        return false;
    notification.activate();
    return true;
}

function dismiss(notification) {
    if (!notification)
        return false;
    notification.destroy(MessageTray.NotificationDestroyedReason.DISMISSED);
    return true;
}

export default class CielExtension extends Extension {
    enable() {
        this._panel = new PanelHider();
        this._panel.set(panelWanted() && !Main.sessionMode.isLocked);
        // Locked, the lock screen keeps its bar; unlocked, Ciel's choice again.
        this._mode = Main.sessionMode.connect('updated', () =>
            this._panel?.set(panelWanted() && !Main.sessionMode.isLocked));
        const proto = UnlockDialog.UnlockDialog.prototype;
        this._createBackground = proto._createBackground;
        proto._createBackground = cielLockBackground(this._createBackground);
        this._dialogInit = proto._init;
        proto._init = cielLockClock(this._dialogInit);
        this._dbus = Gio.DBusExportedObject.wrapJSObject(IFACE, {
            Activate: id => activate(fdo(id)),
            Dismiss: id => dismiss(fdo(id)),
            ActivateGtk: (app, id) => activate(gtk(app, id)),
            DismissGtk: (app, id) => dismiss(gtk(app, id)),
            SetPanelHidden: hidden => {
                this._panel.set(hidden && !Main.sessionMode.isLocked);
                return true;
            },
            Screenshot: () => {
                if (Main.sessionMode.isLocked)
                    return false;
                Main.screenshotUI.open();
                return true;
            },
            DockWatchAsync: ([on], invocation) => {
                this._dock.watch(on, invocation.get_sender());
                invocation.return_value(new GLib.Variant('(b)', [true]));
            },
            DockApps: () => this._dock.apps(),
            DockWindow: (id, action) => this._dock.window(id, action),
            DockLaunch: (app, newWindow) => this._dock.launch(app, newWindow),
            DockShell: what => this._dock.shell(what),
            DockMenu: app => this._dock.menu(app),
            DockArea: areas => this._dock.area(areas),
            DockAnimations: on => {
                this._dock.animations.set(on && this._dock._signals.length > 0);
                return true;
            },
            DockIcons: layout => this._dock.icons(layout),
            PointerWatchAsync: ([on], invocation) => {
                this._pointer.watch(on, invocation.get_sender());
                invocation.return_value(new GLib.Variant('(b)', [true]));
            },
            Version: 11,
        });
        this._pointer = new Pointer(
            (x, y) => this._dbus?.emit_signal('Pointer', new GLib.Variant('(ii)', [x, y])),
            down => this._dbus?.emit_signal('Alt', new GLib.Variant('(b)', [down])));
        this._dock = new Dock(what =>
            this._dbus?.emit_signal('DockChanged', new GLib.Variant('(s)', [what])));
        this._dbus.export(Gio.DBus.session, PATH);
        // GNOME turns this extension off and on again whenever one before it
        // is turned off (the Ubuntu Dock, by Ciel's dock): Ciel asks again.
        this._dock.ready();
    }

    disable() {
        if (this._createBackground) {
            UnlockDialog.UnlockDialog.prototype._createBackground = this._createBackground;
            this._createBackground = null;
        }
        if (this._dialogInit) {
            UnlockDialog.UnlockDialog.prototype._init = this._dialogInit;
            this._dialogInit = null;
        }
        if (this._mode) {
            Main.sessionMode.disconnect(this._mode);
            this._mode = null;
        }
        this._dock?.watch(false);
        this._dock = null;
        this._pointer?.watch(false);
        this._pointer = null;
        this._dbus?.unexport();
        this._dbus = null;
        this._panel?.set(false);
        this._panel = null;
    }
}
