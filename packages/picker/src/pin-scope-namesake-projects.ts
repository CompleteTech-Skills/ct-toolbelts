import { resolve } from "node:path";
import type { PinAgent, SavedPin } from "../../core/src/pin-store.ts";
import {
  previewPinEffectiveScope,
  type PinEffectiveScopePreview,
} from "./pin-effective-scope.ts";
import {
  presentPinProjectLabels,
  type PinProjectLabelRow,
} from "./pin-project-label-disambiguation.ts";

export type PinScopeIdentity = {
  agent: PinAgent;
  project: string | null;
  scopeKind: "every-session" | "project";
};

export type PinScopeNamesakeReviewInput = {
  pins: readonly SavedPin[];
  agent: PinAgent;
  project: string | null;
  removing: SavedPin;
};

export type PinScopeNamesakeTarget = {
  pin: SavedPin;
  identity: PinScopeIdentity;
  agent: PinAgent;
  belt: string;
  scopeLabel: string;
  fullProjectPath: string | null;
  presentInSuppliedPins: boolean;
};

export type PinScopeNamesakeSession = {
  identity: PinScopeIdentity;
  agent: PinAgent;
  project: string | null;
  scopeKind: "every-session" | "project";
  scopeLabel: string;
};

export type PinScopeNamesakeEverySessionCoverage = {
  kind: "every-session";
  project: null;
  scopeLabel: "every session";
};

export type PinScopeNamesakeRemainingProject = {
  kind: "project";
  identity: PinScopeIdentity;
  agent: PinAgent;
  project: string;
  fullProjectPath: string;
  scopeLabel: string;
  labelAfterRemoval: string;
};

export type PinScopeNamesakeBeltReview = {
  belt: string;
  remainsPinned: boolean;
  remainingEverySession: boolean;
  everySessionCoverage: PinScopeNamesakeEverySessionCoverage | null;
  remainingProjectScopes: PinScopeNamesakeRemainingProject[];
};

export type PinScopeLabelChange = {
  pin: SavedPin;
  identity: PinScopeIdentity;
  agent: PinAgent;
  belt: string;
  fullProjectPath: string;
  previousLabel: string;
  nextLabel: string;
};

export type PinScopeNamesakeAgentRow = {
  pin: SavedPin;
  identity: PinScopeIdentity;
  agent: PinAgent;
  belt: string;
  scopeLabel: string;
  labelAfterRemoval: string;
  fullProjectPath: string | null;
};

export type PinScopeNamesakeReview = {
  target: PinScopeNamesakeTarget;
  session: PinScopeNamesakeSession;
  preview: PinEffectiveScopePreview;
  beforeLabels: PinProjectLabelRow[];
  afterLabels: PinProjectLabelRow[];
  belts: PinScopeNamesakeBeltReview[];
  labelChanges: PinScopeLabelChange[];
  unaffectedAgents: PinScopeNamesakeAgentRow[];
};

function normalizeProject(project: string | null): string | null {
  return project === null ? null : resolve(project);
}

function projectKey(project: string): string {
  const resolved = resolve(project);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function sameProject(left: string | null, right: string | null): boolean {
  if (left === null || right === null) return left === right;
  return projectKey(left) === projectKey(right);
}

function samePin(left: SavedPin, right: SavedPin): boolean {
  return (
    left.belt === right.belt &&
    left.agent === right.agent &&
    sameProject(left.project, right.project)
  );
}

function buildIdentity(
  agent: PinAgent,
  project: string | null,
): PinScopeIdentity {
  const normalized = normalizeProject(project);
  return {
    agent,
    project: normalized,
    scopeKind: normalized === null ? "every-session" : "project",
  };
}

function projectLabelMap(
  rows: readonly PinProjectLabelRow[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const row of rows) {
    if (row.fullProjectPath !== null) {
      map.set(projectKey(row.fullProjectPath), row.scopeLabel);
    }
  }
  return map;
}

function pinIdentityKey(pin: SavedPin): string {
  const normalized = normalizeProject(pin.project);
  return JSON.stringify([
    pin.agent,
    pin.belt,
    normalized === null ? null : projectKey(normalized),
  ]);
}

function labelForProject(
  project: string | null,
  labels: ReadonlyMap<string, string>,
): string {
  if (project === null) return "every session";
  const resolved = resolve(project);
  return labels.get(projectKey(resolved)) ?? `project: ${resolved}`;
}

/**
 * Combine shortest distinct project labels with an effective-scope preview
 * for removing one pin. Uses supplied settings only and never writes pins.
 */
export async function reviewPinScopeNamesakeRemoval(
  input: PinScopeNamesakeReviewInput,
): Promise<PinScopeNamesakeReview> {
  const agent = input.agent;
  const project = input.project;
  const removing: SavedPin = {
    belt: input.removing.belt,
    agent: input.removing.agent,
    project: input.removing.project,
  };
  const pins: SavedPin[] = input.pins.map((pin) => ({
    belt: pin.belt,
    agent: pin.agent,
    project: pin.project,
  }));

  const preview = await previewPinEffectiveScope({
    pins,
    agent,
    project,
    removing,
  });

  const beforeLabels = presentPinProjectLabels(pins);
  const remainingPins = pins.filter((pin) => !samePin(pin, removing));
  const afterLabels = presentPinProjectLabels(remainingPins);

  const beforeProjectLabels = projectLabelMap(beforeLabels);
  const afterProjectLabels = projectLabelMap(afterLabels);

  const beforeByPin = new Map<string, PinProjectLabelRow>();
  for (const row of beforeLabels) {
    const key = pinIdentityKey(row.pin);
    if (!beforeByPin.has(key)) beforeByPin.set(key, row);
  }

  const normalizedRemoving: SavedPin = {
    belt: removing.belt,
    agent: removing.agent,
    project: normalizeProject(removing.project),
  };
  const presentInSuppliedPins = pins.some((pin) =>
    samePin(pin, normalizedRemoving),
  );
  const target: PinScopeNamesakeTarget = {
    pin: normalizedRemoving,
    identity: buildIdentity(
      normalizedRemoving.agent,
      normalizedRemoving.project,
    ),
    agent: normalizedRemoving.agent,
    belt: normalizedRemoving.belt,
    scopeLabel: labelForProject(
      normalizedRemoving.project,
      beforeProjectLabels,
    ),
    fullProjectPath: normalizedRemoving.project,
    presentInSuppliedPins,
  };

  const sessionProject = normalizeProject(project);
  const session: PinScopeNamesakeSession = {
    identity: buildIdentity(agent, sessionProject),
    agent,
    project: sessionProject,
    scopeKind: sessionProject === null ? "every-session" : "project",
    scopeLabel: labelForProject(sessionProject, beforeProjectLabels),
  };

  const belts: PinScopeNamesakeBeltReview[] = preview.belts.map((entry) => {
    const hasEverySession = entry.remainingScopes.some(
      (scope) => scope.kind === "every-session",
    );
    const everySessionCoverage: PinScopeNamesakeEverySessionCoverage | null =
      hasEverySession
        ? {
            kind: "every-session",
            project: null,
            scopeLabel: "every session",
          }
        : null;
    const remainingProjectScopes: PinScopeNamesakeRemainingProject[] =
      entry.remainingScopes
        .filter((scope) => scope.kind === "project")
        .map((scope) => {
          const resolved = resolve(scope.project);
          return {
            kind: "project",
            identity: buildIdentity(agent, resolved),
            agent,
            project: resolved,
            fullProjectPath: resolved,
            scopeLabel: labelForProject(resolved, beforeProjectLabels),
            labelAfterRemoval: labelForProject(resolved, afterProjectLabels),
          };
        });
    return {
      belt: entry.belt,
      remainsPinned: entry.remainsPinned,
      remainingEverySession: hasEverySession,
      everySessionCoverage,
      remainingProjectScopes,
    };
  });

  const labelChanges: PinScopeLabelChange[] = [];
  for (const row of afterLabels) {
    if (row.fullProjectPath === null) continue;
    const previous = beforeByPin.get(pinIdentityKey(row.pin));
    if (!previous || previous.scopeLabel === row.scopeLabel) continue;
    labelChanges.push({
      pin: { ...row.pin, project: row.fullProjectPath },
      identity: buildIdentity(row.agent, row.fullProjectPath),
      agent: row.agent,
      belt: row.belt,
      fullProjectPath: row.fullProjectPath,
      previousLabel: previous.scopeLabel,
      nextLabel: row.scopeLabel,
    });
  }

  const unaffectedAgents: PinScopeNamesakeAgentRow[] =
    preview.unaffectedAgents.map((pin) => {
      const resolved = normalizeProject(pin.project);
      return {
        pin: { ...pin, project: resolved },
        identity: buildIdentity(pin.agent, resolved),
        agent: pin.agent,
        belt: pin.belt,
        scopeLabel: labelForProject(resolved, beforeProjectLabels),
        labelAfterRemoval: labelForProject(resolved, afterProjectLabels),
        fullProjectPath: resolved,
      };
    });

  return {
    target,
    session,
    preview,
    beforeLabels,
    afterLabels,
    belts,
    labelChanges,
    unaffectedAgents,
  };
}
