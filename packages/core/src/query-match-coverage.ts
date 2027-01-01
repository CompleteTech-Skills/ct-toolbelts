import type {
  FieldMatch,
  IndexHit,
  IndexSearchResult,
} from "./index-search.ts";

export type WordCoverageStatus =
  "current-page" | "later-page-only" | "unobserved";

export type WordCoverageHit = {
  readonly id: string;
  readonly hitIndex: number;
  readonly fields: readonly FieldMatch["field"][];
};

export type LaterPageWordCoverageHit = {
  readonly id: string;
  readonly pageIndex: number;
  readonly hitIndex: number;
  readonly fields: readonly FieldMatch["field"][];
};

export type WordMatchCoverage = {
  readonly word: string;
  readonly status: WordCoverageStatus;
  readonly currentPageCount: number;
  readonly laterPageCount: number;
  readonly fields: readonly FieldMatch["field"][];
  readonly currentPageFields: readonly FieldMatch["field"][];
  readonly laterPageFields: readonly FieldMatch["field"][];
  readonly currentPageHits: readonly WordCoverageHit[];
  readonly laterPageHits: readonly LaterPageWordCoverageHit[];
};

export type QueryMatchCoverageOptions = {
  /**
   * Additional already-fetched pages from subsequent searchIndex calls.
   * Unseen pages must not be omitted as "empty": leave them out and let
   * pagination metadata report that unseen pages remain.
   */
  laterPages?: readonly IndexSearchResult[];
  /**
   * Optional query word list (matched verbatim against FieldMatch.word).
   * Words not seen on the current page or provided later pages are reported
   * with status "unobserved" so unseen pages are never assumed to lack matches.
   */
  queryWords?: readonly string[];
  /**
   * Optional explicit override indicating whether unseen pages exist beyond
   * currentPage and laterPages.
   */
  hasUnseenPages?: boolean;
};

export type QueryMatchCoverage = {
  readonly totalHits: number;
  readonly currentPageHitCount: number;
  readonly laterPageHitCount: number;
  readonly observedHitCount: number;
  readonly laterPagesProvided: number;
  readonly hasUnseenPages: boolean;
  readonly unseenHitCount: number;
  readonly unseenPagesMayContainMatches: boolean;
  readonly currentPageWords: readonly string[];
  readonly laterPageOnlyWords: readonly string[];
  readonly unobservedWords: readonly string[];
  readonly words: readonly WordMatchCoverage[];
};

type MutableHitEntry = {
  id: string;
  hitIndex: number;
  fields: FieldMatch["field"][];
  fieldSet: Set<FieldMatch["field"]>;
};

type MutableLaterHitEntry = {
  id: string;
  pageIndex: number;
  hitIndex: number;
  fields: FieldMatch["field"][];
  fieldSet: Set<FieldMatch["field"]>;
};

type MutableWordBucket = {
  word: string;
  currentPageFields: FieldMatch["field"][];
  currentPageFieldSet: Set<FieldMatch["field"]>;
  laterPageFields: FieldMatch["field"][];
  laterPageFieldSet: Set<FieldMatch["field"]>;
  allFields: FieldMatch["field"][];
  allFieldSet: Set<FieldMatch["field"]>;
  currentPageHits: MutableHitEntry[];
  currentPageHitById: Map<string, MutableHitEntry>;
  laterPageHits: MutableLaterHitEntry[];
  laterPageHitById: Map<string, MutableLaterHitEntry>;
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

function assertSearchResult(result: IndexSearchResult, label: string): void {
  if (result === null || typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError(`${label} must be an object`);
  }
  if (!Array.isArray(result.hits)) {
    throw new TypeError(`${label}.hits must be an array`);
  }
  if (
    typeof result.total !== "number" ||
    !Number.isSafeInteger(result.total) ||
    result.total < 0
  ) {
    throw new RangeError(`${label}.total must be a non-negative safe integer`);
  }
  if (
    result.nextOffset !== undefined &&
    (typeof result.nextOffset !== "number" ||
      !Number.isSafeInteger(result.nextOffset) ||
      result.nextOffset < 0)
  ) {
    throw new RangeError(
      `${label}.nextOffset must be a non-negative safe integer when provided`,
    );
  }
  for (let i = 0; i < result.hits.length; i += 1) {
    assertHit(result.hits[i]!, `${label}.hits[${i}]`);
  }
}

function assertHit(hit: IndexHit, label: string): void {
  if (hit === null || typeof hit !== "object" || Array.isArray(hit)) {
    throw new TypeError(`${label} must be an object`);
  }
  if (typeof hit.id !== "string" || hit.id.length === 0) {
    throw new TypeError(`${label}.id must be a non-empty string`);
  }
  if (!Array.isArray(hit.matched)) {
    throw new TypeError(`${label}.matched must be an array`);
  }
  for (let j = 0; j < hit.matched.length; j += 1) {
    const match = hit.matched[j];
    if (match === null || typeof match !== "object" || Array.isArray(match)) {
      throw new TypeError(`${label}.matched[${j}] must be an object`);
    }
    if (typeof match.field !== "string" || !VALID_FIELDS.has(match.field)) {
      throw new TypeError(`${label}.matched[${j}].field is invalid`);
    }
    if (typeof match.word !== "string") {
      throw new TypeError(`${label}.matched[${j}].word must be a string`);
    }
  }
}

function assertQueryWords(queryWords: readonly string[]): string[] {
  if (!Array.isArray(queryWords)) {
    throw new TypeError("options.queryWords must be an array of strings");
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < queryWords.length; i += 1) {
    const word = queryWords[i];
    if (typeof word !== "string") {
      throw new TypeError(`options.queryWords[${i}] must be a string`);
    }
    if (seen.has(word)) continue;
    seen.add(word);
    unique.push(word);
  }
  return unique;
}

function getOrCreateBucket(
  buckets: Map<string, MutableWordBucket>,
  wordOrder: string[],
  word: string,
): MutableWordBucket {
  let bucket = buckets.get(word);
  if (bucket === undefined) {
    bucket = {
      word,
      currentPageFields: [],
      currentPageFieldSet: new Set(),
      laterPageFields: [],
      laterPageFieldSet: new Set(),
      allFields: [],
      allFieldSet: new Set(),
      currentPageHits: [],
      currentPageHitById: new Map(),
      laterPageHits: [],
      laterPageHitById: new Map(),
    };
    buckets.set(word, bucket);
    wordOrder.push(word);
  }
  return bucket;
}

function addUniqueField(
  list: FieldMatch["field"][],
  set: Set<FieldMatch["field"]>,
  field: FieldMatch["field"],
): void {
  if (set.has(field)) return;
  set.add(field);
  list.push(field);
}

/**
 * Pure companion to `searchIndex` that groups returned `FieldMatch` records by
 * matched word while preserving hit order and counting each hit at most once
 * per word even when multiple fields supply matches.
 *
 * When `options.laterPages` are provided, words appearing only on those later
 * pages are distinguished from words on `currentPage`. Unseen pages are never
 * inferred to have no matches.
 */
export function summarizeQueryMatchCoverage(
  currentPage: IndexSearchResult,
  options?: QueryMatchCoverageOptions,
): QueryMatchCoverage {
  assertSearchResult(currentPage, "currentPage");

  if (options !== undefined) {
    if (
      options === null ||
      typeof options !== "object" ||
      Array.isArray(options)
    ) {
      throw new TypeError("options must be an object when provided");
    }
    if (
      options.laterPages !== undefined &&
      !Array.isArray(options.laterPages)
    ) {
      throw new TypeError("options.laterPages must be an array when provided");
    }
    if (
      options.hasUnseenPages !== undefined &&
      typeof options.hasUnseenPages !== "boolean"
    ) {
      throw new TypeError(
        "options.hasUnseenPages must be a boolean when provided",
      );
    }
  }

  const laterPages = options?.laterPages ?? [];
  for (let p = 0; p < laterPages.length; p += 1) {
    assertSearchResult(laterPages[p]!, `options.laterPages[${p}]`);
  }

  const queryWords =
    options?.queryWords === undefined
      ? undefined
      : assertQueryWords(options.queryWords);

  const buckets = new Map<string, MutableWordBucket>();
  const wordOrder: string[] = [];

  if (queryWords !== undefined) {
    for (const word of queryWords) {
      getOrCreateBucket(buckets, wordOrder, word);
    }
  }

  const currentPageHitIds = new Set<string>();
  const observedHitIds = new Set<string>();

  for (let hitIndex = 0; hitIndex < currentPage.hits.length; hitIndex += 1) {
    const hit = currentPage.hits[hitIndex]!;
    currentPageHitIds.add(hit.id);
    observedHitIds.add(hit.id);

    for (const match of hit.matched) {
      const bucket = getOrCreateBucket(buckets, wordOrder, match.word);
      addUniqueField(
        bucket.currentPageFields,
        bucket.currentPageFieldSet,
        match.field,
      );
      addUniqueField(bucket.allFields, bucket.allFieldSet, match.field);

      let hitEntry = bucket.currentPageHitById.get(hit.id);
      if (hitEntry === undefined) {
        hitEntry = {
          id: hit.id,
          hitIndex,
          fields: [],
          fieldSet: new Set(),
        };
        bucket.currentPageHitById.set(hit.id, hitEntry);
        bucket.currentPageHits.push(hitEntry);
      }
      addUniqueField(hitEntry.fields, hitEntry.fieldSet, match.field);
    }
  }

  let laterPageHitCount = 0;
  for (let pageIndex = 0; pageIndex < laterPages.length; pageIndex += 1) {
    const page = laterPages[pageIndex]!;
    for (let hitIndex = 0; hitIndex < page.hits.length; hitIndex += 1) {
      const hit = page.hits[hitIndex]!;
      const isNewObservedHit = !observedHitIds.has(hit.id);
      observedHitIds.add(hit.id);
      if (isNewObservedHit && !currentPageHitIds.has(hit.id)) {
        laterPageHitCount += 1;
      }

      for (const match of hit.matched) {
        const bucket = getOrCreateBucket(buckets, wordOrder, match.word);
        addUniqueField(
          bucket.laterPageFields,
          bucket.laterPageFieldSet,
          match.field,
        );
        addUniqueField(bucket.allFields, bucket.allFieldSet, match.field);

        if (bucket.currentPageHitById.has(hit.id)) {
          continue;
        }
        let hitEntry = bucket.laterPageHitById.get(hit.id);
        if (hitEntry === undefined) {
          hitEntry = {
            id: hit.id,
            pageIndex: pageIndex + 1,
            hitIndex,
            fields: [],
            fieldSet: new Set(),
          };
          bucket.laterPageHitById.set(hit.id, hitEntry);
          bucket.laterPageHits.push(hitEntry);
        }
        addUniqueField(hitEntry.fields, hitEntry.fieldSet, match.field);
      }
    }
  }

  const totalHits = currentPage.total;
  const observedHitCount = observedHitIds.size;
  const lastProvidedPage =
    laterPages.length > 0 ? laterPages[laterPages.length - 1]! : currentPage;
  const hasUnseenPages =
    options?.hasUnseenPages !== undefined
      ? options.hasUnseenPages
      : lastProvidedPage.nextOffset !== undefined ||
        observedHitCount < totalHits;
  const unseenHitCount = Math.max(0, totalHits - observedHitCount);

  const currentPageWords: string[] = [];
  const laterPageOnlyWords: string[] = [];
  const unobservedWords: string[] = [];
  const words: WordMatchCoverage[] = [];

  for (const word of wordOrder) {
    const bucket = buckets.get(word)!;
    const currentPageCount = bucket.currentPageHits.length;
    const laterPageCount = bucket.laterPageHits.length;

    let status: WordCoverageStatus;
    if (currentPageCount > 0) {
      status = "current-page";
      currentPageWords.push(word);
    } else if (laterPageCount > 0) {
      status = "later-page-only";
      laterPageOnlyWords.push(word);
    } else {
      status = "unobserved";
      unobservedWords.push(word);
    }

    words.push(
      Object.freeze({
        word,
        status,
        currentPageCount,
        laterPageCount,
        fields: Object.freeze([...bucket.allFields]),
        currentPageFields: Object.freeze([...bucket.currentPageFields]),
        laterPageFields: Object.freeze([...bucket.laterPageFields]),
        currentPageHits: Object.freeze(
          bucket.currentPageHits.map((entry) =>
            Object.freeze({
              id: entry.id,
              hitIndex: entry.hitIndex,
              fields: Object.freeze([...entry.fields]),
            }),
          ),
        ),
        laterPageHits: Object.freeze(
          bucket.laterPageHits.map((entry) =>
            Object.freeze({
              id: entry.id,
              pageIndex: entry.pageIndex,
              hitIndex: entry.hitIndex,
              fields: Object.freeze([...entry.fields]),
            }),
          ),
        ),
      }),
    );
  }

  return Object.freeze({
    totalHits,
    currentPageHitCount: currentPage.hits.length,
    laterPageHitCount,
    observedHitCount,
    laterPagesProvided: laterPages.length,
    hasUnseenPages,
    unseenHitCount,
    unseenPagesMayContainMatches: hasUnseenPages,
    currentPageWords: Object.freeze(currentPageWords),
    laterPageOnlyWords: Object.freeze(laterPageOnlyWords),
    unobservedWords: Object.freeze(unobservedWords),
    words: Object.freeze(words),
  });
}
