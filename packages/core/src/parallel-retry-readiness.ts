import type { SkippedSource } from "./parallel-search.ts";

export type RetryReadinessStatus = "ready" | "waiting" | "unspecified";

export type SkippedSourceRetryReadiness = {
  readonly source: string;
  readonly reason: SkippedSource["reason"];
  readonly message: string;
  readonly status: RetryReadinessStatus;
  readonly retryAt?: number;
  readonly remainingMs?: number;
};

export type ParallelRetryReadiness = {
  readonly now: number;
  readonly entries: readonly SkippedSourceRetryReadiness[];
  readonly ready: readonly SkippedSourceRetryReadiness[];
  readonly waiting: readonly SkippedSourceRetryReadiness[];
  readonly unspecified: readonly SkippedSourceRetryReadiness[];
  readonly nextRetryAt: number | null;
};

const VALID_SKIP_REASONS = new Set<string>([
  "offline",
  "limit-reached",
  "sign-in-needed",
  "bad-response",
  "not-installed",
  "timeout",
  "error",
]);

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeNumber(value: number): number {
  return value === 0 ? 0 : value;
}

function compareByRetryTimeThenSource(
  left: SkippedSourceRetryReadiness,
  right: SkippedSourceRetryReadiness,
): number {
  const diff = (left.retryAt ?? 0) - (right.retryAt ?? 0);
  return diff !== 0 ? diff : compareText(left.source, right.source);
}

/**
 * Pure calculation that classifies skipped sources from a single search
 * snapshot against an explicit clock value.
 *
 * Pass the `skipped` array from each new search snapshot to replace the view
 * so recovered sources disappear and updated retry times take effect. Never
 * fabricates a retry delay for sources without `retryAt`.
 */
export function evaluateParallelRetryReadiness(
  skipped: readonly SkippedSource[],
  now: number,
): ParallelRetryReadiness {
  if (typeof now !== "number" || !Number.isFinite(now)) {
    throw new RangeError("now must be a finite timestamp in milliseconds.");
  }
  if (!Array.isArray(skipped)) {
    throw new TypeError("skipped must be an array.");
  }

  const normalizedNow = normalizeNumber(now);
  const seen = new Set<string>();
  const ready: SkippedSourceRetryReadiness[] = [];
  const waiting: SkippedSourceRetryReadiness[] = [];
  const unspecified: SkippedSourceRetryReadiness[] = [];

  for (const entry of skipped) {
    if (
      !isRecord(entry) ||
      typeof entry.source !== "string" ||
      entry.source.length === 0 ||
      typeof entry.reason !== "string" ||
      !VALID_SKIP_REASONS.has(entry.reason) ||
      typeof entry.message !== "string" ||
      (entry.retryAt !== undefined &&
        (typeof entry.retryAt !== "number" || !Number.isFinite(entry.retryAt)))
    ) {
      throw new RangeError("Invalid skipped source entry.");
    }
    if (seen.has(entry.source)) {
      throw new RangeError(`Duplicate skipped source entry: ${entry.source}`);
    }
    seen.add(entry.source);

    const reason = entry.reason as SkippedSource["reason"];

    if (entry.retryAt === undefined) {
      unspecified.push(
        Object.freeze({
          source: entry.source,
          reason,
          message: entry.message,
          status: "unspecified",
        }),
      );
      continue;
    }

    const retryAt = normalizeNumber(entry.retryAt);
    if (retryAt <= normalizedNow) {
      ready.push(
        Object.freeze({
          source: entry.source,
          reason,
          message: entry.message,
          status: "ready",
          retryAt,
          remainingMs: 0,
        }),
      );
    } else {
      waiting.push(
        Object.freeze({
          source: entry.source,
          reason,
          message: entry.message,
          status: "waiting",
          retryAt,
          remainingMs: retryAt - normalizedNow,
        }),
      );
    }
  }

  ready.sort(compareByRetryTimeThenSource);
  waiting.sort(compareByRetryTimeThenSource);
  unspecified.sort((left, right) => compareText(left.source, right.source));

  const entries = [...ready, ...waiting, ...unspecified].sort((left, right) =>
    compareText(left.source, right.source),
  );

  const nextRetryAt = waiting.length > 0 ? waiting[0]!.retryAt! : null;

  return Object.freeze({
    now: normalizedNow,
    entries: Object.freeze(entries),
    ready: Object.freeze(ready),
    waiting: Object.freeze(waiting),
    unspecified: Object.freeze(unspecified),
    nextRetryAt,
  });
}
