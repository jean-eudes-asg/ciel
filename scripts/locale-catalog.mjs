// Both Vite builds and the Node test loader use the same per-language view
// of the native catalogs. Only the selected language enters a webview.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const files = ["strings.json", "extra.json", "tr.json"].map((name) =>
  fileURLToPath(new URL("../src/i18n/" + name, import.meta.url)));

export function localeCatalog(lang) {
  const read = (file) => JSON.parse(readFileSync(file, "utf8"));
  if (lang === "tr") return read(files[2]);
  const table = {};
  for (const file of files.slice(0, 2)) {
    for (const [key, values] of Object.entries(read(file).strings)) table[key] = values[lang];
  }
  return table;
}

export function localeCatalogs() {
  return {
    name: "ciel-locales",
    resolveId(id) {
      if (id.startsWith("virtual:ciel-locale/")) return "\0" + id;
    },
    load(id) {
      if (!id.startsWith("\0virtual:ciel-locale/")) return;
      for (const file of files) this.addWatchFile(file);
      return "export default " + JSON.stringify(localeCatalog(id.split("/")[1]));
    },
  };
}
