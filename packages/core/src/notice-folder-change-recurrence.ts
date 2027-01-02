import type {
  CachedFolderComparison,
  FolderFileChanges,
} from "./notice-folder-comparison-partial-cache.ts";

export type NoticeFolderChangeRecurrenceStep = {
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly comparison: CachedFolderComparison;
};

export type BuildNoticeFolderChangeRecurrenceOptions = {
  readonly repository: string;
  readonly folder: string;
  readonly steps: readonly NoticeFolderChangeRecurrenceStep[];
};

export type NoticeFolderChangeKind =
  "added" | "removed" | "byteChanged" | "executableOnly" | "executableChanged";

export type NoticeFolderPathChange = {
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly kinds: readonly NoticeFolderChangeKind[];
};

export type NoticeFolderChangeRecurrence = {
  readonly paths: readonly {
    readonly path: string;
    readonly changes: readonly NoticeFolderPathChange[];
  }[];
  readonly breaks: readonly {
    readonly step: number;
    readonly reason: "incomplete" | "mismatched-endpoint" | "scope-mismatch";
  }[];
};

const changeKinds = [
  "added",
  "removed",
  "byteChanged",
  "executableOnly",
  "executableChanged",
] as const satisfies readonly NoticeFolderChangeKind[];

function canonicalRepository(repository: string): string {
  return repository.replace(/^github\.com\//i, "").toLowerCase();
}

function sameIdentity(
  left: { repository: string; folder: string; commit: string },
  right: { repository: string; folder: string; commit: string },
): boolean {
  return (
    canonicalRepository(left.repository) ===
      canonicalRepository(right.repository) &&
    left.folder === right.folder &&
    left.commit.toLowerCase() === right.commit.toLowerCase()
  );
}

function typesForPath(
  changes: FolderFileChanges,
  path: string,
): NoticeFolderChangeKind[] {
  return changeKinds.filter((kind) => changes[kind].includes(path));
}

export function buildNoticeFolderChangeRecurrence(
  options: BuildNoticeFolderChangeRecurrenceOptions,
): NoticeFolderChangeRecurrence {
  const expectedRepository = canonicalRepository(options.repository);
  const expectedFolder = options.folder;
  const pathChanges = new Map<string, NoticeFolderPathChange[]>();
  const breaks: NoticeFolderChangeRecurrence["breaks"][number][] = [];
  let previousTo: {
    repository: string;
    folder: string;
    commit: string;
  } | null = null;

  for (const [index, step] of options.steps.entries()) {
    const comparison = step.comparison;
    const { from, to } = comparison.identities;
    const scopeMatches = [from, to].every(
      (identity) =>
        canonicalRepository(identity.repository) === expectedRepository &&
        identity.folder === expectedFolder,
    );
    if (!scopeMatches) {
      breaks.push({ step: index + 1, reason: "scope-mismatch" });
      previousTo = null;
      continue;
    }
    if (!comparison.complete) {
      breaks.push({ step: index + 1, reason: "incomplete" });
      previousTo = null;
      continue;
    }
    if (previousTo && !sameIdentity(previousTo, from)) {
      breaks.push({ step: index + 1, reason: "mismatched-endpoint" });
    }
    previousTo = to;

    const affectedPaths = new Set<string>();
    for (const kind of changeKinds) {
      for (const path of comparison[kind]) affectedPaths.add(path);
    }
    for (const path of affectedPaths) {
      const changes = pathChanges.get(path) ?? [];
      changes.push({
        previousVersion: step.previousVersion,
        currentVersion: step.currentVersion,
        kinds: typesForPath(comparison, path),
      });
      pathChanges.set(path, changes);
    }
  }

  return {
    paths: [...pathChanges]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([path, changes]) => ({ path, changes })),
    breaks,
  };
}
