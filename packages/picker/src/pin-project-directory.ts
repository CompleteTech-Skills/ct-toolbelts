import type { PinAgent, SavedPin } from "../../core/src/pin-store.ts";

const agentOrder: readonly PinAgent[] = [
  "claude-code",
  "codex",
  "antigravity",
  "pi",
];

export type PinProjectAgent = {
  agent: PinAgent;
  belts: string[];
};

export type PinProjectScope =
  { kind: "project"; project: string } | { kind: "every-session" };

export type PinProjectGroup = {
  scope: PinProjectScope;
  agents: PinProjectAgent[];
};

export type PinProjectDirectory = {
  projects: PinProjectGroup[];
  everySession: PinProjectAgent[];
};

type MutableAgentGroup = Map<PinAgent, Set<string>>;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function agentGroups(groups: MutableAgentGroup): PinProjectAgent[] {
  return [...groups]
    .sort(([a], [b]) => agentOrder.indexOf(a) - agentOrder.indexOf(b))
    .map(([agent, belts]) => ({ agent, belts: [...belts].sort(compareText) }));
}

/** Builds a read-only directory of explicit project and every-session pins. */
export function createPinProjectDirectory(
  pins: readonly SavedPin[],
  agent?: PinAgent,
): PinProjectDirectory {
  const projects = new Map<string, MutableAgentGroup>();
  const everySession = new Map<PinAgent, Set<string>>();

  for (const pin of pins) {
    if (agent !== undefined && pin.agent !== agent) continue;

    if (pin.project === null) {
      let belts = everySession.get(pin.agent);
      if (belts === undefined) {
        belts = new Set();
        everySession.set(pin.agent, belts);
      }
      belts.add(pin.belt);
      continue;
    }

    let agents = projects.get(pin.project);
    if (agents === undefined) {
      agents = new Map();
      projects.set(pin.project, agents);
    }
    let belts = agents.get(pin.agent);
    if (belts === undefined) {
      belts = new Set();
      agents.set(pin.agent, belts);
    }
    belts.add(pin.belt);
  }

  return {
    projects: [...projects]
      .sort(([a], [b]) => compareText(a, b))
      .map(([project, agents]) => ({
        scope: { kind: "project", project },
        agents: agentGroups(agents),
      })),
    everySession: agentGroups(everySession),
  };
}
