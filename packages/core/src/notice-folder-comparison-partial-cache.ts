/**
 * Pure helper that joins grouped skill update notices to supplied cached
 * revision comparisons by canonical repository, exact folder path, and both
 * full commit IDs in forward order (from previousCommit to currentCommit).
 *
 * Never performs I/O, never opens comparison links, never alters approvals,
 * and never infers "unchanged" from missing, incomplete, reversed, or
 * conflicting comparison evidence.
 */

export type FolderIdentity = {
  readonly repository: string;
  readonly folder: string;
  readonly commit: string;
};

export type GroupedSkillUpdateNoticeFolder = {
  readonly name: string;
  readonly folder: string;
  readonly previousVersion?: string;
  readonly currentVersion?: string;
  readonly changesUrl?: string;
};

export type GroupedSkillUpdateNotice = {
  readonly groupKey?: string;
  readonly repository: string;
  readonly previousCommit: string;
  readonly currentCommit: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string;
  readonly folders: readonly GroupedSkillUpdateNoticeFolder[];
};

export type FolderFileChanges = {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly byteChanged: readonly string[];
  readonly executableOnly: readonly string[];
  readonly executableChanged: readonly string[];
};

export type CachedFolderComparisonComplete = FolderFileChanges & {
  readonly complete: true;
  readonly identities: {
    readonly from: FolderIdentity;
    readonly to: FolderIdentity;
  };
};

export type CachedFolderComparisonIncomplete = {
  readonly complete: false;
  readonly identities: {
    readonly from: FolderIdentity;
    readonly to: FolderIdentity;
  };
  readonly missing: readonly FolderIdentity[];
};

export type CachedFolderComparison =
  CachedFolderComparisonComplete | CachedFolderComparisonIncomplete;

export type JoinedFolderChangeCounts = {
  readonly added: number;
  readonly removed: number;
  readonly byteChanged: number;
  readonly executableOnly: number;
  readonly executableChanged: number;
  readonly total: number;
};

export type JoinedFolderComparisonStatus = "changed" | "unchanged" | "missing";

export type JoinedFolderComparisonReason =
  "matched" | "missing" | "incomplete" | "reversed" | "ambiguous";

export type JoinedFolderComparisonRow = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly previousCommit: string;
  readonly currentCommit: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string;
  readonly status: JoinedFolderComparisonStatus;
  readonly comparisonReason: JoinedFolderComparisonReason;
  readonly counts: JoinedFolderChangeCounts | null;
  readonly changes: FolderFileChanges | null;
  readonly summary: string;
};

export type JoinedGroupedSkillUpdateNoticeStatus =
  "changed" | "unchanged" | "missing" | "partial";

export type JoinedGroupedSkillUpdateNotice = {
  readonly groupKey: string | null;
  readonly repository: string;
  readonly previousCommit: string;
  readonly currentCommit: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string;
  readonly status: JoinedGroupedSkillUpdateNoticeStatus;
  readonly counts: {
    readonly changed: number;
    readonly unchanged: number;
    readonly missing: number;
    readonly total: number;
  };
  readonly folders: readonly JoinedFolderComparisonRow[];
};

const fullCommitPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const repoPattern = /^(?:github\.com\/)?([a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+)$/i;

type IndexedEntry = {
  complete: FolderFileChanges | null;
  ambiguous: boolean;
  incomplete: boolean;
};

function parseCanonicalRepository(repository: unknown): string | null {
  if (typeof repository !== "string") return null;
  const match = repoPattern.exec(repository);
  if (!match || /\/\.{1,2}$/.test(repository)) return null;
  return match[1]!.toLowerCase();
}

function isValidFolder(folder: unknown): folder is string {
  if (typeof folder !== "string" || folder.length === 0) return false;
  if (folder === ".") return true;
  if (
    folder.startsWith("/") ||
    folder.includes("\\") ||
    folder.includes("\0")
  ) {
    return false;
  }
  const segments = folder.split("/");
  return segments.every(
    (segment) => segment.length > 0 && segment !== "." && segment !== "..",
  );
}

function parseFullCommit(commit: unknown): string | null {
  if (typeof commit !== "string" || !fullCommitPattern.test(commit)) {
    return null;
  }
  return commit.toLowerCase();
}

function makeKey(
  canonicalRepo: string,
  folder: string,
  fromCommit: string,
  toCommit: string,
): string {
  // NUL cannot appear in canonical repos, valid folder paths, or hex commits.
  return `${canonicalRepo}\0${folder}\0${fromCommit}\0${toCommit}`;
}

function isStringList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === "string" && entry.length > 0)
  );
}

function normalizePathList(paths: readonly string[]): readonly string[] {
  return Object.freeze(
    [...new Set(paths)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

function normalizeChanges(
  comparison: CachedFolderComparisonComplete,
): FolderFileChanges | null {
  if (
    !isStringList(comparison.added) ||
    !isStringList(comparison.removed) ||
    !isStringList(comparison.byteChanged) ||
    !isStringList(comparison.executableOnly) ||
    !isStringList(comparison.executableChanged)
  ) {
    return null;
  }
  return Object.freeze({
    added: normalizePathList(comparison.added),
    removed: normalizePathList(comparison.removed),
    byteChanged: normalizePathList(comparison.byteChanged),
    executableOnly: normalizePathList(comparison.executableOnly),
    executableChanged: normalizePathList(comparison.executableChanged),
  });
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function sameChanges(a: FolderFileChanges, b: FolderFileChanges): boolean {
  return (
    sameStringList(a.added, b.added) &&
    sameStringList(a.removed, b.removed) &&
    sameStringList(a.byteChanged, b.byteChanged) &&
    sameStringList(a.executableOnly, b.executableOnly) &&
    sameStringList(a.executableChanged, b.executableChanged)
  );
}

function buildCounts(changes: FolderFileChanges): JoinedFolderChangeCounts {
  const added = changes.added.length;
  const removed = changes.removed.length;
  const byteChanged = changes.byteChanged.length;
  const executableOnly = changes.executableOnly.length;
  const executableChanged = changes.executableChanged.length;
  const total = new Set([
    ...changes.added,
    ...changes.removed,
    ...changes.byteChanged,
    ...changes.executableOnly,
    ...changes.executableChanged,
  ]).size;
  return Object.freeze({
    added,
    removed,
    byteChanged,
    executableOnly,
    executableChanged,
    total,
  });
}

function formatSummary(
  status: JoinedFolderComparisonStatus,
  reason: JoinedFolderComparisonReason,
  counts: JoinedFolderChangeCounts | null,
  changes: FolderFileChanges | null,
): string {
  if (status === "missing") {
    switch (reason) {
      case "incomplete":
        return "Comparison incomplete in cache; file changes unknown.";
      case "reversed":
        return "Only a reversed comparison was supplied; file changes unknown.";
      case "ambiguous":
        return "Conflicting comparisons supplied; file changes unknown.";
      default:
        return "Comparison missing from cache; file changes unknown.";
    }
  }
  if (status === "unchanged" || counts === null || counts.total === 0) {
    return "No file changes in cached comparison.";
  }
  const parts: string[] = [];
  if (counts.added > 0) parts.push(`${counts.added} added`);
  if (counts.removed > 0) parts.push(`${counts.removed} removed`);
  const byteOnlyChanged =
    counts.byteChanged -
    (changes?.byteChanged.filter((path) =>
      changes.executableChanged.includes(path),
    ).length ?? 0);
  if (byteOnlyChanged > 0) parts.push(`${byteOnlyChanged} byte-changed`);
  if (counts.executableOnly > 0) {
    parts.push(`${counts.executableOnly} mode-only changed`);
  }
  if (counts.executableChanged > 0) {
    parts.push(`${counts.executableChanged} byte-and-mode changed`);
  }
  return parts.join(", ");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function indexComparisons(comparisons: readonly CachedFolderComparison[]): {
  forward: Map<string, IndexedEntry>;
  reversedKeys: Set<string>;
} {
  const forward = new Map<string, IndexedEntry>();
  const reversedKeys = new Set<string>();

  for (const comparison of comparisons) {
    if (!isPlainObject(comparison) || !isPlainObject(comparison.identities)) {
      continue;
    }
    const from = comparison.identities.from;
    const to = comparison.identities.to;
    if (!isPlainObject(from) || !isPlainObject(to)) continue;

    const fromRepo = parseCanonicalRepository(from.repository);
    const toRepo = parseCanonicalRepository(to.repository);
    if (fromRepo === null || toRepo === null || fromRepo !== toRepo) continue;

    if (!isValidFolder(from.folder) || !isValidFolder(to.folder)) continue;
    if (from.folder !== to.folder) continue;

    const fromCommit = parseFullCommit(from.commit);
    const toCommit = parseFullCommit(to.commit);
    if (fromCommit === null || toCommit === null) continue;

    const key = makeKey(fromRepo, from.folder, fromCommit, toCommit);
    const reverseKey = makeKey(fromRepo, from.folder, toCommit, fromCommit);

    if (comparison.complete === true) {
      const normalized = normalizeChanges(
        comparison as CachedFolderComparisonComplete,
      );
      if (normalized === null) continue;

      const existing = forward.get(key);
      if (!existing) {
        forward.set(key, {
          complete: normalized,
          ambiguous: false,
          incomplete: false,
        });
      } else if (existing.complete === null) {
        existing.complete = normalized;
        if (existing.incomplete) existing.ambiguous = true;
      } else if (!sameChanges(existing.complete, normalized)) {
        existing.ambiguous = true;
      }
      reversedKeys.add(reverseKey);
    } else if (comparison.complete === false) {
      const existing = forward.get(key);
      if (!existing) {
        forward.set(key, {
          complete: null,
          ambiguous: false,
          incomplete: true,
        });
      } else {
        if (existing.complete !== null) existing.ambiguous = true;
        existing.incomplete = true;
      }
    }
  }

  return { forward, reversedKeys };
}

function resolveGroupStatus(
  changed: number,
  unchanged: number,
  missing: number,
): JoinedGroupedSkillUpdateNoticeStatus {
  const present =
    (changed > 0 ? 1 : 0) + (unchanged > 0 ? 1 : 0) + (missing > 0 ? 1 : 0);
  if (present > 1) return "partial";
  if (changed > 0) return "changed";
  if (unchanged > 0) return "unchanged";
  return "missing";
}

/**
 * Join grouped skill update notices with supplied cached folder revision
 * comparisons.
 *
 * Each folder is matched independently by canonical repository (`github.com/`
 * prefix and ASCII case folded), exact case-sensitive relative folder path,
 * and both full commits in forward order (`previousCommit` -> `currentCommit`).
 * Original comparison URLs and version labels are preserved verbatim.
 */
export function joinGroupedNoticesWithComparisons(
  notices: readonly GroupedSkillUpdateNotice[],
  comparisons: readonly CachedFolderComparison[],
): readonly JoinedGroupedSkillUpdateNotice[] {
  if (!Array.isArray(notices)) {
    throw new TypeError("notices must be an array");
  }
  if (!Array.isArray(comparisons)) {
    throw new TypeError("comparisons must be an array");
  }

  const { forward, reversedKeys } = indexComparisons(comparisons);
  const results: JoinedGroupedSkillUpdateNotice[] = [];

  for (const notice of notices) {
    if (!isPlainObject(notice)) {
      throw new TypeError("Each notice must be an object");
    }
    const repository = requireNonEmptyString(
      notice.repository,
      "notice.repository",
    );
    const canonicalRepo = parseCanonicalRepository(repository);
    if (canonicalRepo === null) {
      throw new TypeError(
        "notice.repository must be a valid GitHub repository",
      );
    }
    const previousCommit = requireNonEmptyString(
      notice.previousCommit,
      "notice.previousCommit",
    );
    const currentCommit = requireNonEmptyString(
      notice.currentCommit,
      "notice.currentCommit",
    );
    const fromCommit = parseFullCommit(previousCommit);
    const toCommit = parseFullCommit(currentCommit);
    if (fromCommit === null || toCommit === null) {
      throw new TypeError(
        "notice commits must be full 40- or 64-character hexadecimal IDs",
      );
    }
    const previousVersion = requireNonEmptyString(
      notice.previousVersion,
      "notice.previousVersion",
    );
    const currentVersion = requireNonEmptyString(
      notice.currentVersion,
      "notice.currentVersion",
    );
    const changesUrl = requireNonEmptyString(
      notice.changesUrl,
      "notice.changesUrl",
    );
    if (notice.groupKey !== undefined && typeof notice.groupKey !== "string") {
      throw new TypeError("notice.groupKey must be a string when provided");
    }
    if (!Array.isArray(notice.folders)) {
      throw new TypeError("notice.folders must be an array");
    }

    let changedCount = 0;
    let unchangedCount = 0;
    let missingCount = 0;
    const rows: JoinedFolderComparisonRow[] = [];

    for (const entry of notice.folders) {
      if (!isPlainObject(entry)) {
        throw new TypeError("Each notice folder must be an object");
      }
      const name = requireNonEmptyString(entry.name, "folder.name");
      const folder = requireNonEmptyString(entry.folder, "folder.folder");
      if (!isValidFolder(folder)) {
        throw new TypeError("folder.folder must be a valid relative path");
      }
      const rowPreviousVersion =
        entry.previousVersion !== undefined
          ? requireNonEmptyString(
              entry.previousVersion,
              "folder.previousVersion",
            )
          : previousVersion;
      const rowCurrentVersion =
        entry.currentVersion !== undefined
          ? requireNonEmptyString(entry.currentVersion, "folder.currentVersion")
          : currentVersion;
      const rowChangesUrl =
        entry.changesUrl !== undefined
          ? requireNonEmptyString(entry.changesUrl, "folder.changesUrl")
          : changesUrl;

      const key = makeKey(canonicalRepo, folder, fromCommit, toCommit);
      const matched = forward.get(key);

      let status: JoinedFolderComparisonStatus;
      let comparisonReason: JoinedFolderComparisonReason;
      let counts: JoinedFolderChangeCounts | null = null;
      let changes: FolderFileChanges | null = null;

      if (matched?.ambiguous) {
        status = "missing";
        comparisonReason = "ambiguous";
        missingCount += 1;
      } else if (matched?.complete) {
        changes = matched.complete;
        counts = buildCounts(changes);
        comparisonReason = "matched";
        if (counts.total > 0) {
          status = "changed";
          changedCount += 1;
        } else {
          status = "unchanged";
          unchangedCount += 1;
        }
      } else if (matched?.incomplete) {
        status = "missing";
        comparisonReason = "incomplete";
        missingCount += 1;
      } else if (reversedKeys.has(key)) {
        status = "missing";
        comparisonReason = "reversed";
        missingCount += 1;
      } else {
        status = "missing";
        comparisonReason = "missing";
        missingCount += 1;
      }

      rows.push(
        Object.freeze({
          name,
          repository,
          folder,
          previousCommit,
          currentCommit,
          previousVersion: rowPreviousVersion,
          currentVersion: rowCurrentVersion,
          changesUrl: rowChangesUrl,
          status,
          comparisonReason,
          counts,
          changes,
          summary: formatSummary(status, comparisonReason, counts, changes),
        }),
      );
    }

    results.push(
      Object.freeze({
        groupKey: notice.groupKey ?? null,
        repository,
        previousCommit,
        currentCommit,
        previousVersion,
        currentVersion,
        changesUrl,
        status: resolveGroupStatus(changedCount, unchangedCount, missingCount),
        counts: Object.freeze({
          changed: changedCount,
          unchanged: unchangedCount,
          missing: missingCount,
          total: rows.length,
        }),
        folders: Object.freeze(rows),
      }),
    );
  }

  return Object.freeze(results);
}
