import type { LocalQuerySession } from "./local-query-pages.ts";
import { searchIndex, type IndexSearchResult } from "./index-search.ts";

const WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;
const CJK_OR_THAI_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "to",
  "with",
]);

export type QueryPageTermStatus =
  "first-page" | "later-page" | "no-match" | "incomplete";

export type QueryPageTerm = {
  readonly word: string;
  readonly status: QueryPageTermStatus;
  readonly firstRank: number | null;
  readonly firstPage: number | null;
  /** Number of distinct visible results supporting this word on each read page. */
  readonly supportByPage: readonly number[];
};

export type QueryPageSummary = {
  readonly page: number;
  readonly offset: number;
  readonly count: number;
};

export type QueryPageTermDistribution = {
  readonly pageSize: number;
  readonly total: number;
  readonly hiddenTotal: number;
  readonly complete: boolean;
  readonly pages: readonly QueryPageSummary[];
  readonly words: readonly QueryPageTerm[];
};

function searchWordKey(word: string): string {
  if (CJK_OR_THAI_RE.test(word)) return word;
  return word.length > 2 && word.endsWith("s") && !word.endsWith("ss")
    ? word.slice(0, -1)
    : word;
}

function uniqueWords(
  queryWords: readonly string[],
): { word: string; key: string }[] {
  if (!Array.isArray(queryWords)) {
    throw new TypeError("queryWords must be an array of strings");
  }
  const rawWords: string[] = [];
  for (let index = 0; index < queryWords.length; index += 1) {
    const word = queryWords[index];
    if (typeof word !== "string") {
      throw new TypeError(`queryWords[${index}] must be a string`);
    }
    rawWords.push(
      ...(word.normalize("NFKC").toLowerCase().match(WORD_RE) ?? []),
    );
  }
  const filteredWords = rawWords.filter((part) => !STOP_WORDS.has(part));
  const words: { word: string; key: string }[] = [];
  const seen = new Set<string>();
  for (const normalized of filteredWords.length > 0
    ? filteredWords
    : rawWords) {
    const key = searchWordKey(normalized);
    if (seen.has(key)) continue;
    seen.add(key);
    words.push({ word: normalized, key });
  }
  return words;
}

function assertPage(result: IndexSearchResult, offset: number): void {
  if (
    result === null ||
    typeof result !== "object" ||
    !Array.isArray(result.hits)
  ) {
    throw new TypeError("query session returned an invalid page");
  }
  if (!Number.isSafeInteger(result.total) || result.total < 0) {
    throw new TypeError("query session returned an invalid total");
  }
  if (
    result.nextOffset !== undefined &&
    result.nextOffset !== offset + result.hits.length
  ) {
    throw new TypeError("query session returned a non-consecutive page");
  }
  for (const hit of result.hits) {
    if (
      hit === null ||
      typeof hit !== "object" ||
      typeof hit.id !== "string" ||
      !Array.isArray(hit.matched)
    ) {
      throw new TypeError("query session returned an invalid hit");
    }
    for (const match of hit.matched) {
      if (
        match === null ||
        typeof match !== "object" ||
        typeof match.word !== "string" ||
        typeof match.field !== "string"
      ) {
        throw new TypeError(
          "query session returned invalid FieldMatch evidence",
        );
      }
    }
  }
}

/**
 * Reads consecutive pages from one LocalQuerySession snapshot and summarizes
 * text-only FieldMatch evidence without changing search ranking or lines.
 */
export function distributeQueryPageTerms(
  session: Pick<LocalQuerySession, "page" | "details">,
  queryWords: readonly string[],
  pageSize: number,
  maxPages?: number,
): QueryPageTermDistribution {
  if (
    session === null ||
    typeof session !== "object" ||
    typeof session.page !== "function" ||
    typeof session.details !== "function"
  ) {
    throw new TypeError("session must provide a page() method");
  }
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50) {
    throw new RangeError("pageSize must be an integer from 1 to 50");
  }
  if (
    maxPages !== undefined &&
    (!Number.isSafeInteger(maxPages) || maxPages < 1)
  ) {
    throw new RangeError("maxPages must be a positive safe integer");
  }

  const words = uniqueWords(queryWords);
  const firstMatches = new Map<string, { rank: number; page: number }>();
  const supports = new Map<string, number[]>();
  for (const { word } of words) supports.set(word, []);
  const pages: QueryPageSummary[] = [];

  let offset = 0;
  let pageNumber = 0;
  let total = 0;
  let hiddenTotal = 0;
  let complete = true;

  while (true) {
    if (maxPages !== undefined && pageNumber >= maxPages) {
      complete = false;
      break;
    }
    const result = session.page({ limit: pageSize, offset });
    assertPage(result, offset);
    if (pageNumber > 0 && result.total !== total) {
      throw new TypeError("query session changed totals between pages");
    }
    if (pageNumber === 0) {
      total = result.total;
      hiddenTotal = result.hidden.total;
      if (total === 0) break;
    }
    pageNumber += 1;
    pages.push(
      Object.freeze({ page: pageNumber, offset, count: result.hits.length }),
    );

    const pageSeen = new Map<string, Set<string>>();
    for (const { word } of words) pageSeen.set(word, new Set());
    for (let hitIndex = 0; hitIndex < result.hits.length; hitIndex += 1) {
      const hit = result.hits[hitIndex]!;
      const hitWords = new Set<string>();
      const queryEvidence = new Set(
        hit.matched.map((match) => searchWordKey(match.word)),
      );
      const entry = session.details(hit.id);
      if (entry !== undefined) {
        for (const { word, key } of words) {
          const textResult = searchIndex([entry], { text: word, limit: 1 });
          if (queryEvidence.has(key) && textResult.hits.length > 0) {
            hitWords.add(key);
          }
        }
      }
      for (const queryWord of words) {
        if (!hitWords.has(queryWord.key)) continue;
        pageSeen.get(queryWord.word)!.add(hit.id);
        if (!firstMatches.has(queryWord.word)) {
          firstMatches.set(queryWord.word, {
            rank: offset + hitIndex + 1,
            page: pageNumber,
          });
        }
      }
    }
    for (const { word } of words) {
      supports.get(word)!.push(pageSeen.get(word)!.size);
    }

    if (result.nextOffset === undefined) break;
    if (result.hits.length === 0) {
      throw new TypeError(
        "query session returned an empty page with more results",
      );
    }
    offset = result.nextOffset;
  }

  const termResults = words.map(({ word }): QueryPageTerm => {
    const first = firstMatches.get(word);
    const status: QueryPageTermStatus =
      first !== undefined
        ? first.page === 1
          ? "first-page"
          : "later-page"
        : complete
          ? "no-match"
          : "incomplete";
    return Object.freeze({
      word,
      status,
      firstRank: first?.rank ?? null,
      firstPage: first?.page ?? null,
      supportByPage: Object.freeze(supports.get(word)!),
    });
  });

  return Object.freeze({
    pageSize,
    total,
    hiddenTotal,
    complete,
    pages: Object.freeze(pages),
    words: Object.freeze(termResults),
  });
}
