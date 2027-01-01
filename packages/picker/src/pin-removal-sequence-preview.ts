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

// The store and the requested sessions both supply resolved paths.
function projectKey(project: string | null): string | null {
  return project !== null && process.platform === "win32"
    ? project.toLowerCase()
    : project;
}

function indexPins(pins: readonly SavedPin[], belt?: string) {
  const byAgent = new Map<PinAgent, Map<string | null, number[]>>();
  for (const [position, pin] of pins.entries()) {
    if (belt !== undefined && pin.belt !== belt) continue;
    let scopes = byAgent.get(pin.agent);
    if (!scopes) {
      scopes = new Map();
      byAgent.set(pin.agent, scopes);
    }
    const key = projectKey(pin.project);
    const positions = scopes.get(key);
    if (positions) positions.push(position);
    else scopes.set(key, [position]);
  }

  // Merge the two ordered lists so a project pin can precede a global pin.
  return function* applicable(agent: PinAgent, project: string | null) {
    const scopes = byAgent.get(agent);
    if (!scopes) return;
    const global = scopes.get(null) ?? [];
    const local =
      project === null ? [] : (scopes.get(projectKey(project)) ?? []);
    let i = 0;
    for (const position of local) {
      while (i < global.length && global[i] < position) yield pins[global[i++]];
      yield pins[position];
    }
    while (i < global.length) yield pins[global[i++]];
  };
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
    !Array.isArray(input.removals)
  ) {
    throw new TypeError("Pin removal sequence input is invalid");
  }

  // Validate every requested session, including holes in sparse arrays.
  const agents = [...input.agents];
  const paths = [...input.projects];
  if (
    agents.length === 0 ||
    new Set(agents).size !== agents.length ||
    agents.some(
      (agent) => !["claude-code", "codex", "antigravity", "pi"].includes(agent),
    ) ||
    paths.some(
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
  const projects = [null, ...new Set(paths.map((path) => resolve(path)))];
  const removals = input.removals.map((pin) => ({
    belt: pin.belt,
    agent: pin.agent,
    project: pin.project,
  }));

  const simulated = memoryStore(await store.list());
  let inventory = await simulated.list();
  let suppliers = indexPins(inventory, belt);

  function sessionStep(
    agent: PinAgent,
    project: string | null,
    step: number,
  ): PinRemovalSessionStep {
    const suppliedBy = Array.from(suppliers(agent, project), (pin) => ({
      ...pin,
    }));
    return { step, available: suppliedBy.length > 0, suppliedBy };
  }

  const sessions: PinRemovalSession[] = [];
  for (const agent of agents) {
    for (const project of projects) {
      const initial = sessionStep(agent, project, 0);
      sessions.push({
        agent,
        project,
        initiallyAvailable: initial.available,
        firstMissingStep: null,
        steps: [initial],
      });
    }
  }

  const steps: PinRemovalSequenceStep[] = [];
  for (const [index, selection] of removals.entries()) {
    const removed = await simulated.unpin(selection);
    if (removed) {
      inventory = await simulated.list();
      suppliers = indexPins(inventory, belt);
    }
    const step = index + 1;
    const lostSessions: PinRemovalSequenceStep["lostSessions"] = [];
    for (const session of sessions) {
      const { agent, project } = session;
      const next = sessionStep(agent, project, step);
      if (session.steps[index].available && !next.available) {
        lostSessions.push({ agent, project });
        session.firstMissingStep ??= step;
      }
      session.steps.push(next);
    }
    steps.push({
      step,
      selection: { ...selection },
      removed,
      redundant: lostSessions.length === 0,
      lostSessions,
    });
  }

  const remaining = indexPins(inventory);
  const finalCoverage = sessions.map(({ agent, project }) => {
    const belts = new Set<string>();
    for (const pin of remaining(agent, project)) belts.add(pin.belt);
    return { agent, project, belts: [...belts] };
  });
  return { sessions, steps, finalCoverage };
}
