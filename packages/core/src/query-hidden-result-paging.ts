import type { IndexEntry } from "./index-entry.ts";
import {
  formatIndexLine,
  rankIndexEntries,
  validateIndexPagination,
  type HiddenHit,
  type IndexQuery,
} from "./index-search.ts";

export type HiddenResultPage = {
  hits: HiddenHit[];
  total: number;
  nextOffset?: number;
};

export function queryHiddenResultPage(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): HiddenResultPage {
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("query must be an object");
  }

  const { limit, offset } = validateIndexPagination(query);
  const { hasText, hidden } = rankIndexEntries(entries, query);

  if (!hasText) {
    return { hits: [], total: 0 };
  }

  const total = hidden.length;
  const page = hidden.slice(offset, offset + limit);
  const hits: HiddenHit[] = page.map((item) => ({
    id: item.entry.id,
    line: formatIndexLine(item.entry),
    hiddenBy: [...item.hiddenBy],
  }));

  const result: HiddenResultPage = {
    hits,
    total,
  };

  if (offset + hits.length < total) {
    result.nextOffset = offset + hits.length;
  }

  return result;
}
