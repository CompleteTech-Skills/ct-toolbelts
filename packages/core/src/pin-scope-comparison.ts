import { isAbsolute, resolve } from "node:path";
import type { PinAgent, SavedPin } from "./pin-store.ts";

export type PinScope = { project: string | null };

export type ComparedPinnedBelt = {
  belt: string;
  scopes: PinScope[];
};

export type CommonPinnedBelt = {
  belt: string;
  leftScopes: PinScope[];
  rightScopes: PinScope[];
};

export type PinScopeComparison = {
  common: CommonPinnedBelt[];
  leftOnly: ComparedPinnedBelt[];
  rightOnly: ComparedPinnedBelt[];
};

function normalizeProject(project: string | null): string | null {
  if (project === null) return null;
  if (
    typeof project !== "string" ||
    project.includes("\0") ||
    !isAbsolute(project)
  ) {
    throw new TypeError("project must be null or an absolute path");
  }
  return resolve(project);
}

function sameProject(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function effectiveSelection(
  pins: readonly SavedPin[],
  agent: PinAgent,
  project: string | null,
): Map<string, PinScope[]> {
  const selected = normalizeProject(project);
  const result = new Map<string, PinScope[]>();
  for (const pin of pins) {
    if (pin.agent !== agent) continue;
    const pinProject = normalizeProject(pin.project);
    if (pinProject !== null && !sameProject(pinProject, selected)) continue;

    const scopes = result.get(pin.belt) ?? [];
    if (!scopes.some((scope) => sameProject(scope.project, pinProject))) {
      scopes.push({ project: pinProject });
    }
    result.set(pin.belt, scopes);
  }
  return result;
}

export function comparePinnedBeltScopes(
  pins: readonly SavedPin[],
  agent: PinAgent,
  leftProject: string | null,
  rightProject: string | null,
): PinScopeComparison {
  const left = effectiveSelection(pins, agent, leftProject);
  const right = effectiveSelection(pins, agent, rightProject);
  const common: CommonPinnedBelt[] = [];
  const leftOnly: ComparedPinnedBelt[] = [];
  const rightOnly: ComparedPinnedBelt[] = [];

  for (const [belt, scopes] of left) {
    const rightScopes = right.get(belt);
    if (rightScopes === undefined) {
      leftOnly.push({ belt, scopes });
    } else {
      common.push({ belt, leftScopes: scopes, rightScopes });
    }
  }
  for (const [belt, scopes] of right) {
    if (!left.has(belt)) rightOnly.push({ belt, scopes });
  }

  return { common, leftOnly, rightOnly };
}
