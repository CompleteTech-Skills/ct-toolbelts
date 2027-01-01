import {
  explainRankingOrder,
  hasEffectiveQueryText,
  queryTermCoverage,
  searchTermKey,
  type IndexQuery,
  type RankingComparison,
} from "./index-search.ts";
import type { IndexEntry } from "./index-entry.ts";

export type RankingTermRemovalEffect =
  "lead-reversal" | "id-tie" | "lost-match" | "unchanged-order";

export type RankingTermRemovalRemainder =
  "text" | "filter-only" | "no-eligible-search";

export type RankingTermRemoval = {
  word: string;
  remainingText: string;
  remainder: RankingTermRemovalRemainder;
  effect: RankingTermRemovalEffect;
  comparison?: RankingComparison;
  lostIds: string[];
};

export type RankingTermRemovalReport = {
  words: string[];
  baseline: RankingComparison | undefined;
  removals: RankingTermRemoval[];
};

/** Compare the complete ranking of two IDs after removing each query word once. */
export function compareRankingTermRemoval(
  entries: readonly IndexEntry[],
  query: IndexQuery,
  firstId: string,
  secondId: string,
): RankingTermRemovalReport {
  const words = queryTermCoverage(entries, query).map(({ term }) => term);
  const baseline = explainRankingOrder(entries, query, firstId, secondId);
  const filters = query.filters;
  const hasEffectiveFilter =
    filters?.kind !== undefined ||
    filters?.category !== undefined ||
    hasEffectiveQueryText(filters?.task) ||
    hasEffectiveQueryText(filters?.useCase);

  const removals = words.map((word): RankingTermRemoval => {
    const removedKey = searchTermKey(word);
    const remainingWords = words.filter(
      (candidate) => searchTermKey(candidate) !== removedKey,
    );
    const remainingText = remainingWords.join(" ");
    const remainder: RankingTermRemovalRemainder =
      remainingWords.length > 0
        ? "text"
        : hasEffectiveFilter
          ? "filter-only"
          : "no-eligible-search";

    if (remainder === "no-eligible-search") {
      const lostIds = [firstId, secondId].filter(
        (id) => explainRankingOrder(entries, query, id, id) !== undefined,
      );
      return {
        word,
        remainingText,
        remainder,
        effect: lostIds.length > 0 ? "lost-match" : "unchanged-order",
        lostIds,
      };
    }

    const omittedQuery: IndexQuery = {
      ...query,
      text: remainingText,
      offset: 0,
    };
    const comparison = explainRankingOrder(
      entries,
      omittedQuery,
      firstId,
      secondId,
    );
    const lostIds = [firstId, secondId].filter(
      (id) =>
        explainRankingOrder(entries, query, id, id) !== undefined &&
        explainRankingOrder(entries, omittedQuery, id, id) === undefined,
    );
    if (comparison === undefined) {
      return {
        word,
        remainingText,
        remainder,
        effect: lostIds.length > 0 ? "lost-match" : "unchanged-order",
        lostIds,
      };
    }

    const effect: RankingTermRemovalEffect =
      comparison.decidedBy === "id"
        ? "id-tie"
        : baseline !== undefined &&
            comparison.ordered[0] !== baseline.ordered[0]
          ? "lead-reversal"
          : "unchanged-order";
    return {
      word,
      remainingText,
      remainder,
      effect,
      comparison,
      lostIds: [],
    };
  });

  return { words, baseline, removals };
}
