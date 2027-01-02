import {
  compareCachedSkillFolderRevisions,
  type CachedSkillFolderRevisionDiff,
  type IncompleteCachedSkillFolderRevisionDiff,
} from "./folder-offline-revision-diff.ts";
import type { SkillFolderIdentity } from "./skill-folder-cache.ts";

export type CompareCachedSkillFolderRevisionSequenceOptions = {
  identities: readonly SkillFolderIdentity[];
  cacheRoot: string;
};

export type FolderRevisionChangeType =
  "added" | "removed" | "byteChanged" | "executableOnly" | "executableChanged";

export type FolderRevisionStep = {
  step: number;
  from: SkillFolderIdentity;
  to: SkillFolderIdentity;
  diff: CachedSkillFolderRevisionDiff | null;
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

const CHANGE_TYPES: readonly FolderRevisionChangeType[] = [
  "added",
  "removed",
  "byteChanged",
  "executableOnly",
  "executableChanged",
];

function indexChangeTypes(
  diff: CachedSkillFolderRevisionDiff,
): Map<string, FolderRevisionChangeType[]> {
  const typesByPath = new Map<string, FolderRevisionChangeType[]>();
  for (const type of CHANGE_TYPES) {
    for (const path of diff[type]) {
      let types = typesByPath.get(path);
      if (!types) {
        types = [];
        typesByPath.set(path, types);
      }
      if (types[types.length - 1] !== type) types.push(type);
    }
  }
  return typesByPath;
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

async function compare(
  from: SkillFolderIdentity,
  to: SkillFolderIdentity,
  cacheRoot: string,
) {
  return compareCachedSkillFolderRevisions({ from, to, cacheRoot });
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
    const result = await compare(identity, identity, cacheRoot);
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
    const result = await compare(from, to, cacheRoot);
    const step = index + 1;
    if (!result.complete) {
      const gap = { step, from, to, missing: result.missing };
      gaps.push(gap);
      steps.push({ ...gap, diff: null });
      continue;
    }
    steps.push({ step, from, to, diff: result, missing: [] });
    if (!isChanged(result)) continue;
    const typesByPath = indexChangeTypes(result);
    for (const [path, types] of typesByPath) {
      let changes = pathChanges.get(path);
      if (!changes) {
        changes = [];
        pathChanges.set(path, changes);
      }
      changes.push({ step, from, to, types });
    }
  }

  let netChanges: CachedSkillFolderRevisionDiff | null = null;
  let endpointGap: IncompleteCachedSkillFolderRevisionDiff | null = null;
  if (identities.length >= 2) {
    const result = await compare(identities[0]!, identities.at(-1)!, cacheRoot);
    if (result.complete) netChanges = result;
    else endpointGap = result;
  }

  const intermediateOnly: IntermediateFolderPath[] = [];
  if (netChanges) {
    const netTypesByPath = indexChangeTypes(netChanges);
    for (const [path, changes] of [...pathChanges].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      if (!netTypesByPath.has(path)) intermediateOnly.push({ path, changes });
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
