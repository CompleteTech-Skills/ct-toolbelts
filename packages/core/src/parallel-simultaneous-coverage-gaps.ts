import type { SearchAllResult, SkippedSource } from "./parallel-search.ts";

export type CoverageGapAttemptOutcome =
  "complete" | "partial" | "total-outage" | "no-sources";

export type SkippedSourceReasonDetail = {
  readonly source: string;
  readonly reason: SkippedSource["reason"];
  readonly message: string;
  readonly retryAt?: number;
};

export type SimultaneousCoverageGapOccurrence = {
  readonly attempt: number;
  readonly outcome: "partial" | "total-outage";
  readonly totalOutage: boolean;
  readonly respondingSources: readonly string[];
  readonly omittedSources: readonly string[];
  readonly listingCount: number;
  readonly reasons: readonly SkippedSourceReasonDetail[];
};

export type SimultaneousCoverageGapGroup = {
  readonly sources: readonly string[];
  readonly attempts: readonly number[];
  readonly totalOutageAttempts: readonly number[];
  readonly occurrences: readonly SimultaneousCoverageGapOccurrence[];
};

export type CoverageGapAttemptSummary = {
  readonly attempt: number;
  readonly outcome: CoverageGapAttemptOutcome;
  readonly totalOutage: boolean;
  readonly respondingSources: readonly string[];
  readonly skippedSources: readonly string[];
  readonly omittedSources: readonly string[];
  readonly listingCount: number;
  readonly reasons: readonly SkippedSourceReasonDetail[];
};

export type SimultaneousCoverageGapReport = {
  readonly knownSources: readonly string[];
  readonly totalAttempts: number;
  readonly completeAttempts: readonly number[];
  readonly totalOutageAttempts: readonly number[];
  readonly attempts: readonly CoverageGapAttemptSummary[];
  readonly groups: readonly SimultaneousCoverageGapGroup[];
};

type ParsedAttempt = {
  attempt: number;
  respondingSources: string[];
  skippedSources: string[];
  listingCount: number;
  reasons: SkippedSourceReasonDetail[];
  presentSources: Set<string>;
};

type MutableGroup = {
  sources: string[];
  attempts: number[];
  totalOutageAttempts: number[];
  occurrences: SimultaneousCoverageGapOccurrence[];
};

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function toReasonDetail(entry: SkippedSource): SkippedSourceReasonDetail {
  return Object.freeze({
    source: entry.source,
    reason: entry.reason,
    message: entry.message,
    ...(entry.retryAt === undefined ? {} : { retryAt: entry.retryAt }),
  });
}

function parseAttempt<R>(
  snapshot: SearchAllResult<R>,
  attempt: number,
): ParsedAttempt {
  const presentSources = new Set<string>();
  const respondingSources: string[] = [];
  const skippedEntries: SkippedSource[] = [];
  let listingCount = 0;

  const claim = (source: string) => {
    if (presentSources.has(source)) {
      throw new RangeError(
        `source names must be unique in attempt ${attempt}: ${source}`,
      );
    }
    presentSources.add(source);
  };

  for (const entry of snapshot.found) {
    claim(entry.source);
    respondingSources.push(entry.source);
    listingCount += entry.results.length;
  }

  for (const entry of snapshot.skipped) {
    claim(entry.source);
    skippedEntries.push(entry);
  }

  respondingSources.sort(compareStrings);
  skippedEntries.sort((left, right) =>
    compareStrings(left.source, right.source),
  );

  return {
    attempt,
    respondingSources,
    skippedSources: skippedEntries.map((entry) => entry.source),
    listingCount,
    reasons: skippedEntries.map(toReasonDetail),
    presentSources,
  };
}

/**
 * Identifies distinct groups of sources that were skipped together across
 * ordered SearchAllResult snapshots without scheduling retries or diagnosing causes.
 */
export function summarizeSimultaneousCoverageGaps<R>(
  snapshots: readonly SearchAllResult<R>[],
): SimultaneousCoverageGapReport {
  const knownSourceSet = new Set<string>();
  const parsedAttempts: ParsedAttempt[] = [];

  for (let index = 0; index < snapshots.length; index += 1) {
    const parsed = parseAttempt(snapshots[index]!, index + 1);
    parsedAttempts.push(parsed);
    for (const source of parsed.presentSources) {
      knownSourceSet.add(source);
    }
  }

  const knownSources = [...knownSourceSet].sort(compareStrings);
  const completeAttempts: number[] = [];
  const totalOutageAttempts: number[] = [];
  const attempts: CoverageGapAttemptSummary[] = [];
  const groupsByKey = new Map<string, MutableGroup>();

  for (const parsed of parsedAttempts) {
    const omittedSources = Object.freeze(
      knownSources.filter((source) => !parsed.presentSources.has(source)),
    );
    const respondingSources = Object.freeze([...parsed.respondingSources]);
    const skippedSources = Object.freeze([...parsed.skippedSources]);
    const reasons = Object.freeze([...parsed.reasons]);

    let outcome: CoverageGapAttemptOutcome;
    if (skippedSources.length === 0) {
      outcome = respondingSources.length > 0 ? "complete" : "no-sources";
    } else {
      outcome = respondingSources.length > 0 ? "partial" : "total-outage";
    }

    const totalOutage = outcome === "total-outage";
    if (outcome === "complete") completeAttempts.push(parsed.attempt);
    if (totalOutage) totalOutageAttempts.push(parsed.attempt);

    attempts.push(
      Object.freeze({
        attempt: parsed.attempt,
        outcome,
        totalOutage,
        respondingSources,
        skippedSources,
        omittedSources,
        listingCount: parsed.listingCount,
        reasons,
      }),
    );

    if (outcome === "partial" || outcome === "total-outage") {
      const key = JSON.stringify(skippedSources);
      let group = groupsByKey.get(key);
      if (!group) {
        group = {
          sources: [...skippedSources],
          attempts: [],
          totalOutageAttempts: [],
          occurrences: [],
        };
        groupsByKey.set(key, group);
      }

      group.attempts.push(parsed.attempt);
      if (totalOutage) group.totalOutageAttempts.push(parsed.attempt);
      group.occurrences.push(
        Object.freeze({
          attempt: parsed.attempt,
          outcome,
          totalOutage,
          respondingSources,
          omittedSources,
          listingCount: parsed.listingCount,
          reasons,
        }),
      );
    }
  }

  const groups = Object.freeze(
    [...groupsByKey.values()].map((group) =>
      Object.freeze({
        sources: Object.freeze(group.sources),
        attempts: Object.freeze(group.attempts),
        totalOutageAttempts: Object.freeze(group.totalOutageAttempts),
        occurrences: Object.freeze(group.occurrences),
      }),
    ),
  );

  return Object.freeze({
    knownSources: Object.freeze(knownSources),
    totalAttempts: snapshots.length,
    completeAttempts: Object.freeze(completeAttempts),
    totalOutageAttempts: Object.freeze(totalOutageAttempts),
    attempts: Object.freeze(attempts),
    groups,
  });
}
