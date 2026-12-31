import { isAbsolute, resolve } from "node:path";
import {
  openPinStore,
  type PinAgent,
  type PinStore,
  type SavedPin,
} from "../../core/src/pin-store.ts";

export type PinRemovalSequenceInput = {
  store: Pick<PinStore, "list">;
  belt: string;
  agents: readonly PinAgent[];
  projects: readonly string[];
  removals: readonly SavedPin[];
};

export type PinRemovalSessionStep = {
  step: number;
  available: boolean;
  suppliedBy: SavedPin[];
};

export type PinRemovalSession = {
  agent: PinAgent;
  project: string | null;
  initiallyAvailable: boolean;
  firstMissingStep: number | null;
  steps: PinRemovalSessionStep[];
};

export type PinRemovalSequenceStep = {
  step: number;
  selection: SavedPin;
  removed: boolean;
  redundant: boolean;
  lostSessions: Array<{ agent: PinAgent; project: string | null }>;
};

export type PinRemovalFinalCoverage = {
  agent: PinAgent;
  project: string | null;
  belts: string[];
};

export type PinRemovalSequencePreview = {
  sessions: PinRemovalSession[];
  steps: PinRemovalSequenceStep[];
  finalCoverage: PinRemovalFinalCoverage[];
};

function memoryStore(pins: readonly SavedPin[]): PinStore {
  let contents = JSON.stringify({ format: 1, pins });
  return openPinStore({
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  });
}

function sameProject(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function samePin(a: SavedPin, b: SavedPin): boolean {
  return (
    a.belt === b.belt &&
    a.agent === b.agent &&
    sameProject(a.project, b.project)
  );
}

/** Preview a sequence of pin removals against a private in-memory pin store. */
export async function previewPinRemovalSequence(
  input: PinRemovalSequenceInput,
): Promise<PinRemovalSequencePreview> {
  if (
    input === null ||
    typeof input !== "object" ||
    typeof input.belt !== "string" ||
    !Array.isArray(input.agents) ||
    !Array.isArray(input.projects) ||
    !Array.isArray(input.removals) ||
    input.agents.length === 0 ||
    new Set(input.agents).size !== input.agents.length ||
    input.agents.some(
      (agent) => !["claude-code", "codex", "antigravity", "pi"].includes(agent),
    ) ||
    input.projects.some(
      (project) =>
        typeof project !== "string" ||
        project.includes("\0") ||
        !isAbsolute(project),
    )
  ) {
    throw new TypeError("Pin removal sequence input is invalid");
  }
  if (input.removals.some((pin) => pin.belt !== input.belt)) {
    throw new TypeError("Every selected pin must match the preview belt");
  }

  const store = input.store;
  const belt = input.belt;
  const agents = [...input.agents];
  const projects = input.projects.map((path) => resolve(path));
  const removals = input.removals.map((pin) => ({
    belt: pin.belt,
    agent: pin.agent,
    project: pin.project,
  }));

  const original = await store.list();
  const simulated = memoryStore(original);
  const sessions: PinRemovalSession[] = [];
  for (const agent of agents) {
    for (const project of [null, ...new Set(projects)]) {
      const belts = await simulated.forSession(agent, project);
      const available = belts.includes(belt);
      sessions.push({
        agent,
        project,
        initiallyAvailable: available,
        firstMissingStep: null,
        steps: [
          {
            step: 0,
            available,
            suppliedBy: original
              .filter(
                (pin) =>
                  pin.belt === belt &&
                  pin.agent === agent &&
                  (pin.project === null || sameProject(pin.project, project)),
              )
              .map((pin) => ({ ...pin })),
          },
        ],
      });
    }
  }

  const steps: PinRemovalSequenceStep[] = [];
  for (const [index, selection] of removals.entries()) {
    const before = await Promise.all(
      sessions.map(async (session) =>
        (await simulated.forSession(session.agent, session.project)).includes(
          belt,
        ),
      ),
    );
    const removed = await simulated.unpin(selection);
    const remaining = await simulated.list();
    const lostSessions: PinRemovalSequenceStep["lostSessions"] = [];
    for (const [sessionIndex, session] of sessions.entries()) {
      const belts = await simulated.forSession(session.agent, session.project);
      const available = belts.includes(belt);
      if (before[sessionIndex] && !available) {
        lostSessions.push({ agent: session.agent, project: session.project });
        session.firstMissingStep ??= index + 1;
      }
      session.steps.push({
        step: index + 1,
        available,
        suppliedBy: remaining
          .filter(
            (pin) =>
              pin.belt === belt &&
              pin.agent === session.agent &&
              (pin.project === null ||
                sameProject(pin.project, session.project)),
          )
          .map((pin) => ({ ...pin })),
      });
    }
    steps.push({
      step: index + 1,
      selection: { ...selection },
      removed,
      redundant: lostSessions.length === 0,
      lostSessions,
    });
  }

  const finalCoverage = await Promise.all(
    sessions.map(async ({ agent, project }) => ({
      agent,
      project,
      belts: await simulated.forSession(agent, project),
    })),
  );
  return { sessions, steps, finalCoverage };
}
