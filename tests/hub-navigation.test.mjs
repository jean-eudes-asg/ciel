import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL, PageHistory, SPACES, pinnedPages, searchPages, spaceOf } from "../src/hub/navigation.ts";
import { loadCatalog, setLanguage, t } from "../src/i18n/i18n.ts";

test("desktop surfaces have their own group and old page links still resolve exactly once", () => {
  assert.deepEqual(SPACES.find(s => s.id === "desktop").pages.map(p => p.id), ["pets", "dock", "wallpaper", "screensaver"]);
  assert.equal(new Set(ALL.map(p => p.id)).size, ALL.length);
  for (const [space, ids] of Object.entries({
    today: ["home", "canvas", "games"],
    island: ["appearance", "pills", "tools", "integrations"],
    ai: ["agents", "chat", "work", "speak"],
    listen: ["notes", "voice", "dictation", "styles", "dictionary", "snippets", "insights", "flowsettings"],
    prefs: ["general", "shortcuts", "sound", "notifications", "updates"],
  })) {
    for (const id of ids) assert.ok(spaceOf(id).id === space && ALL.some(p => p.id === id), id);
  }
});

test("search finds controls without rendering their pages and ranks page titles first", () => {
  for (const p of ALL) assert.equal(searchPages(p.name)[0].page.id, p.id);
  for (const [query, page] of Object.entries({
    taskbar: "dock", "  DOCK  music ": "dock", "auto close": "appearance", volume: "sound",
    "weekly recap": "updates", nickname: "pets", "RAIN alerts": "tools", microphone: "flowsettings",
    webhook: "integrations", "discord": "speak", "desktop apps": "notifications", "open at startup": "general",
    "edit desktop": "wallpaper", "desktop layout": "wallpaper",
  })) assert.equal(searchPages(query)[0]?.page.id, page, query);
  assert.equal(searchPages("rain alerts")[0].target, "Rain alerts");
  assert.deepEqual(searchPages(" "), []);
  assert.deepEqual(searchPages("does-not-exist"), []);
});

test("search accepts translated and English labels and returns the current language's scroll target", async () => {
  try {
    for (const lang of ["fr", "tr", "ar", "bn"]) {
      await loadCatalog(lang);
      await setLanguage(lang);
      const label = t("Nickname");
      assert.notEqual(label, "Nickname");
      assert.equal(searchPages(label)[0].page.id, "pets");
      assert.equal(searchPages("nickname")[0].target, label);
      if (lang === "fr") assert.ok(searchPages("preferences").some(h => h.page.id === "general"));
    }
  } finally {
    await setLanguage("en");
  }
});

test("pinned pages are local, ordered, unique and tolerate missing or obsolete values", () => {
  for (const bad of ["", null, "null", "{}", "nt", "123"]) assert.deepEqual(pinnedPages(bad), []);
  assert.deepEqual(pinnedPages('["dock","setup",1,"gone","pets","dock"]'), ["dock", "pets"]);
});

test("redraws and setup do not fill history, and a new destination replaces the forward trail", () => {
  const h = new PageHistory();
  for (const id of ["setup", "home", "pets", "pets", "setup", "dock"]) h.visit(id);
  assert.equal(h.move(-1), "pets");
  h.visit("pets");
  assert.equal(h.back, "home");
  assert.equal(h.forward, "dock");
  assert.equal(h.move(1), "dock");
  assert.equal(h.move(1), undefined);
  h.move(-1);
  h.visit("general");
  assert.equal(h.forward, undefined);
  assert.equal(h.move(-1), "pets");
  assert.equal(h.move(-1), "home");
  assert.equal(h.move(-1), undefined);
});

test("search indexes translated aliases and integration names alongside English", async () => {
  try {
    for (const [lang, term, page] of [
      ["es", "Volumen", "sound"], ["fr", "Ecran de verrouillage", "wallpaper"],
      ["tr", "Ses düzeyi", "sound"], ["es", "Finanzas", "integrations"], ["fr", "Alertes", "integrations"],
    ]) {
      await setLanguage(lang);
      assert.equal(searchPages(term)[0]?.page.id, page, term);
      assert.equal(searchPages("volume")[0].page.id, "sound");
      if (page === "integrations") assert.equal(searchPages(term)[0].target, term);
    }
  } finally {
    await setLanguage("en");
  }
});
