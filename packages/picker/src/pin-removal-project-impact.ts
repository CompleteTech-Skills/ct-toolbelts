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

function sameProject(left: string, right: string): boolean {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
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

function coverageSource(
  pins: readonly SavedPin[],
  agent: PinAgent,
  belt: string,
  project: string,
): SharedPinCoverage["source"] | null {
  const everySession = pins.some(
    (pin) => pin.agent === agent && pin.belt === belt && pin.project === null,
  );
  const projectPin = pins.some(
    (pin) =>
      pin.agent === agent &&
      pin.belt === belt &&
      pin.project !== null &&
      sameProject(pin.project, project),
  );
  if (everySession && projectPin) return "every-session-and-project-pins";
  if (everySession) return "every-session";
  if (projectPin) return "project-pins";
  return null;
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

  const beforeByAgent = new Map();
  const afterByAgent = new Map();
  for (const agent of request.agents) {
    beforeByAgent.set(
      agent,
      await comparePinCoverageAcrossProjects({
        store: beforeStore,
        agent,
        projects: request.projects,
      }),
    );
    afterByAgent.set(
      agent,
      await comparePinCoverageAcrossProjects({
        store: afterStore,
        agent,
        projects: request.projects,
      }),
    );
  }

  const agents: PinRemovalAgentImpact[] = request.agents.map((agent) => {
    const before = beforeByAgent.get(agent);
    const after = afterByAgent.get(agent);
    return {
      agent,
      projects: request.projects.map((project) => {
        const beforeProject = before.projects.find(
          (entry: PinCoverageProject & { belts: string[] }) =>
            sameProject(entry.path, project.path),
        );
        const afterProject = after.projects.find(
          (entry: PinCoverageProject & { belts: string[] }) =>
            sameProject(entry.path, project.path),
        );
        const beforeProjectPin = originalPins.some(
          (pin) =>
            pin.agent === agent &&
            pin.belt === request.belt &&
            pin.project !== null &&
            sameProject(pin.project, project.path),
        );
        const afterProjectPin = afterPins.some(
          (pin) =>
            pin.agent === agent &&
            pin.belt === request.belt &&
            pin.project !== null &&
            sameProject(pin.project, project.path),
        );
        return {
          ...project,
          before: beforeProject?.belts.includes(request.belt) ?? false,
          after: afterProject?.belts.includes(request.belt) ?? false,
          beforeSource: coverageSource(
            originalPins,
            agent,
            request.belt,
            project.path,
          ),
          afterSource: coverageSource(
            afterPins,
            agent,
            request.belt,
            project.path,
          ),
          beforeProjectPin,
          afterProjectPin,
        };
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
      const project = request.projects.find(
        (candidate) => candidate.name === name,
      );
      if (!project) throw new RangeError(`Unknown project: ${name}`);
      return {
        project: { ...project },
        removalPreview,
        byAgent: request.agents.map((agent) => {
          const impact = agents.find((entry) => entry.agent === agent)!;
          const projectImpact = impact.projects.find((entry) =>
            sameProject(entry.path, project.path),
          )!;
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
