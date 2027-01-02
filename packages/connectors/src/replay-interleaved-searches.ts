import {
  UnexpectedRequestError,
  type Connector,
  type ConnectorFailure,
  type ConnectorResult,
  type FetchLike,
  type SearchInput,
  type SourceListing,
} from "./connector-contract.ts";
import { createReplayFetch, type ReplayFetch } from "./replay-fetch.ts";

export type InterleavedPageKey = {
  query: string;
  page: number;
};

export type InterleavedPageSpec = {
  page: number;
  input: SearchInput;
  expected: ConnectorResult;
};

export type InterleavedQuerySpec = {
  query: string;
  pages: readonly InterleavedPageSpec[];
};

export type InterleavedMismatchField =
  | "ok"
  | "results"
  | "scores"
  | "more"
  | "total"
  | "dropped"
  | "kind"
  | "message"
  | "retryAt"
  | "error";

export type InterleavedSearchMismatch = {
  query: string;
  page: number;
  field: InterleavedMismatchField;
  expected: unknown;
  actual: unknown;
  message: string;
};

export type InterleavedPageOutcome = {
  query: string;
  page: number;
  settledOrder: number;
  result?: ConnectorResult;
  error?: string;
  mismatches: InterleavedSearchMismatch[];
};

export type InterleavedSearchReport = {
  ok: boolean;
  source: string;
  firstMismatch: InterleavedSearchMismatch | null;
  mismatches: InterleavedSearchMismatch[];
  outcomes: InterleavedPageOutcome[];
  settlementOrder: InterleavedPageKey[];
  completionOrder: string[];
  unusedFixturePositions: number[];
  message: string;
};

export type InterleavedSearchScenario = {
  createConnector: (fetch: FetchLike) => Connector;
  saved: unknown;
  queries: readonly [InterleavedQuerySpec, InterleavedQuerySpec];
  settlementOrder: readonly InterleavedPageKey[];
  matchRequest?: (
    url: string,
    init: Parameters<FetchLike>[1],
  ) => InterleavedPageKey;
};

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function keyId(key: InterleavedPageKey): string {
  return JSON.stringify([key.query, key.page]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (
    typeof left !== "object" ||
    left === null ||
    typeof right !== "object" ||
    right === null
  ) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    return left.every((item, index) => deepEqual(item, right[index]));
  }
  const leftKeys = Object.keys(left as Record<string, unknown>).sort();
  const rightKeys = Object.keys(right as Record<string, unknown>).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (key, index) =>
      key === rightKeys[index] &&
      deepEqual(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
      ),
  );
}

function defaultMatchRequest(url: string): InterleavedPageKey {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UnexpectedRequestError("Replay request URL is invalid.");
  }
  const query =
    parsed.searchParams.get("q") ??
    parsed.searchParams.get("query") ??
    parsed.searchParams.get("text");
  if (query === null || query.trim().length === 0) {
    throw new UnexpectedRequestError(
      "Replay request URL is missing a query parameter.",
    );
  }
  const rawPage = parsed.searchParams.get("page");
  const page = rawPage === null ? 1 : Number(rawPage);
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new UnexpectedRequestError(
      "Replay request URL has an invalid page parameter.",
    );
  }
  return { query: query.trim(), page };
}

function validateScenario(
  scenario: InterleavedSearchScenario,
): Map<string, InterleavedPageSpec> {
  if (!Array.isArray(scenario.queries) || scenario.queries.length !== 2) {
    throw new RangeError(
      "Interleaved replay scenario requires exactly two queries.",
    );
  }
  const [first, second] = scenario.queries;
  const firstQuery = first.query.trim();
  const secondQuery = second.query.trim();
  if (firstQuery.length === 0 || secondQuery.length === 0) {
    throw new RangeError("Each query must be a non-empty string.");
  }
  if (firstQuery === secondQuery) {
    throw new RangeError("Interleaved queries must be distinct.");
  }

  const pageMap = new Map<string, InterleavedPageSpec>();
  const pageSets: Set<number>[] = [];

  for (const spec of [first, second]) {
    const query = spec.query.trim();
    if (!Array.isArray(spec.pages) || spec.pages.length === 0) {
      throw new RangeError(`Query "${query}" must specify at least one page.`);
    }
    const pages = new Set<number>();
    for (const pageSpec of spec.pages) {
      if (!Number.isSafeInteger(pageSpec.page) || pageSpec.page < 1) {
        throw new RangeError(
          `Query "${query}" has an invalid page number: ${String(pageSpec.page)}.`,
        );
      }
      if (pages.has(pageSpec.page)) {
        throw new RangeError(
          `Query "${query}" specifies duplicate page ${pageSpec.page}.`,
        );
      }
      const inputPage = pageSpec.input.page ?? 1;
      if (inputPage !== pageSpec.page) {
        throw new RangeError(
          `Query "${query}" page ${pageSpec.page} input.page must match (${inputPage}).`,
        );
      }
      if (pageSpec.input.text.trim() !== query) {
        throw new RangeError(
          `Query "${query}" page ${pageSpec.page} input.text must match the query.`,
        );
      }
      pages.add(pageSpec.page);
      pageMap.set(keyId({ query, page: pageSpec.page }), pageSpec);
    }
    pageSets.push(pages);
  }

  const overlaps = [...pageSets[0]].some((page) => pageSets[1].has(page));
  if (!overlaps) {
    throw new RangeError(
      "Interleaved queries must have at least one overlapping page number.",
    );
  }

  if (
    !Array.isArray(scenario.settlementOrder) ||
    scenario.settlementOrder.length !== pageMap.size
  ) {
    throw new RangeError(
      `settlementOrder must list every query/page exactly once (expected ${pageMap.size}).`,
    );
  }
  const seenOrder = new Set<string>();
  for (const step of scenario.settlementOrder) {
    const normalized: InterleavedPageKey = {
      query: step.query.trim(),
      page: step.page,
    };
    const id = keyId(normalized);
    if (!pageMap.has(id)) {
      throw new RangeError(
        `settlementOrder references unknown query "${normalized.query}" page ${normalized.page}.`,
      );
    }
    if (seenOrder.has(id)) {
      throw new RangeError(
        `settlementOrder lists query "${normalized.query}" page ${normalized.page} more than once.`,
      );
    }
    seenOrder.add(id);
  }

  return pageMap;
}

const listingIdentityFields = [
  "source",
  "name",
  "listingUrl",
  "description",
  "provider",
  "repo",
  "path",
  "refAndPath",
  "sourceVersion",
  "contentHash",
  "official",
  "tags",
  "categories",
] as const;

function compareListings(
  query: string,
  page: number,
  expected: readonly SourceListing[],
  actual: readonly SourceListing[],
): InterleavedSearchMismatch[] {
  const mismatches: InterleavedSearchMismatch[] = [];
  if (expected.length !== actual.length) {
    mismatches.push({
      query,
      page,
      field: "results",
      expected: expected.length,
      actual: actual.length,
      message: `query "${query}" page ${page} field "results": expected ${expected.length} row(s), got ${actual.length}.`,
    });
  }
  const shared = Math.min(expected.length, actual.length);
  for (let index = 0; index < shared; index += 1) {
    const want = expected[index];
    const got = actual[index];
    for (const field of listingIdentityFields) {
      const wantHas = Object.hasOwn(want, field);
      const gotHas = Object.hasOwn(got, field);
      if (wantHas !== gotHas || !deepEqual(want[field], got[field])) {
        mismatches.push({
          query,
          page,
          field: "results",
          expected: wantHas ? want[field] : undefined,
          actual: gotHas ? got[field] : undefined,
          message: `query "${query}" page ${page} row ${index + 1} field "results.${field}" does not match expected association.`,
        });
      }
    }
    if (!deepEqual(want.scores, got.scores)) {
      mismatches.push({
        query,
        page,
        field: "scores",
        expected: want.scores,
        actual: got.scores,
        message: `query "${query}" page ${page} row ${index + 1} field "scores" does not match expected association.`,
      });
    }
  }
  return mismatches;
}

function compareFailure(
  query: string,
  page: number,
  expected: ConnectorFailure,
  actual: ConnectorFailure,
): InterleavedSearchMismatch[] {
  const mismatches: InterleavedSearchMismatch[] = [];
  if (expected.kind !== actual.kind) {
    mismatches.push({
      query,
      page,
      field: "kind",
      expected: expected.kind,
      actual: actual.kind,
      message: `query "${query}" page ${page} field "kind": expected ${JSON.stringify(expected.kind)}, got ${JSON.stringify(actual.kind)}.`,
    });
  }
  if (expected.message !== actual.message) {
    mismatches.push({
      query,
      page,
      field: "message",
      expected: expected.message,
      actual: actual.message,
      message: `query "${query}" page ${page} field "message": expected ${JSON.stringify(expected.message)}, got ${JSON.stringify(actual.message)}.`,
    });
  }
  const wantRetry = Object.hasOwn(expected, "retryAt");
  const gotRetry = Object.hasOwn(actual, "retryAt");
  if (wantRetry !== gotRetry || expected.retryAt !== actual.retryAt) {
    mismatches.push({
      query,
      page,
      field: "retryAt",
      expected: expected.retryAt,
      actual: actual.retryAt,
      message: `query "${query}" page ${page} field "retryAt": expected ${wantRetry ? JSON.stringify(expected.retryAt) : "<absent>"}, got ${gotRetry ? JSON.stringify(actual.retryAt) : "<absent>"}.`,
    });
  }
  return mismatches;
}

function compareResult(
  query: string,
  page: number,
  expected: ConnectorResult,
  actual: unknown,
): InterleavedSearchMismatch[] {
  if (!isRecord(actual) || typeof actual.ok !== "boolean") {
    return [
      {
        query,
        page,
        field: "ok",
        expected: expected.ok,
        actual,
        message: `query "${query}" page ${page} field "ok": invalid connector result.`,
      },
    ];
  }
  if (expected.ok !== actual.ok) {
    return [
      {
        query,
        page,
        field: "ok",
        expected: expected.ok,
        actual: actual.ok,
        message: `query "${query}" page ${page} field "ok": expected ${String(expected.ok)}, got ${String(actual.ok)}.`,
      },
    ];
  }
  if (!expected.ok) {
    return compareFailure(query, page, expected, actual as ConnectorFailure);
  }

  const okActual = actual as Extract<ConnectorResult, { ok: true }>;
  const mismatches: InterleavedSearchMismatch[] = [];
  if (expected.more !== okActual.more) {
    mismatches.push({
      query,
      page,
      field: "more",
      expected: expected.more,
      actual: okActual.more,
      message: `query "${query}" page ${page} field "more": expected ${String(expected.more)}, got ${String(okActual.more)}.`,
    });
  }
  const wantTotal = Object.hasOwn(expected, "total");
  const gotTotal = Object.hasOwn(okActual, "total");
  if (wantTotal !== gotTotal || !deepEqual(expected.total, okActual.total)) {
    mismatches.push({
      query,
      page,
      field: "total",
      expected: expected.total,
      actual: okActual.total,
      message: `query "${query}" page ${page} field "total": expected ${wantTotal ? JSON.stringify(expected.total) : "<absent>"}, got ${gotTotal ? JSON.stringify(okActual.total) : "<absent>"}.`,
    });
  }
  if (expected.dropped !== okActual.dropped) {
    mismatches.push({
      query,
      page,
      field: "dropped",
      expected: expected.dropped,
      actual: okActual.dropped,
      message: `query "${query}" page ${page} field "dropped": expected ${String(expected.dropped)}, got ${String(okActual.dropped)}.`,
    });
  }
  if (!Array.isArray(okActual.results)) {
    mismatches.push({
      query,
      page,
      field: "results",
      expected: expected.results,
      actual: okActual.results,
      message: `query "${query}" page ${page} field "results": expected an array.`,
    });
    return mismatches;
  }
  mismatches.push(
    ...compareListings(query, page, expected.results, okActual.results),
  );
  return mismatches;
}

export type ControlledReplayTransport = {
  fetch: ReplayFetch;
  waitForRequest: (key: InterleavedPageKey) => Promise<void>;
  settle: (key: InterleavedPageKey) => Promise<void>;
  failAllPending: (reason: unknown) => void;
  readonly pendingKeys: readonly InterleavedPageKey[];
  readonly remainingPositions: readonly number[];
};

export function createControlledReplayFetch(
  saved: unknown,
  matchRequest: (
    url: string,
    init: Parameters<FetchLike>[1],
  ) => InterleavedPageKey = defaultMatchRequest,
): ControlledReplayTransport {
  const replay = createReplayFetch(saved, {
    mode: "sequential",
    trackCompletion: true,
  });
  type PendingEntry = {
    key: InterleavedPageKey;
    readBody: () => Promise<string>;
    gate: Deferred<string>;
    settled: boolean;
  };
  const pending = new Map<string, PendingEntry>();
  const arrivalWaiters = new Map<string, Deferred<void>>();

  const fetch: ReplayFetch = async (url, init) => {
    const key = matchRequest(url, init);
    const id = keyId(key);
    if (pending.has(id)) {
      throw new UnexpectedRequestError(
        `Duplicate pending request for query "${key.query}" page ${key.page}.`,
      );
    }
    const response = await replay(url, init);
    const gate = createDeferred<string>();
    pending.set(id, {
      key,
      readBody: () => response.text(),
      gate,
      settled: false,
    });
    const waiter = arrivalWaiters.get(id);
    if (waiter) {
      arrivalWaiters.delete(id);
      waiter.resolve();
    }
    return {
      status: response.status,
      headers: response.headers,
      text: () => gate.promise,
    };
  };

  const waitForRequest = async (key: InterleavedPageKey): Promise<void> => {
    const id = keyId(key);
    if (pending.has(id)) return;
    let waiter = arrivalWaiters.get(id);
    if (!waiter) {
      waiter = createDeferred<void>();
      arrivalWaiters.set(id, waiter);
    }
    await waiter.promise;
  };

  const settle = async (key: InterleavedPageKey): Promise<void> => {
    await waitForRequest(key);
    const id = keyId(key);
    const entry = pending.get(id);
    if (!entry || entry.settled) {
      throw new Error(
        `No pending response to settle for query "${key.query}" page ${key.page}.`,
      );
    }
    entry.settled = true;
    pending.delete(id);
    try {
      const text = await entry.readBody();
      entry.gate.resolve(text);
    } catch (error) {
      entry.gate.reject(error);
    }
  };

  const failAllPending = (reason: unknown): void => {
    for (const entry of pending.values()) {
      if (!entry.settled) {
        entry.settled = true;
        entry.gate.reject(reason);
      }
    }
    pending.clear();
    for (const waiter of arrivalWaiters.values()) {
      waiter.reject(reason);
    }
    arrivalWaiters.clear();
  };

  return {
    fetch,
    waitForRequest,
    settle,
    failAllPending,
    get pendingKeys() {
      return [...pending.values()].map((entry) => ({ ...entry.key }));
    },
    get remainingPositions() {
      return [...(replay.remainingPositions ?? [])];
    },
  };
}

/**
 * Runs two distinct searches concurrently against one shared connector instance,
 * settling saved replay responses in caller-selected order and reporting the
 * first wrong association by query and page.
 */
export async function runInterleavedSearches(
  scenario: InterleavedSearchScenario,
): Promise<InterleavedSearchReport> {
  validateScenario(scenario);
  const transport = createControlledReplayFetch(
    scenario.saved,
    scenario.matchRequest,
  );
  const connector = scenario.createConnector(transport.fetch);

  const pageResults = new Map<
    string,
    Deferred<{ result?: ConnectorResult; error?: unknown }>
  >();
  for (const spec of scenario.queries) {
    const query = spec.query.trim();
    for (const pageSpec of spec.pages) {
      pageResults.set(
        keyId({ query, page: pageSpec.page }),
        createDeferred<{ result?: ConnectorResult; error?: unknown }>(),
      );
    }
  }

  const completionOrder: string[] = [];
  let fatalError: unknown;
  let hasFatalError = false;

  const runQuery = async (spec: InterleavedQuerySpec): Promise<void> => {
    const query = spec.query.trim();
    for (const pageSpec of spec.pages) {
      const id = keyId({ query, page: pageSpec.page });
      const slot = pageResults.get(id)!;
      try {
        const result = await connector.search(pageSpec.input);
        slot.resolve({ result });
      } catch (error) {
        if (error instanceof UnexpectedRequestError) {
          hasFatalError = true;
          fatalError = error;
          transport.failAllPending(error);
          slot.resolve({ error });
          throw error;
        }
        slot.resolve({ error });
      }
    }
    completionOrder.push(query);
  };

  const queryPromises = [
    runQuery(scenario.queries[0]),
    runQuery(scenario.queries[1]),
  ];
  const allQueries = Promise.all(queryPromises);

  const outcomes: InterleavedPageOutcome[] = [];
  const mismatches: InterleavedSearchMismatch[] = [];
  const normalizedOrder: InterleavedPageKey[] = scenario.settlementOrder.map(
    (step) => ({ query: step.query.trim(), page: step.page }),
  );

  const pageSpecs = new Map<string, InterleavedPageSpec>();
  for (const spec of scenario.queries) {
    const query = spec.query.trim();
    for (const pageSpec of spec.pages) {
      pageSpecs.set(keyId({ query, page: pageSpec.page }), pageSpec);
    }
  }

  try {
    for (let index = 0; index < normalizedOrder.length; index += 1) {
      const step = normalizedOrder[index];
      const id = keyId(step);
      await transport.settle(step);
      const settled = await pageResults.get(id)!.promise;
      if (hasFatalError) throw fatalError;
      const spec = pageSpecs.get(id)!;
      if (settled.error !== undefined) {
        const errorText =
          settled.error instanceof Error
            ? settled.error.message
            : String(settled.error);
        const entryMismatch: InterleavedSearchMismatch = {
          query: step.query,
          page: step.page,
          field: "error",
          expected: spec.expected,
          actual: errorText,
          message: `query "${step.query}" page ${step.page} threw unexpectedly: ${errorText}`,
        };
        mismatches.push(entryMismatch);
        outcomes.push({
          query: step.query,
          page: step.page,
          settledOrder: index + 1,
          error: errorText,
          mismatches: [entryMismatch],
        });
      } else {
        const entryMismatches = compareResult(
          step.query,
          step.page,
          spec.expected,
          settled.result,
        );
        mismatches.push(...entryMismatches);
        outcomes.push({
          query: step.query,
          page: step.page,
          settledOrder: index + 1,
          result: settled.result,
          mismatches: entryMismatches,
        });
      }
    }
    await allQueries;
  } catch (error) {
    transport.failAllPending(error);
    await Promise.allSettled(queryPromises);
    throw error;
  }

  const unusedFixturePositions = [...transport.remainingPositions];
  const firstMismatch = mismatches[0] ?? null;
  const ok = firstMismatch === null && unusedFixturePositions.length === 0;
  const lines = [
    ok
      ? `Interleaved replay passed for connector "${connector.source}" (${outcomes.length} page(s), completion order: ${completionOrder.join(" -> ")}).`
      : `Interleaved replay failed for connector "${connector.source}".`,
    ...(firstMismatch
      ? [
          `First wrong association: query "${firstMismatch.query}" page ${firstMismatch.page} (${firstMismatch.field}): ${firstMismatch.message}`,
        ]
      : []),
    ...(unusedFixturePositions.length > 0
      ? [`Unused fixture positions: ${unusedFixturePositions.join(", ")}.`]
      : []),
  ];

  return {
    ok,
    source: connector.source,
    firstMismatch,
    mismatches,
    outcomes,
    settlementOrder: normalizedOrder,
    completionOrder,
    unusedFixturePositions,
    message: lines.join("\n"),
  };
}
