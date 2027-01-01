import { isAbsolute, resolve } from "node:path";
import type { PinAgent, PinStore } from "../../core/src/pin-store.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type PinComparisonProject = {
  label: string;
  path: string;
};

export type PinSessionComparisonInput = {
  belt: string;
  agents: readonly PinAgent[];
  projects: readonly PinComparisonProject[];
};

const agents: readonly PinAgent[] = [
  "claude-code",
  "codex",
  "antigravity",
  "pi",
];

function projectKey(path: string): string {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function scopeText(projectPin: boolean, everySessionPin: boolean): string {
  if (projectPin && everySessionPin) return "Project and every session";
  if (projectPin) return "This project";
  if (everySessionPin) return "Every session";
  return "Not pinned";
}

/** Compare one belt's effective pin across the supplied agent/project sessions. */
export async function pinSessionComparisonGrid(
  store: Pick<PinStore, "list">,
  input: PinSessionComparisonInput,
): Promise<PickerView> {
  if (!input || typeof input !== "object" || typeof input.belt !== "string") {
    throw new TypeError("Pin comparison input is invalid");
  }
  if (!Array.isArray(input.agents) || !Array.isArray(input.projects)) {
    throw new TypeError("Pin comparison sessions are invalid");
  }

  const { belt } = input;
  const scopesByAgent = new Map<PinAgent, Set<string | null>>();
  for (const agent of input.agents) {
    if (!agents.includes(agent) || scopesByAgent.has(agent)) {
      throw new TypeError("Pin comparison sessions are invalid");
    }
    scopesByAgent.set(agent, new Set());
  }

  const projects: { label: string; key: string | null }[] = [
    { label: "No project", key: null },
  ];
  for (const project of input.projects) {
    if (
      !project ||
      typeof project.label !== "string" ||
      typeof project.path !== "string" ||
      project.path.includes("\0") ||
      !isAbsolute(project.path)
    ) {
      throw new TypeError("Pin comparison sessions are invalid");
    }
    projects.push({
      label: `${project.label} — ${project.path}`,
      key: projectKey(project.path),
    });
  }

  for (const pin of await store.list()) {
    if (pin.belt !== belt) continue;
    scopesByAgent
      .get(pin.agent)
      ?.add(pin.project === null ? null : projectKey(pin.project));
  }

  const rows: ViewNode[] = [];
  let found = false;
  for (const [agent, scopes] of scopesByAgent) {
    const everySessionPin = scopes.has(null);
    for (const { label, key } of projects) {
      const projectPin = key !== null && scopes.has(key);
      const effective = projectPin || everySessionPin;
      if (effective) found = true;
      rows.push(
        el(
          "tr",
          {},
          el("th", { scope: "row" }, label),
          el("td", {}, agent),
          el("td", {}, effective ? belt : "—"),
          el("td", {}, scopeText(projectPin, everySessionPin)),
        ),
      );
    }
  }

  const body: ViewNode[] = [el("p", {}, `Pin coverage for ${belt}.`)];
  if (!found) {
    body.push(
      el(
        "p",
        { "aria-label": "Empty pin comparison" },
        "This belt is not pinned for these sessions.",
      ),
    );
  } else {
    body.push(
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", { scope: "col" }, "Project"),
            el("th", { scope: "col" }, "Agent"),
            el("th", { scope: "col" }, "Effective belt"),
            el("th", { scope: "col" }, "Pin scope"),
          ),
        ),
        el("tbody", {}, ...rows),
      ),
    );
  }
  return { title: "Compare pin sessions", body, announcement: null };
}
