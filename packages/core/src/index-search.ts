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

type QueryWord = {
  raw: string;
  key: string;
  substring: boolean;
};

type ScoredEntry = {
  entry: IndexEntry;
  distinctWords: number;
  weightSum: number;
  matched: FieldMatch[];
  hiddenBy: (keyof IndexFilters)[];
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
  const original = text.match(WORD_RE) ?? [];
  const normalized = original.map(normalizeText);
  const effective = normalized.filter((word) => !STOP_WORDS.has(word));
  const chosen = effective.length > 0 ? effective : normalized;
  const selectedOriginal =
    effective.length > 0
      ? original.filter((word) => !STOP_WORDS.has(normalizeText(word)))
      : original;
  const result: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < chosen.length; index++) {
    const word = normalizeText(chosen[index]);
    const substring = CJK_OR_THAI_RE.test(word);
    const key = substring ? word : stemPluralS(word);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(selectedOriginal[index]);
  }
  return result;
}

/** Explain which distinct query terms have lexical evidence in the shortlist. */
export function queryTermCoverage(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): QueryTermCoverage[] {
  const terms = toDisplayedQueryWords(query.text);
  return terms.map((term) => {
    const allMatches = searchIndex(entries, { text: term, limit: 1 });
    const filteredMatches = searchIndex(entries, {
      text: term,
      filters: query.filters,
      limit: 1,
    });
    if (filteredMatches.total > 0) {
      return {
        term,
        status: "visible",
        matched: filteredMatches.hits[0].matched,
      };
    }
    if (allMatches.total > 0 || allMatches.hidden.total > 0) {
      return {
        term,
        status: "filtered",
        matched: allMatches.hits[0]?.matched ?? [],
      };
    }
    return { term, status: "unmatched", matched: [] };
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

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareScored(a: ScoredEntry, b: ScoredEntry): number {
  if (a.distinctWords !== b.distinctWords) {
    return b.distinctWords - a.distinctWords;
  }
  if (a.weightSum !== b.weightSum) {
    return b.weightSum - a.weightSum;
  }
  return compareCodeUnits(a.entry.id, b.entry.id);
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

function formatLine(entry: IndexEntry): string {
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

export function searchIndex(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): IndexSearchResult {
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("query must be an object");
  }

  const limit = query.limit === undefined ? DEFAULT_LIMIT : query.limit;
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    throw new RangeError(`limit must be an integer from 1 to ${MAX_LIMIT}`);
  }

  const offset = query.offset === undefined ? 0 : query.offset;
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) {
    throw new RangeError("offset must be a non-negative integer");
  }

  const queryWords = toQueryWords(query.text);
  const hasText = queryWords.length > 0;

  const filters = query.filters ?? {};
  const kindFilter = filters.kind;
  const categoryFilter = filters.category;
  const taskFilterWords = toQueryWords(filters.task);
  const useCaseFilterWords = toQueryWords(filters.useCase);

  const hasKindFilter = kindFilter !== undefined;
  const hasCategoryFilter = categoryFilter !== undefined;
  const hasTaskFilter = taskFilterWords.length > 0;
  const hasUseCaseFilter = useCaseFilterWords.length > 0;
  const hasFilters =
    hasKindFilter || hasCategoryFilter || hasTaskFilter || hasUseCaseFilter;

  if (!hasText && !hasFilters) {
    throw new TypeError("query must include text or at least one filter");
  }

  const visible: ScoredEntry[] = [];
  const hidden: ScoredEntry[] = [];

  for (const entry of entries) {
    const matched: FieldMatch[] = [];
    const seenMatches = new Set<string>();
    const hiddenBy: (keyof IndexFilters)[] = [];

    if (hasKindFilter) {
      if (entry.kind.value === kindFilter) {
        addMatch(matched, seenMatches, "kind", kindFilter);
      } else {
        hiddenBy.push("kind");
      }
    }

    if (hasCategoryFilter) {
      if (entry.category?.value === categoryFilter) {
        addMatch(matched, seenMatches, "category", categoryFilter);
      } else {
        hiddenBy.push("category");
      }
    }

    const taskTexts = entry.tasks?.value.map(taskText) ?? [];
    if (hasTaskFilter) {
      if (
        taskTexts.some((text) => valueMatchesAllWords(text, taskFilterWords))
      ) {
        for (const word of taskFilterWords) {
          addMatch(matched, seenMatches, "task", word.raw);
        }
      } else {
        hiddenBy.push("task");
      }
    }

    const useCases = entry.useCases?.value ?? [];
    if (hasUseCaseFilter) {
      if (
        useCases.some((text) => valueMatchesAllWords(text, useCaseFilterWords))
      ) {
        for (const word of useCaseFilterWords) {
          addMatch(matched, seenMatches, "useCase", word.raw);
        }
      } else {
        hiddenBy.push("useCase");
      }
    }

    if (!hasText) {
      if (hiddenBy.length === 0) {
        visible.push({
          entry,
          distinctWords: 0,
          weightSum: 0,
          matched,
          hiddenBy,
        });
      }
      continue;
    }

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
      let bestWeight = 0;

      if (listMatchesWord(names, word, tokenCache)) {
        addMatch(matched, seenMatches, "name", word.raw);
        if (FIELD_WEIGHTS.name > bestWeight) bestWeight = FIELD_WEIGHTS.name;
      }
      if (
        taskTexts.length > 0 &&
        listMatchesWord(taskTexts, word, tokenCache)
      ) {
        addMatch(matched, seenMatches, "task", word.raw);
        if (FIELD_WEIGHTS.task > bestWeight) bestWeight = FIELD_WEIGHTS.task;
      }
      if (useCases.length > 0 && listMatchesWord(useCases, word, tokenCache)) {
        addMatch(matched, seenMatches, "useCase", word.raw);
        if (FIELD_WEIGHTS.useCase > bestWeight)
          bestWeight = FIELD_WEIGHTS.useCase;
      }
      if (
        categories.length > 0 &&
        listMatchesWord(categories, word, tokenCache)
      ) {
        addMatch(matched, seenMatches, "category", word.raw);
        if (FIELD_WEIGHTS.category > bestWeight) {
          bestWeight = FIELD_WEIGHTS.category;
        }
      }
      if (tags.length > 0 && listMatchesWord(tags, word, tokenCache)) {
        addMatch(matched, seenMatches, "tag", word.raw);
        if (FIELD_WEIGHTS.tag > bestWeight) bestWeight = FIELD_WEIGHTS.tag;
      }
      if (
        descriptions.length > 0 &&
        listMatchesWord(descriptions, word, tokenCache)
      ) {
        addMatch(matched, seenMatches, "description", word.raw);
        if (FIELD_WEIGHTS.description > bestWeight) {
          bestWeight = FIELD_WEIGHTS.description;
        }
      }

      if (bestWeight > 0) {
        distinctWords += 1;
        weightSum += bestWeight;
      }
    }

    if (distinctWords === 0) continue;

    if (hiddenBy.length === 0) {
      visible.push({ entry, distinctWords, weightSum, matched, hiddenBy });
    } else {
      hidden.push({ entry, distinctWords, weightSum, matched, hiddenBy });
    }
  }

  if (hasText) {
    visible.sort(compareScored);
    hidden.sort(compareScored);
  } else {
    visible.sort((a, b) => compareCodeUnits(a.entry.id, b.entry.id));
  }

  const total = visible.length;
  const page = visible.slice(offset, offset + limit);
  const hits: IndexHit[] = page.map((item) => ({
    id: item.entry.id,
    line: formatLine(item.entry),
    matched: item.matched,
  }));

  const result: IndexSearchResult = {
    hits,
    total,
    hidden: hasText
      ? {
          total: hidden.length,
          best: hidden.slice(0, MAX_HIDDEN_BEST).map((item) => ({
            id: item.entry.id,
            line: formatLine(item.entry),
            hiddenBy: item.hiddenBy,
          })),
        }
      : { total: 0, best: [] },
  };

  if (offset + hits.length < total) {
    result.nextOffset = offset + hits.length;
  }

  return result;
}

export function entryDetails(
  entries: readonly IndexEntry[],
  id: string,
): IndexEntry | undefined {
  const found = entries.find((entry) => entry.id === id);
  if (found === undefined) return undefined;
  return structuredClone(found);
}
