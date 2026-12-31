import type {
  ConnectorResult,
  FailureKind,
} from "../../connectors/src/connector-contract.ts";

export type ReplayTotalCertaintyEntry = {
  query: string;
  run: string;
  page: number;
  result: ConnectorResult;
};

export type ReplayTotalSnapshot = { count: number; exact: boolean };

export type ReplayTotalPageAttempt = {
  page: number;
  attempt: number;
  outcome: "success" | "failure";
  total: ReplayTotalSnapshot | null;
  returned: number | null;
  dropped: number | null;
  more: boolean | null;
  failureKind?: FailureKind;
};

export type ReplayTotalRunComparison = {
  run: string;
  pages: ReplayTotalPageAttempt[];
  complete: boolean;
  comparable: boolean;
  observed: number | null;
  finalExact: ReplayTotalSnapshot | null;
  matchesFinalExact: boolean | null;
  blockers: string[];
};

export type ReplayTotalQueryComparison = {
  query: string;
  finalExact: ReplayTotalSnapshot | null;
  runs: ReplayTotalRunComparison[];
  changes: {
    page: number;
    kind: "count-changed" | "became-exact";
    previous: ReplayTotalSnapshot;
    current: ReplayTotalSnapshot;
  }[];
};

type MutableAttempt = ReplayTotalPageAttempt;
type MutableRun = {
  query: string;
  run: string;
  pages: Map<number, MutableAttempt[]>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function copyTotal(
  total: { count: number; exact: boolean } | undefined,
): ReplayTotalSnapshot | null {
  if (total === undefined) return null;
  if (
    !Number.isSafeInteger(total.count) ||
    total.count < 0 ||
    typeof total.exact !== "boolean"
  ) {
    throw new RangeError("Connector replay total is invalid.");
  }
  return { count: total.count, exact: total.exact };
}

function validateEntry(
  value: unknown,
  index: number,
): ReplayTotalCertaintyEntry {
  if (
    !isRecord(value) ||
    typeof value.query !== "string" ||
    value.query.trim().length === 0 ||
    typeof value.run !== "string" ||
    value.run.trim().length === 0 ||
    !Number.isSafeInteger(value.page) ||
    (value.page as number) < 1 ||
    !isRecord(value.result) ||
    typeof value.result.ok !== "boolean"
  ) {
    throw new RangeError(`Invalid connector replay entry at index ${index}.`);
  }
  if (value.result.ok) {
    if (
      !Array.isArray(value.result.results) ||
      !Number.isSafeInteger(value.result.dropped) ||
      (value.result.dropped as number) < 0 ||
      typeof value.result.more !== "boolean"
    ) {
      throw new RangeError(`Invalid successful replay page at index ${index}.`);
    }
    copyTotal(
      value.result.total as { count: number; exact: boolean } | undefined,
    );
  } else if (
    typeof value.result.kind !== "string" ||
    typeof value.result.message !== "string"
  ) {
    throw new RangeError(`Invalid failed replay page at index ${index}.`);
  }
  return value as unknown as ReplayTotalCertaintyEntry;
}

/** Compare complete recorded page runs with each query's last reported exact total. */
export function compareReplayTotalCertainty(
  entries: readonly ReplayTotalCertaintyEntry[],
): ReplayTotalQueryComparison[] {
  if (!Array.isArray(entries)) {
    throw new TypeError("Connector replay entries must be an array.");
  }

  const queries = new Map<
    string,
    {
      runs: Map<string, MutableRun>;
      totals: { page: number; total: ReplayTotalSnapshot }[];
      changes: ReplayTotalQueryComparison["changes"];
      previousTotal: ReplayTotalSnapshot | null;
    }
  >();
  entries.forEach((rawEntry, index) => {
    const entry = validateEntry(rawEntry, index);
    let query = queries.get(entry.query);
    if (!query) {
      query = { runs: new Map(), totals: [], changes: [], previousTotal: null };
      queries.set(entry.query, query);
    }
    let run = query.runs.get(entry.run);
    if (!run) {
      run = { query: entry.query, run: entry.run, pages: new Map() };
      query.runs.set(entry.run, run);
    }
    let attempts = run.pages.get(entry.page);
    if (!attempts) {
      attempts = [];
      run.pages.set(entry.page, attempts);
    }
    const attempt: MutableAttempt = entry.result.ok
      ? {
          page: entry.page,
          attempt: attempts.length + 1,
          outcome: "success",
          total: copyTotal(entry.result.total),
          returned: entry.result.results.length,
          dropped: entry.result.dropped,
          more: entry.result.more,
        }
      : {
          page: entry.page,
          attempt: attempts.length + 1,
          outcome: "failure",
          total: null,
          returned: null,
          dropped: null,
          more: null,
          failureKind: entry.result.kind,
        };
    attempts.push(attempt);
    if (attempt.total !== null) {
      if (query.previousTotal !== null) {
        if (query.previousTotal.count !== attempt.total.count) {
          query.changes.push({
            page: entry.page,
            kind: "count-changed",
            previous: { ...query.previousTotal },
            current: { ...attempt.total },
          });
        }
        if (!query.previousTotal.exact && attempt.total.exact) {
          query.changes.push({
            page: entry.page,
            kind: "became-exact",
            previous: { ...query.previousTotal },
            current: { ...attempt.total },
          });
        }
      }
      query.previousTotal = { ...attempt.total };
      if (attempt.total.exact)
        query.totals.push({ page: entry.page, total: attempt.total });
    }
  });

  return [...queries.entries()].map(([queryName, query]) => {
    const lastExact = query.totals.at(-1);
    const finalExact = lastExact ? { ...lastExact.total } : null;
    const runs = [...query.runs.values()].map(
      (run): ReplayTotalRunComparison => {
        const pageNumbers = [...run.pages.keys()].sort((a, b) => a - b);
        const attemptsInPageOrder = pageNumbers.flatMap((page) =>
          run.pages.get(page)!,
        );
        const latestByPage = new Map(
          pageNumbers.map((page) => [page, run.pages.get(page)!.at(-1)!]),
        );
        const blockers: string[] = [];
        const maximumPage = pageNumbers.at(-1) ?? 0;
        let complete = maximumPage > 0;
        for (let page = 1; page <= maximumPage; page += 1) {
          const pageAttempts = run.pages.get(page);
          if (!pageAttempts) {
            complete = false;
            blockers.push(`page-gap:${page}`);
            continue;
          }
          if (pageAttempts.length > 1) blockers.push(`retried-page:${page}`);
          const latest = pageAttempts.at(-1)!;
          if (latest.outcome === "failure") {
            complete = false;
            blockers.push(`failed-page:${page}`);
          } else if (latest.more === true && page === maximumPage) {
            complete = false;
            blockers.push(`continuation-open:${page}`);
          }
        }
        for (const page of pageNumbers) {
          const latest = latestByPage.get(page)!;
          if (latest.outcome === "success" && latest.dropped! > 0) {
            blockers.push(`dropped-rows:${page}:${latest.dropped}`);
          }
        }
        if (finalExact === null) blockers.push("no-final-exact-total");
        const observed = complete
          ? [...latestByPage.values()].reduce(
              (sum, page) => sum + (page.returned ?? 0),
              0,
            )
          : null;
        const comparable =
          complete &&
          finalExact !== null &&
          blockers.every(
            (item) =>
              !item.startsWith("retried-page:") &&
              !item.startsWith("dropped-rows:"),
          );
        return {
          run: run.run,
          pages: attemptsInPageOrder,
          complete,
          comparable,
          observed,
          finalExact,
          matchesFinalExact: comparable ? observed === finalExact!.count : null,
          blockers,
        };
      },
    );
    return { query: queryName, finalExact, runs, changes: query.changes };
  });
}
