import type { IndexEntry } from "./index-entry.ts";
import {
  cleanOneLine,
  searchAllIndexHits,
  searchIndex,
  type FieldMatch,
  type IndexQuery,
} from "./index-search.ts";

export type QueryMatchExplanation = {
  id: string;
  explanation: string;
} & (
  | { status: "distinguishing"; match: FieldMatch }
  | { status: "indistinguishable"; match: null }
);

function pairKey({ field, word }: FieldMatch): string {
  return JSON.stringify([field, word]);
}

/**
 * Compare full display names ignoring case and whitespace differences.
 * Return the first pair in search evidence order that no other visible
 * namesake shares. A name seen just once keeps its first match.
 */
export function explainFirstDistinguishingMatches(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): QueryMatchExplanation[] {
  const page = searchIndex(entries, query);
  if (page.hits.length === 0) return [];

  const names = new Map(
    entries.map(({ id, name }) => [
      id,
      cleanOneLine(name.normalize("NFKC")).toLowerCase(),
    ]),
  );
  const counts = new Map<string, Map<string, number>>();
  for (const { id } of page.hits) {
    counts.set(names.get(id)!, new Map());
  }

  // Search only off-page namesakes for additional evidence, keeping the
  // original filters. This avoids re-ranking the whole index for each page.
  const pageIds = new Set(page.hits.map(({ id }) => id));
  const others =
    page.total === page.hits.length
      ? []
      : entries.filter(
          ({ id }) => !pageIds.has(id) && counts.has(names.get(id)!),
        );
  const visible =
    others.length === 0
      ? page.hits
      : page.hits.concat(
          searchAllIndexHits(others, query.text ?? "", query.filters ?? {})
            .hits,
        );

  // searchIndex already emits each field and word pair once per hit.
  for (const { id, matched } of visible) {
    const pairs = counts.get(names.get(id)!)!;
    for (const match of matched) {
      const key = pairKey(match);
      pairs.set(key, (pairs.get(key) ?? 0) + 1);
    }
  }

  return page.hits.map(({ id, matched }) => {
    const pairs = counts.get(names.get(id)!)!;
    const match = matched.find((pair) => pairs.get(pairKey(pair)) === 1);
    if (!match) {
      return {
        id,
        status: "indistinguishable",
        match: null,
        explanation: "Every match is shared with a visible namesake.",
      };
    }
    const field = match.field === "useCase" ? "use case" : match.field;
    return {
      id,
      status: "distinguishing",
      match,
      explanation: `“${match.word}” in the ${field} is unique among visible results with this name.`,
    };
  });
}
