import type {
  OfflineFolderFileResult,
  OfflineSkillFolderCopySet,
} from "./folder-offline-copy-set.ts";
import type { SkillFolderIdentity } from "./skill-folder-cache.ts";

export type TwoCacheFileStatus = OfflineFolderFileResult["status"];

export type TwoCacheFileCoverageStatus =
  "identical" | "bytes-differ" | "left-only" | "right-only" | "neither";

export type TwoCachePosition = {
  requestIndex: number;
  fileIndex: number;
};

export type TwoCacheStatusCounts = {
  read: number;
  missingFile: number;
  missingPin: number;
};

export type TwoCacheFileComparison = {
  requestIndex: number;
  fileIndex: number;
  identity: SkillFolderIdentity;
  path: string;
  leftStatus: TwoCacheFileStatus;
  rightStatus: TwoCacheFileStatus;
  coverage: TwoCacheFileCoverageStatus;
};

export type TwoCacheMissingFile = {
  requestIndex: number;
  fileIndex: number;
  identity: SkillFolderIdentity;
  path: string;
  leftStatus: Exclude<TwoCacheFileStatus, "read">;
  rightStatus: Exclude<TwoCacheFileStatus, "read">;
};

export type TwoCacheRequestCoverage = {
  requestIndex: number;
  identity: SkillFolderIdentity;
  fileCount: number;
  leftComplete: boolean;
  rightComplete: boolean;
  bothComplete: boolean;
  neitherComplete: boolean;
  leftOnly: boolean;
  rightOnly: boolean;
  identicalBytes: boolean;
  differingFileIndices: number[];
  missingInNeither: TwoCacheMissingFile[];
};

export type TwoCachePinSupply = "both" | "left-only" | "right-only" | "neither";

export type TwoCachePinCoverage = {
  identity: SkillFolderIdentity;
  requestIndices: number[];
  fileCount: number;
  leftComplete: boolean;
  rightComplete: boolean;
  suppliedBy: TwoCachePinSupply;
  allCommonBytesIdentical: boolean;
  leftStatusCounts: TwoCacheStatusCounts;
  rightStatusCounts: TwoCacheStatusCounts;
  differingPositions: TwoCachePosition[];
  missingInNeither: TwoCacheMissingFile[];
};

export type TwoCacheFileCoverage = {
  files: TwoCacheFileComparison[];
  requests: TwoCacheRequestCoverage[];
  pins: TwoCachePinCoverage[];
  leftCompletePins: SkillFolderIdentity[];
  rightCompletePins: SkillFolderIdentity[];
  bothCompletePins: SkillFolderIdentity[];
  neitherCompletePins: SkillFolderIdentity[];
  identicalFiles: TwoCacheFileComparison[];
  differingFiles: TwoCacheFileComparison[];
  missingFiles: TwoCacheMissingFile[];
};

function cloneIdentity(identity: SkillFolderIdentity): SkillFolderIdentity {
  return {
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
  };
}

function pinKey(identity: SkillFolderIdentity): string {
  return JSON.stringify([
    identity.repository,
    identity.folder,
    identity.commit,
  ]);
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

function isNonNegativeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function isValidResult(result: OfflineFolderFileResult): boolean {
  if (
    !result ||
    !isNonNegativeInteger(result.requestIndex) ||
    !isNonNegativeInteger(result.fileIndex) ||
    !result.identity ||
    typeof result.identity.repository !== "string" ||
    typeof result.identity.folder !== "string" ||
    typeof result.identity.commit !== "string" ||
    typeof result.path !== "string"
  ) {
    return false;
  }
  if (result.status === "read") {
    return result.bytes instanceof Uint8Array;
  }
  return result.status === "missing-pin" || result.status === "missing-file";
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function emptyCounts(): TwoCacheStatusCounts {
  return { read: 0, missingFile: 0, missingPin: 0 };
}

function recordStatus(
  counts: TwoCacheStatusCounts,
  status: TwoCacheFileStatus,
): void {
  if (status === "read") counts.read += 1;
  else if (status === "missing-file") counts.missingFile += 1;
  else counts.missingPin += 1;
}

function classifyPair(
  left: OfflineFolderFileResult,
  right: OfflineFolderFileResult,
): TwoCacheFileCoverageStatus {
  if (left.status === "read" && right.status === "read") {
    return bytesEqual(left.bytes, right.bytes) ? "identical" : "bytes-differ";
  }
  if (left.status === "read") return "left-only";
  if (right.status === "read") return "right-only";
  return "neither";
}

function classifyPinSupply(
  leftComplete: boolean,
  rightComplete: boolean,
): TwoCachePinSupply {
  if (leftComplete && rightComplete) return "both";
  if (leftComplete) return "left-only";
  if (rightComplete) return "right-only";
  return "neither";
}

/**
 * Pure comparison of two offline copy results produced for identical requests
 * against separate cache roots. Preserves request and file positions for
 * repetitions, keeps missing files distinct from missing pins, and never
 * combines different commits to claim complete pin coverage.
 */
export function compareTwoCacheFileCoverage(
  left: OfflineSkillFolderCopySet,
  right: OfflineSkillFolderCopySet,
): TwoCacheFileCoverage {
  if (
    !left ||
    !right ||
    !Array.isArray(left.results) ||
    !Array.isArray(right.results)
  ) {
    throw new Error("Both offline copy result sets must have a results array");
  }
  if (left.results.length !== right.results.length) {
    throw new Error(
      "Offline copy results must come from identical requests with matching length",
    );
  }

  const seenPositions = new Set<string>();
  const files: TwoCacheFileComparison[] = [];
  const identicalFiles: TwoCacheFileComparison[] = [];
  const differingFiles: TwoCacheFileComparison[] = [];
  const missingFiles: TwoCacheMissingFile[] = [];

  type RequestAccumulator = {
    requestIndex: number;
    identity: SkillFolderIdentity;
    entries: TwoCacheFileComparison[];
    missingInNeither: TwoCacheMissingFile[];
  };
  const requestMap = new Map<number, RequestAccumulator>();

  type PinAccumulator = {
    identity: SkillFolderIdentity;
    requestIndexSet: Set<number>;
    requestIndices: number[];
    entries: TwoCacheFileComparison[];
    leftStatusCounts: TwoCacheStatusCounts;
    rightStatusCounts: TwoCacheStatusCounts;
    differingPositions: TwoCachePosition[];
    missingInNeither: TwoCacheMissingFile[];
  };
  const pinMap = new Map<string, PinAccumulator>();

  for (let index = 0; index < left.results.length; index += 1) {
    const leftResult = left.results[index];
    const rightResult = right.results[index];
    if (!isValidResult(leftResult) || !isValidResult(rightResult)) {
      throw new Error("Invalid offline copy file result");
    }
    if (
      leftResult.requestIndex !== rightResult.requestIndex ||
      leftResult.fileIndex !== rightResult.fileIndex ||
      leftResult.path !== rightResult.path ||
      !sameIdentity(leftResult.identity, rightResult.identity)
    ) {
      throw new Error(
        "Offline copy results must match in request position, file position, identity, and path",
      );
    }

    const posKey = `${leftResult.requestIndex}:${leftResult.fileIndex}`;
    if (seenPositions.has(posKey)) {
      throw new Error(
        `Duplicate offline copy result position ${leftResult.requestIndex}:${leftResult.fileIndex}`,
      );
    }
    seenPositions.add(posKey);

    const identity = cloneIdentity(leftResult.identity);
    const coverage = classifyPair(leftResult, rightResult);
    const comparison: TwoCacheFileComparison = {
      requestIndex: leftResult.requestIndex,
      fileIndex: leftResult.fileIndex,
      identity,
      path: leftResult.path,
      leftStatus: leftResult.status,
      rightStatus: rightResult.status,
      coverage,
    };
    files.push(comparison);

    let requestAcc = requestMap.get(comparison.requestIndex);
    if (!requestAcc) {
      requestAcc = {
        requestIndex: comparison.requestIndex,
        identity: cloneIdentity(identity),
        entries: [],
        missingInNeither: [],
      };
      requestMap.set(comparison.requestIndex, requestAcc);
    } else if (!sameIdentity(requestAcc.identity, identity)) {
      throw new Error(
        `Conflicting pin identities within request ${comparison.requestIndex}`,
      );
    }
    requestAcc.entries.push(comparison);

    const key = pinKey(identity);
    let pinAcc = pinMap.get(key);
    if (!pinAcc) {
      pinAcc = {
        identity: cloneIdentity(identity),
        requestIndexSet: new Set<number>(),
        requestIndices: [],
        entries: [],
        leftStatusCounts: emptyCounts(),
        rightStatusCounts: emptyCounts(),
        differingPositions: [],
        missingInNeither: [],
      };
      pinMap.set(key, pinAcc);
    }
    if (!pinAcc.requestIndexSet.has(comparison.requestIndex)) {
      pinAcc.requestIndexSet.add(comparison.requestIndex);
      pinAcc.requestIndices.push(comparison.requestIndex);
    }
    pinAcc.entries.push(comparison);
    recordStatus(pinAcc.leftStatusCounts, comparison.leftStatus);
    recordStatus(pinAcc.rightStatusCounts, comparison.rightStatus);

    if (coverage === "identical") {
      identicalFiles.push(comparison);
    } else if (coverage === "bytes-differ") {
      differingFiles.push(comparison);
      pinAcc.differingPositions.push({
        requestIndex: comparison.requestIndex,
        fileIndex: comparison.fileIndex,
      });
    } else if (coverage === "neither") {
      const missing: TwoCacheMissingFile = {
        requestIndex: comparison.requestIndex,
        fileIndex: comparison.fileIndex,
        identity: cloneIdentity(identity),
        path: comparison.path,
        leftStatus: leftResult.status as Exclude<TwoCacheFileStatus, "read">,
        rightStatus: rightResult.status as Exclude<TwoCacheFileStatus, "read">,
      };
      missingFiles.push(missing);
      requestAcc.missingInNeither.push(missing);
      pinAcc.missingInNeither.push(missing);
    }
  }

  const requests: TwoCacheRequestCoverage[] = [...requestMap.values()].map(
    (acc) => {
      const leftComplete = acc.entries.every(
        (entry) => entry.leftStatus === "read",
      );
      const rightComplete = acc.entries.every(
        (entry) => entry.rightStatus === "read",
      );
      const differingFileIndices = acc.entries
        .filter((entry) => entry.coverage === "bytes-differ")
        .map((entry) => entry.fileIndex);
      return {
        requestIndex: acc.requestIndex,
        identity: acc.identity,
        fileCount: acc.entries.length,
        leftComplete,
        rightComplete,
        bothComplete: leftComplete && rightComplete,
        neitherComplete: !leftComplete && !rightComplete,
        leftOnly: leftComplete && !rightComplete,
        rightOnly: !leftComplete && rightComplete,
        identicalBytes: differingFileIndices.length === 0,
        differingFileIndices,
        missingInNeither: acc.missingInNeither,
      };
    },
  );

  const pins: TwoCachePinCoverage[] = [];
  const leftCompletePins: SkillFolderIdentity[] = [];
  const rightCompletePins: SkillFolderIdentity[] = [];
  const bothCompletePins: SkillFolderIdentity[] = [];
  const neitherCompletePins: SkillFolderIdentity[] = [];

  for (const acc of pinMap.values()) {
    const leftComplete = acc.entries.every(
      (entry) => entry.leftStatus === "read",
    );
    const rightComplete = acc.entries.every(
      (entry) => entry.rightStatus === "read",
    );
    const suppliedBy = classifyPinSupply(leftComplete, rightComplete);
    pins.push({
      identity: acc.identity,
      requestIndices: acc.requestIndices,
      fileCount: acc.entries.length,
      leftComplete,
      rightComplete,
      suppliedBy,
      allCommonBytesIdentical: acc.differingPositions.length === 0,
      leftStatusCounts: acc.leftStatusCounts,
      rightStatusCounts: acc.rightStatusCounts,
      differingPositions: acc.differingPositions,
      missingInNeither: acc.missingInNeither,
    });
    if (leftComplete) leftCompletePins.push(cloneIdentity(acc.identity));
    if (rightComplete) rightCompletePins.push(cloneIdentity(acc.identity));
    if (suppliedBy === "both")
      bothCompletePins.push(cloneIdentity(acc.identity));
    if (suppliedBy === "neither")
      neitherCompletePins.push(cloneIdentity(acc.identity));
  }

  return {
    files,
    requests,
    pins,
    leftCompletePins,
    rightCompletePins,
    bothCompletePins,
    neitherCompletePins,
    identicalFiles,
    differingFiles,
    missingFiles,
  };
}
