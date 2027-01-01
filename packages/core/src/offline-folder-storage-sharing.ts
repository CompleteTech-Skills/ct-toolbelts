import type { OfflineFolderPinResult } from "./folder-pin-offline-inventory.ts";
import type {
  CachedSkillFolder,
  SkillFolderIdentity,
} from "./skill-folder-cache.ts";
import { canonicalRepository } from "./skill-folder-cache.ts";

export type OfflineFolderStoragePinRequest = {
  identity: SkillFolderIdentity;
  result: OfflineFolderPinResult;
};

export type FolderFileReader = (
  folderPath: string,
  relativePath: string,
) => Promise<Uint8Array> | Uint8Array;

export type SummarizeOfflineFolderStorageOptions = {
  requests: readonly OfflineFolderStoragePinRequest[];
  readFile: FolderFileReader;
};

export type OfflineFolderRevisionStatus =
  "available" | "missing" | "unreadable";

export type OfflineFolderRevisionStorageSummary = {
  commit: string;
  requestCount: number;
  status: OfflineFolderRevisionStatus;
  fileCount: number | null;
  logicalBytes: number | null;
  empty: boolean | null;
  error?: unknown;
};

export type OfflineFolderStorageGroup = {
  repository: string;
  folder: string;
  requestedRevisionCount: number;
  availableRevisionCount: number;
  emptyRevisionCount: number;
  missingCommits: string[];
  unreadableCommits: string[];
  incompleteComparison: boolean;
  totalLogicalBytesAcrossAvailable: number;
  commonPaths: string[];
  commonFileCount: number | null;
  commonBytes: number | null;
  revisions: OfflineFolderRevisionStorageSummary[];
};

export type OfflineFolderStorageSummary = {
  groups: OfflineFolderStorageGroup[];
  totals: {
    groupCount: number;
    requestedPinCount: number;
    uniqueRevisionCount: number;
    availableRevisionCount: number;
    emptyRevisionCount: number;
    missingRevisionCount: number;
    unreadableRevisionCount: number;
    incompleteGroupCount: number;
  };
};

type RevisionAccumulator = {
  identity: SkillFolderIdentity;
  requestCount: number;
  state:
    | { status: "available"; folder: CachedSkillFolder }
    | { status: "missing" }
    | { status: "unreadable"; error: unknown };
};

type GroupAccumulator = {
  repository: string;
  folder: string;
  revisions: Map<string, RevisionAccumulator>;
};

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function sameIdentity(
  left: SkillFolderIdentity,
  right: SkillFolderIdentity,
): boolean {
  return (
    left.repository === right.repository &&
    left.folder === right.folder &&
    left.commit === right.commit
  );
}

function normalizedIdentity(
  identity: SkillFolderIdentity,
): SkillFolderIdentity {
  let repository = identity.repository;
  try {
    repository = canonicalRepository(repository);
  } catch {
    // Preserve the existing unreadable/mismatch handling for invalid inputs.
  }
  return {
    repository,
    folder: identity.folder,
    commit: identity.commit.toLowerCase(),
  };
}

function sameAvailableFolder(
  left: CachedSkillFolder,
  right: CachedSkillFolder,
): boolean {
  if (
    !sameIdentity(left.identity, right.identity) ||
    left.path !== right.path ||
    left.files.length !== right.files.length
  ) {
    return false;
  }
  const leftFiles = [...left.files].sort(compareText);
  const rightFiles = [...right.files].sort(compareText);
  return leftFiles.every((file, index) => file === rightFiles[index]);
}

function isSafeRelativePath(relativePath: string): boolean {
  if (!relativePath || relativePath.includes("\0")) return false;
  if (relativePath.startsWith("/") || relativePath.includes("\\")) return false;
  const segments = relativePath.split("/");
  return segments.every(
    (segment) => segment.length > 0 && segment !== "." && segment !== "..",
  );
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index++) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function toRevisionState(
  identity: SkillFolderIdentity,
  result: OfflineFolderPinResult,
): RevisionAccumulator["state"] {
  if (result.status === "missing") return { status: "missing" };
  if (result.status === "error") {
    return { status: "unreadable", error: result.error };
  }
  const resultIdentity = normalizedIdentity(result.folder.identity);
  if (!sameIdentity(identity, resultIdentity)) {
    return {
      status: "unreadable",
      error: new Error(
        `Pin result identity mismatch for ${identity.repository}/${identity.folder}@${identity.commit}`,
      ),
    };
  }
  return {
    status: "available",
    folder: {
      path: result.folder.path,
      files: [...result.folder.files],
      identity: {
        repository: resultIdentity.repository,
        folder: resultIdentity.folder,
        commit: resultIdentity.commit,
      },
    },
  };
}

function mergeRevisionState(
  existing: RevisionAccumulator["state"],
  incoming: RevisionAccumulator["state"],
  identity: SkillFolderIdentity,
): RevisionAccumulator["state"] {
  if (existing.status === "unreadable") return existing;
  if (incoming.status === "unreadable") return incoming;
  if (existing.status !== incoming.status) {
    return {
      status: "unreadable",
      error: new Error(
        `Conflicting offline pin results for ${identity.repository}/${identity.folder}@${identity.commit}`,
      ),
    };
  }
  if (existing.status === "available" && incoming.status === "available") {
    if (sameAvailableFolder(existing.folder, incoming.folder)) return existing;
    return {
      status: "unreadable",
      error: new Error(
        `Conflicting offline pin results for ${identity.repository}/${identity.folder}@${identity.commit}`,
      ),
    };
  }
  return existing;
}

async function readFolderFiles(
  folder: CachedSkillFolder,
  readFile: FolderFileReader,
): Promise<Map<string, Uint8Array>> {
  const seen = new Set<string>();
  const files = new Map<string, Uint8Array>();
  for (const relativePath of [...folder.files].sort(compareText)) {
    if (!isSafeRelativePath(relativePath)) {
      throw new Error(`Unsafe relative path in cached folder: ${relativePath}`);
    }
    if (seen.has(relativePath)) {
      throw new Error(
        `Duplicate relative path in cached folder: ${relativePath}`,
      );
    }
    seen.add(relativePath);
    const data = await readFile(folder.path, relativePath);
    if (!(data instanceof Uint8Array)) {
      throw new TypeError(
        `Fixture reader must return Uint8Array for ${relativePath}`,
      );
    }
    // Readers may reuse their backing buffer on the next call. Copy only the
    // returned view so each revision keeps the bytes it actually read.
    files.set(relativePath, new Uint8Array(data));
  }
  return files;
}

function computeCommonFiles(
  availableMaps: readonly Map<string, Uint8Array>[],
): {
  commonPaths: string[];
  commonFileCount: number | null;
  commonBytes: number | null;
} {
  if (availableMaps.length === 0) {
    return { commonPaths: [], commonFileCount: null, commonBytes: null };
  }
  const [first, ...rest] = availableMaps;
  const commonPaths: string[] = [];
  let commonBytes = 0;

  for (const relativePath of [...first!.keys()].sort(compareText)) {
    const baseline = first!.get(relativePath)!;
    const matchesAll = rest.every((fileMap) => {
      const candidate = fileMap.get(relativePath);
      return candidate !== undefined && sameBytes(baseline, candidate);
    });
    if (matchesAll) {
      commonPaths.push(relativePath);
      commonBytes += baseline.byteLength;
    }
  }

  return {
    commonPaths,
    commonFileCount: commonPaths.length,
    commonBytes,
  };
}

/**
 * Summarize logical storage across offline pin results grouped by repository
 * and folder, without inferring physical disk savings, fetching, or executing
 * any file contents.
 */
export async function summarizeOfflineFolderStorage(
  options: SummarizeOfflineFolderStorageOptions,
): Promise<OfflineFolderStorageSummary> {
  const { readFile, requests } = options;
  const requestedPinCount = requests.length;
  const groupMap = new Map<string, GroupAccumulator>();

  for (const request of requests) {
    const identity = normalizedIdentity(request.identity);
    const groupKey = JSON.stringify([identity.repository, identity.folder]);
    let group = groupMap.get(groupKey);
    if (!group) {
      group = {
        repository: identity.repository,
        folder: identity.folder,
        revisions: new Map(),
      };
      groupMap.set(groupKey, group);
    }
    const nextState = toRevisionState(identity, request.result);
    const existing = group.revisions.get(identity.commit);
    if (!existing) {
      group.revisions.set(identity.commit, {
        identity,
        requestCount: 1,
        state: nextState,
      });
    } else {
      existing.requestCount += 1;
      existing.state = mergeRevisionState(existing.state, nextState, identity);
    }
  }

  const orderedGroups = [...groupMap.values()].sort(
    (left, right) =>
      compareText(left.repository, right.repository) ||
      compareText(left.folder, right.folder),
  );

  const groups: OfflineFolderStorageGroup[] = [];
  let uniqueRevisionCount = 0;
  let totalAvailableRevisionCount = 0;
  let totalEmptyRevisionCount = 0;
  let totalMissingRevisionCount = 0;
  let totalUnreadableRevisionCount = 0;
  let incompleteGroupCount = 0;

  for (const group of orderedGroups) {
    const revisions: OfflineFolderRevisionStorageSummary[] = [];
    const availableMaps: Map<string, Uint8Array>[] = [];
    const missingCommits: string[] = [];
    const unreadableCommits: string[] = [];
    let emptyRevisionCount = 0;
    let totalLogicalBytesAcrossAvailable = 0;

    for (const revision of group.revisions.values()) {
      uniqueRevisionCount += 1;
      if (revision.state.status === "missing") {
        missingCommits.push(revision.identity.commit);
        totalMissingRevisionCount += 1;
        revisions.push({
          commit: revision.identity.commit,
          requestCount: revision.requestCount,
          status: "missing",
          fileCount: null,
          logicalBytes: null,
          empty: null,
        });
        continue;
      }

      if (revision.state.status === "unreadable") {
        unreadableCommits.push(revision.identity.commit);
        totalUnreadableRevisionCount += 1;
        revisions.push({
          commit: revision.identity.commit,
          requestCount: revision.requestCount,
          status: "unreadable",
          fileCount: null,
          logicalBytes: null,
          empty: null,
          error: revision.state.error,
        });
        continue;
      }

      try {
        const files = await readFolderFiles(revision.state.folder, readFile);
        let logicalBytes = 0;
        for (const bytes of files.values()) {
          logicalBytes += bytes.byteLength;
        }
        const fileCount = files.size;
        const empty = fileCount === 0;
        if (empty) emptyRevisionCount += 1;
        totalLogicalBytesAcrossAvailable += logicalBytes;
        availableMaps.push(files);
        revisions.push({
          commit: revision.identity.commit,
          requestCount: revision.requestCount,
          status: "available",
          fileCount,
          logicalBytes,
          empty,
        });
      } catch (error) {
        unreadableCommits.push(revision.identity.commit);
        totalUnreadableRevisionCount += 1;
        revisions.push({
          commit: revision.identity.commit,
          requestCount: revision.requestCount,
          status: "unreadable",
          fileCount: null,
          logicalBytes: null,
          empty: null,
          error,
        });
      }
    }

    const availableRevisionCount = availableMaps.length;
    totalAvailableRevisionCount += availableRevisionCount;
    totalEmptyRevisionCount += emptyRevisionCount;
    const incompleteComparison =
      missingCommits.length > 0 || unreadableCommits.length > 0;
    if (incompleteComparison) incompleteGroupCount += 1;

    const { commonPaths, commonFileCount, commonBytes } =
      computeCommonFiles(availableMaps);

    groups.push({
      repository: group.repository,
      folder: group.folder,
      requestedRevisionCount: revisions.length,
      availableRevisionCount,
      emptyRevisionCount,
      missingCommits,
      unreadableCommits,
      incompleteComparison,
      totalLogicalBytesAcrossAvailable,
      commonPaths,
      commonFileCount,
      commonBytes,
      revisions,
    });
  }

  return {
    groups,
    totals: {
      groupCount: groups.length,
      requestedPinCount,
      uniqueRevisionCount,
      availableRevisionCount: totalAvailableRevisionCount,
      emptyRevisionCount: totalEmptyRevisionCount,
      missingRevisionCount: totalMissingRevisionCount,
      unreadableRevisionCount: totalUnreadableRevisionCount,
      incompleteGroupCount,
    },
  };
}
