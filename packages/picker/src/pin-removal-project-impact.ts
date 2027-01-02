import { isAbsolute, resolve } from "node:path";
import {
  openPinStore,
  type PinAgent,
  type PinStore,
  type SavedPin,
} from "../../core/src/pin-store.ts";
import {
  comparePinCoverageAcrossProjects,
  type PinCoverageProject,
  type PinCoverageResult,
  type SharedPinCoverage,
} from "./pin-coverage-project-intersection.ts";
import {
  pinSessionComparisonGrid,
  type PinComparisonProject,
} from "./pin-session-comparison-grid.ts";
import {
  previewPinRemovalSequence,
  type PinRemovalSequencePreview,
} from "./pin-removal-sequence-preview.ts";
import type { PickerView } from "./picker-view.ts";

export type PinRemovalProjectImpactInput = {
  store: Pick<PinStore, "list">;
  belt: string;
  agents: readonly PinAgent[];
  projects: readonly PinCoverageProject[];
  removals: readonly SavedPin[];
};

export type PinRemovalProjectCoverage = {
  name: string;
  path: string;
  before: boolean;
  after: boolean;
  beforeSource: SharedPinCoverage["source"] | null;
  afterSource: SharedPinCoverage["source"] | null;
  beforeProjectPin: boolean;
  afterProjectPin: boolean;
};

export type PinRemovalAgentImpact = {
  agent: PinAgent;
  projects: PinRemovalProjectCoverage[];
};

export type PinRemovalProjectInspection = {
  project: PinCoverageProject;
  removalPreview: PinRemovalSequencePreview;
  byAgent: Array<{
    agent: PinAgent;
    before: boolean;
    after: boolean;
    beforeSource: SharedPinCoverage["source"] | null;
    afterSource: SharedPinCoverage["source"] | null;
  }>;
  returnToProposedRemovals(): PinRemovalSequencePreview;
};

export type PinRemovalProjectImpact = {
  removalPreview: PinRemovalSequencePreview;
  agents: PinRemovalAgentImpact[];
  sessionGrid: { before: PickerView; after: PickerView };
  inspectProject(name: string): PinRemovalProjectInspection;
  reverseRemoval(selection: SavedPin): Promise<PinRemovalProjectImpact>;
};

const validAgents: readonly PinAgent[] = [
  "claude-code",
  "codex",
  "antigravity",
  "pi",
];

function projectKey(path: string): string {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function sameProject(left: string, right: string): boolean {
  return projectKey(left) === projectKey(right);
}

function samePin(left: SavedPin, right: SavedPin): boolean {
  return (
    left.belt === right.belt &&
    left.agent === right.agent &&
    (left.project === null || right.project === null
      ? left.project === right.project
      : sameProject(left.project, right.project))
  );
}

function storeFrom(pins: readonly SavedPin[]): PinStore {
  let serialized = JSON.stringify({ format: 1, pins });
  return openPinStore({
    async read() {
      return serialized;
    },
    async replace(next) {
      serialized = next;
    },
  });
}

type BeltPinCoverage = {
  everySession: boolean;
  projectKeys: Set<string>;
};

function indexBeltCoverage(
  pins: readonly SavedPin[],
  belt: string,
): Map<PinAgent, BeltPinCoverage> {
  const byAgent = new Map<PinAgent, BeltPinCoverage>();
  for (const pin of pins) {
    if (pin.belt !== belt) continue;
    let coverage = byAgent.get(pin.agent);
    if (!coverage) {
      coverage = { everySession: false, projectKeys: new Set() };
      byAgent.set(pin.agent, coverage);
    }
    if (pin.project === null) {
      coverage.everySession = true;
    } else {
      coverage.projectKeys.add(projectKey(pin.project));
    }
  }
  return byAgent;
}

function sourceFromCoverage(
  everySession: boolean,
  projectPin: boolean,
): SharedPinCoverage["source"] | null {
  if (everySession && projectPin) return "every-session-and-project-pins";
  if (everySession) return "every-session";
  if (projectPin) return "project-pins";
  return null;
}

function indexBeltProjects(
  report: PinCoverageResult,
  belt: string,
): Set<string> {
  const covered = new Set<string>();
  for (const entry of report.projects) {
    if (entry.belts.includes(belt)) {
      covered.add(projectKey(entry.path));
    }
  }
  return covered;
}

/** Combine removal, project intersection, and session grid previews without writing settings. */
export async function previewPinRemovalProjectImpact(
  input: PinRemovalProjectImpactInput,
): Promise<PinRemovalProjectImpact> {
  if (
    input === null ||
    typeof input !== "object" ||
    typeof input.belt !== "string" ||
    !Array.isArray(input.agents) ||
    input.agents.length === 0 ||
    new Set(input.agents).size !== input.agents.length ||
    input.agents.some((agent) => !validAgents.includes(agent)) ||
    !Array.isArray(input.projects) ||
    input.projects.some(
      (project) =>
        !project ||
        typeof project.name !== "string" ||
        project.name.length === 0 ||
        typeof project.path !== "string" ||
        !isAbsolute(project.path) ||
        project.path.includes("\0"),
    ) ||
    new Set(input.projects.map(({ name }) => name)).size !==
      input.projects.length ||
    !Array.isArray(input.removals) ||
    input.removals.some((pin) => pin.belt !== input.belt)
  ) {
    throw new TypeError("Pin removal project impact input is invalid");
  }

  const request = {
    store: input.store,
    belt: input.belt,
    agents: [...input.agents],
    projects: input.projects.map(({ name, path }) => ({ name, path })),
    removals: input.removals.map(({ belt, agent, project }) => ({
      belt,
      agent,
      project,
    })),
  };

  const originalPins = await request.store.list();
  const remainingPins = originalPins.map((pin) => ({ ...pin }));
  const afterStore = storeFrom(remainingPins);
  for (const removal of request.removals) await afterStore.unpin(removal);
  const afterPins = await afterStore.list();

  const beforeStore = storeFrom(originalPins);
  const previewInput = {
    belt: request.belt,
    agents: request.agents,
    projects: request.projects.map(({ path }) => path),
    removals: request.removals,
  };
  const removalPreview = await previewPinRemovalSequence({
    store: beforeStore,
    ...previewInput,
  });

  const beforeCoverage = indexBeltCoverage(originalPins, request.belt);
  const afterCoverage = indexBeltCoverage(afterPins, request.belt);
  const beforeByAgent = new Map<PinAgent, Set<string>>();
  const afterByAgent = new Map<PinAgent, Set<string>>();
  for (const agent of request.agents) {
    const beforeReport = await comparePinCoverageAcrossProjects({
      store: beforeStore,
      agent,
      projects: request.projects,
    });
    const afterReport = await comparePinCoverageAcrossProjects({
      store: afterStore,
      agent,
      projects: request.projects,
    });
    beforeByAgent.set(agent, indexBeltProjects(beforeReport, request.belt));
    afterByAgent.set(agent, indexBeltProjects(afterReport, request.belt));
  }

  const projectByName = new Map<string, PinCoverageProject>();
  const projectKeyByName = new Map<string, string>();
  for (const project of request.projects) {
    projectByName.set(project.name, project);
    projectKeyByName.set(project.name, projectKey(project.path));
  }

  const lookupByAgent = new Map<
    PinAgent,
    Map<string, PinRemovalProjectCoverage>
  >();
  const agents: PinRemovalAgentImpact[] = request.agents.map((agent) => {
    const beforeCovered = beforeByAgent.get(agent)!;
    const afterCovered = afterByAgent.get(agent)!;
    const beforeAgentPins = beforeCoverage.get(agent);
    const afterAgentPins = afterCoverage.get(agent);
    const byProject = new Map<string, PinRemovalProjectCoverage>();
    lookupByAgent.set(agent, byProject);
    return {
      agent,
      projects: request.projects.map((project) => {
        const key = projectKeyByName.get(project.name)!;
        const beforeProjectPin = beforeAgentPins?.projectKeys.has(key) ?? false;
        const afterProjectPin = afterAgentPins?.projectKeys.has(key) ?? false;
        const entry: PinRemovalProjectCoverage = {
          ...project,
          before: beforeCovered.has(key),
          after: afterCovered.has(key),
          beforeSource: sourceFromCoverage(
            beforeAgentPins?.everySession ?? false,
            beforeProjectPin,
          ),
          afterSource: sourceFromCoverage(
            afterAgentPins?.everySession ?? false,
            afterProjectPin,
          ),
          beforeProjectPin,
          afterProjectPin,
        };
        if (!byProject.has(key)) byProject.set(key, entry);
        return entry;
      }),
    };
  });

  const gridProjects: PinComparisonProject[] = request.projects.map(
    (project) => ({
      label: project.name,
      path: project.path,
    }),
  );
  const sessionGrid = {
    before: await pinSessionComparisonGrid(beforeStore, {
      belt: request.belt,
      agents: request.agents,
      projects: gridProjects,
    }),
    after: await pinSessionComparisonGrid(afterStore, {
      belt: request.belt,
      agents: request.agents,
      projects: gridProjects,
    }),
  };

  const result: PinRemovalProjectImpact = {
    removalPreview,
    agents,
    sessionGrid,
    inspectProject(name) {
      const project = projectByName.get(name);
      if (!project) throw new RangeError(`Unknown project: ${name}`);
      const key = projectKeyByName.get(name)!;
      return {
        project: { ...project },
        removalPreview,
        byAgent: request.agents.map((agent) => {
          const projectImpact = lookupByAgent.get(agent)!.get(key)!;
          return {
            agent,
            before: projectImpact.before,
            after: projectImpact.after,
            beforeSource: projectImpact.beforeSource,
            afterSource: projectImpact.afterSource,
          };
        }),
        returnToProposedRemovals: () => removalPreview,
      };
    },
    async reverseRemoval(selection) {
      const index = request.removals.findIndex((pin) =>
        samePin(pin, selection),
      );
      if (index < 0)
        throw new RangeError("Removal is not in the proposed sequence");
      const removals = [...request.removals];
      removals.splice(index, 1);
      return previewPinRemovalProjectImpact({ ...request, removals });
    },
  };
  return result;
}
