import type {
  Connector,
  FetchLike,
  SearchInput,
} from "./connector-contract.ts";
import { createReplayFetch } from "./replay-fetch.ts";

export type ConnectorReplayEncodingFactory = (
  fetch: FetchLike,
) => Pick<Connector, "search">;

export type ConnectorReplayEncodingOptions = {
  /** Synthetic search endpoint used by the connector under test. */
  endpoint: string;
  /** Query parameter documented by the synthetic connector as its search term. */
  queryParameter: string;
  /** Synthetic owner value that must be sent with every request. */
  owner: string;
};

export type ConnectorReplayEncodingReport = {
  checkedTerms: number;
  checkedPages: number;
  owner: string;
};

const searchTerms = [
  { text: "literal+plus", id: "id-literal-plus" },
  { text: "space term", id: "id-space" },
  { text: "amp&ersand", id: "id-ampersand" },
  { text: "percent%text", id: "id-percent" },
  { text: "repeat repeat", id: "id-repeated" },
  { text: "日本語", id: "id-non-latin" },
] as const;

function pageUrl(
  endpoint: string,
  queryParameter: string,
  term: string,
  owner: string,
  page: number,
  equivalentSpaceEncoding = false,
): string {
  const url = new URL(endpoint);
  url.searchParams.set(queryParameter, term);
  url.searchParams.set("owner", owner);
  url.searchParams.set("page", String(page));
  if (equivalentSpaceEncoding && term.includes(" ")) {
    url.search = url.search.replaceAll("+", "%20");
  }
  return url.href;
}

function listingId(result: unknown): string | undefined {
  if (typeof result !== "object" || result === null || !("name" in result)) {
    return undefined;
  }
  return typeof result.name === "string" ? result.name : undefined;
}

function checkPageResult(
  result: Awaited<ReturnType<Connector["search"]>>,
  expectedId: string,
  expectedMore: boolean,
): void {
  if (
    !result.ok ||
    result.results.length !== 1 ||
    listingId(result.results[0]) !== expectedId ||
    result.more !== expectedMore
  ) {
    throw new Error(
      "Connector replay did not return the expected synthetic result.",
    );
  }
}

/**
 * Replays six synthetic search terms through a caller connector. The connector
 * must send `SearchInput.text` in `queryParameter` and preserve the supplied
 * owner filter. The first term is also checked across a second page.
 */
export async function assertConnectorReplayEncoding(
  factory: ConnectorReplayEncodingFactory,
  options: ConnectorReplayEncodingOptions,
): Promise<ConnectorReplayEncodingReport> {
  if (typeof factory !== "function") {
    throw new TypeError("A connector factory is required.");
  }
  if (
    typeof options !== "object" ||
    options === null ||
    typeof options.endpoint !== "string" ||
    typeof options.queryParameter !== "string" ||
    options.queryParameter.length === 0 ||
    typeof options.owner !== "string"
  ) {
    throw new TypeError(
      "A synthetic endpoint, query parameter, and owner are required.",
    );
  }
  let endpoint: string;
  try {
    endpoint = new URL(options.endpoint).href;
  } catch {
    throw new RangeError("The synthetic endpoint must be a valid URL.");
  }
  const exchanges = searchTerms.flatMap(({ text, id }, index) => {
    const pages = index === 0 ? [1, 2] : [1];
    return pages.map((page) => ({
      request: {
        method: "GET",
        // The space case deliberately saves %20 while URLSearchParams emits +.
        url: pageUrl(
          endpoint,
          options.queryParameter,
          text,
          options.owner,
          page,
          index === 1,
        ),
        auth: "none",
      },
      response: {
        status: 200,
        body: {
          items: [{ id: page === 2 ? `${id}-page-2` : id }],
          more: page === 1 && index === 0,
        },
      },
    }));
  });
  const replay = createReplayFetch(
    { exchanges },
    { mode: "sequential", trackCompletion: true },
  );
  const connector = factory(replay);
  if (typeof connector?.search !== "function") {
    throw new TypeError("The connector factory must return a search function.");
  }

  let checkedPages = 0;
  for (const { text, id } of searchTerms) {
    const input: SearchInput = { text, owner: options.owner, page: 1 };
    checkPageResult(
      await connector.search(input),
      id,
      text === searchTerms[0].text,
    );
    checkedPages += 1;
    if (text === searchTerms[0].text) {
      checkPageResult(
        await connector.search({ ...input, page: 2 }),
        `${id}-page-2`,
        false,
      );
      checkedPages += 1;
    }
  }
  replay.assertComplete?.();
  return {
    checkedTerms: searchTerms.length,
    checkedPages,
    owner: options.owner,
  };
}
