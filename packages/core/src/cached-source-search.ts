import type {
  Connector,
  SearchInput,
  SourceListing,
} from "../../connectors/src/connector-contract.ts";
import type {
  CachedAnswer,
  SavedAnswer,
  SearchCache,
  SourcePolicy,
} from "./search-cache.ts";
import type { SearchSource, SourceAnswer } from "./parallel-search.ts";

type SharedRequest = {
  controller: AbortController;
  promise: Promise<CachedAnswer<SavedAnswer>>;
  callers: number;
};

const DEFAULT_LIMIT = 10;
const DEFAULT_PAGE = 1;

const sharedRequests = new WeakMap<SearchCache, Map<string, SharedRequest>>();

/** Adapt a connector to parallel search while caching each source independently. */
export function createCachedSourceSearch(
  connector: Connector,
  cache: SearchCache,
  policy: SourcePolicy,
): SearchSource<SearchInput, SourceListing> {
  let inFlight = sharedRequests.get(cache);
  if (!inFlight) {
    inFlight = new Map();
    sharedRequests.set(cache, inFlight);
  }
  return {
    source: connector.source,
    async search(input, signal): Promise<SourceAnswer<SourceListing>> {
      if (signal?.aborted) throw signal.reason;
      const cacheInput: SearchInput = {
        ...input,
        text: input.text,
        owner: input.owner,
        limit: input.limit ?? DEFAULT_LIMIT,
        page: input.page ?? DEFAULT_PAGE,
      };
      const callPolicy: SourcePolicy = {
        saveToDisk: policy.saveToDisk,
        keepMs: policy.keepMs,
        ...(policy.dailyLimit === undefined
          ? {}
          : { dailyLimit: policy.dailyLimit }),
      };
      const key = JSON.stringify([
        connector.source,
        cacheInput.text.trim(),
        cacheInput.owner,
        cacheInput.limit,
        cacheInput.page,
      ]);
      let shared = inFlight.get(key);
      while (shared?.controller.signal.aborted) {
        const aborted = shared;
        if (signal) {
          await new Promise<void>((resolve, reject) => {
            const onAbort = () => {
              signal.removeEventListener("abort", onAbort);
              reject(signal.reason);
            };
            signal.addEventListener("abort", onAbort, { once: true });
            aborted.promise.then(
              () => {
                signal.removeEventListener("abort", onAbort);
                resolve();
              },
              () => {
                signal.removeEventListener("abort", onAbort);
                resolve();
              },
            );
            if (signal.aborted) onAbort();
          });
        } else {
          await aborted.promise.catch(() => undefined);
        }
        if (signal?.aborted) throw signal.reason;
        shared = inFlight.get(key);
      }
      let answerPromise: Promise<CachedAnswer<SavedAnswer>>;
      let active = true;
      if (!shared) {
        const controller = new AbortController();
        let pending: SharedRequest;
        const promise = cache
          .search(connector.source, cacheInput, callPolicy, () =>
            connector.search(cacheInput, controller.signal),
          )
          .finally(() => {
            if (inFlight.get(key) === pending) inFlight.delete(key);
          });
        pending = { controller, callers: 0, promise };
        shared = pending;
        inFlight.set(key, shared);
        answerPromise = promise;
      } else {
        // Let the cache apply each adapter's policy even when this adapter
        // joins an upstream request already reserved by another one. The cache
        // shares the pending answer and runs reserve() for every caller.
        answerPromise = cache.search(
          connector.source,
          cacheInput,
          callPolicy,
          () => {
            // cache.clear() drops its pending request map without knowing
            // about this adapter's map. If this callback runs, the cache has
            // started a distinct upstream request, so give it its own
            // controller and caller count instead of reusing the old one.
            const previous = shared!;
            if (active) previous.callers--;
            const request: SharedRequest = {
              controller: new AbortController(),
              callers: active ? 1 : 0,
              promise: answerPromise,
            };
            if (!active) request.controller.abort();
            shared = request;
            inFlight.set(key, request);
            return connector
              .search(cacheInput, request.controller.signal)
              .finally(() => {
                if (inFlight.get(key) === request) inFlight.delete(key);
              });
          },
        );
      }
      shared.callers++;
      const leave = () => {
        if (!active) return;
        active = false;
        shared!.callers--;
        if (shared!.callers === 0) shared!.controller.abort();
      };
      let answer: CachedAnswer<SavedAnswer>;
      try {
        answer = signal
          ? await new Promise((resolve, reject) => {
              const onAbort = () => {
                leave();
                reject(signal.reason);
              };
              signal.addEventListener("abort", onAbort, { once: true });
              answerPromise.then(
                (value) => {
                  signal.removeEventListener("abort", onAbort);
                  resolve(value);
                },
                (error: unknown) => {
                  signal.removeEventListener("abort", onAbort);
                  reject(error);
                },
              );
              if (signal.aborted) onAbort();
            })
          : await answerPromise;
      } finally {
        leave();
      }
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
      return {
        ok: true,
        results: [...answer.results] as SourceListing[],
        more:
          "more" in answer && typeof answer.more === "boolean"
            ? answer.more
            : false,
      };
    },
  };
}
