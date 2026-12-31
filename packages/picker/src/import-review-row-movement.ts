import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";

export type ImportReviewRowMovement = {
  readonly kind: ImportRow["kind"];
  readonly identity: string;
  readonly previousRow: number | null;
  readonly currentRow: number | null;
  readonly movement: "unchanged" | "offset" | "reordered" | "added" | "removed";
};

export type ImportReviewRowMovementComparison =
  | {
      readonly status: "compared";
      readonly readOnly: true;
      readonly requiresFullReview: true;
      readonly rows: readonly ImportReviewRowMovement[];
    }
  | {
      readonly status: "ambiguous";
      readonly readOnly: true;
      readonly requiresFullReview: true;
      readonly message: string;
      readonly duplicates: readonly {
        readonly kind: ImportRow["kind"];
        readonly identity: string;
        readonly previousCount: number;
        readonly currentCount: number;
      }[];
    }
  | {
      readonly status: "unavailable";
      readonly readOnly: true;
      readonly requiresFullReview: true;
      readonly reason:
        "previous-not-preview" | "current-not-preview" | "both-not-preview";
      readonly message: string;
    };

function rowKey(row: ImportRow): string {
  return row.kind === "skill"
    ? JSON.stringify(["skill", row.repo, row.path])
    : JSON.stringify(["tool", row.server, row.tool]);
}

function rowIdentity(row: ImportRow): string {
  return row.kind === "skill"
    ? `${row.repo}/${row.path}`
    : `${row.server} / ${row.tool}`;
}

function duplicateCounts(rows: readonly ImportRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = rowKey(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** Compare preview row positions without changing or continuing either preview. */
export function compareImportReviewRowMovement(
  previous: ImportResult,
  current: ImportResult,
): ImportReviewRowMovementComparison {
  const previousIsPreview = previous.status === "preview";
  const currentIsPreview = current.status === "preview";
  if (!previousIsPreview || !currentIsPreview) {
    const reason =
      !previousIsPreview && !currentIsPreview
        ? "both-not-preview"
        : !previousIsPreview
          ? "previous-not-preview"
          : "current-not-preview";
    return {
      status: "unavailable",
      readOnly: true,
      requiresFullReview: true,
      reason,
      message:
        reason === "current-not-preview"
          ? "Comparison unavailable because the revised file could not be previewed. Review the current import result; the previous preview cannot be reused."
          : "Comparison unavailable because both files must have valid previews. Review the current import result in full.",
    };
  }

  const previousCounts = duplicateCounts(previous.rows);
  const currentCounts = duplicateCounts(current.rows);
  const previousRows = new Map(
    previous.rows.map((row, index) => [rowKey(row), { row, index }]),
  );
  const currentRows = new Map(
    current.rows.map((row, index) => [rowKey(row), { row, index }]),
  );
  const duplicateKeys = new Set(
    [...previousCounts, ...currentCounts]
      .filter(([key, count]) => count > 1 || (currentCounts.get(key) ?? 0) > 1)
      .map(([key]) => key),
  );
  if (duplicateKeys.size > 0) {
    const duplicates = [...duplicateKeys].map((key) => {
      const row = previousRows.get(key)?.row ?? currentRows.get(key)!.row;
      return {
        kind: row.kind,
        identity: rowIdentity(row),
        previousCount: previousCounts.get(key) ?? 0,
        currentCount: currentCounts.get(key) ?? 0,
      };
    });
    return {
      status: "ambiguous",
      readOnly: true,
      requiresFullReview: true,
      message:
        "Row positions cannot be paired because an identity occurs more than once. Review every row in the current preview.",
      duplicates,
    };
  }

  const previousSurvivors = previous.rows
    .map((row) => rowKey(row))
    .filter((key) => currentRows.has(key));
  const currentSurvivors = current.rows
    .map((row) => rowKey(row))
    .filter((key) => previousRows.has(key));
  const previousRank = new Map(
    previousSurvivors.map((key, index) => [key, index]),
  );
  const currentRank = new Map(
    currentSurvivors.map((key, index) => [key, index]),
  );
  const keys = new Set([...previousRows.keys(), ...currentRows.keys()]);
  const rows: ImportReviewRowMovement[] = [];
  for (const key of keys) {
    const oldEntry = previousRows.get(key);
    const newEntry = currentRows.get(key);
    const row = newEntry?.row ?? oldEntry!.row;
    const previousRow = oldEntry ? oldEntry.index + 1 : null;
    const currentRow = newEntry ? newEntry.index + 1 : null;
    const movement =
      previousRow === null
        ? "added"
        : currentRow === null
          ? "removed"
          : previousRank.get(key) !== currentRank.get(key)
            ? "reordered"
            : previousRow === currentRow
              ? "unchanged"
              : "offset";
    rows.push({
      kind: row.kind,
      identity: rowIdentity(row),
      previousRow,
      currentRow,
      movement,
    });
  }
  return { status: "compared", readOnly: true, requiresFullReview: true, rows };
}
