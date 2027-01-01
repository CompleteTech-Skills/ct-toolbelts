import {
  inventoryOfflineFolderPins,
  type OfflineFolderPinInventoryOptions,
  type OfflineFolderPinResult,
} from "./folder-pin-offline-inventory.ts";
import type { SkillFolderIdentity } from "./skill-folder-cache.ts";

export type OfflineFolderInventoryEntry = {
  identity: SkillFolderIdentity;
  result: OfflineFolderPinResult;
};

export type OfflineFolderInventorySnapshot = {
  readonly entries: readonly OfflineFolderInventoryEntry[];
};

export type OfflineFolderReadinessTransitionKind =
  | "new"
  | "recovered"
  | "lost"
  | "still-available"
  | "still-missing"
  | "still-error"
  | "became-missing"
  | "became-error";

export type OfflineFolderReadinessTransition =
  | {
      identity: SkillFolderIdentity;
      kind: "new";
      before: null;
      after: OfflineFolderPinResult;
      beforeStatus: null;
      afterStatus: OfflineFolderPinResult["status"];
    }
  | {
      identity: SkillFolderIdentity;
      kind: Exclude<OfflineFolderReadinessTransitionKind, "new">;
      before: OfflineFolderPinResult;
      after: OfflineFolderPinResult;
      beforeStatus: OfflineFolderPinResult["status"];
      afterStatus: OfflineFolderPinResult["status"];
    };

export type OfflineFolderReadinessReport = {
  readonly transitions: readonly OfflineFolderReadinessTransition[];
  readonly recovered: readonly OfflineFolderReadinessTransition[];
  readonly lost: readonly OfflineFolderReadinessTransition[];
  readonly newlyRequested: readonly OfflineFolderReadinessTransition[];
  readonly stillAvailable: readonly OfflineFolderReadinessTransition[];
  readonly stillMissing: readonly OfflineFolderReadinessTransition[];
  readonly stillError: readonly OfflineFolderReadinessTransition[];
  readonly becameMissing: readonly OfflineFolderReadinessTransition[];
  readonly becameError: readonly OfflineFolderReadinessTransition[];
  readonly notRequested: readonly OfflineFolderInventoryEntry[];
};

function identityKey(identity: SkillFolderIdentity): string {
  return JSON.stringify([
    identity.repository,
    identity.folder,
    identity.commit,
  ]);
}

function cloneIdentity(identity: SkillFolderIdentity): SkillFolderIdentity {
  return {
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
  };
}

function cloneResult(result: OfflineFolderPinResult): OfflineFolderPinResult {
  if (result.status === "available") {
    return {
      status: "available",
      folder: {
        path: result.folder.path,
        files: [...result.folder.files],
        identity: cloneIdentity(result.folder.identity),
      },
    };
  }
  if (result.status === "missing") {
    return { status: "missing" };
  }
  return { status: "error", error: result.error };
}

function cloneEntry(
  entry: OfflineFolderInventoryEntry,
): OfflineFolderInventoryEntry {
  return {
    identity: cloneIdentity(entry.identity),
    result: cloneResult(entry.result),
  };
}

function classifyTransition(
  beforeStatus: OfflineFolderPinResult["status"],
  afterStatus: OfflineFolderPinResult["status"],
): Exclude<OfflineFolderReadinessTransitionKind, "new"> {
  if (beforeStatus === "available") {
    return afterStatus === "available" ? "still-available" : "lost";
  }
  if (afterStatus === "available") {
    return "recovered";
  }
  if (beforeStatus === "missing") {
    return afterStatus === "missing" ? "still-missing" : "became-error";
  }
  return afterStatus === "error" ? "still-error" : "became-missing";
}

/**
 * Run an offline folder inventory and capture each requested identity alongside
 * its result so later inventories can be compared accurately.
 */
export async function captureOfflineFolderInventory(
  options: OfflineFolderPinInventoryOptions,
): Promise<OfflineFolderInventorySnapshot> {
  const pins = options.pins.map(cloneIdentity);
  const results = await inventoryOfflineFolderPins({
    cacheRoot: options.cacheRoot,
    pins,
  });
  return {
    entries: pins.map((identity, index) => ({
      identity,
      result: cloneResult(results[index]!),
    })),
  };
}

/**
 * Compare two captured offline folder inventories by repository, folder path,
 * and commit while preserving duplicate requests.
 */
export function compareOfflineFolderReadiness(
  before: OfflineFolderInventorySnapshot,
  after: OfflineFolderInventorySnapshot,
): OfflineFolderReadinessReport {
  const unmatchedBefore = new Map<string, OfflineFolderInventoryEntry[]>();
  for (const entry of before.entries) {
    const key = identityKey(entry.identity);
    let queue = unmatchedBefore.get(key);
    if (!queue) {
      queue = [];
      unmatchedBefore.set(key, queue);
    }
    queue.push(entry);
  }

  const transitions: OfflineFolderReadinessTransition[] = [];
  const recovered: OfflineFolderReadinessTransition[] = [];
  const lost: OfflineFolderReadinessTransition[] = [];
  const newlyRequested: OfflineFolderReadinessTransition[] = [];
  const stillAvailable: OfflineFolderReadinessTransition[] = [];
  const stillMissing: OfflineFolderReadinessTransition[] = [];
  const stillError: OfflineFolderReadinessTransition[] = [];
  const becameMissing: OfflineFolderReadinessTransition[] = [];
  const becameError: OfflineFolderReadinessTransition[] = [];

  for (const afterEntry of after.entries) {
    const key = identityKey(afterEntry.identity);
    const queue = unmatchedBefore.get(key);
    const beforeEntry = queue?.shift();
    if (!beforeEntry) {
      const transition: OfflineFolderReadinessTransition = {
        identity: cloneIdentity(afterEntry.identity),
        kind: "new",
        before: null,
        after: cloneResult(afterEntry.result),
        beforeStatus: null,
        afterStatus: afterEntry.result.status,
      };
      transitions.push(transition);
      newlyRequested.push(transition);
      continue;
    }

    const kind = classifyTransition(
      beforeEntry.result.status,
      afterEntry.result.status,
    );
    const transition: OfflineFolderReadinessTransition = {
      identity: cloneIdentity(afterEntry.identity),
      kind,
      before: cloneResult(beforeEntry.result),
      after: cloneResult(afterEntry.result),
      beforeStatus: beforeEntry.result.status,
      afterStatus: afterEntry.result.status,
    };
    transitions.push(transition);

    switch (kind) {
      case "recovered":
        recovered.push(transition);
        break;
      case "lost":
        lost.push(transition);
        break;
      case "still-available":
        stillAvailable.push(transition);
        break;
      case "still-missing":
        stillMissing.push(transition);
        break;
      case "still-error":
        stillError.push(transition);
        break;
      case "became-missing":
        becameMissing.push(transition);
        break;
      case "became-error":
        becameError.push(transition);
        break;
    }
  }

  const notRequested: OfflineFolderInventoryEntry[] = [];
  for (const queue of unmatchedBefore.values()) {
    for (const entry of queue) {
      notRequested.push(cloneEntry(entry));
    }
  }

  return {
    transitions,
    recovered,
    lost,
    newlyRequested,
    stillAvailable,
    stillMissing,
    stillError,
    becameMissing,
    becameError,
    notRequested,
  };
}
