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

function sameProject(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function scopeText(projectPin: boolean, everySessionPin: boolean): string {
  if (projectPin && everySessionPin) return "Project and every session";
  if (projectPin) return "This project";
  if (everySessionPin) return "Every session";
  return "Not pinned";
}

/** Compare one belt's effective pin across the supplied agent/project sessions. */
export async function pinSessionComparisonGrid(
  store: PinStore,
  input: PinSessionComparisonInput,
): Promise<PickerView> {
  if (!input || typeof input !== "object" || typeof input.belt !== "string") {
    throw new TypeError("Pin comparison input is invalid");
  }
  if (
    !Array.isArray(input.agents) ||
    input.agents.some((agent) => !agents.includes(agent)) ||
    new Set(input.agents).size !== input.agents.length ||
    !Array.isArray(input.projects) ||
    input.projects.some(
      (project) =>
        !project ||
        typeof project.label !== "string" ||
        typeof project.path !== "string" ||
        !isAbsolute(project.path),
    )
  ) {
    throw new TypeError("Pin comparison sessions are invalid");
  }

  const saved = await store.list();
  const beltPins = saved.filter((pin) => pin.belt === input.belt);
  const sessions: Array<{
    agent: PinAgent;
    project: PinComparisonProject | null;
  }> = [];
  for (const agent of input.agents) {
    sessions.push({ agent, project: null });
    for (const project of input.projects) sessions.push({ agent, project });
  }

  const rows: ViewNode[] = [];
  let found = false;
  for (const session of sessions) {
    const effective = (
      await store.forSession(session.agent, session.project?.path ?? null)
    ).includes(input.belt);
    const projectPin =
      session.project !== null &&
      beltPins.some(
        (pin) =>
          pin.agent === session.agent &&
          sameProject(pin.project, resolve(session.project!.path)),
      );
    const everySessionPin = beltPins.some(
      (pin) => pin.agent === session.agent && pin.project === null,
    );
    if (effective) found = true;
    const projectLabel =
      session.project === null
        ? "No project"
        : `${session.project.label} — ${session.project.path}`;
    rows.push(
      el(
        "tr",
        {},
        el("th", { scope: "row" }, projectLabel),
        el("td", {}, session.agent),
        el("td", {}, effective ? input.belt : "—"),
        el("td", {}, scopeText(projectPin, everySessionPin)),
      ),
    );
  }

  const body: ViewNode[] = [el("p", {}, `Pin coverage for ${input.belt}.`)];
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
