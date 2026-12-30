import {
  UnexpectedRequestError,
  type FetchLike,
} from "./connector-contract.ts";

function canonicalUrl(input: string): string {
  const url = new URL(input);
  const params = [...url.searchParams.entries()].sort(
    ([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv),
  );
  url.search = "";
  for (const [key, value] of params) url.searchParams.append(key, value);
  url.hash = "";
  return url.href;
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

export function createReplayFetch(saved: unknown): FetchLike {
  const exchanges =
    typeof saved === "object" &&
    saved !== null &&
    "exchanges" in saved &&
    Array.isArray(saved.exchanges)
      ? saved.exchanges
      : [];
  return async (url, init) => {
    if (init.method !== "GET")
      throw new UnexpectedRequestError("Replay only accepts GET requests.");
    let requested: string;
    try {
      requested = canonicalUrl(url);
    } catch {
      throw new UnexpectedRequestError("Replay request URL is invalid.");
    }
    const exchange = exchanges.find((candidate) => {
      if (
        typeof candidate !== "object" ||
        candidate === null ||
        !("request" in candidate) ||
        !("response" in candidate)
      )
        return false;
      const request = candidate.request;
      if (
        typeof request !== "object" ||
        request === null ||
        !("method" in request) ||
        !("url" in request)
      )
        return false;
      try {
        return (
          request.method === "GET" &&
          canonicalUrl(String(request.url)) === requested &&
          matchesRequestHeaders(request, init.headers)
        );
      } catch {
        return false;
      }
    });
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
    const headers =
      typeof response.headers === "object" && response.headers !== null
        ? response.headers
        : {};
    return {
      status: Number(response.status),
      headers: {
        get: (name) => {
          const match = Object.entries(headers).find(
            ([key]) => key.toLowerCase() === name.toLowerCase(),
          );
          return match && typeof match[1] === "string" ? match[1] : null;
        },
      },
      text: async () =>
        "body" in response ? JSON.stringify(response.body) : "",
    };
  };
}
