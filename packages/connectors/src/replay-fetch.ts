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
          canonicalUrl(String(request.url)) === requested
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
