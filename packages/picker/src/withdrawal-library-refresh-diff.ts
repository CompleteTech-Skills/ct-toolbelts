import type {
  LibraryNoticeOverview,
  LibraryNoticeRow,
} from "./library-notice-overview.ts";

export type WithdrawalLibraryRefreshDiffInput = {
  readonly previous: LibraryNoticeOverview;
  readonly current: LibraryNoticeOverview;
  readonly refresh: "succeeded" | "failed";
};

export type WithdrawalLibraryRefreshDiffRow = {
  readonly id: string;
  readonly source: LibraryNoticeRow["source"];
  readonly beltName: string;
  readonly version: string;
  readonly previous: LibraryNoticeRow | null;
  readonly current: LibraryNoticeRow | null;
};

export type WithdrawalLibraryUncertainRow = WithdrawalLibraryRefreshDiffRow & {
  readonly message: string;
};

export type WithdrawalLibraryRefreshDiff = {
  readonly refresh: "succeeded" | "failed";
  readonly previousLastChecked: string | null;
  readonly currentLastChecked: string | null;
  readonly newlyWarned: readonly WithdrawalLibraryRefreshDiffRow[];
  readonly noLongerPresent: readonly WithdrawalLibraryRefreshDiffRow[];
  readonly uncertain: readonly WithdrawalLibraryUncertainRow[];
  readonly rows: readonly WithdrawalLibraryRefreshDiffRow[];
  readonly summary: string;
};

function entryKey(row: LibraryNoticeRow): string {
  return JSON.stringify([row.id, row.version]);
}

function previousMap(
  rows: readonly LibraryNoticeRow[],
): Map<string, LibraryNoticeRow> {
  const result = new Map<string, LibraryNoticeRow>();
  for (const row of rows) {
    const key = entryKey(row);
    if (result.has(key)) {
      throw new TypeError("Duplicate library notice row id and version");
    }
    result.set(key, row);
  }

  return result;
}

/** Compare two read-only library notice overviews without making load decisions. */
export function withdrawalLibraryRefreshDiff(
  input: WithdrawalLibraryRefreshDiffInput,
): WithdrawalLibraryRefreshDiff {
  if (input.refresh !== "succeeded" && input.refresh !== "failed") {
    throw new TypeError("refresh must be 'succeeded' or 'failed'");
  }

  const previousByKey = previousMap(input.previous.rows);
  const rows = input.current.rows.map(
    (current): WithdrawalLibraryRefreshDiffRow => ({
      id: current.id,
      source: current.source,
      beltName: current.beltName,
      version: current.version,
      previous: previousByKey.get(entryKey(current)) ?? null,
      current,
    }),
  );

  const newlyWarned: WithdrawalLibraryRefreshDiffRow[] = [];
  const noLongerPresent: WithdrawalLibraryRefreshDiffRow[] = [];
  const uncertain: WithdrawalLibraryUncertainRow[] = [];
  const currentIsFresh =
    input.refresh === "succeeded" &&
    input.current.snapshotStatus === "current" &&
    input.current.lastChecked !== null &&
    (input.previous.lastChecked === null ||
      Date.parse(input.current.lastChecked) >=
        Date.parse(input.previous.lastChecked));

  for (const row of rows) {
    const before = row.previous?.noticeCheck;
    const after = row.current?.noticeCheck;
    if (!after) continue;
    if (
      after.status === "warn" &&
      before?.status !== "warn" &&
      currentIsFresh
    ) {
      newlyWarned.push(row);
      continue;
    }
    if (
      before?.status === "warn" &&
      after.status === "clear" &&
      currentIsFresh
    ) {
      noLongerPresent.push(row);
      continue;
    }

    const answerMayBeOutdated =
      input.refresh === "failed" ||
      !currentIsFresh ||
      input.current.snapshotStatus !== "current" ||
      input.current.lastChecked === null;
    if (answerMayBeOutdated) {
      uncertain.push({
        ...row,
        message:
          input.refresh === "failed"
            ? "The notice refresh failed; this copy's current notice status is not confirmed."
            : "The saved notice check is stale or missing; this copy's current notice status is not confirmed.",
      });
    }
  }

  const currentKeys = new Set(input.current.rows.map(entryKey));
  for (const previous of input.previous.rows) {
    if (currentKeys.has(entryKey(previous))) continue;
    const row: WithdrawalLibraryRefreshDiffRow = {
      id: previous.id,
      source: previous.source,
      beltName: previous.beltName,
      version: previous.version,
      previous,
      current: null,
    };
    if (previous.noticeCheck.status !== "warn") continue;
    if (currentIsFresh) {
      noLongerPresent.push(row);
    } else {
      uncertain.push({
        ...row,
        message:
          input.refresh === "failed"
            ? "The notice refresh failed; this copy's current notice status is not confirmed."
            : "The saved notice check is stale or missing; this copy's current notice status is not confirmed.",
      });
    }
  }

  const summary =
    input.refresh === "failed"
      ? `Notice refresh failed. ${newlyWarned.length} newly warned, ${noLongerPresent.length} notices no longer present in a current list, and ${uncertain.length} uncertain.`
      : `${newlyWarned.length} newly warned, ${noLongerPresent.length} notices no longer present in a current list, and ${uncertain.length} uncertain.`;

  return {
    refresh: input.refresh,
    previousLastChecked: input.previous.lastChecked,
    currentLastChecked: input.current.lastChecked,
    newlyWarned,
    noLongerPresent,
    uncertain,
    rows,
    summary,
  };
}
