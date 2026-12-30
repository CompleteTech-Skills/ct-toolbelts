import type {
  Connector,
  SearchInput,
  SourceListing,
} from "../../connectors/src/connector-contract.ts";
import type { SearchCache, SourcePolicy } from "./search-cache.ts";
import type { SearchSource, SourceAnswer } from "./parallel-search.ts";

/** Adapt a connector to parallel search while caching each source independently. */
export function createCachedSourceSearch(
  connector: Connector,
  cache: SearchCache,
  policy: SourcePolicy,
): SearchSource<SearchInput, SourceListing> {
  const pagination = new Map<string, { fetchedAt: number; more: boolean }>();
  return {
    source: connector.source,
    async search(input, signal): Promise<SourceAnswer<SourceListing>> {
      const answer = await cache.search(connector.source, input, policy, () =>
        connector.search(input, signal),
      );
      if (!answer.ok) {
        return {
          ok: false,
          kind: answer.kind as
            | "offline"
            | "limit-reached"
            | "sign-in-needed"
            | "bad-response"
            | "not-installed",
          message: answer.message,
          ...(answer.retryAt === undefined ? {} : { retryAt: answer.retryAt }),
        };
      }
      const key = JSON.stringify(input);
      let more =
        "more" in answer && typeof answer.more === "boolean"
          ? answer.more
          : false;
      if (answer.fromCache && answer.fetchedAt !== undefined) {
        const saved = pagination.get(key);
        if (saved?.fetchedAt === answer.fetchedAt) more = saved.more;
      } else if (answer.fetchedAt !== undefined) {
        pagination.set(key, { fetchedAt: answer.fetchedAt, more });
      }
      return {
        ok: true,
        results: [...answer.results] as SourceListing[],
        more,
      };
    },
  };
}
