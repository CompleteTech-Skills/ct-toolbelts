import type {
  SearchAllResult,
  SkippedSource,
} from "../../core/src/parallel-search.ts";
import { el, type ViewNode } from "./picker-view.ts";
import { compareSourceIdentifiers } from "./search-source-coverage.ts";

type RetrySnapshot = {
  query: string;
  result: SearchAllResult<unknown>;
};

type FailureChange = {
  source: string;
  previous: SkippedSource;
  latest: SkippedSource;
};

type Recovery = {
  source: string;
  previous: SkippedSource;
  results: number;
};

export type SearchRetryComparison = {
  comparable: boolean;
  newlySkipped: SkippedSource[];
  changedReasons: FailureChange[];
  unchangedFailures: FailureChange[];
  recovered: Recovery[];
  notReturned: { source: string; previous: SkippedSource }[];
};

/** Compare consecutive results only when they belong to the same query. */
export function compareSearchRetries(
  previous: RetrySnapshot,
  latest: RetrySnapshot,
): SearchRetryComparison {
  const empty = {
    comparable: false,
    newlySkipped: [],
    changedReasons: [],
    unchangedFailures: [],
    recovered: [],
    notReturned: [],
  } satisfies SearchRetryComparison;
  if (previous.query !== latest.query) return empty;

  const previousSkipped = new Map(
    previous.result.skipped.map((failure) => [failure.source, failure]),
  );
  const previousFound = new Map(
    previous.result.found.map((answer) => [answer.source, answer]),
  );
  const latestSkipped = new Map(
    latest.result.skipped.map((failure) => [failure.source, failure]),
  );
  const latestFound = new Map(
    latest.result.found.map((answer) => [answer.source, answer]),
  );

  const newlySkipped: SkippedSource[] = [];
  const changedReasons: FailureChange[] = [];
  const unchangedFailures: FailureChange[] = [];
  const recovered: Recovery[] = [];
  const notReturned: SearchRetryComparison["notReturned"] = [];

  for (const failure of latest.result.skipped) {
    const earlier = previousSkipped.get(failure.source);
    if (earlier === undefined) {
      newlySkipped.push(failure);
    } else if (earlier.reason === failure.reason) {
      unchangedFailures.push({
        source: failure.source,
        previous: earlier,
        latest: failure,
      });
    } else {
      changedReasons.push({
        source: failure.source,
        previous: earlier,
        latest: failure,
      });
    }
  }

  for (const [source, failure] of previousSkipped) {
    const answer = latestFound.get(source);
    if (answer !== undefined) {
      recovered.push({
        source,
        previous: failure,
        results: answer.results.length,
      });
    } else if (!latestSkipped.has(source)) {
      notReturned.push({ source, previous: failure });
    }
  }

  const bySource = <T extends { source: string }>(left: T, right: T) =>
    compareSourceIdentifiers(left.source, right.source);
  return {
    comparable: true,
    newlySkipped: newlySkipped.sort(bySource),
    changedReasons: changedReasons.sort(bySource),
    unchangedFailures: unchangedFailures.sort(bySource),
    recovered: recovered.sort(bySource),
    notReturned: notReturned.sort(bySource),
  };
}

const reasonLabels: Readonly<Record<string, string>> = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

function failureText(failure: SkippedSource): string {
  return `${reasonLabels[failure.reason] ?? failure.reason}: ${failure.message}`;
}

/** Build a read-only picker section describing changes between search retries. */
export function searchRetryTurnoverSection(
  comparison: SearchRetryComparison,
): ViewNode | null {
  if (!comparison.comparable) return null;

  const groups: ViewNode[] = [];
  if (comparison.newlySkipped.length > 0) {
    groups.push(
      el("h3", {}, "Newly skipped sources"),
      el(
        "ul",
        {},
        ...comparison.newlySkipped.map((failure) =>
          el("li", {}, `${failure.source}: ${failureText(failure)}`),
        ),
      ),
    );
  }
  if (comparison.changedReasons.length > 0) {
    groups.push(
      el("h3", {}, "Changed failure reasons"),
      el(
        "ul",
        {},
        ...comparison.changedReasons.map(({ source, previous, latest }) =>
          el(
            "li",
            {},
            `${source}: ${failureText(previous)} → ${failureText(latest)}`,
          ),
        ),
      ),
    );
  }
  if (comparison.unchangedFailures.length > 0) {
    groups.push(
      el("h3", {}, "Still skipped"),
      el(
        "ul",
        {},
        ...comparison.unchangedFailures.map(({ source, previous, latest }) =>
          el(
            "li",
            {},
            `${source}: ${failureText(previous)} → ${failureText(latest)}`,
          ),
        ),
      ),
    );
  }
  if (comparison.recovered.length > 0) {
    groups.push(
      el("h3", {}, "Recovered sources"),
      el(
        "ul",
        {},
        ...comparison.recovered.map(({ source, previous, results }) =>
          el(
            "li",
            {},
            `${source}: recovered from ${failureText(previous)}; ${results} ${results === 1 ? "result" : "results"} returned`,
          ),
        ),
      ),
    );
  }
  if (comparison.notReturned.length > 0) {
    groups.push(
      el("h3", {}, "Sources absent from retry"),
      el(
        "ul",
        {},
        ...comparison.notReturned.map(({ source, previous }) =>
          el(
            "li",
            {},
            `${source}: no retry outcome; previously ${failureText(previous)}`,
          ),
        ),
      ),
    );
  }
  if (groups.length === 0) {
    groups.push(
      el("p", {}, "No source failure changes between these searches."),
    );
  }
  return el(
    "section",
    { "aria-label": "Search retry source changes" },
    el("h2", {}, "Source changes on retry"),
    ...groups,
  );
}
