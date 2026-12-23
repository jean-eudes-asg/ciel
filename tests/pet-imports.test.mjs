import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, posix, sep } from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import ts from "typescript";

const root = fileURLToPath(new URL("../src/pets/", import.meta.url));
const helpers = new Map([
  ["core/anim", null],
  ["pets/widgets", ["petWidgets"]],
  ["pets/accessories", ["adorn", "iris", "wearsPhones"]],
  ["pets/moments", ["gesture", "particles"]],
  ["core/layout", ["BotStateName"]],
  ["core/weather", ["Sky"]],
  ["cloud/render-cloud", ["CLOUD_SHAPES", "CloudShape", "renderCloud"]],
  ["tools/weather-icon", ["weatherIcon"]],
  ["views/dom", ["h"]],
  ["views/flipclock", ["buildFlipClock"]],
  ["i18n/i18n", ["N_", "t", "tl"]],
]);
const forbidden = new Set([
  "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Worker", "SharedWorker", "navigator",
  "window", "globalThis", "self", "opener", "postMessage", "innerHTML", "localStorage", "sessionStorage",
  "indexedDB", "location",
  "__TAURI__", "__TAURI_INTERNALS__", "require", "eval", "Function", "setInterval", "setTimeout",
  "requestAnimationFrame", "Audio", "Image", "sendBeacon", "Infinity",
  "parentElement", "parentNode", "ownerDocument", "getRootNode", "closest", "offsetParent", "assignedSlot",
  "nextSibling", "previousSibling", "nextElementSibling", "previousElementSibling", "click", "dispatchEvent", "focus",
]);

function checkStyles(file, text) {
  const [id] = file.split("/");
  const scope = `[data-pet="${id}"]`;
  const css = text.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /@import|url\s*\(|\binfinite\b/i, file);
  const sheet = postcss.parse(css, { from: file });
  const keyframes = /^(?:-\w+-)?keyframes$/i;
  sheet.walkAtRules(keyframes, rule => {
    assert.ok(rule.params.startsWith(id + "-"), `${file}: prefix @keyframes ${rule.params} with ${id}-`);
  });
  sheet.walkRules(rule => {
    if (rule.parent.type === "atrule" && keyframes.test(rule.parent.name)) return;
    for (const selector of rule.selectors) {
      const message = `${file}: keep ${selector} inside ${scope}`;
      assert.ok(selector.startsWith(scope), message);
      // Siblings of the root belong to the host. Siblings within the drawing are fine.
      const [, combinator] = postcss.list.space(selector.replace(/([+~])(?![=])/g, " $1 "));
      assert.ok(combinator !== "+" && combinator !== "~", message);
    }
  });
}

function checkPet(file, text) {
  if (file.endsWith(".css")) return checkStyles(file, text);
  assert.match(file, /\.ts$/, file);
  assert.doesNotMatch(text, /\binfinite\b/i, file);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  assert.equal(source.parseDiagnostics.length, 0, file);
  const folder = file.includes("/") ? file.split("/")[0] : null;

  function checkImport(specifier, bindings) {
    assert.ok(ts.isStringLiteral(specifier), file + ": imports must be literal paths");
    const path = specifier.text;
    const message = file + " imports " + path;
    assert.match(path, /^\.{1,2}\/[a-zA-Z0-9_./-]+$/, message);
    const target = posix.join("pets", posix.dirname(file), path).replace(/\.ts$/, "");
    if (target === "pets/types") return;
    if (folder && target.startsWith("pets/" + folder + "/")) return;
    if (file === "index.ts" && /^pets\/[\w-]+\/index$/.test(target)) return;
    assert.ok(helpers.has(target), message);
    const names = helpers.get(target);
    if (!names) return;
    assert.ok(bindings && !bindings.name && bindings.namedBindings && ts.isNamedImports(bindings.namedBindings), message);
    for (const item of bindings.namedBindings.elements) {
      assert.ok(names.includes((item.propertyName ?? item.name).text), message);
    }
  }

  function visit(node) {
    if (ts.isImportDeclaration(node)) checkImport(node.moduleSpecifier, node.importClause);
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) checkImport(node.moduleSpecifier);
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) checkImport(node.arguments[0]);
    if (ts.isImportTypeNode(node)) checkImport(node.argument.literal);
    assert.ok(!ts.isImportEqualsDeclaration(node) && !ts.isMetaProperty(node), file);
    if (ts.isIdentifier(node) && node.text === "document") {
      const access = node.parent;
      assert.ok(ts.isPropertyAccessExpression(access) && ["createElement", "createElementNS"].includes(access.name.text), file);
    }
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) {
      assert.ok(!forbidden.has(node.text), file + " uses " + node.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

test("every pet file stays inside its own folder and the drawing API", () => {
  const entries = readdirSync(root, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) continue;
    assert.ok(entry.isFile(), entry.name);
    const path = join(entry.parentPath, entry.name);
    const file = path.slice(root.length).split(sep).join("/");
    checkPet(file, readFileSync(path, "utf8"));
  }
});

test("the pet rule also catches indirect imports and direct network calls", () => {
  for (const source of [
    'import { Bridge } from "../../core/bridge"', 'import type { Settings } from "../../core/state"',
    'export * from "@tauri-apps/api/core"', 'import "../neighbor/draw"', 'import("../../../secret")',
    'import("./" + name)', 'type S = import("../../core/state").Settings', 'require("./action")',
    'import { setLanguage as change } from "../../i18n/i18n"', 'fetch(url)', 'window["fetch"](url)',
    'document.querySelector("button")',
  ]) assert.throws(() => checkPet("example/draw.ts", source), assert.AssertionError, source);
});

test("a pet can query its own elements but cannot walk out or act on them", () => {
  const check = source => checkPet("example/draw.ts", source);
  check('el.querySelector(".eye")?.classList.add("closed")');
  for (const source of [
    "el.parentElement", "el.parentNode", "el.ownerDocument", "el.getRootNode()", "el.closest('div')",
    "el.offsetParent", "el.assignedSlot", "el.nextSibling", "el.previousSibling", "el.nextElementSibling",
    "el.previousElementSibling", "el.click()", "el.dispatchEvent(event)", "el.focus()", 'el["parentNode"]',
  ]) assert.throws(() => check(source), assert.AssertionError, source);
});

test("every selector and keyframe belongs to the pet, including inside media queries", () => {
  const check = css => checkPet("example/art.css", css);
  const root = '[data-pet="example"]';
  check(`@media (prefers-reduced-motion: no-preference) {
    ${root}.active, ${root} :is(i, b) + i { animation: example-blink 1s; }
    @keyframes example-blink { 0%, 100% { opacity: 1 } 50% { opacity: 0 } }
  }`);
  for (const css of [
    'button { display: none }', '[data-pet="other"] .eye {}', `${root} .eye, button {}`,
    `@media screen { ${root} :is(i, b), #island {} }`, `${root} + button {}`, `${root}.active~button {}`,
    '@keyframes blink { to { opacity: 0 } }', '@media screen { @keyframes other-blink {} }',
    '@-webkit-keyframes example2-blink {}', `${root} { animation: example-blink 1s infinite }`,
  ]) assert.throws(() => check(css), assert.AssertionError, css);
});
