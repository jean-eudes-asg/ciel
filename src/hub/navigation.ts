import { ISLAND_SHORTCUTS, SHORTCUTS, SHORTCUT_TEXT } from "../core/shortcuts";
import { N_, t } from "../i18n/i18n";

export type PageId =
  | "home" | "games" | "canvas"
  | "dictation" | "notes" | "insights" | "dictionary" | "snippets" | "styles" | "flowsettings"
  | "general" | "pets" | "pills" | "agents" | "chat" | "voice" | "tools" | "dock" | "integrations" | "shortcuts" | "wallpaper"
  | "screensaver" | "updates" | "setup"
  | "appearance" | "work" | "speak" | "notifications" | "sound";

export type SpaceId = "today" | "island" | "listen" | "desktop" | "ai" | "prefs";

interface PageDef {
  id: PageId;
  name: string;
  /** The line under the title of the pages drawn from the island's settings. */
  subtitle?: string;
  /** Pages with columns and lists get the window's full width. */
  wide?: boolean;
}

interface SpaceDef {
  id: SpaceId;
  icon: string;
  name: string;
  pages: PageDef[];
}

export const SPACES: SpaceDef[] = [
  {
    id: "today", icon: "sun", name: N_("Today"), pages: [
      { id: "home", name: N_("Your day"), wide: true },
      { id: "canvas", name: N_("Canvas"), wide: true },
      { id: "games", name: N_("Games"), wide: true },
    ],
  },
  {
    id: "desktop", icon: "window", name: N_("Desktop"), pages: [
      { id: "pets", name: N_("Pets") },
      { id: "dock", name: N_("Dock"), subtitle: N_("Your apps, your agents and the time, in a bar at the bottom of the screen.") },
      { id: "wallpaper", name: N_("Wallpaper"), subtitle: N_("Ciel's sky on your desktop and lock screen, in his mood.") },
      { id: "screensaver", name: N_("Screensaver"), subtitle: N_("A flip clock when you step away, and the screens off at night.") },
    ],
  },
  {
    id: "island", icon: "island", name: N_("Island"), pages: [
      { id: "appearance", name: N_("Appearance and behavior") },
      { id: "pills", name: N_("Active pills"), subtitle: N_("The pills shown in the island, their order and their colours.") },
      { id: "tools", name: N_("Tools"), subtitle: N_("The island's clipboard, timers, controls, weather and shelf.") },
      { id: "integrations", name: N_("Integrations"), subtitle: N_("Stripe, GitHub, Vercel, n8n, Notion and the rest.") },
    ],
  },
  {
    id: "ai", icon: "terminal", name: N_("Agents and AI"), pages: [
      { id: "agents", name: N_("Agents"), subtitle: N_("Claude Code, Codex and the other agents Ciel follows.") },
      { id: "chat", name: N_("Chat"), subtitle: N_("The AI of the island's chat, with your own keys.") },
      { id: "work", name: N_("Your work") },
      { id: "speak", name: N_("Speak up") },
    ],
  },
  {
    id: "listen", icon: "mic", name: N_("Voice"), pages: [
      { id: "dictation", name: N_("Dictation"), wide: true },
      { id: "notes", name: N_("Notetaker"), wide: true },
      { id: "voice", name: "OK Ciel" },
      { id: "dictionary", name: N_("Dictionary") },
      { id: "snippets", name: N_("Snippets") },
      { id: "styles", name: N_("Styles") },
      { id: "insights", name: N_("Statistics"), wide: true },
      { id: "flowsettings", name: N_("Settings") },
    ],
  },
  {
    id: "prefs", icon: "sliders", name: N_("Preferences"), pages: [
      { id: "general", name: N_("General") },
      { id: "sound", name: N_("Sound") },
      { id: "notifications", name: N_("Notifications") },
      { id: "shortcuts", name: N_("Shortcuts"), subtitle: N_("The keys that open the island and its actions.") },
      { id: "updates", name: N_("Updates and privacy"), subtitle: N_("New versions of Ciel, and what reaches the network.") },
    ],
  },
];

export const ALL: PageDef[] = SPACES.flatMap((s) => s.pages);
export const spaceOf = (page: PageId) => SPACES.find((s) => s.pages.some((p) => p.id === page)) ?? SPACES[0];

// Search labels, never the contents of settings or input fields. A matching
// label doubles as a scroll target once its page has been built.
const controls: Partial<Record<PageId, string[]>> = {
  pets: [N_("Nickname"), N_("Pet of the day"), N_("Color"), N_("Eyes"), N_("Opacity"), N_("Markings"),
    N_("Cloud shape"), N_("Accessory"), N_("Hat"), N_("Scarf"), N_("Headphones"), N_("Personality"), N_("Idle animations"), N_("Petting"),
    N_("Let your pet wander"), N_("Follow the mouse"), N_("Open the island on hover"), N_("Use system audio for the equalizer")],
  dock: [N_("Show the dock"), N_("Hide the dock"), N_("Music in the dock"), N_("Widgets"), N_("Magnify icons under the pointer"),
    N_("Hide the Windows taskbar"), N_("Hide GNOME's top bar"), N_("Ciel's window animations")],
  wallpaper: [N_("Ciel's sky"), N_("Animated"), N_("The flip clock"), N_("Location"), N_("Moods"), N_("Themes"),
    N_("Photos"), N_("Horizontal position"), N_("Vertical position"), N_("Edit desktop"), N_("Desktop layout")],
  screensaver: [N_("Flip clock after"), N_("Clock size"), N_("Show the date"), N_("Screens off at night")],
  appearance: [N_("Colours"), N_("Shape"), N_("Notch"), N_("Sky island"), N_("Replies"), N_("In a bubble"),
    N_("Open on hover"), N_("Auto-close"), N_("Close when I click outside"), N_("Island lives on"), N_("Step aside for what is under the island")],
  pills: [N_("Main tool"), N_("Colours")],
  tools: [N_("Clipboard"), N_("Keep what I copy"), N_("Music"), N_("Lyrics"), N_("Weather"), N_("Rain alerts"), N_("Place"), N_("Units")],
  integrations: ["GitHub", "Vercel", "Stripe", "n8n", "Gmail", "Notion", "Cal.com", "Resend", "Spotify", N_("Calendar"), N_("Finance"), N_("Alerts"), N_("Calendar link")],
  agents: [N_("Plan usage"), N_("Remembered answers"), "Claude Code", "Codex", "Cursor", "Gemini CLI"],
  chat: [N_("Chat providers"), N_("Ciel's brain"), N_("Engine"), N_("API key"), N_("Model"), "Claude", "OpenAI", "Google AI", "OpenRouter", "Ollama", "LM Studio"],
  work: [N_("Company folder"), N_("Prepare answers ahead"), N_("Remember what we say"), N_("Claude's scheduled tasks")],
  speak: [N_("Morning brief"), N_("At your desk"), N_("An agent needs you"), N_("Answer agents by voice and on Discord"), N_("Learn from my answers")],
  voice: [N_("Ciel answers out loud")],
  flowsettings: [N_("Microphone"), N_("Hold to dictate"), N_("Hands-free"), N_("Recognition"), N_("Summaries"), N_("Erase the history")],
  general: [N_("Language"), N_("Clock"), N_("Colours"), N_("Launch at startup"), N_("Open this window when you open Ciel"), N_("Setup"), N_("Try demo mode")],
  notifications: [N_("Show for"), N_("Desktop apps"), N_("Browsers"), N_("Open in the app")],
  sound: [N_("Open sounds folder"), N_("Reload sounds")],
  shortcuts: [
    ...SHORTCUTS.filter((s) => s.ported).map((s) => SHORTCUT_TEXT[s.id]),
    ...ISLAND_SHORTCUTS.map((s) => s.description),
  ],
  updates: [N_("Version"), N_("Check for updates automatically"), N_("Show answers in screen shares"), N_("Weekly recap"), N_("Keep a history of my coding sessions")],
};

const aliases: Partial<Record<PageId, string[]>> = {
  pets: [N_("Companion"), N_("Cloud"), "Blob Noir Lumi Boo Ember Pico Yuki Sprout Orbit Inky Byte Pip",
    N_("Outfit"), N_("Stroke"), N_("Tickle")],
  dock: [N_("Taskbar"), N_("Launcher")],
  wallpaper: [N_("Desktop background"), N_("Lock screen")],
  appearance: [N_("Themes"), N_("Color"), N_("Monitor"), N_("Main display"), N_("Position"), N_("Behavior"), "behaviour autoclose"],
  pills: [N_("Order"), N_("Colours"), "colors"],
  integrations: [N_("Tokens"), "ICS", N_("Webhook")],
  agents: [N_("Hooks"), N_("Rules"), N_("Permissions"), N_("Approvals")],
  chat: [N_("Ciel's brain"), N_("Local models"), N_("Provider"), N_("Custom server")],
  notes: [N_("Meeting"), N_("Recording"), N_("Transcript")],
  voice: [N_("Wake word"), N_("Speech")],
  flowsettings: ["Parakeet", N_("Audio"), N_("Microphone"), N_("History")],
  general: [N_("Themes"), N_("Dark theme"), N_("Light theme"), N_("Color"), N_("Time"), "12h 24h", N_("Autostart")],
  notifications: [N_("Duration"), N_("Alerts"), "Chrome Edge Brave GNOME", N_("Extension")],
  sound: [N_("Volume"), N_("Audio"), N_("Mute"), N_("Custom")],
  shortcuts: [N_("Hotkey"), "hotkeys", N_("Keyboard"), N_("Keys")],
};

function fold(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[-_]/g, " ");
}

export function searchPages(query: string) {
  const q = fold(query).trim();
  if (!q) return [];
  const words = q.split(/\s+/);
  const terms = (key: string) => fold(key + " " + t(key));
  const hits = [];
  for (const page of ALL) {
    const title = terms(page.name);
    const labels = controls[page.id] ?? [];
    const group = spaceOf(page.id).name;
    const text = [title, terms(group), ...(aliases[page.id] ?? []).map(terms), ...labels.map(terms)].join(" ");
    if (!words.every((word) => text.includes(word))) continue;
    const exact = [fold(page.name), fold(t(page.name))].includes(q);
    const exactLabel = labels.find((key) => fold(key) === q || fold(t(key)) === q);
    const target = exactLabel ?? labels.find((key) => terms(key).includes(q))
      ?? labels.find((key) => words.some((word) => !title.includes(word) && terms(key).includes(word)));
    const rank = exact ? 0 : exactLabel ? 1 : title.includes(q) ? 2 : target ? 3 : 4;
    hits.push({ page, group, target: !exact && target ? t(target) : undefined, rank });
  }
  return hits.sort((a, b) => a.rank - b.rank);
}

export function pinnedPages(raw: string | null): PageId[] {
  try {
    const ids = JSON.parse(raw ?? "[]");
    if (Array.isArray(ids)) return [...new Set(ids.filter((id) => ALL.some((p) => p.id === id)))];
  } catch { /* Ignore a damaged local preference. */ }
  return [];
}

export class PageHistory {
  private pages: PageId[] = [];
  private index = -1;

  get back() { return this.pages[this.index - 1]; }
  get forward() { return this.pages[this.index + 1]; }

  visit(page: PageId) {
    if (page === "setup" || this.pages[this.index] === page) return;
    this.pages.splice(++this.index, Infinity, page);
    if (this.pages.length > 50) {
      this.pages.shift();
      this.index--;
    }
  }

  move(delta: -1 | 1) {
    const page = this.pages[this.index + delta];
    if (page) this.index += delta;
    return page;
  }
}
