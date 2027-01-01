import type {
  CachedAnswer,
  SavedAnswer,
  SearchCache,
  SourcePolicy,
} from "./search-cache.ts";

export type CacheRepeatSourceCounts = {
  /** Calls to the supplied callback that SearchCache actually started. */
  askInvocations: number;
  cacheHits: number;
  limitResponses: number;
  sharedAnswers: number;
  ambiguousOutcomes: number;
};

export type CacheRepeatSavingsSnapshot = {
  bySource: Record<string, CacheRepeatSourceCounts>;
};

export interface CacheRepeatSavings {
  search<A extends SavedAnswer>(
    source: string,
    input: { text: string; owner?: string; limit?: number; page?: number },
    policy: SourcePolicy,
    ask: () => Promise<A>,
  ): Promise<CachedAnswer<A>>;
  snapshot(): CacheRepeatSavingsSnapshot;
}

const emptyCounts = (): CacheRepeatSourceCounts => ({
  askInvocations: 0,
  cacheHits: 0,
  limitResponses: 0,
  sharedAnswers: 0,
  ambiguousOutcomes: 0,
});

/** Observe request savings while preserving SearchCache answers and behavior. */
export function createCacheRepeatSavings(
  cache: SearchCache,
): CacheRepeatSavings {
  const bySource = new Map<string, CacheRepeatSourceCounts>();
  // Keys exist only while calls are outstanding and are never returned.
  const active = new Map<string, number>();

  function countsFor(source: string): CacheRepeatSourceCounts {
    let counts = bySource.get(source);
    if (!counts) {
      counts = emptyCounts();
      bySource.set(source, counts);
    }
    return counts;
  }

  return {
    async search(source, input, policy, ask) {
      const counts = countsFor(source);
      const request = {
        text: input.text,
        owner: input.owner,
        limit: input.limit,
        page: input.page,
      };
      const key = JSON.stringify([
        source,
        request.text.trim(),
        request.owner,
        request.limit,
        request.page,
      ]);
      const sharedAtStart = active.has(key);
      active.set(key, (active.get(key) ?? 0) + 1);
      let invoked = false;
      try {
        const answer = await cache.search(source, request, policy, () => {
          invoked = true;
          counts.askInvocations++;
          return ask();
        });

        if (!answer.ok && answer.kind === "limit-reached")
          counts.limitResponses++;
        else if (answer.fromCache === true) counts.cacheHits++;
        else if (!invoked && sharedAtStart) counts.sharedAnswers++;
        else if (!invoked) counts.ambiguousOutcomes++;
        return answer;
      } catch (error) {
        if (!invoked) counts.ambiguousOutcomes++;
        throw error;
      } finally {
        const remaining = (active.get(key) ?? 1) - 1;
        if (remaining === 0) active.delete(key);
        else active.set(key, remaining);
      }
    },
    snapshot() {
      return {
        bySource: Object.fromEntries(
          [...bySource.entries()].map(([source, counts]) => [
            source,
            { ...counts },
          ]),
        ),
      };
    },
  };
}
