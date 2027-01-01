import type { SearchAllResult, SkippedSource } from "./parallel-search.ts";

export type RetryAttemptOutcome<R> =
  | {
      readonly status: "found";
      readonly source: string;
      readonly results: readonly R[];
      readonly more: boolean;
    }
  | {
      readonly status: "skipped";
      readonly source: string;
      readonly reason: SkippedSource["reason"];
      readonly message: string;
      readonly retryAt?: number;
    };

export type RetryAttemptIndex<R> = {
  readonly outcomes: ReadonlyMap<string, RetryAttemptOutcome<R>>;
  readonly foundSources: readonly string[];
  readonly skippedSources: readonly string[];
};

const SKIP_REASONS: ReadonlySet<string> = new Set([
  "offline",
  "limit-reached",
  "sign-in-needed",
  "bad-response",
  "not-installed",
  "timeout",
  "error",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function formatAttemptLabel(attemptIndex: number | undefined): string {
  return attemptIndex === undefined ? "attempt" : `attempt ${attemptIndex}`;
}

function assertValidSource(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${label} source must be a non-empty string`);
  }
  return value;
}

/** Validate and index one search attempt by unique source name. */
export function indexRetryAttempt<R>(
  attempt: SearchAllResult<R>,
  attemptIndex?: number,
): RetryAttemptIndex<R> {
  const label = formatAttemptLabel(attemptIndex);
  if (!isRecord(attempt)) {
    throw new TypeError(`${label} must be an object with found and skipped`);
  }
  if (!Array.isArray(attempt.found)) {
    throw new TypeError(`${label} found must be an array`);
  }
  if (!Array.isArray(attempt.skipped)) {
    throw new TypeError(`${label} skipped must be an array`);
  }

  const outcomes = new Map<string, RetryAttemptOutcome<R>>();
  const foundSources: string[] = [];
  const skippedSources: string[] = [];

  for (const entry of attempt.found) {
    if (!isRecord(entry)) {
      throw new TypeError(`${label} found entry must be an object`);
    }
    const source = assertValidSource(entry.source, `${label} found`);
    if (!Array.isArray(entry.results)) {
      throw new TypeError(`${label} found entry results must be an array`);
    }
    if (typeof entry.more !== "boolean") {
      throw new TypeError(`${label} found entry more must be a boolean`);
    }
    if (outcomes.has(source)) {
      throw new RangeError(
        `${label} contains duplicate found entry for source "${source}"`,
      );
    }
    outcomes.set(source, {
      status: "found",
      source,
      results: [...(entry.results as R[])],
      more: entry.more,
    });
    foundSources.push(source);
  }

  for (const entry of attempt.skipped) {
    if (!isRecord(entry)) {
      throw new TypeError(`${label} skipped entry must be an object`);
    }
    const source = assertValidSource(entry.source, `${label} skipped`);
    if (typeof entry.reason !== "string" || !SKIP_REASONS.has(entry.reason)) {
      throw new TypeError(
        `${label} skipped entry reason is invalid for source "${source}"`,
      );
    }
    if (typeof entry.message !== "string") {
      throw new TypeError(
        `${label} skipped entry message must be a string for source "${source}"`,
      );
    }
    if (
      entry.retryAt !== undefined &&
      (typeof entry.retryAt !== "number" || !Number.isFinite(entry.retryAt))
    ) {
      throw new TypeError(
        `${label} skipped entry retryAt must be a finite number for source "${source}"`,
      );
    }
    const existing = outcomes.get(source);
    if (existing) {
      const kind =
        existing.status === "found"
          ? "conflicting found and skipped entries"
          : "duplicate skipped entry";
      throw new RangeError(`${label} contains ${kind} for source "${source}"`);
    }
    outcomes.set(source, {
      status: "skipped",
      source,
      reason: entry.reason as SkippedSource["reason"],
      message: entry.message,
      ...(entry.retryAt === undefined ? {} : { retryAt: entry.retryAt }),
    });
    skippedSources.push(source);
  }

  return { outcomes, foundSources, skippedSources };
}

/** Validate and index an ordered list of search attempts up front. */
export function indexRetryAttempts<R>(
  attempts: readonly SearchAllResult<R>[],
): RetryAttemptIndex<R>[] {
  if (!Array.isArray(attempts)) {
    throw new TypeError("attempts must be an array");
  }
  return attempts.map((attempt, index) => indexRetryAttempt(attempt, index));
}
