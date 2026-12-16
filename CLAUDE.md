# Ciel — guide for AI coding agents

Ciel is a Tauri 2 desktop app for Windows and Linux: a small cloud at the top of
the screen that shows AI coding agent sessions (Claude Code, Codex, Cursor,
Gemini CLI and more) and a few integrations, and lets the user approve, answer,
chat, dictate and drop files. It is a fork of Coucou's Windows/Linux app (MIT).

## Where things are
- `src/` — the front end, TypeScript with no framework. `src/cloud/` is the
  character: `shape.ts` (the outline, shared with the icon generator), `engine.ts`
  (states, emotes, eyes, drawing), `greeting.ts` (launch animation).
- `src-tauri/` — the Rust backend: windows, the named pipe / Unix socket the
  hooks talk to, the Claude API, pollers, dictation (`flow/`), notes, « OK Ciel » (`voice/`).
- `hook/` — `ciel-hook`, the relay every agent's hooks call.
- `src/i18n/strings.json` and `extra.json` — every interface string, keyed by its
  English text, in 10 languages; `tr.json` holds Turkish, the 11th. A new string
  goes into one of the first two in every language, and into `tr.json`.
- `scripts/gen-icons.mjs`, `scripts/gen-sounds.mjs` — the icon and the 29 sounds,
  generated in code. Never commit art or sounds from elsewhere.
- `dev/*.html` — preview pages (`npx vite`), not shipped.
- `site/` — the website on GitHub Pages (`npm run site:dev`, `npm run site:build`,
  config in `vite.site.config.ts`). It draws with the real sky renderer and Ciel
  in a plain browser, so what it imports (`src/sky` but `live.ts`,
  `cloud/engine.ts`, `core/sound`, `core/anim`, `core/layout`) must not import
  `core/bridge` or anything from Tauri.

## Build and test
```
npm install
cargo build --release -p ciel-hook   # the app's build script needs it
npm run tauri dev
npx tsc --noEmit && npm test && cargo test --workspace
```

## Rules
- No telemetry. Network calls only to services the user configured.
- Secrets live in the OS keychain (Credential Manager / Secret Service), never on disk or in git.
- Never block an agent: if the app doesn't answer, `ciel-hook` exits at once and
  the agent asks in its own terminal. It never allows anything on its own.
- Never approve a permission or send an email without the user's explicit click.
  Once they turn on « Answer agents by voice and on Discord » (off by default),
  their own answer counts as that click for one request (`src-tauri/src/asked.rs`):
  spoken right after Ciel read them that request, or their Discord reply carrying
  that request's code, which Ciel's code reads, never the brain. The brain only
  passes on a spoken answer; it never answers from Discord or in the brief, never
  for Ciel's own brain, never an agent's question, never « Don't ask again ».
  One click may stand for later ones: « Don't ask again » on a permission card
  makes a rule (`src-tauri/src/rules.rs`), and Ciel then allows what that rule
  covers, for that agent, in that project folder, until the user removes it in
  Settings → Agents. Only that click makes a rule, or the user's spoken yes to
  one Ciel put forward from their own past answers (`src-tauri/src/learn.rs`,
  off by default): the brain may judge and ask, never make a rule itself, and
  nothing destructive is ever put forward. What a rule covers is decided
  in `rules.rs` alone, narrowly: when unsure, no rule answers and the card comes
  up. Each answer given by a rule leaves a line on the session in the island.
- Agent config files (`~/.claude/settings.json` and the others): dated backup,
  merge only Ciel's entries, show the diff, write only after the user confirms.
- 0 % CPU when the island is hidden.
- Pill IDs are stable contract values (keychain, settings, hook routing): never rename one.
- « OK Ciel » on the user's own Claude Code (`src-tauri/src/agent/`) is behind the
  `claude-code` Cargo feature, off by default: never enable it in release.yml or
  say it in the changelog until the user says Anthropic agreed. Ciel never reads
  Claude credentials, never signs anyone in, and names no feature "Claude Code".
- Ciel's name, character, icon and sounds are original. Do not bring in Coucou's
  Mochi, icon, sounds or artwork (they are not MIT-licensed).
