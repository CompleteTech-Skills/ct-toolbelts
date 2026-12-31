import { createReplayFetch, type ReplayFetch } from "./replay-fetch.ts";

export type ConnectorReplaySearchDimension =
  "route" | "query" | "owner" | "limit" | "page";

export type ConnectorReplayRequestDifference = {
  position: number;
  kind: "extra-call" | "unused-response" | "request-mismatch";
  dimensions: ConnectorReplaySearchDimension[];
};

export type ConnectorReplayRequestComparison =
  | { equal: true }
  | { equal: false; difference: ConnectorReplayRequestDifference };

type RequestDimensions = {
  route: string | undefined;
  query: string[] | undefined;
  owner: string[] | undefined;
  limit: string[];
  page: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstParameterValues(
  url: URL,
  names: readonly string[],
): string[] | undefined {
  for (const name of names) {
    const values = url.searchParams.getAll(name);
    if (values.length > 0) return values;
  }
  return undefined;
}

function firstNamedParameterValues(
  url: URL,
  names: readonly string[],
): string[] | undefined {
  for (const name of names) {
    const values = url.searchParams.getAll(name);
    if (values.length > 0) return [name, ...values];
  }
  return undefined;
}

function normalizedNumber(
  value: string[] | undefined,
  fallback: string,
): string[] {
  return value ?? [fallback];
}

function sameValues(
  left: string[] | undefined,
  right: string[] | undefined,
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.length === right.length &&
      left.every((value, index) => value === right[index]))
  );
}

function dimensions(value: unknown): RequestDimensions {
  let url: URL | undefined;
  if (typeof value === "string") {
    try {
      url = new URL(value);
    } catch {
      // Invalid fixture URLs are represented without exposing their contents.
    }
  }
  return {
    route: url === undefined ? undefined : `${url.origin}${url.pathname}`,
    query:
      url === undefined
        ? undefined
        : firstParameterValues(url, ["q", "query", "text"]),
    owner:
      url === undefined
        ? undefined
        : firstNamedParameterValues(url, ["owner", "creator"]),
    limit:
      url === undefined
        ? ["10"]
        : normalizedNumber(
            firstParameterValues(url, ["limit", "per_page"]),
            "10",
          ),
    page:
      url === undefined
        ? ["1"]
        : normalizedNumber(firstParameterValues(url, ["page"]), "1"),
  };
}

function expectedRequests(saved: unknown): RequestDimensions[] {
  if (!isRecord(saved) || !Array.isArray(saved.exchanges)) return [];
  return saved.exchanges.map((exchange) => {
    if (!isRecord(exchange) || !isRecord(exchange.request)) {
      return dimensions(undefined);
    }
    return dimensions(exchange.request.url);
  });
}

function compareRequests(
  expected: readonly RequestDimensions[],
  observed: readonly RequestDimensions[],
): ConnectorReplayRequestComparison {
  const sharedLength = Math.min(expected.length, observed.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const dimensionsChanged = (
      ["route", "query", "owner", "limit", "page"] as const
    ).filter((field) =>
      field === "route"
        ? expected[index].route !== observed[index].route
        : !sameValues(expected[index][field], observed[index][field]),
    );
    if (dimensionsChanged.length > 0) {
      return {
        equal: false,
        difference: {
          position: index + 1,
          kind: "request-mismatch",
          dimensions: [...dimensionsChanged],
        },
      };
    }
  }
  if (observed.length > expected.length) {
    return {
      equal: false,
      difference: {
        position: expected.length + 1,
        kind: "extra-call",
        dimensions: [],
      },
    };
  }
  if (expected.length > observed.length) {
    return {
      equal: false,
      difference: {
        position: observed.length + 1,
        kind: "unused-response",
        dimensions: [],
      },
    };
  }
  return { equal: true };
}

export type ConnectorReplayRequestLedger = {
  fetch: ReplayFetch;
  compare: () => ConnectorReplayRequestComparison;
};

export function createConnectorReplayRequestLedger(
  saved: unknown,
): ConnectorReplayRequestLedger {
  const expected = expectedRequests(saved);
  const observed: RequestDimensions[] = [];
  const replay = createReplayFetch(saved, { mode: "sequential" });
  const fetch: ReplayFetch = async (url, init) => {
    observed.push(dimensions(url));
    return replay(url, init);
  };
  return {
    fetch,
    compare: () => compareRequests(expected, observed),
  };
}
