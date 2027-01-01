import {
  compareCachedSkillFolderRevisions,
  compareCachedSkillFolderRevisionsDetailed,
  type CachedSkillFolderRevisionDiff,
  type DetailedCachedSkillFolderRevisionDiff,
  type IncompleteCachedSkillFolderRevisionDiff,
} from "./folder-offline-revision-diff.ts";
import type { SkillFolderIdentity } from "./skill-folder-cache.ts";

export type CompareCachedSkillFolderRevisionSequenceOptions = {
  identities: readonly SkillFolderIdentity[];
  cacheRoot: string;
};

export type FolderRevisionChangeType =
  "added" | "removed" | "byteChanged" | "executableOnly" | "executableChanged";

export type EmptyDirectoryRevisionChangeType = "added" | "removed";

export type FolderRevisionStep = {
  step: number;
  from: SkillFolderIdentity;
  to: SkillFolderIdentity;
  diff: CachedSkillFolderRevisionDiff | null;
  missing: SkillFolderIdentity[];
};

export type DetailedFolderRevisionStep = {
  step: number;
  from: SkillFolderIdentity;
  to: SkillFolderIdentity;
  diff: DetailedCachedSkillFolderRevisionDiff | null;
  missing: SkillFolderIdentity[];
};

export type IntermediateFolderPathChange = {
  step: number;
  from: SkillFolderIdentity;
  to: SkillFolderIdentity;
  types: FolderRevisionChangeType[];
};

export type IntermediateFolderPath = {
  path: string;
  changes: IntermediateFolderPathChange[];
};

export type IntermediateEmptyDirectoryPathChange = {
  step: number;
  from: SkillFolderIdentity;
  to: SkillFolderIdentity;
  types: EmptyDirectoryRevisionChangeType[];
};

export type IntermediateEmptyDirectoryPath = {
  path: string;
  changes: IntermediateEmptyDirectoryPathChange[];
};

export type CachedSkillFolderRevisionSequence = {
  complete: boolean;
  identities: SkillFolderIdentity[];
  netChanges: CachedSkillFolderRevisionDiff | null;
  steps: FolderRevisionStep[];
  gaps: Array<{
    step: number;
    from: SkillFolderIdentity;
    to: SkillFolderIdentity;
    missing: SkillFolderIdentity[];
  }>;
  intermediateOnly: IntermediateFolderPath[];
  endpointGap: IncompleteCachedSkillFolderRevisionDiff | null;
};

export type DetailedCachedSkillFolderRevisionSequence = {
  complete: boolean;
  identities: SkillFolderIdentity[];
  netChanges: DetailedCachedSkillFolderRevisionDiff | null;
  steps: DetailedFolderRevisionStep[];
  gaps: CachedSkillFolderRevisionSequence["gaps"];
  intermediateOnly: IntermediateFolderPath[];
  emptyDirectories: {
    intermediateOnly: IntermediateEmptyDirectoryPath[];
  };
  endpointGap: IncompleteCachedSkillFolderRevisionDiff | null;
};

function typesForPath(
  diff: CachedSkillFolderRevisionDiff,
  path: string,
): FolderRevisionChangeType[] {
  const types: FolderRevisionChangeType[] = [];
  for (const type of [
    "added",
    "removed",
    "byteChanged",
    "executableOnly",
    "executableChanged",
  ] as const) {
    if (diff[type].includes(path)) types.push(type);
  }
  return types;
}

function emptyDirectoryTypesForPath(
  diff: DetailedCachedSkillFolderRevisionDiff,
  path: string,
): EmptyDirectoryRevisionChangeType[] {
  const types: EmptyDirectoryRevisionChangeType[] = [];
  for (const type of ["added", "removed"] as const) {
    if (diff.emptyDirectories[type].includes(path)) types.push(type);
  }
  return types;
}

function isChanged(diff: CachedSkillFolderRevisionDiff): boolean {
  return (
    diff.added.length > 0 ||
    diff.removed.length > 0 ||
    diff.byteChanged.length > 0 ||
    diff.executableOnly.length > 0 ||
    diff.executableChanged.length > 0
  );
}

function isEmptyDirectoryChanged(
  diff: DetailedCachedSkillFolderRevisionDiff,
): boolean {
  return (
    diff.emptyDirectories.added.length > 0 ||
    diff.emptyDirectories.removed.length > 0
  );
}

function sortByPath<T>(map: Map<string, T>): Array<[string, T]> {
  return [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function recordFileChanges(
  pathChanges: Map<string, IntermediateFolderPathChange[]>,
  step: number,
  from: SkillFolderIdentity,
  to: SkillFolderIdentity,
  diff: CachedSkillFolderRevisionDiff,
): void {
  if (!isChanged(diff)) return;
  const paths = new Set([
    ...diff.added,
    ...diff.removed,
    ...diff.byteChanged,
    ...diff.executableOnly,
    ...diff.executableChanged,
  ]);
  for (const path of paths) {
    const changes = pathChanges.get(path) ?? [];
    changes.push({ step, from, to, types: typesForPath(diff, path) });
    pathChanges.set(path, changes);
  }
}

function recordEmptyDirectoryChanges(
  pathChanges: Map<string, IntermediateEmptyDirectoryPathChange[]>,
  step: number,
  from: SkillFolderIdentity,
  to: SkillFolderIdentity,
  diff: DetailedCachedSkillFolderRevisionDiff,
): void {
  if (!isEmptyDirectoryChanged(diff)) return;
  const paths = new Set([
    ...diff.emptyDirectories.added,
    ...diff.emptyDirectories.removed,
  ]);
  for (const path of paths) {
    const changes = pathChanges.get(path) ?? [];
    changes.push({
      step,
      from,
      to,
      types: emptyDirectoryTypesForPath(diff, path),
    });
    pathChanges.set(path, changes);
  }
}

export async function compareCachedSkillFolderRevisionSequence(
  options: CompareCachedSkillFolderRevisionSequenceOptions,
): Promise<CachedSkillFolderRevisionSequence> {
  const identities = options.identities.map((identity) => ({
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
  }));
  const cacheRoot = options.cacheRoot;
  const steps: FolderRevisionStep[] = [];
  const gaps: CachedSkillFolderRevisionSequence["gaps"] = [];
  const pathChanges = new Map<string, IntermediateFolderPathChange[]>();

  if (identities.length === 1) {
    const identity = identities[0]!;
    const result = await compareCachedSkillFolderRevisions({
      from: identity,
      to: identity,
      cacheRoot,
    });
    if (!result.complete) {
      const gap = {
        step: 1,
        from: identity,
        to: identity,
        missing: [
          ...new Map(
            result.missing.map((item) => [item.commit, item]),
          ).values(),
        ],
      };
      gaps.push(gap);
      steps.push({ ...gap, diff: null });
    } else {
      steps.push({
        step: 1,
        from: identity,
        to: identity,
        diff: result,
        missing: [],
      });
    }
    return {
      complete: result.complete,
      identities,
      netChanges: result.complete ? result : null,
      steps,
      gaps,
      intermediateOnly: [],
      endpointGap: result.complete ? null : result,
    };
  }

  for (let index = 0; index + 1 < identities.length; index += 1) {
    const from = identities[index]!;
    const to = identities[index + 1]!;
    const result = await compareCachedSkillFolderRevisions({
      from,
      to,
      cacheRoot,
    });
    const step = index + 1;
    if (!result.complete) {
      const gap = { step, from, to, missing: result.missing };
      gaps.push(gap);
      steps.push({ ...gap, diff: null });
      continue;
    }
    steps.push({ step, from, to, diff: result, missing: [] });
    recordFileChanges(pathChanges, step, from, to, result);
  }

  let netChanges: CachedSkillFolderRevisionDiff | null = null;
  let endpointGap: IncompleteCachedSkillFolderRevisionDiff | null = null;
  if (identities.length >= 2) {
    const result = await compareCachedSkillFolderRevisions({
      from: identities[0]!,
      to: identities.at(-1)!,
      cacheRoot,
    });
    if (result.complete) netChanges = result;
    else endpointGap = result;
  }

  const intermediateOnly: IntermediateFolderPath[] = [];
  if (netChanges) {
    for (const [path, changes] of sortByPath(pathChanges)) {
      if (!typesForPath(netChanges, path).length)
        intermediateOnly.push({ path, changes });
    }
  }

  return {
    complete: steps.every((step) => step.diff !== null) && endpointGap === null,
    identities,
    netChanges,
    steps,
    gaps,
    intermediateOnly,
    endpointGap,
  };
}

export async function compareCachedSkillFolderRevisionSequenceDetailed(
  options: CompareCachedSkillFolderRevisionSequenceOptions,
): Promise<DetailedCachedSkillFolderRevisionSequence> {
  const identities = options.identities.map((identity) => ({
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
  }));
  const cacheRoot = options.cacheRoot;
  const steps: DetailedFolderRevisionStep[] = [];
  const gaps: CachedSkillFolderRevisionSequence["gaps"] = [];
  const pathChanges = new Map<string, IntermediateFolderPathChange[]>();
  const emptyDirectoryPathChanges = new Map<
    string,
    IntermediateEmptyDirectoryPathChange[]
  >();

  if (identities.length === 1) {
    const identity = identities[0]!;
    const result = await compareCachedSkillFolderRevisionsDetailed({
      from: identity,
      to: identity,
      cacheRoot,
    });
    if (!result.complete) {
      const gap = {
        step: 1,
        from: identity,
        to: identity,
        missing: [
          ...new Map(
            result.missing.map((item) => [item.commit, item]),
          ).values(),
        ],
      };
      gaps.push(gap);
      steps.push({ ...gap, diff: null });
    } else {
      steps.push({
        step: 1,
        from: identity,
        to: identity,
        diff: result,
        missing: [],
      });
    }
    return {
      complete: result.complete,
      identities,
      netChanges: result.complete ? result : null,
      steps,
      gaps,
      intermediateOnly: [],
      emptyDirectories: { intermediateOnly: [] },
      endpointGap: result.complete ? null : result,
    };
  }

  for (let index = 0; index + 1 < identities.length; index += 1) {
    const from = identities[index]!;
    const to = identities[index + 1]!;
    const result = await compareCachedSkillFolderRevisionsDetailed({
      from,
      to,
      cacheRoot,
    });
    const step = index + 1;
    if (!result.complete) {
      const gap = { step, from, to, missing: result.missing };
      gaps.push(gap);
      steps.push({ ...gap, diff: null });
      continue;
    }
    steps.push({ step, from, to, diff: result, missing: [] });
    recordFileChanges(pathChanges, step, from, to, result);
    recordEmptyDirectoryChanges(
      emptyDirectoryPathChanges,
      step,
      from,
      to,
      result,
    );
  }

  let netChanges: DetailedCachedSkillFolderRevisionDiff | null = null;
  let endpointGap: IncompleteCachedSkillFolderRevisionDiff | null = null;
  if (identities.length >= 2) {
    const result = await compareCachedSkillFolderRevisionsDetailed({
      from: identities[0]!,
      to: identities.at(-1)!,
      cacheRoot,
    });
    if (result.complete) netChanges = result;
    else endpointGap = result;
  }

  const intermediateOnly: IntermediateFolderPath[] = [];
  const intermediateOnlyEmptyDirectories: IntermediateEmptyDirectoryPath[] = [];
  if (netChanges) {
    for (const [path, changes] of sortByPath(pathChanges)) {
      if (!typesForPath(netChanges, path).length)
        intermediateOnly.push({ path, changes });
    }
    for (const [path, changes] of sortByPath(emptyDirectoryPathChanges)) {
      if (!emptyDirectoryTypesForPath(netChanges, path).length)
        intermediateOnlyEmptyDirectories.push({ path, changes });
    }
  }

  return {
    complete: steps.every((step) => step.diff !== null) && endpointGap === null,
    identities,
    netChanges,
    steps,
    gaps,
    intermediateOnly,
    emptyDirectories: {
      intermediateOnly: intermediateOnlyEmptyDirectories,
    },
    endpointGap,
  };
}
