import { basename, isAbsolute, resolve } from "node:path";
import {
  openPinStore,
  type PinAgent,
  type PinStore,
  type SavedPin,
} from "../../core/src/pin-store.ts";
import {
  createPinProjectDirectory,
  type PinProjectDirectory,
} from "./pin-project-directory.ts";
import {
  previewPinRemovalSequence,
  type PinRemovalFinalCoverage,
  type PinRemovalSequencePreview,
} from "./pin-removal-sequence-preview.ts";

const VALID_AGENTS: readonly PinAgent[] = [
  "claude-code",
  "codex",
  "antigravity",
  "pi",
];

export type PinLibraryStatus = "present" | "missing" | "unknown";

export type PinCoverageKind =
  "project-and-every-session" | "every-session" | "project" | "none";

export type PinRemovalProjectWalkthroughInput = {
  store: Pick<PinStore, "list">;
  belt: string;
  agents: readonly PinAgent[];
  projects: readonly string[];
  removals: readonly SavedPin[];
  libraryBelts?: readonly string[];
  signal?: AbortSignal;
};

export type PinRemovalProjectAgentStatus = {
  agent: PinAgent;
  project: string;
  available: boolean;
  initiallyAvailable: boolean;
  firstMissingStep: number | null;
  lostAtThisStep: boolean;
  coveredBy: PinCoverageKind;
  explanation: string;
  suppliedBy: SavedPin[];
  libraryStatus: PinLibraryStatus;
  isMissingLibraryEntry: boolean;
};

export type PinRemovalProjectEntry = {
  project: string;
  basename: string;
  agents: PinRemovalProjectAgentStatus[];
};

export type PinRemovalEverySessionStatus = {
  agent: PinAgent;
  project: null;
  available: boolean;
  initiallyAvailable: boolean;
  firstMissingStep: number | null;
  lostAtThisStep: boolean;
  coveredBy: "every-session" | "none";
  explanation: string;
  suppliedBy: SavedPin[];
  libraryStatus: PinLibraryStatus;
  isMissingLibraryEntry: boolean;
};

export type PinRemovalWalkthroughStepView = {
  step: number;
  selection: SavedPin | null;
  removed: boolean;
  redundant: boolean;
  lostSessions: Array<{ agent: PinAgent; project: string | null }>;
  directory: PinProjectDirectory;
  projects: PinRemovalProjectEntry[];
  everySession: PinRemovalEverySessionStatus[];
  warnings: string[];
};

export type PinRemovalProjectInspection = {
  project: string;
  basename: string;
  current: PinRemovalProjectEntry;
  history: Array<{
    step: number;
    selection: SavedPin | null;
    agents: PinRemovalProjectAgentStatus[];
  }>;
  warnings: string[];
};

export type PinRemovalProjectWalkthrough = {
  readonly belt: string;
  readonly agents: PinAgent[];
  readonly projects: string[];
  readonly removals: SavedPin[];
  readonly stepCount: number;
  readonly currentStep: number;
  readonly cancelled: boolean;
  readonly libraryStatus: PinLibraryStatus;
  readonly warnings: string[];
  readonly preview: PinRemovalSequencePreview;
  readonly finalCoverage: PinRemovalFinalCoverage[];
  stepView(step?: number): PinRemovalWalkthroughStepView;
  listProjects(step?: number): PinRemovalProjectEntry[];
  inspectProject(
    projectPath: string,
    step?: number,
  ): PinRemovalProjectInspection;
  stepForward(): PinRemovalWalkthroughStepView;
  stepBack(): PinRemovalWalkthroughStepView;
  goToStep(step: number): PinRemovalWalkthroughStepView;
  reorder(
    nextRemovals: readonly SavedPin[],
    options?: { step?: number; signal?: AbortSignal },
  ): Promise<PinRemovalProjectWalkthrough>;
  cancel(): void;
};

function abortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  const error = new Error(
    typeof signal?.reason === "string"
      ? signal.reason
      : "Pin removal project walkthrough was cancelled",
  );
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw abortError(signal);
  }
}

function normalizeProjectKey(projectPath: string): string {
  const resolved = resolve(projectPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function sameProject(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return normalizeProjectKey(a) === normalizeProjectKey(b);
}

function clonePin(pin: SavedPin): SavedPin {
  return { belt: pin.belt, agent: pin.agent, project: pin.project };
}

function cloneDirectory(directory: PinProjectDirectory): PinProjectDirectory {
  return {
    projects: directory.projects.map((group) => ({
      scope: { ...group.scope },
      agents: group.agents.map((entry) => ({
        agent: entry.agent,
        belts: [...entry.belts],
      })),
    })),
    everySession: directory.everySession.map((entry) => ({
      agent: entry.agent,
      belts: [...entry.belts],
    })),
  };
}

function clonePreview(
  preview: PinRemovalSequencePreview,
): PinRemovalSequencePreview {
  return {
    sessions: preview.sessions.map((session) => ({
      agent: session.agent,
      project: session.project,
      initiallyAvailable: session.initiallyAvailable,
      firstMissingStep: session.firstMissingStep,
      steps: session.steps.map((step) => ({
        step: step.step,
        available: step.available,
        suppliedBy: step.suppliedBy.map(clonePin),
      })),
    })),
    steps: preview.steps.map((step) => ({
      step: step.step,
      selection: clonePin(step.selection),
      removed: step.removed,
      redundant: step.redundant,
      lostSessions: step.lostSessions.map((entry) => ({ ...entry })),
    })),
    finalCoverage: preview.finalCoverage.map((coverage) => ({
      agent: coverage.agent,
      project: coverage.project,
      belts: [...coverage.belts],
    })),
  };
}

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

function isValidAgent(value: unknown): value is PinAgent {
  return typeof value === "string" && VALID_AGENTS.includes(value as PinAgent);
}

function validatePin(pin: unknown, expectedBelt: string): SavedPin {
  if (pin === null || typeof pin !== "object") {
    throw new TypeError("Every removal pin must be an object");
  }
  const candidate = pin as Record<string, unknown>;
  if (candidate.belt !== expectedBelt) {
    throw new TypeError("Every selected pin must match the walkthrough belt");
  }
  if (!isValidAgent(candidate.agent)) {
    throw new TypeError("Every removal pin must name a valid agent");
  }
  if (candidate.project !== null) {
    if (
      typeof candidate.project !== "string" ||
      candidate.project.includes("\0") ||
      !isAbsolute(candidate.project)
    ) {
      throw new TypeError("Pin project must be null or an absolute path");
    }
  }
  return {
    belt: candidate.belt,
    agent: candidate.agent,
    project:
      candidate.project === null ? null : resolve(candidate.project as string),
  };
}

function deduplicateProjects(projects: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const project of projects) {
    if (
      typeof project !== "string" ||
      project.includes("\0") ||
      !isAbsolute(project)
    ) {
      throw new TypeError("Every project must be an absolute path");
    }
    const resolved = resolve(project);
    const key = normalizeProjectKey(resolved);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(resolved);
    }
  }
  return result;
}

function explainProjectCoverage(
  suppliedBy: readonly SavedPin[],
  agent: PinAgent,
): { coveredBy: PinCoverageKind; explanation: string } {
  const hasEverySession = suppliedBy.some((pin) => pin.project === null);
  const hasProject = suppliedBy.some((pin) => pin.project !== null);
  if (hasEverySession && hasProject) {
    return {
      coveredBy: "project-and-every-session",
      explanation: `Still covered for ${agent} by both a project pin and an every-session pin.`,
    };
  }
  if (hasEverySession) {
    return {
      coveredBy: "every-session",
      explanation: `Still covered for ${agent} by an every-session pin.`,
    };
  }
  if (hasProject) {
    return {
      coveredBy: "project",
      explanation: `Covered for ${agent} by a project pin.`,
    };
  }
  return {
    coveredBy: "none",
    explanation: `No applicable pin remains for ${agent}.`,
  };
}

function explainEverySessionCoverage(
  suppliedBy: readonly SavedPin[],
  agent: PinAgent,
): { coveredBy: "every-session" | "none"; explanation: string } {
  if (suppliedBy.some((pin) => pin.project === null)) {
    return {
      coveredBy: "every-session",
      explanation: `Covered for ${agent} by an every-session pin.`,
    };
  }
  return {
    coveredBy: "none",
    explanation: `No every-session pin remains for ${agent}.`,
  };
}

function buildLibraryStatus(
  belt: string,
  libraryBelts?: readonly string[],
): { status: PinLibraryStatus; warnings: string[] } {
  if (libraryBelts === undefined) {
    return { status: "unknown", warnings: [] };
  }
  if (!Array.isArray(libraryBelts)) {
    throw new TypeError("libraryBelts must be an array when provided");
  }
  if (libraryBelts.some((entry) => typeof entry !== "string")) {
    throw new TypeError("Every library belt entry must be a string");
  }
  if (libraryBelts.includes(belt)) {
    return { status: "present", warnings: [] };
  }
  return {
    status: "missing",
    warnings: [`Belt "${belt}" is missing from the supplied library entries.`],
  };
}

function assertStepBounds(step: number, stepCount: number): void {
  if (!Number.isInteger(step) || step < 0 || step > stepCount) {
    throw new RangeError(
      `Step ${String(step)} is out of range (0 to ${stepCount})`,
    );
  }
}

async function buildWalkthroughFromSnapshot(params: {
  originalPins: readonly SavedPin[];
  belt: string;
  agents: readonly PinAgent[];
  projects: readonly string[];
  removals: readonly SavedPin[];
  libraryBelts?: readonly string[];
  initialStep: number;
  signal?: AbortSignal;
}): Promise<PinRemovalProjectWalkthrough> {
  const {
    originalPins,
    belt,
    agents,
    projects,
    removals,
    libraryBelts,
    initialStep,
    signal,
  } = params;

  throwIfAborted(signal);

  const { status: libraryStatus, warnings } = buildLibraryStatus(
    belt,
    libraryBelts,
  );
  const isMissingLibraryEntry = libraryStatus === "missing";

  const clonedOriginals = originalPins.map(clonePin);
  const clonedAgents = [...agents];
  const clonedProjects = [...projects];
  const clonedRemovals = removals.map(clonePin);
  const clonedLibrary =
    libraryBelts === undefined ? undefined : [...libraryBelts];

  const preview = await previewPinRemovalSequence({
    store: memoryStore(clonedOriginals),
    belt,
    agents: clonedAgents,
    projects: clonedProjects,
    removals: clonedRemovals,
  });

  throwIfAborted(signal);

  // Precompute the remaining pin directories at each step using createPinProjectDirectory.
  const directoryByStep: PinProjectDirectory[] = [];
  const stepStore = memoryStore(clonedOriginals);
  const agentSet = new Set<PinAgent>(clonedAgents);

  const filterForAgents = (pins: readonly SavedPin[]): SavedPin[] =>
    pins.filter((pin) => agentSet.has(pin.agent));

  directoryByStep.push(
    createPinProjectDirectory(filterForAgents(await stepStore.list())),
  );
  for (const removal of clonedRemovals) {
    throwIfAborted(signal);
    await stepStore.unpin(removal);
    directoryByStep.push(
      createPinProjectDirectory(filterForAgents(await stepStore.list())),
    );
  }

  let currentStep = initialStep;
  assertStepBounds(currentStep, clonedRemovals.length);
  let cancelled = false;

  const isCancelled = () => cancelled || Boolean(signal?.aborted);

  const ensureActive = () => {
    if (isCancelled()) {
      throw abortError(signal);
    }
  };

  const sessionFor = (agent: PinAgent, project: string | null) => {
    const found = preview.sessions.find(
      (session) =>
        session.agent === agent && sameProject(session.project, project),
    );
    if (!found) {
      throw new RangeError(`Missing preview session for ${agent}`);
    }
    return found;
  };

  const buildProjectEntries = (step: number): PinRemovalProjectEntry[] =>
    clonedProjects.map((projectPath) => ({
      project: projectPath,
      basename: basename(projectPath),
      agents: clonedAgents.map((agent) => {
        const session = sessionFor(agent, projectPath);
        const stepData = session.steps[step]!;
        const suppliedBy = stepData.suppliedBy.map(clonePin);
        const { coveredBy, explanation } = explainProjectCoverage(
          suppliedBy,
          agent,
        );
        return {
          agent,
          project: projectPath,
          available: stepData.available,
          initiallyAvailable: session.initiallyAvailable,
          firstMissingStep: session.firstMissingStep,
          lostAtThisStep: step > 0 && session.firstMissingStep === step,
          coveredBy,
          explanation,
          suppliedBy,
          libraryStatus,
          isMissingLibraryEntry,
        };
      }),
    }));

  const buildEverySessionEntries = (
    step: number,
  ): PinRemovalEverySessionStatus[] =>
    clonedAgents.map((agent) => {
      const session = sessionFor(agent, null);
      const stepData = session.steps[step]!;
      const suppliedBy = stepData.suppliedBy.map(clonePin);
      const { coveredBy, explanation } = explainEverySessionCoverage(
        suppliedBy,
        agent,
      );
      return {
        agent,
        project: null,
        available: stepData.available,
        initiallyAvailable: session.initiallyAvailable,
        firstMissingStep: session.firstMissingStep,
        lostAtThisStep: step > 0 && session.firstMissingStep === step,
        coveredBy,
        explanation,
        suppliedBy,
        libraryStatus,
        isMissingLibraryEntry,
      };
    });

  const stepView = (step = currentStep): PinRemovalWalkthroughStepView => {
    assertStepBounds(step, clonedRemovals.length);
    const stepMeta = step === 0 ? null : preview.steps[step - 1]!;
    return {
      step,
      selection: stepMeta === null ? null : clonePin(stepMeta.selection),
      removed: stepMeta === null ? false : stepMeta.removed,
      redundant: stepMeta === null ? false : stepMeta.redundant,
      lostSessions:
        stepMeta === null
          ? []
          : stepMeta.lostSessions.map((item) => ({ ...item })),
      directory: cloneDirectory(directoryByStep[step]!),
      projects: buildProjectEntries(step),
      everySession: buildEverySessionEntries(step),
      warnings: [...warnings],
    };
  };

  const listProjects = (step = currentStep): PinRemovalProjectEntry[] => {
    assertStepBounds(step, clonedRemovals.length);
    return buildProjectEntries(step);
  };

  const inspectProject = (
    projectPath: string,
    step = currentStep,
  ): PinRemovalProjectInspection => {
    if (
      typeof projectPath !== "string" ||
      projectPath.includes("\0") ||
      !isAbsolute(projectPath)
    ) {
      throw new TypeError("projectPath must be an absolute path");
    }
    assertStepBounds(step, clonedRemovals.length);
    const targetKey = normalizeProjectKey(projectPath);
    const exactProject = clonedProjects.find(
      (candidate) => normalizeProjectKey(candidate) === targetKey,
    );
    if (!exactProject) {
      throw new RangeError(`Unknown project: ${projectPath}`);
    }
    const current = buildProjectEntries(step).find(
      (entry) => normalizeProjectKey(entry.project) === targetKey,
    )!;
    const history = Array.from(
      { length: clonedRemovals.length + 1 },
      (_, index) => ({
        step: index,
        selection:
          index === 0 ? null : clonePin(preview.steps[index - 1]!.selection),
        agents: buildProjectEntries(index).find(
          (entry) => normalizeProjectKey(entry.project) === targetKey,
        )!.agents,
      }),
    );
    return {
      project: exactProject,
      basename: basename(exactProject),
      current,
      history,
      warnings: [...warnings],
    };
  };

  return {
    get belt() {
      return belt;
    },
    get agents() {
      return [...clonedAgents];
    },
    get projects() {
      return [...clonedProjects];
    },
    get removals() {
      return clonedRemovals.map(clonePin);
    },
    get stepCount() {
      return clonedRemovals.length;
    },
    get currentStep() {
      return currentStep;
    },
    get cancelled() {
      return isCancelled();
    },
    get libraryStatus() {
      return libraryStatus;
    },
    get warnings() {
      return [...warnings];
    },
    get preview() {
      return clonePreview(preview);
    },
    get finalCoverage() {
      return preview.finalCoverage.map((coverage) => ({
        agent: coverage.agent,
        project: coverage.project,
        belts: [...coverage.belts],
      }));
    },
    stepView,
    listProjects,
    inspectProject,
    stepForward() {
      ensureActive();
      if (currentStep < clonedRemovals.length) {
        currentStep += 1;
      }
      return stepView(currentStep);
    },
    stepBack() {
      ensureActive();
      if (currentStep > 0) {
        currentStep -= 1;
      }
      return stepView(currentStep);
    },
    goToStep(step) {
      ensureActive();
      assertStepBounds(step, clonedRemovals.length);
      currentStep = step;
      return stepView(currentStep);
    },
    async reorder(nextRemovals, options) {
      ensureActive();
      throwIfAborted(options?.signal);
      if (!Array.isArray(nextRemovals)) {
        throw new TypeError("nextRemovals must be an array");
      }
      const validated = nextRemovals.map((pin) => validatePin(pin, belt));
      const nextStep = options?.step ?? 0;
      return buildWalkthroughFromSnapshot({
        originalPins: clonedOriginals,
        belt,
        agents: clonedAgents,
        projects: clonedProjects,
        removals: validated,
        libraryBelts: clonedLibrary,
        initialStep: nextStep,
        signal: options?.signal ?? signal,
      });
    },
    cancel() {
      cancelled = true;
    },
  };
}

/**
 * Build a read-only, project-inspectable walkthrough combining
 * pin-project-directory and pin-removal-sequence-preview.
 */
export async function createPinRemovalProjectWalkthrough(
  input: PinRemovalProjectWalkthroughInput,
): Promise<PinRemovalProjectWalkthrough> {
  if (
    input === null ||
    typeof input !== "object" ||
    typeof input.belt !== "string" ||
    input.belt.length === 0 ||
    !Array.isArray(input.agents) ||
    input.agents.length === 0 ||
    new Set(input.agents).size !== input.agents.length ||
    input.agents.some((agent) => !isValidAgent(agent)) ||
    !Array.isArray(input.projects) ||
    !Array.isArray(input.removals)
  ) {
    throw new TypeError("Pin removal project walkthrough input is invalid");
  }

  throwIfAborted(input.signal);

  const projects = deduplicateProjects(input.projects);
  const removals = input.removals.map((pin) => validatePin(pin, input.belt));
  const originalPins = await input.store.list();

  throwIfAborted(input.signal);

  return buildWalkthroughFromSnapshot({
    originalPins,
    belt: input.belt,
    agents: input.agents,
    projects,
    removals,
    libraryBelts: input.libraryBelts,
    initialStep: 0,
    signal: input.signal,
  });
}
