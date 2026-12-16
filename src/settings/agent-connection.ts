// The relay reports only the project folder name, once per change. One listener
// serves the setup and home pages, including pages mounted after the first event.
import { Bridge, onEvent } from "../core/bridge";
import { pillDefinition } from "../core/pills";
import { t } from "../i18n/i18n";
import { h } from "../views/dom";

const seen = new Map<string, string>();
let listening: Promise<void> | undefined;

function describe(id: string) {
  const name = pillDefinition(id)?.name ?? id;
  const project = seen.get(id);
  if (project === undefined) return t("Waiting for an event from {name}", { name });
  return project ? t("{name} connected in {project}", { name, project }) : t("{name} connected", { name });
}

function refreshMounted() {
  for (const node of document.querySelectorAll<HTMLElement>("[data-agent-connection]")) {
    const id = node.dataset.agentConnection!;
    node.textContent = describe(id);
    node.nextElementSibling?.toggleAttribute("hidden", seen.has(id));
  }
}

async function listenForActivity() {
  await onEvent<{ id: string; project: string }>("agent-seen", ({ id, project }) => {
    seen.set(id, project);
    refreshMounted();
  });
  const snapshot = await Bridge.agentActivity();
  for (const [id, project] of Object.entries(snapshot ?? {})) {
    if (!seen.has(id)) seen.set(id, project);
  }
  refreshMounted();
}

export function agentConnection(id: string): HTMLElement {
  const status = h("strong", { role: "status", "data-agent-connection": id, text: describe(id) });
  const note = h("div", { class: "hub-note" });
  listening ??= listenForActivity().catch(() => { listening = undefined; });
  note.hidden = seen.has(id);
  void listening.then(() => {
    status.textContent = describe(id);
    note.hidden = seen.has(id);
  });
  if (id === "integration_claude") {
    note.textContent = t("Start a new Claude Code session.");
  } else {
    void Bridge.agentHooksList().then((list) => {
      note.textContent = list?.find((item) => "agent_" + item.id === id)?.note ?? "";
    });
  }
  return h("div", { class: "setup-rows" }, status, note);
}
