import type { IndexEntry } from "./index-entry.ts";
import {
  rankIndexEntries,
  searchAllIndexHits,
  type FieldMatch,
  type IndexFilters,
} from "./index-search.ts";
import { locateKeywordEvidence } from "./query-page-evidence-keywords.ts";

export type QueryLastWitnessChange = {
  word: string;
  status: "last-visible-witness-lost" | "first-page-witness-lost";
  previouslySupportingFields: FieldMatch["field"][];
  displaced: { id: string; fields: FieldMatch["field"][] };
  evidenceSurvivesAmongHiddenMatches: boolean;
  hiddenWitnessId: string | null;
};

export type QueryLastWitnessReport = {
  beforeTotal: number;
  afterTotal: number;
  changes: QueryLastWitnessChange[];
};

function uniqueFields(matches: readonly FieldMatch[], word: string) {
  const fields: FieldMatch["field"][] = [];
  for (const match of matches) {
    if (match.word === word && !fields.includes(match.field)) {
      fields.push(match.field);
    }
  }
  return fields;
}

function queryMatches(matches: readonly FieldMatch[]): FieldMatch[] {
  // Kind is not searchable text, so its filter annotation is never query evidence.
  return matches.filter((match) => match.field !== "kind");
}

/** Compare complete visible evidence for the same text over two filter states. */
export function queryLastWitnessOnFilterChange(
  entries: readonly IndexEntry[],
  text: string,
  beforeFilters: IndexFilters,
  afterFilters: IndexFilters,
  pageSize: number,
): QueryLastWitnessReport {
  if (typeof text !== "string") throw new TypeError("text must be a string");
  const queryWords = [
    ...new Set(
      text
        .normalize("NFKC")
        .toLowerCase()
        .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [],
    ),
  ];
  const before = searchAllIndexHits(entries, text, beforeFilters);
  const after = searchAllIndexHits(entries, text, afterFilters);
  const beforeHits = before.hits.map((hit) => ({
    ...hit,
    matched: queryMatches(hit.matched),
  }));
  const afterHits = after.hits.map((hit) => ({
    ...hit,
    matched: queryMatches(hit.matched),
  }));
  const beforePage = locateKeywordEvidence(beforeHits, queryWords, pageSize);
  const afterPage = locateKeywordEvidence(
    afterHits,
    beforePage.words.map((item) => item.word),
    pageSize,
  );
  const beforeWords = new Set(
    beforePage.words
      .filter((item) => item.status !== "no-visible-evidence")
      .map((item) => item.word),
  );
  const afterWords = new Set(
    afterHits.flatMap((hit) => hit.matched.map((match) => match.word)),
  );
  const afterFirstPageWords = new Set(afterPage.firstPageWords);
  const afterFirstPageIds = new Set(
    afterHits.slice(0, pageSize).map((hit) => hit.id),
  );
  const afterIds = new Set(after.hits.map((hit) => hit.id));
  const hiddenRanked = rankIndexEntries(entries, {
    text,
    filters: afterFilters,
  }).hidden;

  const changes: QueryLastWitnessChange[] = [];
  for (const word of beforePage.words.map((item) => item.word)) {
    if (!beforeWords.has(word)) continue;
    const lostLast = !afterWords.has(word);
    const lostFirstPage =
      !lostLast &&
      beforePage.firstPageWords.includes(word) &&
      !afterFirstPageWords.has(word);
    if (!lostLast && !lostFirstPage) continue;
    const previousMatches = beforeHits.flatMap((hit) =>
      hit.matched.filter((match) => match.word === word),
    );
    const beforeWitness = beforePage.words.find((item) => item.word === word);
    const displacedHit = beforeHits.find(
      (hit) =>
        hit.matched.some((match) => match.word === word) &&
        (lostLast
          ? !afterIds.has(hit.id)
          : hit.id === beforeWitness?.id && !afterFirstPageIds.has(hit.id)),
    );
    if (displacedHit === undefined) continue;
    const hiddenWitness = hiddenRanked.find((hit) =>
      queryMatches(hit.matched).some((match) => match.word === word),
    );
    changes.push({
      word,
      status: lostLast
        ? "last-visible-witness-lost"
        : "first-page-witness-lost",
      previouslySupportingFields: uniqueFields(previousMatches, word),
      displaced: {
        id: displacedHit.id,
        fields: uniqueFields(displacedHit.matched, word),
      },
      evidenceSurvivesAmongHiddenMatches: hiddenWitness !== undefined,
      hiddenWitnessId: hiddenWitness?.entry.id ?? null,
    });
  }
  return { beforeTotal: before.total, afterTotal: after.total, changes };
}
