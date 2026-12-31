import {
  evaluateParallelRetryReadiness,
  type ParallelRetryReadiness,
  type SkippedSourceRetryReadiness,
} from "../../core/src/parallel-retry-readiness.ts";
import { retrySkippedSources } from "../../core/src/parallel-search-progressive-retry.ts";
import type {
  FoundSource,
  SearchAllResult,
  SearchSource,
  SkippedSource,
  StartTimer,
} from "../../core/src/parallel-search.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  searchSkippedSourceReturn,
  type SearchSkippedSourceReturn,
} from "./search-skipped-source-return.ts";

export type SkippedSourceRetrySnapshot<I, R> = {
  readonly query: string;
  readonly page: number;
  readonly input: I;
  readonly sources: readonly SearchSource<I, R>[];
  readonly outcome: SearchAllResult<R>;
  readonly timeLimitMs: number;
};

export type SkippedSourceRetryPageOptions = {
  readonly now?: () => number;
  readonly startTimer?: StartTimer;
};

export type SkippedSourceRetryPageState<R> = {
  readonly query: string;
  readonly page: number;
  readonly generation: number;
  readonly outcome: SearchAllResult<R>;
  readonly readiness: ParallelRetryReadiness;
  readonly pendingSources: readonly string[];
  readonly lastReturn: SearchSkippedSourceReturn | null;
  readonly notice: string | null;
};

export type SkippedSourceRetryAttemptResult<R> =
  | {
      readonly status: "applied";
      readonly source: string;
      readonly state: SkippedSourceRetryPageState<R>;
    }
  | {
      readonly status: "refused";
      readonly source: string | null;
      readonly reason: string;
      readonly state: SkippedSourceRetryPageState<R>;
    }
  | {
      readonly status: "stale";
      readonly source: string | null;
      readonly reason: string;
      readonly state: SkippedSourceRetryPageState<R>;
    };

export type SkippedSourceRetryAction = {
  readonly type: "retry-source";
  readonly query: string;
  readonly page: number;
  readonly generation: number;
  readonly source: string;
};

export type SkippedSourceRetryPageController<I, R> = {
  state(): SkippedSourceRetryPageState<R>;
  setSnapshot(snapshot: SkippedSourceRetrySnapshot<I, R>): void;
  retry(sourceName: string): Promise<SkippedSourceRetryAttemptResult<R>>;
  handleAction(
    values: ActionValues,
  ): Promise<SkippedSourceRetryAttemptResult<R>>;
  view(): PickerView;
};

const TITLE = "Skipped sources";
const MAX_TIMER_MS = 2_147_483_647;

const SKIPPED_REASON_LABELS: Record<SkippedSource["reason"], string> = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

function cloneResults<R>(results: readonly R[]): R[] {
  return [...results];
}

function cloneFound<R>(entry: FoundSource<R>): FoundSource<R> {
  return {
    source: entry.source,
    results: cloneResults(entry.results),
    more: entry.more,
  };
}

function cloneSkipped(entry: SkippedSource): SkippedSource {
  return {
    source: entry.source,
    reason: entry.reason,
    message: entry.message,
    ...(entry.retryAt === undefined ? {} : { retryAt: entry.retryAt }),
  };
}

function cloneOutcome<R>(outcome: SearchAllResult<R>): SearchAllResult<R> {
  return {
    found: outcome.found.map(cloneFound),
    skipped: outcome.skipped.map(cloneSkipped),
  };
}

function validateSnapshot<I, R>(
  snapshot: SkippedSourceRetrySnapshot<I, R>,
): string[] {
  if (typeof snapshot.query !== "string") {
    throw new TypeError("query must be a string");
  }
  if (!Number.isInteger(snapshot.page) || snapshot.page < 1) {
    throw new RangeError("page must be a positive integer");
  }
  if (
    !Number.isFinite(snapshot.timeLimitMs) ||
    snapshot.timeLimitMs < 1 ||
    snapshot.timeLimitMs > MAX_TIMER_MS
  ) {
    throw new RangeError(
      "timeLimitMs must be between 1 and 2147483647 milliseconds",
    );
  }
  const sourceNames = snapshot.sources.map(({ source }) => source);
  const nameSet = new Set(sourceNames);
  if (nameSet.size !== sourceNames.length) {
    throw new RangeError("source names must be unique");
  }
  const seen = new Set<string>();
  for (const entry of [
    ...snapshot.outcome.found,
    ...snapshot.outcome.skipped,
  ]) {
    if (!nameSet.has(entry.source) || seen.has(entry.source)) {
      throw new RangeError("outcome must match snapshot sources");
    }
    seen.add(entry.source);
  }
  if (seen.size !== sourceNames.length) {
    throw new RangeError("outcome must match snapshot sources");
  }
  return sourceNames;
}

function mergeSingleSourceOutcome<R>(
  sourceOrder: readonly string[],
  current: SearchAllResult<R>,
  refreshed: SearchAllResult<R>,
  selectedSource: string,
): SearchAllResult<R> {
  const bySource = new Map<string, FoundSource<R> | SkippedSource>();
  for (const entry of current.found)
    bySource.set(entry.source, cloneFound(entry));
  for (const entry of current.skipped) {
    bySource.set(entry.source, cloneSkipped(entry));
  }

  for (const entry of refreshed.found) {
    if (entry.source === selectedSource) {
      bySource.set(entry.source, cloneFound(entry));
    }
  }
  for (const entry of refreshed.skipped) {
    if (entry.source === selectedSource) {
      bySource.set(entry.source, cloneSkipped(entry));
    }
  }

  const found: FoundSource<R>[] = [];
  const skipped: SkippedSource[] = [];
  for (const source of sourceOrder) {
    const entry = bySource.get(source);
    if (!entry) continue;
    if ("results" in entry) found.push(entry);
    else skipped.push(entry);
  }
  return { found, skipped };
}

function readSingleValue(
  values: ActionValues,
  key: string,
): string | undefined {
  if (!Object.hasOwn(values, key)) return undefined;
  const list = values[key];
  if (!Array.isArray(list) || list.length !== 1) return undefined;
  return typeof list[0] === "string" ? list[0] : undefined;
}

function parsePositiveInteger(value: string): number | undefined {
  if (!/^[1-9][0-9]*$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

export function parseSkippedSourceRetryAction(
  values: ActionValues,
): SkippedSourceRetryAction | null {
  if (readSingleValue(values, "action") !== "retry-source") return null;
  const query = readSingleValue(values, "query");
  const pageRaw = readSingleValue(values, "page");
  const generationRaw = readSingleValue(values, "generation");
  const source = readSingleValue(values, "source");
  if (
    query === undefined ||
    pageRaw === undefined ||
    generationRaw === undefined ||
    source === undefined ||
    source.length === 0
  ) {
    return null;
  }
  const page = parsePositiveInteger(pageRaw);
  const generation = parsePositiveInteger(generationRaw);
  if (page === undefined || generation === undefined) return null;
  return {
    type: "retry-source",
    query,
    page,
    generation,
    source,
  };
}

function formatResultCount(count: number): string {
  return count === 1 ? "1 result" : `${count} results`;
}

function formatReasonLabel(reason: SkippedSource["reason"]): string {
  return SKIPPED_REASON_LABELS[reason];
}

function formatReadiness(entry: SkippedSourceRetryReadiness): string {
  if (entry.status === "waiting") {
    const waitMs = entry.remainingMs ?? 0;
    return `Waiting (${waitMs} ms remaining)`;
  }
  if (entry.status === "ready") {
    return "Ready to retry";
  }
  return "Eligible to retry";
}

function formatAppliedNotice(
  source: string,
  summary: SearchSkippedSourceReturn,
): string {
  const recovered = summary.contributingMatches.find(
    (entry) => entry.source === source,
  );
  if (recovered) {
    return `${source} recovered with ${formatResultCount(recovered.count)}.`;
  }
  if (summary.answeredWithoutMatches.includes(source)) {
    return `${source} replied with 0 results.`;
  }
  const continuing = summary.continuingFailures.find(
    (entry) => entry.source === source,
  );
  if (continuing) {
    return `${source} is still skipped: ${formatReasonLabel(continuing.reason)}.`;
  }
  return `Refreshed ${source}.`;
}

function cloneReturnSummary(
  summary: SearchSkippedSourceReturn | null,
): SearchSkippedSourceReturn | null {
  if (!summary) return null;
  return {
    queryChanged: summary.queryChanged,
    contributingMatches: summary.contributingMatches.map((entry) => ({
      ...entry,
    })),
    answeredWithoutMatches: [...summary.answeredWithoutMatches],
    continuingFailures: summary.continuingFailures.map(cloneSkipped),
    removedSources: [...summary.removedSources],
    newlySkippedSources: summary.newlySkippedSources.map(cloneSkipped),
  };
}

/**
 * Interactive offline controller connecting retrySkippedSources to a failure list.
 * Evaluates readiness from evaluateParallelRetryReadiness, explains changes via
 * searchSkippedSourceReturn, and ties pending retries to (query, page, generation).
 */
export function createSkippedSourceRetryPage<I, R>(
  initial: SkippedSourceRetrySnapshot<I, R>,
  options: SkippedSourceRetryPageOptions = {},
): SkippedSourceRetryPageController<I, R> {
  const now = options.now ?? (() => Date.now());
  const startTimer = options.startTimer;

  let sourceOrder = validateSnapshot(initial);
  let activeSources = [...initial.sources];
  let activeInput = initial.input;
  let activeQuery = initial.query;
  let activePage = initial.page;
  let activeTimeLimitMs = initial.timeLimitMs;
  let activeOutcome = cloneOutcome(initial.outcome);
  let generation = 1;
  let lastReturn: SearchSkippedSourceReturn | null = null;
  let notice: string | null = null;
  const pending = new Map<string, AbortController>();

  const buildState = (): SkippedSourceRetryPageState<R> => ({
    query: activeQuery,
    page: activePage,
    generation,
    outcome: cloneOutcome(activeOutcome),
    readiness: evaluateParallelRetryReadiness(activeOutcome.skipped, now()),
    pendingSources: [...pending.keys()].sort(),
    lastReturn: cloneReturnSummary(lastReturn),
    notice,
  });

  const abortPending = () => {
    for (const controller of pending.values()) {
      controller.abort(new Error("Search context changed."));
    }
    pending.clear();
  };

  const setSnapshot = (snapshot: SkippedSourceRetrySnapshot<I, R>): void => {
    const nextOrder = validateSnapshot(snapshot);
    abortPending();
    generation += 1;
    sourceOrder = nextOrder;
    activeSources = [...snapshot.sources];
    activeInput = snapshot.input;
    activeQuery = snapshot.query;
    activePage = snapshot.page;
    activeTimeLimitMs = snapshot.timeLimitMs;
    activeOutcome = cloneOutcome(snapshot.outcome);
    lastReturn = null;
    notice = null;
  };

  const retry = async (
    sourceName: string,
  ): Promise<SkippedSourceRetryAttemptResult<R>> => {
    if (!sourceOrder.includes(sourceName)) {
      const reason = `Unknown source: ${sourceName}.`;
      notice = reason;
      return {
        status: "refused",
        source: sourceName,
        reason,
        state: buildState(),
      };
    }

    if (pending.has(sourceName)) {
      const reason = `Retry for ${sourceName} is already in progress.`;
      notice = reason;
      return {
        status: "refused",
        source: sourceName,
        reason,
        state: buildState(),
      };
    }

    const readiness = evaluateParallelRetryReadiness(
      activeOutcome.skipped,
      now(),
    );
    const skippedEntry = readiness.entries.find(
      (entry) => entry.source === sourceName,
    );
    if (!skippedEntry) {
      const reason = `${sourceName} already succeeded and cannot be retried.`;
      notice = reason;
      return {
        status: "refused",
        source: sourceName,
        reason,
        state: buildState(),
      };
    }

    if (skippedEntry.status === "waiting") {
      const remaining = skippedEntry.remainingMs ?? 0;
      const reason = `${sourceName} is not ready to retry (${remaining} ms remaining).`;
      notice = reason;
      return {
        status: "refused",
        source: sourceName,
        reason,
        state: buildState(),
      };
    }

    const tokenGeneration = generation;
    const tokenQuery = activeQuery;
    const tokenPage = activePage;
    const tokenSources = activeSources;
    const tokenSourceOrder = sourceOrder;
    const tokenInput = activeInput;
    const tokenTimeLimitMs = activeTimeLimitMs;
    const previousSnapshot = cloneOutcome(activeOutcome);

    const controller = new AbortController();
    pending.set(sourceName, controller);
    notice = `Retrying ${sourceName}...`;

    try {
      const refreshed = await retrySkippedSources(
        tokenSources,
        tokenInput,
        previousSnapshot,
        [sourceName],
        {
          timeLimitMs: tokenTimeLimitMs,
          signal: controller.signal,
          ...(startTimer === undefined ? {} : { startTimer }),
        },
      );

      if (
        generation !== tokenGeneration ||
        activeQuery !== tokenQuery ||
        activePage !== tokenPage
      ) {
        return {
          status: "stale",
          source: sourceName,
          reason: `Ignored stale retry result for ${sourceName}.`,
          state: buildState(),
        };
      }

      pending.delete(sourceName);
      const beforeUpdate = cloneOutcome(activeOutcome);
      activeOutcome = mergeSingleSourceOutcome(
        tokenSourceOrder,
        activeOutcome,
        refreshed,
        sourceName,
      );
      lastReturn = searchSkippedSourceReturn(
        {
          query: tokenQuery,
          requestedSources: tokenSourceOrder,
          outcome: beforeUpdate,
        },
        {
          query: tokenQuery,
          requestedSources: tokenSourceOrder,
          outcome: activeOutcome,
        },
      );
      notice = formatAppliedNotice(sourceName, lastReturn);
      return {
        status: "applied",
        source: sourceName,
        state: buildState(),
      };
    } catch {
      if (
        generation !== tokenGeneration ||
        activeQuery !== tokenQuery ||
        activePage !== tokenPage
      ) {
        return {
          status: "stale",
          source: sourceName,
          reason: `Ignored stale retry failure for ${sourceName}.`,
          state: buildState(),
        };
      }
      pending.delete(sourceName);
      const reason = `Retry for ${sourceName} could not complete.`;
      notice = reason;
      return {
        status: "refused",
        source: sourceName,
        reason,
        state: buildState(),
      };
    }
  };

  const handleAction = async (
    values: ActionValues,
  ): Promise<SkippedSourceRetryAttemptResult<R>> => {
    const action = parseSkippedSourceRetryAction(values);
    if (!action) {
      const reason = "Invalid retry action.";
      notice = reason;
      return { status: "refused", source: null, reason, state: buildState() };
    }
    if (
      action.query !== activeQuery ||
      action.page !== activePage ||
      action.generation !== generation
    ) {
      const reason =
        "Retry action belongs to a previous query, page, or generation.";
      notice = reason;
      return {
        status: "stale",
        source: action.source,
        reason,
        state: buildState(),
      };
    }
    return retry(action.source);
  };

  return {
    state: buildState,
    setSnapshot,
    retry,
    handleAction,
    view: () => renderSkippedSourceRetryPage(buildState()),
  };
}

function renderFoundSection<R>(found: readonly FoundSource<R>[]): ViewNode {
  return el(
    "section",
    { "aria-label": "Completed sources" },
    el("h2", {}, "Completed sources"),
    found.length === 0
      ? el("p", {}, "No sources completed yet.")
      : el(
          "ul",
          {},
          ...found.map((entry, index) => {
            const moreLabel = entry.more ? " (more available)" : "";
            return el(
              "li",
              { id: `found-${index}` },
              `${entry.source}: ${formatResultCount(entry.results.length)}${moreLabel}`,
            );
          }),
        ),
  );
}

function renderSkippedSection<R>(
  state: SkippedSourceRetryPageState<R>,
): ViewNode {
  const pendingSet = new Set(state.pendingSources);
  const { readiness } = state;

  return el(
    "section",
    { "aria-label": "Skipped sources" },
    el("h2", {}, "Skipped sources"),
    readiness.nextRetryAt === null
      ? ""
      : el(
          "p",
          { id: "next-retry-at" },
          `Next scheduled retry at ${readiness.nextRetryAt} ms (${Math.max(0, readiness.nextRetryAt - readiness.now)} ms remaining).`,
        ),
    readiness.entries.length === 0
      ? el("p", {}, "No skipped sources remain.")
      : el(
          "ul",
          {},
          ...readiness.entries.map((entry, index) => {
            const isPending = pendingSet.has(entry.source);
            const isDisabled = entry.status === "waiting" || isPending;
            const statusText = isPending
              ? "Retrying..."
              : formatReadiness(entry);
            const buttonAttrs: Record<string, string | true> = isDisabled
              ? { type: "submit", disabled: true }
              : { type: "submit" };
            return el(
              "li",
              { id: `skipped-${index}` },
              el(
                "span",
                {},
                `${entry.source}: ${formatReasonLabel(entry.reason)} — ${entry.message} (${statusText})`,
              ),
              actionForm(
                "retry-source",
                {
                  query: state.query,
                  page: String(state.page),
                  generation: String(state.generation),
                  source: entry.source,
                },
                el(
                  "button",
                  buttonAttrs,
                  isPending
                    ? `Retrying ${entry.source}`
                    : `Retry ${entry.source}`,
                ),
              ),
            );
          }),
        ),
  );
}

function renderReturnSummary(
  summary: SearchSkippedSourceReturn | null,
): ViewNode {
  if (!summary) return "";
  const items: ViewNode[] = [];
  for (const entry of summary.contributingMatches) {
    items.push(
      el(
        "li",
        {},
        `Recovered with matches: ${entry.source} (${formatResultCount(entry.count)})`,
      ),
    );
  }
  for (const source of summary.answeredWithoutMatches) {
    items.push(el("li", {}, `Answered without matches: ${source}`));
  }
  for (const failure of summary.continuingFailures) {
    items.push(
      el(
        "li",
        {},
        `Still skipped: ${failure.source} (${formatReasonLabel(failure.reason)}: ${failure.message})`,
      ),
    );
  }
  if (items.length === 0) return "";
  return el(
    "section",
    { "aria-label": "Retry outcome summary" },
    el("h2", {}, "Retry outcome"),
    el("ul", {}, ...items),
  );
}

/**
 * Pure renderer for the offline skipped-source retry list view.
 */
export function renderSkippedSourceRetryPage<R>(
  state: SkippedSourceRetryPageState<R>,
): PickerView {
  const bodyChildren: ViewNode[] = [
    el("h1", {}, TITLE),
    el(
      "p",
      { id: "search-context" },
      `Query: ${state.query} (page ${state.page})`,
    ),
  ];
  if (state.notice !== null && state.notice.length > 0) {
    bodyChildren.push(el("p", { id: "retry-notice" }, state.notice));
  }
  bodyChildren.push(renderFoundSection(state.outcome.found));
  bodyChildren.push(renderSkippedSection(state));
  const summaryNode = renderReturnSummary(state.lastReturn);
  if (summaryNode !== "") bodyChildren.push(summaryNode);

  return {
    title: TITLE,
    body: [el("section", { "aria-label": TITLE }, ...bodyChildren)],
    announcement: state.notice,
  };
}
