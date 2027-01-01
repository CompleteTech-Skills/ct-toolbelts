import {
  UnexpectedRequestError,
  type FetchLike,
} from "./connector-contract.ts";

function canonicalUrl(input: string): string {
  const url = new URL(input);
  // URLSearchParams.sort is stable for entries with the same name.
  url.searchParams.sort();
  url.hash = "";
  return url.href;
}

function snapshotValue(
  value: unknown,
  seen = new Map<object, unknown>(),
): unknown {
  if (typeof value !== "object" || value === null) return value;
  const existing = seen.get(value);
  if (existing !== undefined) return existing;
  const snapshot: unknown[] | Record<string, unknown> = Array.isArray(value)
    ? new Array<unknown>(value.length)
    : {};
  seen.set(value, snapshot);
  for (const [key, child] of Object.entries(value)) {
    if (Array.isArray(snapshot)) {
      const index = Number(key);
      if (
        Number.isInteger(index) &&
        index >= 0 &&
        index < snapshot.length &&
        String(index) === key
      ) {
        snapshot[index] = snapshotValue(child, seen);
      }
    } else snapshot[key] = snapshotValue(child, seen);
  }
  return snapshot;
}

// Fixtures describe authentication by state only; they never contain credentials.
function matchesRequestHeaders(
  request: Record<string, unknown>,
  headers: Record<string, string>,
): boolean {
  const actual = new Map(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  if (actual.size !== Object.keys(headers).length) return false;
  // Unmodelled credential channels cannot match any fixture.
  if (
    ["cookie", "proxy-authorization", "x-api-key"].some((key) =>
      actual.has(key),
    )
  )
    return false;
  const authorization = actual.get("authorization");
  if (request.auth === "none") {
    if (authorization !== undefined) return false;
  } else if (request.auth === "bearer") {
    if (authorization === undefined || !/^Bearer\s+\S+$/i.test(authorization))
      return false;
  } else return false;
  if (request.headers === undefined) return true;
  if (
    typeof request.headers !== "object" ||
    request.headers === null ||
    Array.isArray(request.headers)
  )
    return false;
  return Object.entries(request.headers).every(([key, value]) => {
    const name = key.toLowerCase();
    return (
      !["authorization", "cookie", "proxy-authorization", "x-api-key"].includes(
        name,
      ) &&
      typeof value === "string" &&
      actual.get(name) === value
    );
  });
}

export type ReplayFetchOptions = {
  mode?: "reuse" | "sequential";
  trackCompletion?: boolean;
};

export type ReplayFetch = FetchLike & {
  readonly remainingCount?: number;
  readonly remainingPositions?: readonly number[];
  assertComplete?: () => void;
};

export function createReplayFetch(
  saved: unknown,
  options?: ReplayFetchOptions,
): ReplayFetch {
  if (
    options?.mode !== undefined &&
    options.mode !== "reuse" &&
    options.mode !== "sequential"
  ) {
    throw new RangeError("Unknown replay mode.");
  }
  const sequential = options?.mode === "sequential";
  const sourceExchanges =
    typeof saved === "object" &&
    saved !== null &&
    "exchanges" in saved &&
    Array.isArray(saved.exchanges)
      ? saved.exchanges
      : [];
  const exchanges = snapshotValue(sourceExchanges) as unknown[];
  const consumed = new Set<number>();
  let remaining = 0;
  const indexes = new Map<string, { indexes: number[]; cursor: number }>();
  exchanges.forEach((candidate, index) => {
    remaining += 1;
    if (
      typeof candidate !== "object" ||
      candidate === null ||
      !("request" in candidate) ||
      !("response" in candidate)
    )
      return;
    const request = candidate.request;
    if (
      typeof request !== "object" ||
      request === null ||
      !("method" in request) ||
      !("url" in request) ||
      request.method !== "GET"
    )
      return;
    try {
      const key = canonicalUrl(String(request.url));
      const bucket = indexes.get(key);
      if (bucket) bucket.indexes.push(index);
      else indexes.set(key, { indexes: [index], cursor: 0 });
    } catch {
      // Invalid fixture URLs remain in exchanges for completion accounting.
    }
  });
  const fetch: ReplayFetch = async (url, init) => {
    if (init.method !== "GET")
      throw new UnexpectedRequestError("Replay only accepts GET requests.");
    let requested: string;
    try {
      requested = canonicalUrl(url);
    } catch {
      throw new UnexpectedRequestError("Replay request URL is invalid.");
    }
    const bucket = indexes.get(requested);
    let matchOffset = -1;
    let matchIndex = -1;
    if (bucket) {
      let offset = sequential ? bucket.cursor : 0;
      while (offset < bucket.indexes.length) {
        const index = bucket.indexes[offset]!;
        if (sequential && consumed.has(index)) {
          if (offset === bucket.cursor) bucket.cursor = offset + 1;
          offset += 1;
          continue;
        }
        const candidate = exchanges[index] as Record<string, unknown>;
        const request = candidate.request;
        if (
          matchesRequestHeaders(
            request as Record<string, unknown>,
            init.headers,
          )
        ) {
          matchOffset = offset;
          matchIndex = index;
          break;
        }
        offset += 1;
      }
    }
    const exchange = matchIndex === -1 ? undefined : exchanges[matchIndex];
    if (
      !exchange ||
      typeof exchange !== "object" ||
      !("response" in exchange)
    ) {
      throw new UnexpectedRequestError(
        "No saved exchange matches this request.",
      );
    }
    const response = exchange.response;
    if (
      typeof response !== "object" ||
      response === null ||
      !("status" in response)
    ) {
      throw new UnexpectedRequestError(
        "Saved exchange has an invalid response.",
      );
    }
    const responseRecord = response as Record<string, unknown>;
    const status = responseRecord.status;
    if (
      typeof status !== "number" ||
      !Number.isInteger(status) ||
      status < 100 ||
      status > 599
    ) {
      throw new UnexpectedRequestError(
        "Saved exchange has an invalid response.",
      );
    }
    const hasBody = Object.hasOwn(responseRecord, "body");
    const hasRawText = Object.hasOwn(responseRecord, "rawText");
    if (hasRawText && (hasBody || typeof responseRecord.rawText !== "string")) {
      throw new UnexpectedRequestError(
        "Saved exchange has an invalid response text representation.",
      );
    }
    const { signal } = init;
    signal?.throwIfAborted();
    if (sequential) {
      consumed.add(matchIndex);
      remaining -= 1;
      if (bucket && matchOffset === bucket.cursor) {
        let cursor = matchOffset + 1;
        while (
          cursor < bucket.indexes.length &&
          consumed.has(bucket.indexes[cursor]!)
        ) {
          cursor += 1;
        }
        bucket.cursor = cursor;
      }
    }
    const headers =
      typeof responseRecord.headers === "object" &&
      responseRecord.headers !== null
        ? responseRecord.headers
        : {};
    return {
      status,
      headers: {
        get: (name) => {
          const match = Object.entries(headers).find(
            ([key]) => key.toLowerCase() === name.toLowerCase(),
          );
          return match && typeof match[1] === "string" ? match[1] : null;
        },
      },
      text: async () => {
        signal?.throwIfAborted();
        return hasRawText
          ? (responseRecord.rawText as string)
          : hasBody
            ? JSON.stringify(responseRecord.body)
            : "";
      },
    };
  };
  if (sequential && options?.trackCompletion === true) {
    // Absent exchanges (sparse holes) are skipped by flatMap; only present
    // exchanges are tracked, at their original one-based fixture positions.
    const remainingPositions = () =>
      exchanges.flatMap((_exchange, index) =>
        consumed.has(index) ? [] : [index + 1],
      );
    Object.defineProperties(fetch, {
      remainingCount: { get: () => remaining },
      remainingPositions: { get: remainingPositions },
      assertComplete: {
        value: () => {
          if (remaining === 0) return;
          throw new Error(
            `Replay has unused fixture positions: ${remainingPositions().join(", ")}.`,
          );
        },
      },
    });
  }
  return fetch;
}
