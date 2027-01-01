/** Read-only comparison of offline cache inventories for one import preview. */

import type { ImportResult } from "../../core/src/import-preview.ts";
import type { SkillFolderIdentity } from "../../core/src/skill-folder-cache.ts";
import {
  extractSkillInventoryPins,
  matchImportPreviewOfflineAvailability,
  type ImportOfflineAvailabilityReport,
  type ImportOfflineInventoryReader,
  type ImportOfflineInventorySnapshot,
} from "./import-review-offline-availability.ts";
import { importPreviewBinding } from "./import-review-screen.ts";

type SkillAvailabilityRow = Extract<
  ImportOfflineAvailabilityReport["rows"][number],
  { kind: "skill" }
>;

export type ImportCacheReviewChange = {
  readonly identity: SkillFolderIdentity;
  readonly rowPositions: readonly number[];
  readonly names: readonly string[];
};

export type ImportCacheReviewRefreshDiff = {
  readonly previewId: string;
  readonly beforeCounts: ImportOfflineAvailabilityReport["counts"];
  readonly afterCounts: ImportOfflineAvailabilityReport["counts"];
  readonly rows: ImportOfflineAvailabilityReport["rows"];
  readonly becameCached: readonly ImportCacheReviewChange[];
  readonly disappeared: readonly ImportCacheReviewChange[];
  readonly noLongerCheckable: readonly ImportCacheReviewChange[];
};

export type ImportCacheReviewRefreshState = {
  readonly previewId: string | null;
  readonly status: "idle" | "loading" | "ready" | "error";
  /** Most recently completed inventory, including a failed inventory. */
  readonly inventory: ImportOfflineInventorySnapshot | null;
  readonly diff: ImportCacheReviewRefreshDiff | null;
  readonly errorMessage: string | null;
};

export type ImportCacheReviewRefreshOutcome = {
  readonly applied: boolean;
  readonly state: ImportCacheReviewRefreshState;
};

export type ImportCacheReviewRefreshSession = {
  getState: () => ImportCacheReviewRefreshState;
  refresh: (
    preview: ImportResult,
    readInventory: ImportOfflineInventoryReader,
  ) => Promise<ImportCacheReviewRefreshOutcome>;
};

function pinKey(identity: SkillFolderIdentity): string {
  return JSON.stringify([
    identity.repository.toLowerCase().replace(/^github\.com\//, ""),
    identity.folder,
    identity.commit.toLowerCase(),
  ]);
}

function rowIdentity(row: SkillAvailabilityRow): SkillFolderIdentity {
  return { repository: row.repo, folder: row.path, commit: row.commit };
}

function indexedRows(
  report: ImportOfflineAvailabilityReport,
): Map<string, SkillAvailabilityRow[]> {
  const result = new Map<string, SkillAvailabilityRow[]>();
  for (const row of report.rows) {
    if (row.kind !== "skill") continue;
    const key = pinKey(rowIdentity(row));
    const samePin = result.get(key) ?? [];
    samePin.push(row);
    result.set(key, samePin);
  }
  return result;
}

/** Compare inventories only when both belong to this exact preview binding. */
export function diffImportCacheReview(
  preview: ImportResult,
  before: ImportOfflineInventorySnapshot,
  after: ImportOfflineInventorySnapshot,
): ImportCacheReviewRefreshDiff {
  if (preview.status !== "preview") {
    throw new RangeError(
      "Cannot compare cache inventories without an import preview.",
    );
  }
  const previewId = importPreviewBinding(preview);
  if (before.previewId !== previewId || after.previewId !== previewId) {
    throw new RangeError(
      "Cannot compare cache inventories from different previews.",
    );
  }
  const beforeReport = matchImportPreviewOfflineAvailability(preview, {
    previewId,
    inventory: before,
  });
  const afterReport = matchImportPreviewOfflineAvailability(preview, {
    previewId,
    inventory: after,
  });
  const beforeRows = indexedRows(beforeReport);
  const afterRows = indexedRows(afterReport);
  const becameCached: ImportCacheReviewChange[] = [];
  const disappeared: ImportCacheReviewChange[] = [];
  const noLongerCheckable: ImportCacheReviewChange[] = [];

  for (const [key, currentGroup] of afterRows) {
    const previousGroup = beforeRows.get(key) ?? [];
    const previousStatus = previousGroup[0]?.status ?? "not-checked";
    const currentStatus = currentGroup[0]!.status;
    // Exact pin groups are validated by the underlying availability matcher.
    let bucket: ImportCacheReviewChange[] | null = null;
    if (previousStatus === "missing" && currentStatus === "available") {
      bucket = becameCached;
    } else if (previousStatus === "available" && currentStatus === "missing") {
      bucket = disappeared;
    } else if (
      previousStatus === "available" &&
      (currentStatus === "error" || currentStatus === "not-checked")
    ) {
      bucket = noLongerCheckable;
    }
    if (bucket !== null) {
      bucket.push({
        identity: rowIdentity(currentGroup[0]!),
        rowPositions: currentGroup.map((row) => row.rowPosition),
        names: currentGroup.map((row) => row.name),
      });
    }
  }

  // A failed inventory is not represented as a miss. The status report keeps
  // its error state and the comparison reports only availability transitions.
  return Object.freeze({
    previewId,
    beforeCounts: beforeReport.counts,
    afterCounts: afterReport.counts,
    rows: afterReport.rows,
    becameCached: Object.freeze(becameCached),
    disappeared: Object.freeze(disappeared),
    noLongerCheckable: Object.freeze(noLongerCheckable),
  });
}

function failureMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim())
    return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return "Could not read local cache inventory.";
}

/** Refreshes inventory read-only, retaining the last successful baseline on failure. */
export function createImportCacheReviewRefreshSession(): ImportCacheReviewRefreshSession {
  let requestId = 0;
  let baseline: ImportOfflineInventorySnapshot | null = null;
  let baselinePreviewId: string | null = null;
  let state: ImportCacheReviewRefreshState = Object.freeze({
    previewId: null,
    status: "idle",
    inventory: null,
    diff: null,
    errorMessage: null,
  });

  async function refresh(
    preview: ImportResult,
    readInventory: ImportOfflineInventoryReader,
  ): Promise<ImportCacheReviewRefreshOutcome> {
    const id = ++requestId;
    if (preview.status !== "preview") {
      baseline = null;
      baselinePreviewId = null;
      state = Object.freeze({
        previewId: null,
        status: "idle",
        inventory: null,
        diff: null,
        errorMessage: null,
      });
      return { applied: true, state };
    }
    const previewId = importPreviewBinding(preview);
    if (baselinePreviewId !== previewId) {
      baseline = null;
      baselinePreviewId = previewId;
    }
    state = Object.freeze({
      previewId,
      status: "loading",
      inventory: null,
      diff: null,
      errorMessage: null,
    });
    try {
      const pins = extractSkillInventoryPins(preview.rows);
      const results = await readInventory(pins);
      if (id !== requestId || state.previewId !== previewId)
        return { applied: false, state };
      const inventory: ImportOfflineInventorySnapshot = Object.freeze({
        previewId,
        entries: Object.freeze(
          pins
            .slice(0, results.length)
            .map((identity, index) =>
              Object.freeze({ identity, result: results[index]! }),
            ),
        ),
      });
      const diff =
        baseline === null
          ? null
          : diffImportCacheReview(preview, baseline, inventory);
      baseline = inventory;
      state = Object.freeze({
        previewId,
        status: "ready",
        inventory,
        diff,
        errorMessage: null,
      });
      return { applied: true, state };
    } catch (error) {
      if (id !== requestId || state.previewId !== previewId)
        return { applied: false, state };
      const inventory: ImportOfflineInventorySnapshot = Object.freeze({
        previewId,
        error,
      });
      state = Object.freeze({
        previewId,
        status: "error",
        inventory,
        diff: null,
        errorMessage: failureMessage(error),
      });
      return { applied: true, state };
    }
  }

  return { getState: () => state, refresh };
}
