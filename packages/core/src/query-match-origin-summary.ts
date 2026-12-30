import type { IndexEntry } from "./index-entry.ts";
import type {
  FieldMatch,
  IndexQuery,
  IndexSearchResult,
} from "./index-search.ts";
import { indexFieldValueMatchesWord } from "./index-search.ts";

export type QueryMatchOriginReference = {
  id: string;
  hitIndex: number;
  filterOnly: boolean;
  stated: FieldMatch[];
  workedOut: FieldMatch[];
  unmarked: FieldMatch[];
};

export type QueryMatchOriginSummary = {
  counts: {
    displayed: number;
    statedEvidence: number;
    workedOutOnly: number;
    unmarkedEvidence: number;
    filterOnly: number;
  };
  results: QueryMatchOriginReference[];
};

function hasTextQuery(text: string | undefined): boolean {
  return (
    typeof text === "string" &&
    /[\p{L}\p{M}\p{N}]/u.test(text.normalize("NFKC"))
  );
}

function fieldOrigins(
  entry: IndexEntry,
  match: FieldMatch,
  queryText: string | undefined,
): ("stated" | "worked-out" | "unmarked")[] {
  switch (match.field) {
    case "kind":
      return [entry.kind.origin];
    case "task":
      return [entry.tasks?.origin ?? "unmarked"];
    case "useCase":
      return [entry.useCases?.origin ?? "unmarked"];
    case "category": {
      const origins: ("stated" | "worked-out" | "unmarked")[] = [];
      if (
        entry.category !== undefined &&
        (entry.category.value === match.word ||
          indexFieldValueMatchesWord(entry.category.value, match.word))
      ) {
        origins.push(entry.category.origin);
      }
      if (
        queryText !== undefined &&
        indexFieldValueMatchesWord(queryText, match.word) &&
        entry.sourceCategories?.some((value) =>
          indexFieldValueMatchesWord(value, match.word),
        )
      ) {
        origins.push("unmarked");
      }
      return origins.length > 0 ? origins : ["unmarked"];
    }
    default:
      return ["unmarked"];
  }
}

/** Summarizes only the hits on this page, using entries from the same snapshot. */
export function summarizeQueryMatchOrigins(
  snapshot: readonly IndexEntry[],
  result: IndexSearchResult,
  query: IndexQuery,
): QueryMatchOriginSummary {
  const entries = new Map(snapshot.map((entry) => [entry.id, entry]));
  const filterOnly = !hasTextQuery(query.text);
  const results = result.hits.map((hit, hitIndex) => {
    const entry = entries.get(hit.id);
    if (entry === undefined) {
      throw new TypeError(`search hit ${hit.id} is missing from snapshot`);
    }

    const reference: QueryMatchOriginReference = {
      id: hit.id,
      hitIndex,
      filterOnly,
      stated: [],
      workedOut: [],
      unmarked: [],
    };
    for (const match of hit.matched) {
      for (const origin of fieldOrigins(entry, match, query.text)) {
        if (origin === "stated") reference.stated.push({ ...match });
        else if (origin === "worked-out")
          reference.workedOut.push({ ...match });
        else reference.unmarked.push({ ...match });
      }
    }
    return reference;
  });

  return {
    counts: {
      displayed: results.length,
      statedEvidence: results.filter((item) => item.stated.length > 0).length,
      workedOutOnly: results.filter(
        (item) =>
          item.workedOut.length > 0 &&
          item.stated.length === 0 &&
          item.unmarked.length === 0,
      ).length,
      unmarkedEvidence: results.filter((item) => item.unmarked.length > 0)
        .length,
      filterOnly: results.filter((item) => item.filterOnly).length,
    },
    results,
  };
}
