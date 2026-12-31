import {
  searchAllSources,
  type SearchSource,
  type SourceAnswer,
  type StartTimer,
} from "./parallel-search.ts";

type CompletedSourceTimelineEntry = {
  readonly source: string;
  readonly status: "completed";
  readonly elapsedMs: number;
  readonly resultCount: number;
};

type SkippedSourceTimelineEntry = {
  readonly source: string;
  readonly status: "skipped";
  readonly reason: string;
};

export type SourceSuccessTimeBreakdownEntry =
  CompletedSourceTimelineEntry | SkippedSourceTimelineEntry;

export type SourceSuccessTimeBreakdown = {
  readonly timeline: readonly SourceSuccessTimeBreakdownEntry[];
};

export type MonotonicNow = () => number;

/**
 * Run the existing source search and return a text-free, request-ordered
 * account of successful source completion times and final skip reasons.
 */
export async function searchAllSourcesWithSuccessTimeBreakdown<I, R>(
  sources: readonly SearchSource<I, R>[],
  input: I,
  options: {
    timeLimitMs: number;
    startTimer?: StartTimer;
    signal?: AbortSignal;
    monotonicNow?: MonotonicNow;
  },
): Promise<SourceSuccessTimeBreakdown> {
  const monotonicNow = options.monotonicNow ?? (() => performance.now());
  const runStartedAt = monotonicNow();
  if (!Number.isFinite(runStartedAt)) {
    throw new RangeError("monotonicNow must return a finite number");
  }

  const completed = new Map<
    string,
    { elapsedMs: number; resultCount: number }
  >();
  let finished = false;
  const observedSources: SearchSource<I, R>[] = sources.map((source) => ({
    source: source.source,
    search(inputValue, signal) {
      let search: SearchSource<I, R>["search"];
      try {
        search = source.search;
      } catch (error) {
        return Promise.reject(error);
      }
      if (typeof search !== "function") {
        return Promise.reject(
          new TypeError("Source search must be a function"),
        );
      }
      let returned: Promise<SourceAnswer<R>>;
      try {
        returned = Promise.resolve(
          Reflect.apply(search, source, [inputValue, signal]),
        );
      } catch (error) {
        return Promise.reject(error);
      }
      return returned.then((answer) => {
        if (
          !finished &&
          typeof answer === "object" &&
          answer !== null &&
          "ok" in answer &&
          answer.ok === true &&
          "results" in answer &&
          Array.isArray(answer.results)
        ) {
          const completedAt = monotonicNow();
          if (!Number.isFinite(completedAt)) {
            throw new RangeError("monotonicNow must return a finite number");
          }
          completed.set(source.source, {
            elapsedMs: Math.max(0, completedAt - runStartedAt),
            resultCount: answer.results.length,
          });
        }
        return answer;
      });
    },
  }));

  const result = await searchAllSources(observedSources, input, options);
  finished = true;
  const skippedBySource = new Map(
    result.skipped.map((entry) => [entry.source, entry.reason]),
  );
  const timeline = sources.map((source): SourceSuccessTimeBreakdownEntry => {
    const completion = completed.get(source.source);
    if (completion && !skippedBySource.has(source.source)) {
      return Object.freeze({
        source: source.source,
        status: "completed",
        elapsedMs: completion.elapsedMs,
        resultCount: completion.resultCount,
      });
    }
    return Object.freeze({
      source: source.source,
      status: "skipped",
      reason: skippedBySource.get(source.source) ?? "error",
    });
  });
  return Object.freeze({ timeline: Object.freeze(timeline) });
}
