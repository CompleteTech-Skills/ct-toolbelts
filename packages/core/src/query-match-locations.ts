import { taskText, type FieldOrigin, type IndexEntry } from "./index-entry.ts";
import type { FieldMatch, IndexHit, IndexQuery } from "./index-search.ts";

export type MatchLocation = {
  index: number;
  value: string;
  origin?: FieldOrigin;
};

export type FieldMatchLocation = {
  field: FieldMatch["field"];
  word: string;
  origin?: FieldOrigin;
  locations: MatchLocation[];
};

export type QueryMatchLocations = {
  id: string;
  matches: FieldMatchLocation[];
};

const WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;
const CJK_OR_THAI_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
type QueryWord = { raw: string; key: string; substring: boolean };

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

const VALID_FIELDS = new Set<FieldMatch["field"]>([
  "name",
  "task",
  "useCase",
  "category",
  "tag",
  "description",
  "kind",
]);

function normalizeText(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

function stemPluralS(word: string): string {
  if (word.length > 2 && word.endsWith("s") && !word.endsWith("ss")) {
    return word.slice(0, -1);
  }
  return word;
}

function toQueryWords(text: string | undefined): QueryWord[] {
  if (typeof text !== "string") return [];
  const raw = normalizeText(text).match(WORD_RE) ?? [];
  const words = raw.filter((word) => !STOP_WORDS.has(word));
  const selected = words.length > 0 ? words : raw;
  const seen = new Set<string>();
  const result: QueryWord[] = [];
  for (const word of selected) {
    const substring = CJK_OR_THAI_RE.test(word);
    const key = substring ? word : stemPluralS(word);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ raw: word, key, substring });
  }
  return result;
}

function toQueryWord(rawWord: string): QueryWord {
  // FieldMatch words are emitted by toQueryWords, so they are already
  // normalized. Re-normalizing can compose characters that search kept apart.
  const raw = rawWord;
  const substring = CJK_OR_THAI_RE.test(raw);
  const key = substring ? raw : stemPluralS(raw);
  return { raw, key, substring };
}

function valueMatchesWord(text: string, word: QueryWord): boolean {
  if (word.raw.length === 0) return false;
  const normalized = normalizeText(text);
  if (word.substring) {
    return normalized.includes(word.key);
  }
  const tokens = normalized.match(WORD_RE) ?? [];
  for (const token of tokens) {
    if (stemPluralS(token) === word.key) return true;
  }
  return false;
}

function valueMatchesSlugOrWord(text: string, word: QueryWord): boolean {
  if (word.raw.length === 0) return false;
  if (normalizeText(text) === word.raw) return true;
  return valueMatchesWord(text, word);
}

function makeLocation(
  index: number,
  value: string,
  origin?: FieldOrigin,
): MatchLocation {
  if (origin === undefined) {
    return { index, value };
  }
  return { index, value, origin };
}

function assertObject(
  value: unknown,
  label: string,
): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
}

function assertFieldMatch(
  value: unknown,
  index: number,
): asserts value is FieldMatch {
  assertObject(value, `hit.matched[${index}]`);
  if (
    typeof value.field !== "string" ||
    !VALID_FIELDS.has(value.field as FieldMatch["field"])
  ) {
    throw new TypeError(`hit.matched[${index}].field is invalid`);
  }
  if (typeof value.word !== "string") {
    throw new TypeError(`hit.matched[${index}].word must be a string`);
  }
}

function locateFieldMatch(
  entry: IndexEntry,
  match: FieldMatch,
  filterWords: readonly QueryWord[] = [],
  categoryFilterOnly = false,
): FieldMatchLocation {
  const word = toQueryWord(match.word);
  const locations: MatchLocation[] = [];
  let fieldOrigin: FieldOrigin | undefined;

  switch (match.field) {
    case "task": {
      const origin = entry.tasks?.origin;
      const tasks = entry.tasks?.value ?? [];
      for (let i = 0; i < tasks.length; i++) {
        const value = taskText(tasks[i]);
        if (
          valueMatchesWord(value, word) &&
          filterWords.every((filterWord) => valueMatchesWord(value, filterWord))
        ) {
          locations.push(makeLocation(i, value, origin));
        }
      }
      fieldOrigin = origin;
      break;
    }
    case "useCase": {
      const origin = entry.useCases?.origin;
      const useCases = entry.useCases?.value ?? [];
      for (let i = 0; i < useCases.length; i++) {
        const value = useCases[i];
        if (
          valueMatchesWord(value, word) &&
          filterWords.every((filterWord) => valueMatchesWord(value, filterWord))
        ) {
          locations.push(makeLocation(i, value, origin));
        }
      }
      fieldOrigin = origin;
      break;
    }
    case "tag": {
      const tags = entry.sourceTags ?? [];
      for (let i = 0; i < tags.length; i++) {
        const value = tags[i];
        if (valueMatchesWord(value, word)) {
          locations.push(makeLocation(i, value));
        }
      }
      break;
    }
    case "name": {
      if (valueMatchesWord(entry.name, word)) {
        locations.push(makeLocation(0, entry.name));
      }
      break;
    }
    case "description": {
      if (
        entry.description !== undefined &&
        valueMatchesWord(entry.description, word)
      ) {
        locations.push(makeLocation(0, entry.description));
      }
      break;
    }
    case "kind": {
      const origin = entry.kind.origin;
      if (valueMatchesSlugOrWord(entry.kind.value, word)) {
        locations.push(makeLocation(0, entry.kind.value, origin));
      }
      fieldOrigin = origin;
      break;
    }
    case "category": {
      let matchedEntryCategory = false;
      let matchedSourceCategory = false;
      if (
        entry.category !== undefined &&
        valueMatchesSlugOrWord(entry.category.value, word)
      ) {
        locations.push(
          makeLocation(0, entry.category.value, entry.category.origin),
        );
        matchedEntryCategory = true;
      }
      if (!categoryFilterOnly) {
        const sourceCategories = entry.sourceCategories ?? [];
        for (let i = 0; i < sourceCategories.length; i++) {
          const value = sourceCategories[i];
          if (valueMatchesSlugOrWord(value, word)) {
            locations.push(makeLocation(i, value));
            matchedSourceCategory = true;
          }
        }
      }
      if (matchedEntryCategory && !matchedSourceCategory) {
        fieldOrigin = entry.category?.origin;
      }
      break;
    }
  }

  const result: FieldMatchLocation = {
    field: match.field,
    word: match.word,
    locations,
  };
  if (fieldOrigin !== undefined) {
    result.origin = fieldOrigin;
  }
  return result;
}

/**
 * Identify the entry values behind each match. Pass the original query for
 * filtered searches because the hit alone does not distinguish filter words.
 */
export function locateQueryMatches(
  hit: IndexHit,
  entry: IndexEntry,
  query?: IndexQuery,
): QueryMatchLocations {
  assertObject(hit, "hit");
  if (typeof hit.id !== "string" || hit.id.length === 0) {
    throw new TypeError("hit.id must be a non-empty string");
  }
  if (!Array.isArray(hit.matched)) {
    throw new TypeError("hit.matched must be an array");
  }

  assertObject(entry, "entry");
  if (typeof entry.id !== "string" || entry.id.length === 0) {
    throw new TypeError("entry.id must be a non-empty string");
  }

  if (hit.id !== entry.id) {
    throw new RangeError(
      `hit.id (${hit.id}) does not match entry.id (${entry.id})`,
    );
  }

  // searchIndex merges matches by field and raw word. A match also produced
  // by the text query can be explained by any value containing that word.
  const textWords = new Set(toQueryWords(query?.text).map((word) => word.raw));
  const filters = {
    task: toQueryWords(query?.filters?.task),
    useCase: toQueryWords(query?.filters?.useCase),
  };
  const matches: FieldMatchLocation[] = [];
  for (let i = 0; i < hit.matched.length; i++) {
    const match = hit.matched[i];
    assertFieldMatch(match, i);
    const fromText = textWords.has(match.word);
    const filterWords =
      match.field === "task" || match.field === "useCase"
        ? filters[match.field]
        : [];
    matches.push(
      locateFieldMatch(
        entry,
        match,
        !fromText && filterWords.some((word) => word.raw === match.word)
          ? filterWords
          : [],
        !fromText &&
          match.field === "category" &&
          query?.filters?.category === match.word,
      ),
    );
  }

  return {
    id: hit.id,
    matches,
  };
}
