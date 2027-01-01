import { isAbsolute, resolve } from "node:path";
import {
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

function sameProject(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function pinKey(pin: SavedPin): string {
  const project =
    pin.project !== null && process.platform === "win32"
      ? pin.project.toLowerCase()
      : pin.project;
  return JSON.stringify([pin.belt, pin.agent, project]);
}

function suppliesSession(
  pin: SavedPin,
  agent: PinAgent,
  project: string | null,
) {
  return (
    pin.agent === agent &&
    (pin.project === null || sameProject(pin.project, project))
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
    project: pin.project === null ? null : resolve(pin.project),
  }));

  const original = await store.list();
  const sessions: PinRemovalSession[] = [];
  const suppliers: SavedPin[][] = [];
  const suppliersByPin = new Map<string, Set<number>>();
  const remainingPinKeys = new Set(original.map(pinKey));
  for (const agent of agents) {
    for (const project of [null, ...new Set(projects)]) {
      const sessionIndex = sessions.length;
      const sessionSuppliers = original.filter((pin) =>
        suppliesSession(pin, agent, project),
      );
      suppliers.push(sessionSuppliers);
      for (const pin of sessionSuppliers) {
        const key = pinKey(pin);
        const indexes = suppliersByPin.get(key) ?? new Set<number>();
        indexes.add(sessionIndex);
        suppliersByPin.set(key, indexes);
      }
      const available = sessionSuppliers.some((pin) => pin.belt === belt);
      sessions.push({
        agent,
        project,
        initiallyAvailable: available,
        firstMissingStep: null,
        steps: [
          {
            step: 0,
            available,
            suppliedBy: sessionSuppliers
              .filter((pin) => pin.belt === belt)
              .map((pin) => ({ ...pin })),
          },
        ],
      });
    }
  }

  const steps: PinRemovalSequenceStep[] = [];
  for (const [index, selection] of removals.entries()) {
    const key = pinKey(selection);
    const affected = suppliersByPin.get(key) ?? new Set<number>();
    const removed = remainingPinKeys.delete(key);
    for (const sessionIndex of affected) {
      const current = suppliers[sessionIndex];
      const next = current.filter((pin) => pinKey(pin) !== key);
      suppliers[sessionIndex] = next;
    }
    suppliersByPin.delete(key);
    const lostSessions: PinRemovalSequenceStep["lostSessions"] = [];
    for (const [sessionIndex, session] of sessions.entries()) {
      const sessionSuppliers = suppliers[sessionIndex];
      const available = sessionSuppliers.some((pin) => pin.belt === belt);
      const previous = session.steps.at(-1)?.available ?? false;
      if (previous && !available) {
        lostSessions.push({ agent: session.agent, project: session.project });
        session.firstMissingStep ??= index + 1;
      }
      session.steps.push({
        step: index + 1,
        available,
        suppliedBy: sessionSuppliers
          .filter((pin) => pin.belt === belt)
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

  const finalCoverage = sessions.map(({ agent, project }, index) => {
    const seen = new Set<string>();
    const belts: string[] = [];
    for (const pin of suppliers[index]) {
      if (!seen.has(pin.belt)) {
        seen.add(pin.belt);
        belts.push(pin.belt);
      }
    }
    return { agent, project, belts };
  });
  return { sessions, steps, finalCoverage };
}
