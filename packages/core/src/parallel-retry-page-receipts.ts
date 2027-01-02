import type { SearchAllResult, SkippedSource } from "./parallel-search.ts";
import type { SearchPageSnapshot } from "./search-page-lifecycle.ts";
import {
  buildSearchSourcePageReceipts,
  type SearchSourcePageReceipt,
  type SearchSourcePageReceipts,
} from "./search-source-page-receipts.ts";

export type ParallelRetryPageFailure = {
  readonly attempt: number;
  readonly reason: SkippedSource["reason"];
  readonly message: string;
  readonly retryAt?: number;
};

export type ParallelRetryPageReceiptAttempt<R> = {
  readonly selectedSources: readonly string[];
  readonly result: SearchAllResult<R>;
};

export type ParallelRetryPageReceipt = SearchSourcePageReceipt & {
  readonly failureHistory: readonly ParallelRetryPageFailure[];
};

export type ParallelRetryPageReceipts<R> = {
  readonly summary: SearchSourcePageReceipts<R>["summary"];
  readonly sources: readonly ParallelRetryPageReceipt[];
};

function copyFailure(
  attempt: number,
  skipped: SkippedSource,
): ParallelRetryPageFailure {
  return Object.freeze({
    attempt,
    reason: skipped.reason,
    message: skipped.message,
    ...(skipped.retryAt === undefined ? {} : { retryAt: skipped.retryAt }),
  });
}

/** Reconcile original page history with selected progressive retry outcomes. */
export function reconcileParallelRetryPageReceipts<R>(
  snapshots: readonly SearchPageSnapshot<R>[],
  attempts: readonly ParallelRetryPageReceiptAttempt<R>[],
): ParallelRetryPageReceipts<R> {
  const original = buildSearchSourcePageReceipts(snapshots);
  const records = new Map<
    string,
    {
      receipt: SearchSourcePageReceipt;
      failures: ParallelRetryPageFailure[];
      currentSkip?: SkippedSource;
      more: boolean;
    }
  >();

  for (const receipt of original.sources) {
    const failures: ParallelRetryPageFailure[] = [];
    let previousFailure: SkippedSource | undefined;
    snapshots.forEach((snapshot, index) => {
      const skipped = snapshot.skipped.find(
        ({ source }) => source === receipt.source,
      );
      if (
        skipped &&
        (previousFailure?.reason !== skipped.reason ||
          previousFailure.message !== skipped.message ||
          previousFailure.retryAt !== skipped.retryAt)
      ) {
        failures.push(copyFailure(index + 1, skipped));
      }
      previousFailure = skipped;
    });
    records.set(receipt.source, {
      receipt,
      failures,
      ...(receipt.skipReason === undefined
        ? {}
        : {
            currentSkip: {
              source: receipt.source,
              reason: receipt.skipReason,
              message: receipt.skipMessage!,
              ...(receipt.retryAt === undefined
                ? {}
                : { retryAt: receipt.retryAt }),
            },
          }),
      more:
        original.summary.sources.find(({ source }) => source === receipt.source)
          ?.more ?? false,
    });
  }

  attempts.forEach((attempt, index) => {
    const attemptNumber = snapshots.length + index + 1;
    if (!Array.isArray(attempt.selectedSources)) {
      throw new TypeError("selectedSources must be an array.");
    }
    const selected = new Set<string>();
    for (const source of attempt.selectedSources) {
      if (selected.has(source))
        throw new RangeError("selected sources must be unique");
      selected.add(source);
      if (!records.has(source))
        throw new RangeError("selected source must match original sources");
    }

    const found = new Map(
      attempt.result.found.map((entry) => [entry.source, entry]),
    );
    const skipped = new Map(
      attempt.result.skipped.map((entry) => [entry.source, entry]),
    );
    for (const source of selected) {
      const record = records.get(source)!;
      const success = found.get(source);
      const failure = skipped.get(source);
      if ((success === undefined) === (failure === undefined)) {
        throw new RangeError(
          "each selected source must have one retry outcome",
        );
      }
      if (failure) {
        record.failures.push(copyFailure(attemptNumber, failure));
        record.currentSkip = failure;
        continue;
      }

      const page = (record.receipt.lastSuccessfulPage ?? 0) + 1;
      const newResultCount = success!.results.length;
      const step = Object.freeze({ page, newResultCount });
      record.receipt = Object.freeze({
        source,
        firstSuccessfulPage: record.receipt.firstSuccessfulPage ?? page,
        lastSuccessfulPage: page,
        steps: Object.freeze([...record.receipt.steps, step]),
      });
      record.more = success!.more;
      record.currentSkip = undefined;
    }
  });

  const sources = original.sources.map(({ source }) => {
    const record = records.get(source)!;
    const {
      skipReason: _skipReason,
      skipMessage: _skipMessage,
      retryAt: _retryAt,
      ...receipt
    } = record.receipt;
    return Object.freeze({
      ...receipt,
      failureHistory: Object.freeze([...record.failures]),
      ...(record.currentSkip === undefined
        ? {}
        : {
            skipReason: record.currentSkip.reason,
            skipMessage: record.currentSkip.message,
            ...(record.currentSkip.retryAt === undefined
              ? {}
              : { retryAt: record.currentSkip.retryAt }),
          }),
    });
  });
  const summarySources = sources.map((receipt) => {
    const record = records.get(receipt.source)!;
    const resultCount = receipt.steps.reduce(
      (total, step) => total + step.newResultCount,
      0,
    );
    const answered = receipt.firstSuccessfulPage !== null;
    const status = !answered
      ? ("failed-before-answer" as const)
      : record.currentSkip
        ? ("partial-failure" as const)
        : record.more
          ? ("more-available" as const)
          : ("complete" as const);
    return Object.freeze({
      source: receipt.source,
      status,
      answered,
      empty: answered && resultCount === 0,
      lastSuccessfulPage: receipt.lastSuccessfulPage,
      resultCount,
      more: record.currentSkip === undefined && record.more,
      ...(record.currentSkip === undefined
        ? {}
        : {
            skipReason: record.currentSkip.reason,
            skipMessage: record.currentSkip.message,
            ...(record.currentSkip.retryAt === undefined
              ? {}
              : { retryAt: record.currentSkip.retryAt }),
          }),
    });
  });
  const skipped = sources.flatMap(({ source }) => {
    const currentSkip = records.get(source)!.currentSkip;
    return currentSkip === undefined ? [] : [Object.freeze({ ...currentSkip })];
  });
  const totalResults = summarySources.reduce(
    (total, source) => total + source.resultCount,
    0,
  );
  const summary = Object.freeze({
    round: original.summary.round + attempts.length,
    hasMore: summarySources.some(({ more }) => more),
    totalResults,
    sourceCount: summarySources.length,
    answeredCount: summarySources.filter(({ answered }) => answered).length,
    failedBeforeAnswerCount: summarySources.filter(({ answered }) => !answered)
      .length,
    partialFailureCount: summarySources.filter(
      ({ status }) => status === "partial-failure",
    ).length,
    sources: Object.freeze(summarySources),
    skipped: Object.freeze(skipped),
  });
  return Object.freeze({ summary, sources: Object.freeze(sources) });
}
