import type { FieldOrigin, IndexEntry } from "./index-entry.ts";
import {
  cleanOneLine,
  indexFieldValueMatchesWord,
  type FieldMatch,
  type IndexHit,
  type IndexQuery,
  type IndexSearchResult,
} from "./index-search.ts";
import type { LocalQuerySession } from "./local-query-pages.ts";
import {
  locateQueryMatches,
  type FieldMatchLocation,
  type MatchLocation,
} from "./query-match-locations.ts";
import type { MissingMatchReason } from "./query-truncated-evidence.ts";

export type MatchEvidenceSource = "text" | "filter" | "both" | "unknown";

export type VisibleWordFieldGapReason = MissingMatchReason;

export type VisibleWordFieldGap = {
  field: FieldMatch["field"];
  word: string;
  reason: VisibleWordFieldGapReason;
  wordVisibleElsewhere: boolean;
  evidenceSource: MatchEvidenceSource;
  origin?: FieldOrigin;
  locations: MatchLocation[];
};

export type HitVisibleWordFieldGaps = {
  id: string;
  line: string;
  gaps: VisibleWordFieldGap[];
  visibleOnly: boolean;
  omittedFields: FieldMatch["field"][];
  clippedFields: FieldMatch["field"][];
  words: string[];
};

export type QueryVisibleWordFieldGaps = {
  hits: HitVisibleWordFieldGaps[];
  gapHitCount: number;
  visibleOnlyCount: number;
};

type LineSlots = {
  nameState: "visible" | "clipped";
  descriptionState: "absent" | "visible" | "clipped" | "omitted";
  suffixState: "visible" | "clipped";
  renderedName: string;
  renderedDescription: string;
  renderedSuffix: string;
};

const MAX_LINE_LENGTH = 160;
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

function normalizeText(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

function stemPluralS(word: string): string {
  if (word.length > 2 && word.endsWith("s") && !word.endsWith("ss")) {
    return word.slice(0, -1);
  }
  return word;
}

function toRawQueryWords(text: string | undefined): Set<string> {
  const result = new Set<string>();
  if (typeof text !== "string") return result;
  const raw = normalizeText(text).match(WORD_RE) ?? [];
  const words = raw.filter((word) => !STOP_WORDS.has(word));
  const selected = words.length > 0 ? words : raw;
  const seenKeys = new Set<string>();
  for (const word of selected) {
    const key = CJK_OR_THAI_RE.test(word) ? word : stemPluralS(word);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    result.add(word);
  }
  return result;
}

function stripTrailingEllipsis(text: string): string {
  return text.endsWith("…") ? text.slice(0, -1) : text;
}

function computeLineSlots(entry: IndexEntry, line: string): LineSlots {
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

  const headerLength = rawName.length + suffix.length;
  if (headerLength > MAX_LINE_LENGTH) {
    const maxName = MAX_LINE_LENGTH - suffix.length;
    if (maxName > 1) {
      const renderedName = line.endsWith(suffix)
        ? stripTrailingEllipsis(line.slice(0, line.length - suffix.length))
        : stripTrailingEllipsis(line);
      return {
        nameState: "clipped",
        descriptionState: description === undefined ? "absent" : "omitted",
        suffixState: "visible",
        renderedName,
        renderedDescription: "",
        renderedSuffix: line.endsWith(suffix) ? suffix : "",
      };
    }

    return {
      nameState: "clipped",
      descriptionState: description === undefined ? "absent" : "omitted",
      suffixState: "clipped",
      renderedName: stripTrailingEllipsis(line),
      renderedDescription: "",
      renderedSuffix: "",
    };
  }

  const header = `${rawName}${suffix}`;
  if (description === undefined) {
    return {
      nameState: "visible",
      descriptionState: "absent",
      suffixState: "visible",
      renderedName: rawName,
      renderedDescription: "",
      renderedSuffix: suffix,
    };
  }

  const fullLength = header.length + 3 + description.length;
  const descriptionState =
    fullLength <= MAX_LINE_LENGTH ? "visible" : "clipped";
  const prefix = `${header} - `;
  const renderedDescription = line.startsWith(prefix)
    ? stripTrailingEllipsis(line.slice(prefix.length))
    : "";

  return {
    nameState: "visible",
    descriptionState,
    suffixState: "visible",
    renderedName: rawName,
    renderedDescription,
    renderedSuffix: suffix,
  };
}

function isWordVisibleInWholeLine(
  line: string,
  match: FieldMatch,
  entry: IndexEntry,
): boolean {
  if (indexFieldValueMatchesWord(line, match.word)) {
    return true;
  }

  if (match.field === "category" && entry.category?.value === match.word) {
    const categoryText = cleanOneLine(entry.category.value);
    if (
      line.includes(`; ${categoryText}]`) ||
      line.includes(`; ${categoryText} (worked out)]`)
    ) {
      return true;
    }
  }

  if (match.field === "kind" && entry.kind.value === match.word) {
    const kindText = cleanOneLine(entry.kind.value);
    if (line.includes(`[${kindText}]`) || line.includes(`[${kindText}; `)) {
      return true;
    }
  }

  return false;
}

function classifyEvidenceSource(
  match: FieldMatch,
  query: IndexQuery | undefined,
  textWords: ReadonlySet<string>,
  taskFilterWords: ReadonlySet<string>,
  useCaseFilterWords: ReadonlySet<string>,
): MatchEvidenceSource {
  if (query === undefined) return "unknown";

  const fromText = match.field !== "kind" && textWords.has(match.word);
  let fromFilter = false;
  switch (match.field) {
    case "kind":
      fromFilter = query.filters?.kind === match.word;
      break;
    case "category":
      fromFilter = query.filters?.category === match.word;
      break;
    case "task":
      fromFilter = taskFilterWords.has(match.word);
      break;
    case "useCase":
      fromFilter = useCaseFilterWords.has(match.word);
      break;
    default:
      fromFilter = false;
      break;
  }

  if (fromText && fromFilter) return "both";
  if (fromFilter) return "filter";
  if (fromText) return "text";
  return "unknown";
}

function isRenderedCategoryVisible(
  entry: IndexEntry,
  slots: LineSlots,
  location: MatchLocation,
): boolean {
  if (slots.suffixState !== "visible" || entry.category === undefined) {
    return false;
  }
  const categoryText = cleanOneLine(entry.category.value);
  const suffixHasCategory =
    slots.renderedSuffix.includes(`; ${categoryText}]`) ||
    slots.renderedSuffix.includes(`; ${categoryText} (worked out)]`);
  if (!suffixHasCategory) return false;
  if (location.origin !== undefined) return true;
  return location.value === entry.category.value;
}

function unrenderedLocations(
  located: FieldMatchLocation,
  entry: IndexEntry,
  slots: LineSlots,
):
  | { reason: VisibleWordFieldGapReason; locations: MatchLocation[] }
  | undefined {
  const { field, word, locations } = located;

  switch (field) {
    case "task":
    case "useCase":
    case "tag":
      return { reason: "omitted-field", locations };

    case "name": {
      if (indexFieldValueMatchesWord(slots.renderedName, word)) {
        return undefined;
      }
      const reason =
        slots.nameState === "clipped" ? "clipped-name" : "clipped-line";
      return { reason, locations };
    }

    case "description": {
      if (
        slots.descriptionState === "visible" ||
        (slots.descriptionState === "clipped" &&
          indexFieldValueMatchesWord(slots.renderedDescription, word))
      ) {
        return undefined;
      }
      const reason =
        slots.descriptionState === "clipped"
          ? "clipped-description"
          : "omitted-field";
      return { reason, locations };
    }

    case "kind": {
      const kindText = cleanOneLine(entry.kind.value);
      const visible =
        slots.suffixState === "visible" &&
        (slots.renderedSuffix.includes(`[${kindText}]`) ||
          slots.renderedSuffix.includes(`[${kindText}; `));
      if (visible) return undefined;
      return {
        reason:
          slots.suffixState === "clipped" ? "clipped-line" : "omitted-field",
        locations,
      };
    }

    case "category": {
      if (locations.length === 0) {
        const renderedMatch =
          entry.category !== undefined &&
          (entry.category.value === word ||
            indexFieldValueMatchesWord(entry.category.value, word));
        if (renderedMatch && slots.suffixState === "visible") return undefined;
        return {
          reason:
            renderedMatch && slots.suffixState === "clipped"
              ? "clipped-line"
              : "omitted-field",
          locations: [],
        };
      }

      const missing = locations.filter(
        (location) => !isRenderedCategoryVisible(entry, slots, location),
      );
      if (missing.length === 0) return undefined;
      const anyRenderedClipped =
        slots.suffixState === "clipped" &&
        missing.some((location) => location.origin !== undefined);
      return {
        reason: anyRenderedClipped ? "clipped-line" : "omitted-field",
        locations: missing,
      };
    }
  }
}

function uniquePush<T>(list: T[], seen: Set<T>, value: T): void {
  if (seen.has(value)) return;
  seen.add(value);
  list.push(value);
}

/**
 * Identify matched fields that still need explanation even when the matched
 * word already appears elsewhere on `hit.line`.
 *
 * Uses `locateQueryMatches` for field locations and provenance, preserves
 * original spellings, and distinguishes filter evidence from text queries
 * when `query` is provided.
 */
export function explainVisibleWordFieldGaps(
  hit: IndexHit,
  entry: IndexEntry,
  query?: IndexQuery,
): HitVisibleWordFieldGaps {
  if (hit === null || typeof hit !== "object" || Array.isArray(hit)) {
    throw new TypeError("hit must be an object");
  }
  if (typeof hit.line !== "string") {
    throw new TypeError("hit.line must be a string");
  }

  const located = locateQueryMatches(hit, entry, query);
  const slots = computeLineSlots(entry, hit.line);
  const textWords = toRawQueryWords(query?.text);
  const taskFilterWords = toRawQueryWords(query?.filters?.task);
  const useCaseFilterWords = toRawQueryWords(query?.filters?.useCase);

  const gaps: VisibleWordFieldGap[] = [];
  const seenPairs = new Set<string>();
  const omittedFields: FieldMatch["field"][] = [];
  const seenOmitted = new Set<FieldMatch["field"]>();
  const clippedFields: FieldMatch["field"][] = [];
  const seenClipped = new Set<FieldMatch["field"]>();
  const words: string[] = [];
  const seenWords = new Set<string>();

  for (const fieldLocation of located.matches) {
    const pairKey = `${fieldLocation.field}\0${fieldLocation.word}`;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);

    const gapInfo = unrenderedLocations(fieldLocation, entry, slots);
    if (gapInfo === undefined) continue;

    const match: FieldMatch = {
      field: fieldLocation.field,
      word: fieldLocation.word,
    };
    const gap: VisibleWordFieldGap = {
      field: fieldLocation.field,
      word: fieldLocation.word,
      reason: gapInfo.reason,
      wordVisibleElsewhere: isWordVisibleInWholeLine(hit.line, match, entry),
      evidenceSource: classifyEvidenceSource(
        match,
        query,
        textWords,
        taskFilterWords,
        useCaseFilterWords,
      ),
      locations: gapInfo.locations,
    };
    if (fieldLocation.origin !== undefined) {
      gap.origin = fieldLocation.origin;
    }

    gaps.push(gap);
    uniquePush(words, seenWords, fieldLocation.word);
    if (gapInfo.reason === "omitted-field") {
      uniquePush(omittedFields, seenOmitted, fieldLocation.field);
    } else {
      uniquePush(clippedFields, seenClipped, fieldLocation.field);
    }
  }

  return {
    id: hit.id,
    line: hit.line,
    gaps,
    visibleOnly: gaps.length === 0,
    omittedFields,
    clippedFields,
    words,
  };
}

/**
 * Explain visible-word field gaps for one page of a local query session
 * without changing one-line results, hit order, cursor, or scoring.
 */
export function explainQueryVisibleWordFieldGaps(
  session: LocalQuerySession,
  query?: IndexQuery,
  result?: IndexSearchResult,
): QueryVisibleWordFieldGaps {
  if (
    session === null ||
    typeof session !== "object" ||
    typeof session.details !== "function" ||
    session.result === undefined
  ) {
    throw new TypeError("session must be a local query session");
  }

  const page = result === undefined ? session.result : result;
  if (page === null || typeof page !== "object" || !Array.isArray(page.hits)) {
    throw new TypeError("result must be a search result with hits");
  }

  let gapHitCount = 0;
  let visibleOnlyCount = 0;
  const hits = page.hits.map((hit) => {
    const entry = session.details(hit.id);
    if (entry === undefined) {
      throw new TypeError(
        `search hit ${hit.id} is missing from session snapshot`,
      );
    }
    const explained = explainVisibleWordFieldGaps(hit, entry, query);
    if (explained.gaps.length > 0) gapHitCount += 1;
    else visibleOnlyCount += 1;
    return explained;
  });

  return { hits, gapHitCount, visibleOnlyCount };
}
