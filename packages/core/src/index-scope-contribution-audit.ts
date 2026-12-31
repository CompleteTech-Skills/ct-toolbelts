import type { IndexEntry } from "./index-entry.ts";

export type ScopeContributionAuditIndex = {
  getOutsideScope(scope: string, id: string): IndexEntry | undefined;
};

export type IndexScopeContributionAudit = {
  removedContributions: string[];
  disappearingEntries: string[];
  suppliedElsewhere: string[];
  newlyPresent: string[];
  changedVersions: string[];
  counts: {
    removedContributions: number;
    disappearingEntries: number;
    suppliedElsewhere: number;
    newlyPresent: number;
    changedVersions: number;
  };
};

export function auditIndexScopeContribution(input: {
  index: ScopeContributionAuditIndex;
  scope: string;
  priorScopeIds: readonly string[];
  currentEntries: readonly IndexEntry[];
  incomingEntries: readonly IndexEntry[];
}): IndexScopeContributionAudit {
  const priorIds = new Set(input.priorScopeIds);
  const currentById = new Map(
    input.currentEntries.map((entry) => [entry.id, entry]),
  );
  const incomingById = new Map(
    input.incomingEntries.map((entry) => [entry.id, entry]),
  );
  const removedContributions = [...priorIds]
    .filter((id) => !incomingById.has(id))
    .sort();
  const disappearingEntries: string[] = [];
  const suppliedElsewhere: string[] = [];

  for (const id of removedContributions) {
    if (input.index.getOutsideScope(input.scope, id))
      suppliedElsewhere.push(id);
    else disappearingEntries.push(id);
  }

  const newlyPresent = [...incomingById.keys()]
    .filter(
      (id) =>
        !priorIds.has(id) && !input.index.getOutsideScope(input.scope, id),
    )
    .sort();
  const changedVersions = [...incomingById]
    .filter(([id, incoming]) => {
      const current = currentById.get(id);
      return current !== undefined && current.version !== incoming.version;
    })
    .map(([id]) => id)
    .sort();

  return {
    removedContributions,
    disappearingEntries,
    suppliedElsewhere,
    newlyPresent,
    changedVersions,
    counts: {
      removedContributions: removedContributions.length,
      disappearingEntries: disappearingEntries.length,
      suppliedElsewhere: suppliedElsewhere.length,
      newlyPresent: newlyPresent.length,
      changedVersions: changedVersions.length,
    },
  };
}
