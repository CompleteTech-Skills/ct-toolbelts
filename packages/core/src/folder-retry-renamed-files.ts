import { cacheSkillFolderBatch } from "./folder-batch-retry-selection.ts";
import {
  copyOfflineSkillFolderFiles,
  type OfflineFolderCopyRequest,
  type OfflineFolderFileResult,
} from "./folder-offline-copy-set.ts";
import type {
  SkillFolderIdentity,
  SkillFolderSnapshot,
} from "./skill-folder-cache.ts";

export type RenamedFileRetryRequest = OfflineFolderCopyRequest;

export type RenamedFileRetryOptions = {
  requests: readonly RenamedFileRetryRequest[];
  cacheRoot: string;
  readSnapshot: (identity: SkillFolderIdentity) => Promise<SkillFolderSnapshot>;
};

export type RenamedFileRetryOutcome = OfflineFolderFileResult;

export type RenamedFileRetryRun = {
  readonly results: readonly RenamedFileRetryOutcome[];
  retryFailedPins(
    requestIndices?: readonly number[],
  ): Promise<readonly RenamedFileRetryOutcome[]>;
};

type PlannedRequest = {
  requestIndex: number;
  batchPosition: number;
  slotOffset: number;
  identity: SkillFolderIdentity;
  files: string[];
};

function validateRelativeFile(path: string): void {
  if (
    typeof path !== "string" ||
    !path ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    path
      .split("/")
      .some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error("Invalid relative skill file path");
  }
}

function cloneIdentity(identity: SkillFolderIdentity): SkillFolderIdentity {
  return {
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
  };
}

function missingPinEntries(plan: PlannedRequest): RenamedFileRetryOutcome[] {
  return plan.files.map((path, fileIndex) => ({
    requestIndex: plan.requestIndex,
    fileIndex,
    identity: cloneIdentity(plan.identity),
    path,
    status: "missing-pin",
  }));
}

async function readCachedRequests(
  plans: readonly PlannedRequest[],
  cacheRoot: string,
): Promise<RenamedFileRetryOutcome[]> {
  if (plans.length === 0) return [];
  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: plans.map((plan) => ({
      ...cloneIdentity(plan.identity),
      files: plan.files,
    })),
    readSnapshotOnMiss: async () => {
      throw new Error("Unexpected cache miss for already cached pin");
    },
  });
  return copied.results.map((entry) => ({
    ...entry,
    requestIndex: plans[entry.requestIndex]!.requestIndex,
  }));
}

/**
 * Caches pinned skill folder requests and reads selected files while keeping
 * missing commits (`missing-pin`) distinct from files absent at an available
 * commit (`missing-file`). Retries revisit only selected failed pins and leave
 * already-cached results and bytes untouched.
 */
export async function runRenamedFileRetry(
  options: RenamedFileRetryOptions,
): Promise<RenamedFileRetryRun> {
  const totalRequests = options.requests.length;
  const plans: PlannedRequest[] = [];
  const planByRequestIndex = new Map<number, PlannedRequest>();
  const results: RenamedFileRetryOutcome[] = [];

  for (const [requestIndex, request] of options.requests.entries()) {
    const files = [...request.files];
    for (const path of files) validateRelativeFile(path);
    if (files.length === 0) continue;

    const plan: PlannedRequest = {
      requestIndex,
      batchPosition: plans.length,
      slotOffset: results.length,
      identity: cloneIdentity(request),
      files,
    };
    plans.push(plan);
    planByRequestIndex.set(requestIndex, plan);
    results.push(...missingPinEntries(plan));
  }

  const batch = await cacheSkillFolderBatch(
    plans.map((plan) => plan.identity),
    {
      cacheRoot: options.cacheRoot,
      readSnapshot: options.readSnapshot,
    },
  );

  function writeEntries(
    plan: PlannedRequest,
    entries: readonly RenamedFileRetryOutcome[],
  ): void {
    for (const entry of entries) {
      results[plan.slotOffset + entry.fileIndex] = entry;
    }
  }

  async function hydratePlans(
    targets: readonly PlannedRequest[],
  ): Promise<void> {
    if (targets.length === 0) return;
    const entries = await readCachedRequests(targets, options.cacheRoot);
    const byRequest = new Map<number, RenamedFileRetryOutcome[]>();
    for (const entry of entries) {
      let bucket = byRequest.get(entry.requestIndex);
      if (!bucket) {
        bucket = [];
        byRequest.set(entry.requestIndex, bucket);
      }
      bucket.push(entry);
    }
    for (const plan of targets) {
      const bucket = byRequest.get(plan.requestIndex);
      if (bucket) writeEntries(plan, bucket);
    }
  }

  const initialCached = plans.filter(
    (plan) => batch.outcomes[plan.batchPosition]!.status === "cached",
  );
  await hydratePlans(initialCached);

  return {
    results,
    async retryFailedPins(requestIndices) {
      const selectedPlans: PlannedRequest[] = [];
      if (requestIndices === undefined) {
        for (const plan of plans) {
          if (batch.outcomes[plan.batchPosition]!.status === "failed") {
            selectedPlans.push(plan);
          }
        }
      } else {
        const seen = new Set<number>();
        for (const requestIndex of requestIndices) {
          if (
            !Number.isInteger(requestIndex) ||
            requestIndex < 0 ||
            requestIndex >= totalRequests
          ) {
            throw new RangeError(
              `Invalid folder retry request index: ${requestIndex}`,
            );
          }
          if (seen.has(requestIndex)) continue;
          seen.add(requestIndex);
          const plan = planByRequestIndex.get(requestIndex);
          if (plan && batch.outcomes[plan.batchPosition]!.status === "failed") {
            selectedPlans.push(plan);
          }
        }
      }

      if (selectedPlans.length === 0) return results;

      await batch.retry(selectedPlans.map((plan) => plan.batchPosition));

      const newlyCached = selectedPlans.filter(
        (plan) => batch.outcomes[plan.batchPosition]!.status === "cached",
      );
      await hydratePlans(newlyCached);
      return results;
    },
  };
}
