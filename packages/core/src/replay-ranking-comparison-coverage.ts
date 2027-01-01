import type {
  ConnectorResult,
  FailureKind,
} from "../../connectors/src/connector-contract.ts";
import {
  compareReplayRankingDifferences,
  type ReplayRankingDifference,
} from "./replay-ranking-differences.ts";

export type ReplayRankingCoverageSide =
  | {
      ok: true;
      resultCount: number;
      empty: boolean;
    }
  | {
      ok: false;
      kind: FailureKind;
    };

export type ReplayRankingCoverageStatus =
  | "comparable"
  | "first-failed"
  | "second-failed"
  | "both-failed"
  | "missing-first"
  | "missing-second";

export type ReplayRankingCoveragePage = {
  page: number;
  status: ReplayRankingCoverageStatus;
  first: ReplayRankingCoverageSide | null;
  second: ReplayRankingCoverageSide | null;
  equal: boolean | null;
  difference: ReplayRankingDifference | null;
};

export type ReplayRankingCoverageSummary = {
  totalPages: number;
  firstPages: number;
  secondPages: number;
  sharedPages: number;
  comparablePages: number;
  equalComparablePages: number;
  differentComparablePages: number;
  emptyComparablePages: number;
  skippedPages: number;
  firstFailedPages: number;
  secondFailedPages: number;
  bothFailedPages: number;
  missingFirstPages: number;
  missingSecondPages: number;
};

export type ReplayRankingComparisonCoverage = {
  summary: ReplayRankingCoverageSummary;
  pages: ReplayRankingCoveragePage[];
  differences: ReplayRankingDifference[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertTrace(
  value: unknown,
  label: "first" | "second",
): asserts value is readonly ConnectorResult[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${label} trace must be an array of ConnectorResult.`);
  }
  for (let pageIndex = 0; pageIndex < value.length; pageIndex += 1) {
    const entry = value[pageIndex];
    if (!isRecord(entry) || typeof entry.ok !== "boolean") {
      throw new TypeError(`${label}[${pageIndex}] must be a ConnectorResult.`);
    }
    if (!entry.ok) {
      if (typeof entry.kind !== "string") {
        throw new TypeError(
          `${label}[${pageIndex}] failure must include a failure kind.`,
        );
      }
      continue;
    }
    if (!Array.isArray(entry.results)) {
      throw new TypeError(
        `${label}[${pageIndex}] success must include a results array.`,
      );
    }
    for (let rowIndex = 0; rowIndex < entry.results.length; rowIndex += 1) {
      const row = entry.results[rowIndex];
      if (
        !isRecord(row) ||
        typeof row.source !== "string" ||
        typeof row.name !== "string" ||
        typeof row.listingUrl !== "string"
      ) {
        throw new TypeError(
          `${label}[${pageIndex}].results[${rowIndex}] must include source, name, and listingUrl.`,
        );
      }
    }
  }
}

function summarizeSide(entry: ConnectorResult): ReplayRankingCoverageSide {
  if (!entry.ok) {
    return {
      ok: false,
      kind: entry.kind,
    };
  }
  return {
    ok: true,
    resultCount: entry.results.length,
    empty: entry.results.length === 0,
  };
}

/**
 * Produces a page-by-page coverage report for comparing two offline connector
 * replay traces. Uses `compareReplayRankingDifferences` for every comparable
 * pair while retaining global 1-based page numbers, distinguishing empty
 * successes, failures on either or both sides, and missing counterparts, and
 * excluding listing descriptions and failure messages from the report.
 */
export function buildReplayRankingComparisonCoverage(
  first: readonly ConnectorResult[],
  second: readonly ConnectorResult[],
): ReplayRankingComparisonCoverage {
  assertTrace(first, "first");
  assertTrace(second, "second");

  const totalPages = Math.max(first.length, second.length);
  const sharedPages = Math.min(first.length, second.length);

  const pages: ReplayRankingCoveragePage[] = [];
  const differences: ReplayRankingDifference[] = [];

  let comparablePages = 0;
  let equalComparablePages = 0;
  let differentComparablePages = 0;
  let emptyComparablePages = 0;
  let firstFailedPages = 0;
  let secondFailedPages = 0;
  let bothFailedPages = 0;
  let missingFirstPages = 0;
  let missingSecondPages = 0;

  for (let pageIndex = 0; pageIndex < totalPages; pageIndex += 1) {
    const page = pageIndex + 1;
    const left = pageIndex < first.length ? first[pageIndex] : undefined;
    const right = pageIndex < second.length ? second[pageIndex] : undefined;

    if (left === undefined && right !== undefined) {
      missingFirstPages += 1;
      pages.push({
        page,
        status: "missing-first",
        first: null,
        second: summarizeSide(right),
        equal: null,
        difference: null,
      });
      continue;
    }

    if (left !== undefined && right === undefined) {
      missingSecondPages += 1;
      pages.push({
        page,
        status: "missing-second",
        first: summarizeSide(left),
        second: null,
        equal: null,
        difference: null,
      });
      continue;
    }

    if (left === undefined || right === undefined) {
      continue;
    }

    const leftSummary = summarizeSide(left);
    const rightSummary = summarizeSide(right);

    if (!left.ok && !right.ok) {
      bothFailedPages += 1;
      pages.push({
        page,
        status: "both-failed",
        first: leftSummary,
        second: rightSummary,
        equal: null,
        difference: null,
      });
      continue;
    }

    if (!left.ok) {
      firstFailedPages += 1;
      pages.push({
        page,
        status: "first-failed",
        first: leftSummary,
        second: rightSummary,
        equal: null,
        difference: null,
      });
      continue;
    }

    if (!right.ok) {
      secondFailedPages += 1;
      pages.push({
        page,
        status: "second-failed",
        first: leftSummary,
        second: rightSummary,
        equal: null,
        difference: null,
      });
      continue;
    }

    comparablePages += 1;
    if (left.results.length === 0 && right.results.length === 0) {
      emptyComparablePages += 1;
    }

    const comparison = compareReplayRankingDifferences([left], [right]);
    if (comparison.equal) {
      equalComparablePages += 1;
      pages.push({
        page,
        status: "comparable",
        first: leftSummary,
        second: rightSummary,
        equal: true,
        difference: null,
      });
      continue;
    }

    differentComparablePages += 1;
    const difference: ReplayRankingDifference = {
      ...comparison.difference,
      page,
    };
    differences.push(difference);
    pages.push({
      page,
      status: "comparable",
      first: leftSummary,
      second: rightSummary,
      equal: false,
      difference,
    });
  }

  return {
    summary: {
      totalPages,
      firstPages: first.length,
      secondPages: second.length,
      sharedPages,
      comparablePages,
      equalComparablePages,
      differentComparablePages,
      emptyComparablePages,
      skippedPages: firstFailedPages + secondFailedPages + bothFailedPages,
      firstFailedPages,
      secondFailedPages,
      bothFailedPages,
      missingFirstPages,
      missingSecondPages,
    },
    pages,
    differences,
  };
}
