import type { SearchSourcePageReceipts } from "./search-source-page-receipts.ts";

export type ParallelPageArrival = {
  readonly page: number;
  readonly at: number;
};

export type ParallelSourceTiming = {
  readonly source: string;
  readonly arrivals: readonly ParallelPageArrival[];
  readonly terminalAt?: number;
  readonly terminalStatus?: "completed" | "timed-out" | "skipped";
};

export type ParallelFirstResultDelay = {
  readonly firstNonemptySuccess: {
    readonly source: string;
    readonly page: number;
    readonly at: number;
  } | null;
  readonly finalCompletionAt: number | null;
  readonly waitingAfterFirstResultMs: number | null;
  readonly interveningUsablePageCount: number;
  readonly sourcesOutstandingAtFirstSuccess: readonly string[];
  readonly sourceTerminals: readonly {
    readonly source: string;
    readonly status: "completed" | "timed-out" | "skipped" | "unknown";
    readonly at: number | null;
  }[];
  readonly missingTimingSources: readonly string[];
  readonly noHits: boolean;
};

type UsableArrival = {
  readonly source: string;
  readonly page: number;
  readonly at: number;
};

function validTime(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareUsableArrival(
  left: UsableArrival,
  right: UsableArrival,
): number {
  return (
    left.at - right.at ||
    compareCodeUnits(left.source, right.source) ||
    left.page - right.page
  );
}

/** Analyze simulated, same-clock arrivals paired with existing page receipts. */
export function summarizeParallelFirstResultDelay<R>(
  receipts: SearchSourcePageReceipts<R>,
  timings: readonly ParallelSourceTiming[],
): ParallelFirstResultDelay {
  if (!Array.isArray(timings)) {
    throw new TypeError("Source timings must be an array.");
  }
  const timingBySource = new Map<string, ParallelSourceTiming>();
  for (const timing of timings) {
    if (
      !timing ||
      typeof timing.source !== "string" ||
      timingBySource.has(timing.source)
    ) {
      throw new RangeError("Source timing names must be unique strings.");
    }
    if (!Array.isArray(timing.arrivals)) {
      throw new TypeError(`Arrivals for ${timing.source} must be an array.`);
    }
    const pages = new Set<number>();
    for (const arrival of timing.arrivals) {
      if (
        !Number.isSafeInteger(arrival.page) ||
        arrival.page < 1 ||
        !validTime(arrival.at) ||
        pages.has(arrival.page)
      ) {
        throw new RangeError(`Invalid page arrival for ${timing.source}.`);
      }
      pages.add(arrival.page);
    }
    if (timing.terminalAt !== undefined && !validTime(timing.terminalAt)) {
      throw new RangeError(`Invalid terminal time for ${timing.source}.`);
    }
    if (
      timing.terminalAt !== undefined &&
      timing.arrivals.some(
        ({ at }: ParallelPageArrival) => at > timing.terminalAt!,
      )
    ) {
      throw new RangeError(
        `Page arrival follows terminal time for ${timing.source}.`,
      );
    }
    if (
      (timing.terminalAt === undefined) !==
      (timing.terminalStatus === undefined)
    ) {
      throw new RangeError(
        `Terminal time and status must be supplied together for ${timing.source}.`,
      );
    }
    if (
      timing.terminalStatus !== undefined &&
      !["completed", "timed-out", "skipped"].includes(timing.terminalStatus)
    ) {
      throw new RangeError(`Invalid terminal status for ${timing.source}.`);
    }
    timingBySource.set(timing.source, timing);
  }

  const missingTimingSources: string[] = [];
  const usable: UsableArrival[] = [];
  let hasUntimedHit = false;
  const noHits = !receipts.sources.some((source) =>
    source.steps.some((step) => step.newResultCount > 0),
  );
  for (const source of receipts.sources) {
    const timing = timingBySource.get(source.source);
    if (!timing) {
      missingTimingSources.push(source.source);
      if (source.steps.some((step) => step.newResultCount > 0)) {
        hasUntimedHit = true;
      }
      continue;
    }
    const arrivals = new Map(
      timing.arrivals.map((arrival) => [arrival.page, arrival.at]),
    );
    let stepsInOrder = source.steps;
    for (let index = 1; index < source.steps.length; index += 1) {
      if (source.steps[index].page < source.steps[index - 1].page) {
        stepsInOrder = [...source.steps].sort(
          (left, right) => left.page - right.page,
        );
        break;
      }
    }
    let previousPageAt: number | undefined;
    for (const step of stepsInOrder) {
      const at = arrivals.get(step.page);
      if (at === undefined) {
        missingTimingSources.push(source.source);
        if (step.newResultCount > 0) hasUntimedHit = true;
        continue;
      }
      if (timing.terminalAt !== undefined && at > timing.terminalAt) {
        throw new RangeError(
          `Page arrival follows terminal time for ${source.source}.`,
        );
      }
      if (previousPageAt !== undefined && at < previousPageAt) {
        throw new RangeError(
          `Page arrival precedes earlier page arrival for ${source.source}.`,
        );
      }
      previousPageAt = at;
      if (step.newResultCount > 0)
        usable.push({ source: source.source, page: step.page, at });
    }
    if (timing.terminalAt === undefined) {
      if (!missingTimingSources.includes(source.source))
        missingTimingSources.push(source.source);
    }
  }
  for (const source of timingBySource.keys()) {
    if (!receipts.sources.some((entry) => entry.source === source)) {
      throw new RangeError(`Timing has no matching page receipt: ${source}`);
    }
  }

  let first: UsableArrival | null = null;
  if (!hasUntimedHit) {
    for (const entry of usable) {
      if (first === null || compareUsableArrival(entry, first) < 0) {
        first = entry;
      }
    }
  }
  const terminalTimes = receipts.sources.map(
    (source) => timingBySource.get(source.source)?.terminalAt,
  );
  const allTerminalsKnown = terminalTimes.every((at) => at !== undefined);
  const finalCompletionAt =
    receipts.sources.length > 0 && allTerminalsKnown
      ? Math.max(...(terminalTimes as number[]))
      : null;
  const sourcesOutstandingAtFirstSuccess =
    first === null
      ? []
      : receipts.sources
          .filter((source) => {
            const terminalAt = timingBySource.get(source.source)?.terminalAt;
            return terminalAt === undefined || terminalAt > first.at;
          })
          .map(({ source }) => source)
          .sort(compareCodeUnits);
  const sourceTerminals = receipts.sources.map((source) => {
    const timing = timingBySource.get(source.source);
    const status = timing?.terminalStatus;
    return Object.freeze({
      source: source.source,
      status: status ?? ("unknown" as const),
      at: timing?.terminalAt ?? null,
    });
  });
  const interveningUsablePageCount =
    first === null
      ? 0
      : usable.filter(
          ({ at }) =>
            at > first.at &&
            (finalCompletionAt === null || at <= finalCompletionAt),
        ).length;

  return Object.freeze({
    firstNonemptySuccess: first === null ? null : Object.freeze(first),
    finalCompletionAt,
    waitingAfterFirstResultMs:
      first === null || finalCompletionAt === null
        ? null
        : finalCompletionAt - first.at,
    interveningUsablePageCount,
    sourcesOutstandingAtFirstSuccess: Object.freeze(
      sourcesOutstandingAtFirstSuccess,
    ),
    sourceTerminals: Object.freeze(sourceTerminals),
    missingTimingSources: Object.freeze(
      [...new Set(missingTimingSources)].sort(compareCodeUnits),
    ),
    noHits,
  });
}
