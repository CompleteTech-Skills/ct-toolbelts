import type { FieldMatch, IndexHit } from "./index-search.ts";

export type KeywordEvidenceStatus =
  "first-page" | "later-page" | "no-visible-evidence";

export type KeywordEvidenceMatch = {
  readonly word: string;
  readonly status: "first-page" | "later-page";
  readonly id: string;
  readonly field: FieldMatch["field"];
  readonly rank: number;
  readonly page: number;
};

export type KeywordEvidenceMissing = {
  readonly word: string;
  readonly status: "no-visible-evidence";
  readonly id: null;
  readonly field: null;
  readonly rank: null;
  readonly page: null;
};

export type KeywordEvidenceEntry =
  KeywordEvidenceMatch | KeywordEvidenceMissing;

export type QueryPageKeywordEvidence = {
  readonly pageSize: number;
  readonly totalHits: number;
  readonly totalPages: number;
  readonly words: readonly KeywordEvidenceEntry[];
  readonly firstPageWords: readonly string[];
  readonly laterPageWords: readonly string[];
  readonly missingWords: readonly string[];
};

const VALID_FIELDS: ReadonlySet<string> = new Set<FieldMatch["field"]>([
  "name",
  "task",
  "useCase",
  "category",
  "tag",
  "description",
  "kind",
]);

function assertPageSize(pageSize: number): void {
  if (
    typeof pageSize !== "number" ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1
  ) {
    throw new RangeError("pageSize must be a positive safe integer");
  }
}

function assertQueryWords(queryWords: readonly string[]): string[] {
  if (!Array.isArray(queryWords)) {
    throw new TypeError("queryWords must be an array of strings");
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < queryWords.length; i += 1) {
    const word = queryWords[i];
    if (typeof word !== "string") {
      throw new TypeError(`queryWords[${i}] must be a string`);
    }
    if (seen.has(word)) continue;
    seen.add(word);
    unique.push(word);
  }
  return unique;
}

function assertHit(hit: IndexHit, index: number): void {
  if (hit === null || typeof hit !== "object" || Array.isArray(hit)) {
    throw new TypeError(`hits[${index}] must be an object`);
  }
  if (typeof hit.id !== "string" || hit.id.length === 0) {
    throw new TypeError(`hits[${index}].id must be a non-empty string`);
  }
  if (!Array.isArray(hit.matched)) {
    throw new TypeError(`hits[${index}].matched must be an array`);
  }
  for (let j = 0; j < hit.matched.length; j += 1) {
    const match = hit.matched[j];
    if (match === null || typeof match !== "object" || Array.isArray(match)) {
      throw new TypeError(`hits[${index}].matched[${j}] must be an object`);
    }
    if (typeof match.field !== "string" || !VALID_FIELDS.has(match.field)) {
      throw new TypeError(`hits[${index}].matched[${j}].field is invalid`);
    }
    if (typeof match.word !== "string") {
      throw new TypeError(`hits[${index}].matched[${j}].word must be a string`);
    }
  }
}

/**
 * Locate the first visible ranked hit that supports each supplied query word.
 *
 * Consumes existing `IndexHit.matched` evidence verbatim without applying any
 * secondary normalization, stemming, or matching algorithm. Words are matched
 * strictly by exact string equality against `FieldMatch.word`, and repeated
 * query words are deduplicated in first-seen order.
 */
export function locateKeywordEvidence(
  hits: readonly IndexHit[],
  queryWords: readonly string[],
  pageSize: number,
): QueryPageKeywordEvidence {
  if (!Array.isArray(hits)) {
    throw new TypeError("hits must be an array");
  }
  assertPageSize(pageSize);
  const uniqueWords = assertQueryWords(queryWords);

  const wanted = new Set(uniqueWords);
  const firstByWord = new Map<string, KeywordEvidenceMatch>();

  for (let index = 0; index < hits.length; index += 1) {
    const hit = hits[index]!;
    assertHit(hit, index);

    if (firstByWord.size === wanted.size) continue;

    const rank = index + 1;
    const page = Math.floor(index / pageSize) + 1;
    const status: "first-page" | "later-page" =
      page === 1 ? "first-page" : "later-page";

    for (const match of hit.matched) {
      if (!wanted.has(match.word) || firstByWord.has(match.word)) continue;
      firstByWord.set(
        match.word,
        Object.freeze({
          word: match.word,
          status,
          id: hit.id,
          field: match.field,
          rank,
          page,
        }),
      );
    }
  }

  const words: KeywordEvidenceEntry[] = [];
  const firstPageWords: string[] = [];
  const laterPageWords: string[] = [];
  const missingWords: string[] = [];

  for (const word of uniqueWords) {
    const found = firstByWord.get(word);
    if (found !== undefined) {
      words.push(found);
      if (found.status === "first-page") {
        firstPageWords.push(word);
      } else {
        laterPageWords.push(word);
      }
    } else {
      words.push(
        Object.freeze({
          word,
          status: "no-visible-evidence",
          id: null,
          field: null,
          rank: null,
          page: null,
        }),
      );
      missingWords.push(word);
    }
  }

  const totalHits = hits.length;
  const totalPages = totalHits === 0 ? 0 : Math.ceil(totalHits / pageSize);

  return Object.freeze({
    pageSize,
    totalHits,
    totalPages,
    words: Object.freeze(words),
    firstPageWords: Object.freeze(firstPageWords),
    laterPageWords: Object.freeze(laterPageWords),
    missingWords: Object.freeze(missingWords),
  });
}
