import { resolve } from "node:path";
import type { PinAgent, PinStore, SavedPin } from "../../core/src/pin-store.ts";

export type PinCoverageProject = {
  name: string;
  path: string;
};

export type PinCoverageInput = {
  store: Pick<PinStore, "list">;
  agent: PinAgent;
  projects: readonly PinCoverageProject[];
};

export type SharedPinCoverage = {
  belt: string;
  source: "every-session" | "project-pins" | "every-session-and-project-pins";
  projectPins: string[];
};

export type PartialPinCoverage = {
  belt: string;
  projects: string[];
};

export type PinCoverageProjectResult = PinCoverageProject & {
  belts: string[];
};

export type PinCoverageResult = {
  emptySelection: boolean;
  projects: PinCoverageProjectResult[];
  shared: SharedPinCoverage[];
  onlySome: PartialPinCoverage[];
};

type IndexedBelt = {
  belt: string;
  order: number;
};

type BeltIndex = {
  belts: Set<string>;
  ordered: IndexedBelt[];
};

type AgentPinIndex = {
  global: BeltIndex;
  byProject: Map<string, BeltIndex>;
};

function projectKey(path: string): string {
  const resolved = resolve(path);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function createBeltIndex(): BeltIndex {
  return { belts: new Set(), ordered: [] };
}

function recordBelt(index: BeltIndex, belt: string, order: number): void {
  if (!index.belts.has(belt)) {
    index.belts.add(belt);
    index.ordered.push({ belt, order });
  }
}

function indexPinsByAgent(
  pins: readonly SavedPin[],
  targetAgent: PinAgent,
): Map<PinAgent, AgentPinIndex> {
  const byAgent = new Map<PinAgent, AgentPinIndex>();
  for (let order = 0; order < pins.length; order += 1) {
    const pin = pins[order];
    const agent = pin.agent;
    if (agent !== targetAgent) continue;

    let agentIndex = byAgent.get(agent);
    if (!agentIndex) {
      agentIndex = {
        global: createBeltIndex(),
        byProject: new Map(),
      };
      byAgent.set(agent, agentIndex);
    }

    const project = pin.project;
    if (project === null) {
      recordBelt(agentIndex.global, pin.belt, order);
    } else {
      const key = projectKey(project);
      let projectIndex = agentIndex.byProject.get(key);
      if (!projectIndex) {
        projectIndex = createBeltIndex();
        agentIndex.byProject.set(key, projectIndex);
      }
      recordBelt(projectIndex, pin.belt, order);
    }
  }
  return byAgent;
}

function mergeProjectBelts(
  globalOrdered: readonly IndexedBelt[],
  projectOrdered: readonly IndexedBelt[],
): string[] {
  const seen = new Set<string>();
  const belts: string[] = [];
  let gi = 0;
  let pi = 0;

  while (gi < globalOrdered.length || pi < projectOrdered.length) {
    let next: IndexedBelt;
    if (pi >= projectOrdered.length) {
      next = globalOrdered[gi];
      gi += 1;
    } else if (gi >= globalOrdered.length) {
      next = projectOrdered[pi];
      pi += 1;
    } else if (globalOrdered[gi].order < projectOrdered[pi].order) {
      next = globalOrdered[gi];
      gi += 1;
    } else {
      next = projectOrdered[pi];
      pi += 1;
    }

    if (!seen.has(next.belt)) {
      seen.add(next.belt);
      belts.push(next.belt);
    }
  }

  return belts;
}

/** Compare effective pinned belts for named projects without changing the store. */
export async function comparePinCoverageAcrossProjects(
  input: PinCoverageInput,
): Promise<PinCoverageResult> {
  if (input.projects.length === 0) {
    return { emptySelection: true, projects: [], shared: [], onlySome: [] };
  }

  const pins = await input.store.list();
  const agentIndex = indexPinsByAgent(pins, input.agent).get(input.agent);
  const globalBelts = agentIndex?.global.belts ?? new Set<string>();
  const globalOrdered = agentIndex?.global.ordered ?? [];

  const projects: PinCoverageProjectResult[] = [];
  const beltProjects = new Map<string, string[]>();
  const beltExplicitProjects = new Map<string, string[]>();

  for (const project of input.projects) {
    const projectIndex = agentIndex?.byProject.get(projectKey(project.path));
    const belts = mergeProjectBelts(globalOrdered, projectIndex?.ordered ?? []);
    projects.push({
      ...project,
      belts,
    });

    for (const belt of belts) {
      const names = beltProjects.get(belt) ?? [];
      names.push(project.name);
      beltProjects.set(belt, names);

      if (projectIndex?.belts.has(belt)) {
        const explicitNames = beltExplicitProjects.get(belt) ?? [];
        explicitNames.push(project.name);
        beltExplicitProjects.set(belt, explicitNames);
      }
    }
  }

  const shared: SharedPinCoverage[] = [];
  const onlySome: PartialPinCoverage[] = [];
  for (const [belt, names] of beltProjects) {
    if (names.length === projects.length) {
      const everySession = globalBelts.has(belt);
      const projectPins = beltExplicitProjects.get(belt) ?? [];
      shared.push({
        belt,
        source:
          everySession && projectPins.length > 0
            ? "every-session-and-project-pins"
            : everySession
              ? "every-session"
              : "project-pins",
        projectPins,
      });
    } else {
      onlySome.push({ belt, projects: names });
    }
  }

  return { emptySelection: false, projects, shared, onlySome };
}
