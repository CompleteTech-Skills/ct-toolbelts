import { resolve } from "node:path";
import type { PinAgent, PinStore, SavedPin } from "../../core/src/pin-store.ts";

export type PinCoverageProject = {
  name: string;
  path: string;
};

export type PinCoverageInput = {
  store: Pick<PinStore, "forSession" | "list">;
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

function sameProject(left: string, right: string): boolean {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function hasPinForProject(
  pins: readonly SavedPin[],
  agent: PinAgent,
  belt: string,
  project: string,
): boolean {
  return pins.some(
    (pin) =>
      pin.agent === agent &&
      pin.belt === belt &&
      pin.project !== null &&
      sameProject(pin.project, project),
  );
}

/** Compare effective pinned belts for named projects without changing the store. */
export async function comparePinCoverageAcrossProjects(
  input: PinCoverageInput,
): Promise<PinCoverageResult> {
  const projects: PinCoverageProjectResult[] = [];
  for (const project of input.projects) {
    projects.push({
      ...project,
      belts: await input.store.forSession(input.agent, project.path),
    });
  }

  if (projects.length === 0) {
    return { emptySelection: true, projects, shared: [], onlySome: [] };
  }

  const pins = await input.store.list();
  const beltProjects = new Map<string, string[]>();
  for (const project of projects) {
    for (const belt of project.belts) {
      const names = beltProjects.get(belt) ?? [];
      names.push(project.name);
      beltProjects.set(belt, names);
    }
  }

  const shared: SharedPinCoverage[] = [];
  const onlySome: PartialPinCoverage[] = [];
  for (const [belt, names] of beltProjects) {
    if (names.length === projects.length) {
      const everySession = pins.some(
        (pin) =>
          pin.agent === input.agent &&
          pin.belt === belt &&
          pin.project === null,
      );
      const projectPins = projects
        .filter((project) =>
          hasPinForProject(pins, input.agent, belt, project.path),
        )
        .map((project) => project.name);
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
