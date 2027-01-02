import { taskText, type Category, type IndexEntry } from "./index-entry.ts";

export type IndexFilters = {
  kind?: "skill" | "tool" | "belt";
  category?: Category;
  task?: string;
  useCase?: string;
};

export type IndexQuery = {
  text?: string;
  filters?: IndexFilters;
  limit?: number;
  offset?: number;
};

export type FieldMatch = {
  field:
    "name" | "task" | "useCase" | "category" | "tag" | "description" | "kind";
  word: string;
};

export type IndexHit = {
  id: string;
  line: string;
  matched: FieldMatch[];
};

export type HiddenHit = {
  id: string;
  line: string;
  hiddenBy: (keyof IndexFilters)[];
};

export type IndexSearchResult = {
  hits: IndexHit[];
  total: number;
  nextOffset?: number;
  hidden: { total: number; best: HiddenHit[] };
};

export type QueryTermCoverage = {
  term: string;
  status: "visible" | "filtered" | "unmatched";
  matched: FieldMatch[];
};

export type RankingReason = "distinctWords" | "weightSum" | "id" | "sameEntry";

export type WordContribution = {
  word: string;
  field: Exclude<FieldMatch["field"], "kind">;
  weight: number;
};

export type RankingEntryExplanation = {
  id: string;
  distinctWords: number;
  weightSum: number;
  wordContributions: WordContribution[];
  filterMatches: FieldMatch[];
};

export type RankingComparison = {
  mode: "text" | "filter-only";
  first: RankingEntryExplanation;
  second: RankingEntryExplanation;
  ordered: [string, string];
  decidedBy: RankingReason;
  comparison: number;
};

type QueryWord = {
  raw: string;
  key: string;
  substring: boolean;
};

export type ScoredEntry = {
  entry: IndexEntry;
  distinctWords: number;
  weightSum: number;
  wordContributions: WordContribution[];
  filterMatches: FieldMatch[];
  matched: FieldMatch[];
  hiddenBy: (keyof IndexFilters)[];
};

export type RankedIndexEntries = {
  hasText: boolean;
  visible: ScoredEntry[];
  hidden: ScoredEntry[];
};

export type PreparedIndexSearch = {
  readonly hasText: boolean;
  readonly visible: readonly ScoredEntry[];
  readonly hidden: {
    readonly total: number;
    readonly best: readonly HiddenHit[];
  };
};

type HiddenCandidate = {
  entry: IndexEntry;
  distinctWords: number;
  weightSum: number;
  hiddenBy: (keyof IndexFilters)[];
};

type ScoreIndexResult = {
  visible: ScoredEntry[];
  hidden: ScoredEntry[];
  hiddenTotal: number;
  hiddenBest: HiddenCandidate[];
};

type ParsedFilters = {
  kindFilter: IndexFilters["kind"];
  categoryFilter: IndexFilters["category"];
  taskFilterWords: QueryWord[];
  useCaseFilterWords: QueryWord[];
  hasKindFilter: boolean;
  hasCategoryFilter: boolean;
  hasTaskFilter: boolean;
  hasUseCaseFilter: boolean;
};

type ParsedQuery = ParsedFilters & {
  queryWords: QueryWord[];
  hasText: boolean;
};

type LexicalFields = {
  names: readonly string[];
  taskTexts: readonly string[];
  useCases: readonly string[];
  categories: readonly string[];
  tags: readonly string[];
  descriptions: readonly string[];
  tokenCache: Map<string, { normalized: string; stems: Set<string> }>;
};

type TermCoverageCandidate = {
  id: string;
  distinctWords: number;
  weightSum: number;
  matched: FieldMatch[];
};

type TermCoverageState = {
  term: string;
  queryWords: QueryWord[];
  bestVisible: TermCoverageCandidate | undefined;
  bestHidden: TermCoverageCandidate | undefined;
};

const MAX_LINE_LENGTH = 160;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 50;
const MAX_HIDDEN_BEST = 3;

const WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;
const CJK_OR_THAI_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
const WHITESPACE_RE = /\s+/g;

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

const FIELD_WEIGHTS: Record<Exclude<FieldMatch["field"], "kind">, number> = {
  name: 5,
  task: 4,
  useCase: 3,
  category: 2,
  tag: 2,
  description: 1,
};

function normalizeText(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

function stemPluralS(word: string): string {
  if (word.length > 2 && word.endsWith("s") && !word.endsWith("ss")) {
    return word.slice(0, -1);
  }
  return word;
}

function splitWords(text: string): string[] {
  const normalized = normalizeText(text);
  const raw = normalized.match(WORD_RE) ?? [];
  if (raw.length === 0) return [];
  const filtered = raw.filter((word) => !STOP_WORDS.has(word));
  return filtered.length > 0 ? filtered : raw;
}

/** Return the order-independent key used to match searchable text queries. */
export function searchTermKey(text: string): string {
  return [...new Set(splitWords(text).map(stemPluralS))]
    .sort(compareCodeUnits)
    .join(" ");
}

function toQueryWords(text: string | undefined): QueryWord[] {
  if (typeof text !== "string") return [];
  const words = splitWords(text);
  const seen = new Set<string>();
  const result: QueryWord[] = [];
  for (const raw of words) {
    const substring = CJK_OR_THAI_RE.test(raw);
    const key = substring ? raw : stemPluralS(raw);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ raw, key, substring });
  }
  return result;
}

function toDisplayedQueryWords(text: string | undefined): string[] {
  if (typeof text !== "string") return [];
  const original: string[] = text.match(WORD_RE) ?? [];
  const normalized: string[] = normalizeText(text).match(WORD_RE) ?? [];
  const normalizedOriginal = original.flatMap(
    (word) => normalizeText(word).match(WORD_RE) ?? [],
  );
  const canPreserveOriginal =
    original.length === normalized.length &&
    normalizedOriginal.length === normalized.length &&
    normalizedOriginal.every((word, index) => word === normalized[index]);
  const displayWords = canPreserveOriginal ? original : normalized;
  const effective = normalized.filter((word) => !STOP_WORDS.has(word));
  const chosen =
    effective.length > 0
      ? normalized.filter((word) => !STOP_WORDS.has(word))
      : normalized;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const word of chosen) {
    const substring = CJK_OR_THAI_RE.test(word);
    const key = substring ? word : stemPluralS(word);
    if (seen.has(key)) continue;
    seen.add(key);
    const index = normalized.indexOf(word);
    result.push(displayWords[index]);
  }
  return result;
}

function isBetterCoverageCandidate(
  distinctWords: number,
  weightSum: number,
  id: string,
  current: TermCoverageCandidate | undefined,
): boolean {
  if (current === undefined) return true;
  return (
    compareRankedValues(
      distinctWords,
      weightSum,
      id,
      current.distinctWords,
      current.weightSum,
      current.id,
    ) < 0
  );
}

/** Explain which distinct query terms have lexical evidence in the shortlist. */
export function queryTermCoverage(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): QueryTermCoverage[] {
  const terms = toDisplayedQueryWords(query.text);
  if (terms.length === 0) return [];

  const filters = parseFilters(query.filters);
  const states: TermCoverageState[] = terms.map((term) => ({
    term,
    queryWords: toQueryWords(term),
    bestVisible: undefined,
    bestHidden: undefined,
  }));

  for (const entry of entries) {
    let isVisible =
      (!filters.hasKindFilter || entry.kind.value === filters.kindFilter) &&
      (!filters.hasCategoryFilter ||
        entry.category?.value === filters.categoryFilter);

    const allTermsVisible = states.every(
      (state) => state.bestVisible !== undefined,
    );
    if (!isVisible && allTermsVisible) continue;

    const taskTexts = entry.tasks?.value.map(taskText) ?? [];
    const useCases = entry.useCases?.value ?? [];
    if (isVisible) {
      isVisible =
        (!filters.hasTaskFilter ||
          taskTexts.some((text) =>
            valueMatchesAllWords(text, filters.taskFilterWords),
          )) &&
        (!filters.hasUseCaseFilter ||
          useCases.some((text) =>
            valueMatchesAllWords(text, filters.useCaseFilterWords),
          ));
    }
    if (!isVisible && allTermsVisible) continue;

    const fields = buildLexicalFields(entry, taskTexts, useCases);

    for (const state of states) {
      if (!isVisible && state.bestVisible !== undefined) continue;

      const matched: FieldMatch[] = [];
      const seenMatches = new Set<string>();
      const { distinctWords, weightSum } = scoreLexicalWords(
        fields,
        state.queryWords,
        matched,
        seenMatches,
      );
      if (distinctWords === 0) continue;

      if (isVisible) {
        if (
          isBetterCoverageCandidate(
            distinctWords,
            weightSum,
            entry.id,
            state.bestVisible,
          )
        ) {
          state.bestVisible = {
            id: entry.id,
            distinctWords,
            weightSum,
            matched,
          };
        }
      } else if (
        isBetterCoverageCandidate(
          distinctWords,
          weightSum,
          entry.id,
          state.bestHidden,
        )
      ) {
        state.bestHidden = {
          id: entry.id,
          distinctWords,
          weightSum,
          matched,
        };
      }
    }
  }

  return states.map((state) => {
    if (state.bestVisible !== undefined) {
      return {
        term: state.term,
        status: "visible",
        matched: state.bestVisible.matched,
      };
    }
    if (state.bestHidden !== undefined) {
      return {
        term: state.term,
        status: "filtered",
        matched: state.bestHidden.matched,
      };
    }
    return { term: state.term, status: "unmatched", matched: [] };
  });
}

/** Whether text produces any words under the same normalization as search. */
export function hasEffectiveQueryText(text: string | undefined): boolean {
  return toQueryWords(text).length > 0;
}

function toFieldTokens(text: string): {
  normalized: string;
  stems: Set<string>;
} {
  const normalized = normalizeText(text);
  const raw = normalized.match(WORD_RE) ?? [];
  const stems = new Set<string>();
  for (const token of raw) {
    stems.add(stemPluralS(token));
  }
  return { normalized, stems };
}

function valueMatchesWord(
  value: { normalized: string; stems: Set<string> },
  word: QueryWord,
): boolean {
  return word.substring
    ? value.normalized.includes(word.key)
    : value.stems.has(word.key);
}

/** Returns whether a query match word also occurs in one field value. */
export function indexFieldValueMatchesWord(
  value: string,
  rawWord: string,
): boolean {
  const substring = CJK_OR_THAI_RE.test(rawWord);
  const word: QueryWord = {
    raw: rawWord,
    key: substring ? rawWord : stemPluralS(rawWord),
    substring,
  };
  return valueMatchesWord(toFieldTokens(value), word);
}

function listMatchesWord(
  values: readonly string[],
  word: QueryWord,
  cache: Map<string, { normalized: string; stems: Set<string> }>,
): boolean {
  for (const text of values) {
    let tokens = cache.get(text);
    if (tokens === undefined) {
      tokens = toFieldTokens(text);
      cache.set(text, tokens);
    }
    if (valueMatchesWord(tokens, word)) return true;
  }
  return false;
}

function valueMatchesAllWords(
  text: string,
  words: readonly QueryWord[],
): boolean {
  const tokens = toFieldTokens(text);
  for (const word of words) {
    if (!valueMatchesWord(tokens, word)) return false;
  }
  return true;
}

/** Check one field value using the same normalization and stemming as searchIndex. */
export function searchValueMatchesQueryWord(
  value: string,
  word: string,
): boolean {
  const queryWords = toQueryWords(word);
  if (queryWords.length === 0) return false;
  const tokens = toFieldTokens(value);
  return queryWords.every((queryWord) => valueMatchesWord(tokens, queryWord));
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareRankedValues(
  aDistinctWords: number,
  aWeightSum: number,
  aId: string,
  bDistinctWords: number,
  bWeightSum: number,
  bId: string,
): number {
  if (aDistinctWords !== bDistinctWords) {
    return bDistinctWords - aDistinctWords;
  }
  if (aWeightSum !== bWeightSum) {
    return bWeightSum - aWeightSum;
  }
  return compareCodeUnits(aId, bId);
}

function compareScored(a: ScoredEntry, b: ScoredEntry): number {
  return compareRankedValues(
    a.distinctWords,
    a.weightSum,
    a.entry.id,
    b.distinctWords,
    b.weightSum,
    b.entry.id,
  );
}

function recordHiddenBest(
  hiddenBest: HiddenCandidate[],
  entry: IndexEntry,
  distinctWords: number,
  weightSum: number,
  hiddenBy: (keyof IndexFilters)[],
): void {
  if (
    hiddenBest.length === MAX_HIDDEN_BEST &&
    compareRankedValues(
      distinctWords,
      weightSum,
      entry.id,
      hiddenBest[hiddenBest.length - 1].distinctWords,
      hiddenBest[hiddenBest.length - 1].weightSum,
      hiddenBest[hiddenBest.length - 1].entry.id,
    ) >= 0
  ) {
    return;
  }

  let insertAt = hiddenBest.length;
  while (
    insertAt > 0 &&
    compareRankedValues(
      distinctWords,
      weightSum,
      entry.id,
      hiddenBest[insertAt - 1].distinctWords,
      hiddenBest[insertAt - 1].weightSum,
      hiddenBest[insertAt - 1].entry.id,
    ) < 0
  ) {
    insertAt -= 1;
  }

  hiddenBest.splice(insertAt, 0, {
    entry,
    distinctWords,
    weightSum,
    hiddenBy,
  });
  if (hiddenBest.length > MAX_HIDDEN_BEST) {
    hiddenBest.pop();
  }
}

function scoreHiddenWords(
  entry: IndexEntry,
  taskTexts: readonly string[],
  useCases: readonly string[],
  queryWords: readonly QueryWord[],
): { distinctWords: number; weightSum: number } {
  const tokenCache = new Map<
    string,
    { normalized: string; stems: Set<string> }
  >();
  const categories: string[] = [];
  if (entry.category !== undefined) categories.push(entry.category.value);
  if (entry.sourceCategories !== undefined) {
    categories.push(...entry.sourceCategories);
  }
  const tags = entry.sourceTags ?? [];
  const descriptions =
    entry.description !== undefined ? [entry.description] : [];
  const names = [entry.name];

  let distinctWords = 0;
  let weightSum = 0;

  for (const word of queryWords) {
    if (listMatchesWord(names, word, tokenCache)) {
      distinctWords += 1;
      weightSum += FIELD_WEIGHTS.name;
      continue;
    }
    if (taskTexts.length > 0 && listMatchesWord(taskTexts, word, tokenCache)) {
      distinctWords += 1;
      weightSum += FIELD_WEIGHTS.task;
      continue;
    }
    if (useCases.length > 0 && listMatchesWord(useCases, word, tokenCache)) {
      distinctWords += 1;
      weightSum += FIELD_WEIGHTS.useCase;
      continue;
    }
    if (
      categories.length > 0 &&
      listMatchesWord(categories, word, tokenCache)
    ) {
      distinctWords += 1;
      weightSum += FIELD_WEIGHTS.category;
      continue;
    }
    if (tags.length > 0 && listMatchesWord(tags, word, tokenCache)) {
      distinctWords += 1;
      weightSum += FIELD_WEIGHTS.tag;
      continue;
    }
    if (
      descriptions.length > 0 &&
      listMatchesWord(descriptions, word, tokenCache)
    ) {
      distinctWords += 1;
      weightSum += FIELD_WEIGHTS.description;
    }
  }

  return { distinctWords, weightSum };
}

export function cleanOneLine(text: string): string {
  return text.replace(WHITESPACE_RE, " ").trim();
}

function safePrefix(text: string, maxLength: number): string {
  let end = maxLength;
  if (
    end > 0 &&
    end < text.length &&
    text.charCodeAt(end - 1) >= 0xd800 &&
    text.charCodeAt(end - 1) <= 0xdbff &&
    text.charCodeAt(end) >= 0xdc00 &&
    text.charCodeAt(end) <= 0xdfff
  ) {
    end--;
  }
  return text.slice(0, end);
}

function truncateLine(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  if (maxLength <= 1) return safePrefix(text, maxLength);
  return `${safePrefix(text, maxLength - 1).trimEnd()}…`;
}

export function formatLine(entry: IndexEntry): string {
  const kind = cleanOneLine(entry.kind.value);
  const category = entry.category
    ? entry.category.origin === "worked-out"
      ? `${cleanOneLine(entry.category.value)} (worked out)`
      : cleanOneLine(entry.category.value)
    : undefined;
  const suffix = category ? ` [${kind}; ${category}]` : ` [${kind}]`;
  const rawName = cleanOneLine(entry.name);
  const description = entry.description
    ? cleanOneLine(entry.description)
    : undefined;

  if (`${rawName}${suffix}`.length > MAX_LINE_LENGTH) {
    const maxName = MAX_LINE_LENGTH - suffix.length;
    if (maxName > 1) {
      return `${truncateLine(rawName, maxName)}${suffix}`;
    }
    return truncateLine(`${rawName}${suffix}`, MAX_LINE_LENGTH);
  }

  const header = `${rawName}${suffix}`;
  if (!description) return header;

  const full = `${header} - ${description}`;
  return truncateLine(full, MAX_LINE_LENGTH);
}

function addMatch(
  matched: FieldMatch[],
  seen: Set<string>,
  field: FieldMatch["field"],
  word: string,
): void {
  const key = `${field}\0${word}`;
  if (seen.has(key)) return;
  seen.add(key);
  matched.push({ field, word });
}

function parseFilters(filters: IndexFilters | undefined): ParsedFilters {
  const active = filters ?? {};
  const kindFilter = active.kind;
  const categoryFilter = active.category;
  const taskFilterWords = toQueryWords(active.task);
  const useCaseFilterWords = toQueryWords(active.useCase);

  return {
    kindFilter,
    categoryFilter,
    taskFilterWords,
    useCaseFilterWords,
    hasKindFilter: kindFilter !== undefined,
    hasCategoryFilter: categoryFilter !== undefined,
    hasTaskFilter: taskFilterWords.length > 0,
    hasUseCaseFilter: useCaseFilterWords.length > 0,
  };
}

function parseQuery(query: IndexQuery): ParsedQuery {
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("query must be an object");
  }

  const queryWords = toQueryWords(query.text);
  const hasText = queryWords.length > 0;
  const parsedFilters = parseFilters(query.filters);
  const hasFilters =
    parsedFilters.hasKindFilter ||
    parsedFilters.hasCategoryFilter ||
    parsedFilters.hasTaskFilter ||
    parsedFilters.hasUseCaseFilter;

  if (!hasText && !hasFilters) {
    throw new TypeError("query must include text or at least one filter");
  }

  return {
    queryWords,
    hasText,
    ...parsedFilters,
  };
}

function buildLexicalFields(
  entry: IndexEntry,
  taskTexts: readonly string[],
  useCases: readonly string[],
): LexicalFields {
  const categories: string[] = [];
  if (entry.category !== undefined) categories.push(entry.category.value);
  if (entry.sourceCategories !== undefined) {
    categories.push(...entry.sourceCategories);
  }
  return {
    names: [entry.name],
    taskTexts,
    useCases,
    categories,
    tags: entry.sourceTags ?? [],
    descriptions: entry.description !== undefined ? [entry.description] : [],
    tokenCache: new Map(),
  };
}

function scoreLexicalWords(
  fields: LexicalFields,
  queryWords: readonly QueryWord[],
  matched: FieldMatch[],
  seenMatches: Set<string>,
  wordContributions?: WordContribution[],
): { distinctWords: number; weightSum: number } {
  let distinctWords = 0;
  let weightSum = 0;

  for (const word of queryWords) {
    let bestWeight = 0;
    let bestField: WordContribution["field"] | undefined;

    if (listMatchesWord(fields.names, word, fields.tokenCache)) {
      addMatch(matched, seenMatches, "name", word.raw);
      if (FIELD_WEIGHTS.name > bestWeight) {
        bestWeight = FIELD_WEIGHTS.name;
        bestField = "name";
      }
    }
    if (
      fields.taskTexts.length > 0 &&
      listMatchesWord(fields.taskTexts, word, fields.tokenCache)
    ) {
      addMatch(matched, seenMatches, "task", word.raw);
      if (FIELD_WEIGHTS.task > bestWeight) {
        bestWeight = FIELD_WEIGHTS.task;
        bestField = "task";
      }
    }
    if (
      fields.useCases.length > 0 &&
      listMatchesWord(fields.useCases, word, fields.tokenCache)
    ) {
      addMatch(matched, seenMatches, "useCase", word.raw);
      if (FIELD_WEIGHTS.useCase > bestWeight) {
        bestWeight = FIELD_WEIGHTS.useCase;
        bestField = "useCase";
      }
    }
    if (
      fields.categories.length > 0 &&
      listMatchesWord(fields.categories, word, fields.tokenCache)
    ) {
      addMatch(matched, seenMatches, "category", word.raw);
      if (FIELD_WEIGHTS.category > bestWeight) {
        bestWeight = FIELD_WEIGHTS.category;
        bestField = "category";
      }
    }
    if (
      fields.tags.length > 0 &&
      listMatchesWord(fields.tags, word, fields.tokenCache)
    ) {
      addMatch(matched, seenMatches, "tag", word.raw);
      if (FIELD_WEIGHTS.tag > bestWeight) {
        bestWeight = FIELD_WEIGHTS.tag;
        bestField = "tag";
      }
    }
    if (
      fields.descriptions.length > 0 &&
      listMatchesWord(fields.descriptions, word, fields.tokenCache)
    ) {
      addMatch(matched, seenMatches, "description", word.raw);
      if (FIELD_WEIGHTS.description > bestWeight) {
        bestWeight = FIELD_WEIGHTS.description;
        bestField = "description";
      }
    }

    if (bestWeight > 0 && bestField !== undefined) {
      distinctWords += 1;
      weightSum += bestWeight;
      wordContributions?.push({
        word: word.raw,
        field: bestField,
        weight: bestWeight,
      });
    }
  }

  return { distinctWords, weightSum };
}

function scoreIndexEntries(
  entries: readonly IndexEntry[],
  parsed: ParsedQuery,
  boundedHidden = false,
): ScoreIndexResult {
  const visible: ScoredEntry[] = [];
  const hidden: ScoredEntry[] = [];
  const hiddenBest: HiddenCandidate[] = [];
  let hiddenTotal = 0;

  for (const entry of entries) {
    const hiddenBy: (keyof IndexFilters)[] = [];
    const kindMatched =
      parsed.hasKindFilter &&
      parsed.kindFilter !== undefined &&
      entry.kind.value === parsed.kindFilter;
    if (
      parsed.hasKindFilter &&
      parsed.kindFilter !== undefined &&
      !kindMatched
    ) {
      hiddenBy.push("kind");
    }

    const categoryMatched =
      parsed.hasCategoryFilter &&
      parsed.categoryFilter !== undefined &&
      entry.category?.value === parsed.categoryFilter;
    if (
      parsed.hasCategoryFilter &&
      parsed.categoryFilter !== undefined &&
      !categoryMatched
    ) {
      hiddenBy.push("category");
    }

    const taskTexts = entry.tasks?.value.map(taskText) ?? [];
    const taskMatched =
      parsed.hasTaskFilter &&
      taskTexts.some((text) =>
        valueMatchesAllWords(text, parsed.taskFilterWords),
      );
    if (parsed.hasTaskFilter && !taskMatched) {
      hiddenBy.push("task");
    }

    const useCases = entry.useCases?.value ?? [];
    const useCaseMatched =
      parsed.hasUseCaseFilter &&
      useCases.some((text) =>
        valueMatchesAllWords(text, parsed.useCaseFilterWords),
      );
    if (parsed.hasUseCaseFilter && !useCaseMatched) {
      hiddenBy.push("useCase");
    }

    if (boundedHidden && hiddenBy.length > 0) {
      if (!parsed.hasText) continue;
      const { distinctWords, weightSum } = scoreHiddenWords(
        entry,
        taskTexts,
        useCases,
        parsed.queryWords,
      );
      if (distinctWords === 0) continue;
      hiddenTotal += 1;
      recordHiddenBest(hiddenBest, entry, distinctWords, weightSum, hiddenBy);
      continue;
    }

    const matched: FieldMatch[] = [];
    const filterMatches: FieldMatch[] = [];
    const seenMatches = new Set<string>();
    const seenFilterMatches = new Set<string>();

    if (kindMatched && parsed.kindFilter !== undefined) {
      addMatch(matched, seenMatches, "kind", parsed.kindFilter);
      addMatch(filterMatches, seenFilterMatches, "kind", parsed.kindFilter);
    }

    if (categoryMatched && parsed.categoryFilter !== undefined) {
      addMatch(matched, seenMatches, "category", parsed.categoryFilter);
      addMatch(
        filterMatches,
        seenFilterMatches,
        "category",
        parsed.categoryFilter,
      );
    }

    if (taskMatched) {
      for (const word of parsed.taskFilterWords) {
        addMatch(matched, seenMatches, "task", word.raw);
        addMatch(filterMatches, seenFilterMatches, "task", word.raw);
      }
    }

    if (useCaseMatched) {
      for (const word of parsed.useCaseFilterWords) {
        addMatch(matched, seenMatches, "useCase", word.raw);
        addMatch(filterMatches, seenFilterMatches, "useCase", word.raw);
      }
    }

    if (!parsed.hasText) {
      if (hiddenBy.length === 0) {
        visible.push({
          entry,
          distinctWords: 0,
          weightSum: 0,
          wordContributions: [],
          filterMatches,
          matched,
          hiddenBy,
        });
      }
      continue;
    }

    const fields = buildLexicalFields(entry, taskTexts, useCases);
    const wordContributions: WordContribution[] = [];
    const { distinctWords, weightSum } = scoreLexicalWords(
      fields,
      parsed.queryWords,
      matched,
      seenMatches,
      wordContributions,
    );

    if (distinctWords === 0) continue;

    if (hiddenBy.length === 0) {
      visible.push({
        entry,
        distinctWords,
        weightSum,
        wordContributions,
        filterMatches,
        matched,
        hiddenBy,
      });
    } else {
      hidden.push({
        entry,
        distinctWords,
        weightSum,
        wordContributions,
        filterMatches,
        matched,
        hiddenBy,
      });
    }
  }

  if (parsed.hasText) {
    visible.sort(compareScored);
    if (!boundedHidden) {
      hidden.sort(compareScored);
    }
  } else {
    visible.sort((a, b) => compareCodeUnits(a.entry.id, b.entry.id));
  }

  return {
    visible,
    hidden,
    hiddenTotal: boundedHidden ? hiddenTotal : hidden.length,
    hiddenBest,
  };
}

type IndexPagination = { limit: number; offset: number };

export function validateIndexPagination(
  query: Pick<IndexQuery, "limit" | "offset">,
): IndexPagination {
  const { limit = DEFAULT_LIMIT } = query;
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    throw new RangeError(`limit must be an integer from 1 to ${MAX_LIMIT}`);
  }

  const { offset = 0 } = query;
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) {
    throw new RangeError("offset must be a non-negative integer");
  }

  return { limit, offset };
}

export function rankIndexEntries(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): RankedIndexEntries {
  const parsed = parseQuery(query);
  const { visible, hidden } = scoreIndexEntries(entries, parsed);
  return { hasText: parsed.hasText, visible, hidden };
}

function toRankingEntryExplanation(
  scored: ScoredEntry,
): RankingEntryExplanation {
  return {
    id: scored.entry.id,
    distinctWords: scored.distinctWords,
    weightSum: scored.weightSum,
    wordContributions: scored.wordContributions.map((item) => ({ ...item })),
    filterMatches: scored.filterMatches.map((item) => ({ ...item })),
  };
}

/**
 * Explain, on demand, why two visible matching entries appear in a particular
 * order for the given query without changing searchIndex result shapes.
 * Returns undefined if either id is not among the visible matching entries.
 */
export function explainRankingOrder(
  entries: readonly IndexEntry[],
  query: IndexQuery,
  firstId: string,
  secondId: string,
): RankingComparison | undefined {
  const parsed = parseQuery(query);
  if (typeof firstId !== "string" || typeof secondId !== "string") {
    throw new TypeError("entry ids must be strings");
  }

  const { visible } = scoreIndexEntries(entries, parsed, true);
  const first = visible.find((item) => item.entry.id === firstId);
  const second = visible.find((item) => item.entry.id === secondId);
  if (first === undefined || second === undefined) return undefined;

  let comparison: number;
  let decidedBy: RankingReason;
  if (!parsed.hasText) {
    comparison = compareCodeUnits(first.entry.id, second.entry.id);
    decidedBy = comparison === 0 ? "sameEntry" : "id";
  } else {
    comparison = compareScored(first, second);
    if (first.distinctWords !== second.distinctWords) {
      decidedBy = "distinctWords";
    } else if (first.weightSum !== second.weightSum) {
      decidedBy = "weightSum";
    } else if (first.entry.id !== second.entry.id) {
      decidedBy = "id";
    } else {
      decidedBy = "sameEntry";
    }
  }

  const ordered: [string, string] =
    comparison <= 0
      ? [first.entry.id, second.entry.id]
      : [second.entry.id, first.entry.id];

  return {
    mode: parsed.hasText ? "text" : "filter-only",
    first: toRankingEntryExplanation(first),
    second: toRankingEntryExplanation(second),
    ordered,
    decidedBy,
    comparison,
  };
}

export function prepareIndexSearch(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): PreparedIndexSearch {
  return preparePagedSearch(entries, query).prepared;
}

function preparePagedSearch(entries: readonly IndexEntry[], query: IndexQuery) {
  const parsed = parseQuery(query);
  const pagination = validateIndexPagination(query);
  const prepared = prepareParsedSearch(entries, parsed);
  return { prepared, pagination };
}

function prepareParsedSearch(
  entries: readonly IndexEntry[],
  parsed: ParsedQuery,
): PreparedIndexSearch {
  const { visible, hiddenTotal, hiddenBest } = scoreIndexEntries(
    entries,
    parsed,
    true,
  );

  return {
    hasText: parsed.hasText,
    visible,
    hidden: parsed.hasText
      ? {
          total: hiddenTotal,
          best: hiddenBest.map((item) => ({
            id: item.entry.id,
            line: formatLine(item.entry),
            hiddenBy: [...item.hiddenBy],
          })),
        }
      : { total: 0, best: [] },
  };
}

function buildIndexSearchResult(
  prepared: PreparedIndexSearch,
  pagination?: IndexPagination,
): IndexSearchResult {
  const total = prepared.visible.length;
  const offset = pagination?.offset ?? 0;
  const page =
    pagination === undefined
      ? prepared.visible
      : prepared.visible.slice(offset, offset + pagination.limit);
  const hits: IndexHit[] = page.map((item) => ({
    id: item.entry.id,
    line: formatLine(item.entry),
    matched: item.matched.map((match) => ({ ...match })),
  }));

  const result: IndexSearchResult = {
    hits,
    total,
    hidden: {
      total: prepared.hidden.total,
      best: prepared.hidden.best.map((item) => ({
        id: item.id,
        line: item.line,
        hiddenBy: [...item.hiddenBy],
      })),
    },
  };

  if (offset + hits.length < total) {
    result.nextOffset = offset + hits.length;
  }

  return result;
}

export function materializeIndexSearchPage(
  prepared: PreparedIndexSearch,
  pagination: Pick<IndexQuery, "limit" | "offset"> = {},
): IndexSearchResult {
  return buildIndexSearchResult(prepared, validateIndexPagination(pagination));
}

export function searchIndex(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): IndexSearchResult {
  return runIndexSearch(entries, query).result;
}

export type RankedEvidence = Pick<IndexHit, "id" | "matched">;

/** Keep the visible evidence from the same ranking that produced the first page. */
export function searchIndexWithEvidence(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): { result: IndexSearchResult; evidence: RankedEvidence[] } {
  const { result, visible } = runIndexSearch(entries, query);
  const evidence = visible.map(({ entry, matched }) => ({
    id: entry.id,
    matched,
  }));
  return { result, evidence };
}

function runIndexSearch(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): { result: IndexSearchResult; visible: readonly ScoredEntry[] } {
  const { prepared, pagination } = preparePagedSearch(entries, query);
  const result = buildIndexSearchResult(prepared, pagination);
  return { result, visible: prepared.visible };
}

/** @internal Collect every ranked hit in one pass for filter comparisons. */
export function searchAllIndexHits(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
): IndexSearchResult {
  const prepared = prepareParsedSearch(entries, parseQuery({ text, filters }));
  return buildIndexSearchResult(prepared);
}

export function entryDetails(
  entries: readonly IndexEntry[],
  id: string,
): IndexEntry | undefined {
  const found = entries.find((entry) => entry.id === id);
  if (found === undefined) return undefined;
  return structuredClone(found);
}
