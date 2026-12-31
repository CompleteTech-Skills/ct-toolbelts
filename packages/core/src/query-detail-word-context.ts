import type { IndexEntry } from "./index-entry.ts";
import {
  cleanOneLine,
  indexFieldValueMatchesWord,
  type FieldMatch,
  type IndexHit,
  type IndexSearchResult,
} from "./index-search.ts";
import {
  explainTruncatedHit,
  type TruncatedHitExplanation,
} from "./query-truncated-evidence.ts";

export type WordContextOptions = {
  /** Number of characters of surrounding context before and after each match. */
  contextChars?: number;
  /** Maximum number of merged excerpt windows returned for one description. */
  maxWindows?: number;
  /** Soft maximum length of the rendered excerpt string (omission markers included). */
  maxLength?: number;
};

export type ExcerptWindow = {
  start: number;
  end: number;
};

export type HitWordContextStatus =
  "visible" | "excerpt" | "explanation" | "missing-entry";

export type HitWordContext = {
  id: string;
  line: string;
  matched: FieldMatch[];
  status: HitWordContextStatus;
  excerpt?: string;
  windows?: ExcerptWindow[];
  explanation?: TruncatedHitExplanation;
  unlocatedDescriptionWords?: string[];
  text?: string;
};

export type QueryWordContextResult = {
  hits: HitWordContext[];
  total: number;
  nextOffset?: number;
  hidden: IndexSearchResult["hidden"];
  excerptCount: number;
  missingEntryCount: number;
};

const DEFAULT_CONTEXT_CHARS = 32;
const DEFAULT_MAX_WINDOWS = 3;
const DEFAULT_MAX_LENGTH = 220;
const BOUNDARY_SNAP_LIMIT = 12;
const ELLIPSIS = "…";

const WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;
const COMBINING_MARK_RE = /^\p{M}$/u;
const WHITESPACE_CHAR_RE = /\s/u;
const CJK_OR_THAI_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

function normalizeText(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

function stemPluralS(word: string): string {
  if (word.length > 2 && word.endsWith("s") && !word.endsWith("ss")) {
    return word.slice(0, -1);
  }
  return word;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isCombiningMarkAt(text: string, index: number): boolean {
  const cp = text.codePointAt(index);
  if (cp === undefined) return false;
  return COMBINING_MARK_RE.test(String.fromCodePoint(cp));
}

function resolveOptions(options: WordContextOptions | undefined): {
  contextChars: number;
  maxWindows: number;
  maxLength: number;
} {
  if (options === undefined) {
    return {
      contextChars: DEFAULT_CONTEXT_CHARS,
      maxWindows: DEFAULT_MAX_WINDOWS,
      maxLength: DEFAULT_MAX_LENGTH,
    };
  }
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw new TypeError("options must be an object");
  }

  const contextChars =
    options.contextChars === undefined
      ? DEFAULT_CONTEXT_CHARS
      : options.contextChars;
  if (
    typeof contextChars !== "number" ||
    !Number.isInteger(contextChars) ||
    contextChars < 0
  ) {
    throw new RangeError("contextChars must be a non-negative integer");
  }

  const maxWindows =
    options.maxWindows === undefined ? DEFAULT_MAX_WINDOWS : options.maxWindows;
  if (
    typeof maxWindows !== "number" ||
    !Number.isInteger(maxWindows) ||
    maxWindows < 1
  ) {
    throw new RangeError("maxWindows must be a positive integer");
  }

  const maxLength =
    options.maxLength === undefined ? DEFAULT_MAX_LENGTH : options.maxLength;
  if (
    typeof maxLength !== "number" ||
    !Number.isInteger(maxLength) ||
    maxLength < 1
  ) {
    throw new RangeError("maxLength must be a positive integer");
  }

  return { contextChars, maxWindows, maxLength };
}

function assertHit(hit: IndexHit): void {
  if (hit === null || typeof hit !== "object" || Array.isArray(hit)) {
    throw new TypeError("hit must be an object");
  }
  if (typeof hit.id !== "string" || hit.id.length === 0) {
    throw new TypeError("hit.id must be a non-empty string");
  }
  if (typeof hit.line !== "string") {
    throw new TypeError("hit.line must be a string");
  }
  if (!Array.isArray(hit.matched)) {
    throw new TypeError("hit.matched must be an array");
  }
}

function findSubstringSpans(text: string, needle: string): ExcerptWindow[] {
  const normalizedNeedle = normalizeText(needle);
  if (normalizedNeedle.length === 0) return [];

  const mapped = normalizeWithOffsets(text);
  const normalizedText = mapped.text;
  const spans: ExcerptWindow[] = [];
  let from = 0;
  while (from <= normalizedText.length - normalizedNeedle.length) {
    const pos = normalizedText.indexOf(normalizedNeedle, from);
    if (pos === -1) break;
    const start = mapped.origStarts[pos];
    const end = mapped.origEnds[pos + normalizedNeedle.length - 1];
    if (start !== undefined && end !== undefined) {
      spans.push({ start, end });
    }
    from = pos + 1;
  }
  return spans;
}

function normalizeWithOffsets(text: string): {
  text: string;
  origStarts: number[];
  origEnds: number[];
} {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const normalizedParts: string[] = [];
  const nfkcStarts: number[] = [];
  const nfkcEnds: number[] = [];

  for (const segment of segmenter.segment(text)) {
    const start = segment.index;
    const end = start + segment.segment.length;
    const normalized = segment.segment.normalize("NFKC");
    normalizedParts.push(normalized);
    for (let index = 0; index < normalized.length; index += 1) {
      nfkcStarts.push(start);
      nfkcEnds.push(end);
    }
  }

  const nfkcText = normalizedParts.join("");
  const origStarts: number[] = [];
  const origEnds: number[] = [];
  let index = 0;
  while (index < nfkcText.length) {
    const cp = nfkcText.codePointAt(index)!;
    const width = cp > 0xffff ? 2 : 1;
    const lowered = String.fromCodePoint(cp).toLowerCase();
    const start = nfkcStarts[index]!;
    const end = nfkcEnds[index + width - 1]!;
    for (let offset = 0; offset < lowered.length; offset += 1) {
      origStarts.push(start);
      origEnds.push(end);
    }
    index += width;
  }

  return { text: nfkcText.toLowerCase(), origStarts, origEnds };
}

function findWordSpans(text: string, rawWord: string): ExcerptWindow[] {
  const normalizedWord = normalizeText(rawWord);
  if (normalizedWord.length === 0) return [];

  if (CJK_OR_THAI_RE.test(normalizedWord)) {
    return findSubstringSpans(text, normalizedWord);
  }

  const targetStem = stemPluralS(normalizedWord);
  const normalized = normalizeWithOffsets(text);
  const spans: ExcerptWindow[] = [];
  WORD_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD_RE.exec(normalized.text)) !== null) {
    const token = match[0];
    if (stemPluralS(normalizeText(token)) === targetStem) {
      const start = normalized.origStarts[match.index];
      const end = normalized.origEnds[match.index + token.length - 1];
      if (start !== undefined && end !== undefined) spans.push({ start, end });
    }
  }
  return spans;
}

function snapWindowStart(
  text: string,
  candidate: number,
  matchStart: number,
): number {
  let start = Math.max(0, Math.min(candidate, matchStart));
  while (
    start > 0 &&
    (isLowSurrogate(text.charCodeAt(start)) || isCombiningMarkAt(text, start))
  ) {
    start -= 1;
  }
  if (start === 0) return 0;

  // Avoid starting in the middle of a word when whitespace is close ahead.
  if (
    start < matchStart &&
    !WHITESPACE_CHAR_RE.test(text[start - 1]!) &&
    !WHITESPACE_CHAR_RE.test(text[start]!)
  ) {
    const limit = Math.min(matchStart, start + BOUNDARY_SNAP_LIMIT);
    let forward = start;
    while (forward < limit && !WHITESPACE_CHAR_RE.test(text[forward]!)) {
      forward += 1;
    }
    if (forward < matchStart && WHITESPACE_CHAR_RE.test(text[forward]!)) {
      start = forward;
    }
  }

  while (start < matchStart && WHITESPACE_CHAR_RE.test(text[start]!)) {
    start += 1;
  }
  return start;
}

function snapWindowEnd(
  text: string,
  candidate: number,
  matchEnd: number,
): number {
  let end = Math.min(text.length, Math.max(candidate, matchEnd));
  if (
    end > 0 &&
    end < text.length &&
    isHighSurrogate(text.charCodeAt(end - 1)) &&
    isLowSurrogate(text.charCodeAt(end))
  ) {
    end -= 1;
  }
  while (end < text.length && isCombiningMarkAt(text, end)) {
    const cp = text.codePointAt(end)!;
    end += cp > 0xffff ? 2 : 1;
  }
  if (end === text.length) return text.length;

  // Avoid ending in the middle of a word when whitespace is close behind.
  if (
    end > matchEnd &&
    !WHITESPACE_CHAR_RE.test(text[end - 1]!) &&
    !WHITESPACE_CHAR_RE.test(text[end]!)
  ) {
    const limit = Math.max(matchEnd, end - BOUNDARY_SNAP_LIMIT);
    let backward = end;
    while (backward > limit && !WHITESPACE_CHAR_RE.test(text[backward - 1]!)) {
      backward -= 1;
    }
    if (backward > matchEnd && WHITESPACE_CHAR_RE.test(text[backward - 1]!)) {
      end = backward;
    }
  }

  while (end > matchEnd && WHITESPACE_CHAR_RE.test(text[end - 1]!)) {
    end -= 1;
  }
  return end;
}

function buildWindow(
  text: string,
  span: ExcerptWindow,
  contextChars: number,
): ExcerptWindow {
  return {
    start: snapWindowStart(text, span.start - contextChars, span.start),
    end: snapWindowEnd(text, span.end + contextChars, span.end),
  };
}

function mergeWindows(
  text: string,
  windows: readonly ExcerptWindow[],
): ExcerptWindow[] {
  if (windows.length === 0) return [];
  const sorted = [...windows].sort((a, b) =>
    a.start !== b.start ? a.start - b.start : a.end - b.end,
  );
  const merged: ExcerptWindow[] = [{ ...sorted[0]! }];

  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i]!;
    const current = merged[merged.length - 1]!;
    const gap = text.slice(current.end, next.start);
    if (next.start <= current.end || gap.trim().length === 0) {
      if (next.end > current.end) current.end = next.end;
    } else {
      merged.push({ ...next });
    }
  }

  return merged;
}

function selectWindows(
  text: string,
  perWordSpans: readonly (readonly ExcerptWindow[])[],
  contextChars: number,
  maxWindows: number,
  maxLength: number,
): ExcerptWindow[] {
  // Prefer covering at least one occurrence of each distinct matched word first.
  const primary: ExcerptWindow[] = [];
  const extras: ExcerptWindow[] = [];

  for (const spans of perWordSpans) {
    if (spans.length === 0) continue;
    primary.push(buildWindow(text, spans[0]!, contextChars));
    for (let i = 1; i < spans.length; i += 1) {
      extras.push(buildWindow(text, spans[i]!, contextChars));
    }
  }

  let selected = mergeWindows(text, primary);

  for (const extra of extras) {
    const candidate = mergeWindows(text, [...selected, extra]);
    const estimatedLength = formatWindows(text, candidate).length;
    if (candidate.length <= maxWindows && estimatedLength <= maxLength) {
      selected = candidate;
    }
  }

  if (selected.length > maxWindows) {
    selected = selected.slice(0, maxWindows);
  }

  return selected;
}

function formatWindows(
  text: string,
  windows: readonly ExcerptWindow[],
): string {
  if (windows.length === 0) return "";
  const parts = windows.map((window) =>
    text.slice(window.start, window.end).trim(),
  );
  const body = parts.join(` ${ELLIPSIS} `);
  const prefix = windows[0]!.start > 0 ? ELLIPSIS : "";
  const suffix = windows[windows.length - 1]!.end < text.length ? ELLIPSIS : "";
  return `${prefix}${body}${suffix}`;
}

function buildDescriptionExcerpt(
  description: string,
  words: readonly string[],
  options: { contextChars: number; maxWindows: number; maxLength: number },
): {
  excerpt?: string;
  windows?: ExcerptWindow[];
  locatedWords: string[];
  unlocatedWords: string[];
} {
  const cleaned = cleanOneLine(description);
  if (cleaned.length === 0) {
    return { locatedWords: [], unlocatedWords: [...words] };
  }

  const perWordSpans: ExcerptWindow[][] = [];
  const wordsWithSpans: string[] = [];
  const unlocatedWords: string[] = [];

  for (const word of words) {
    const spans = findWordSpans(cleaned, word);
    if (spans.length === 0) {
      unlocatedWords.push(word);
    } else {
      perWordSpans.push(spans);
      wordsWithSpans.push(word);
    }
  }

  if (perWordSpans.length === 0) {
    return { locatedWords: [], unlocatedWords };
  }

  const windows = selectWindows(
    cleaned,
    perWordSpans,
    options.contextChars,
    options.maxWindows,
    options.maxLength,
  );
  const excerpt = formatWindows(cleaned, windows);
  const locatedWords = wordsWithSpans.filter((_, index) =>
    perWordSpans[index]!.some((span) =>
      windows.some(
        (window) => span.start >= window.start && span.end <= window.end,
      ),
    ),
  );
  return { excerpt, windows, locatedWords, unlocatedWords };
}

function formatFallbackText(
  explanation: TruncatedHitExplanation,
  locatedWords: ReadonlySet<string>,
): string | undefined {
  const remaining = explanation.matches.filter(
    (match) => !(match.field === "description" && locatedWords.has(match.word)),
  );
  if (remaining.length === 0) return undefined;

  const omitted: string[] = [];
  const clippedDescription: string[] = [];
  const clippedName: string[] = [];
  const clippedLine: string[] = [];

  for (const match of remaining) {
    const token = `${match.field}(${match.word})`;
    if (match.reason === "omitted-field") omitted.push(token);
    else if (match.reason === "clipped-description") {
      clippedDescription.push(token);
    } else if (match.reason === "clipped-name") {
      clippedName.push(token);
    } else {
      clippedLine.push(token);
    }
  }

  const parts: string[] = [];
  if (omitted.length > 0) parts.push(`omitted field: ${omitted.join(", ")}`);
  if (clippedDescription.length > 0) {
    parts.push(`clipped description: ${clippedDescription.join(", ")}`);
  }
  if (clippedName.length > 0) {
    parts.push(`clipped name: ${clippedName.join(", ")}`);
  }
  if (clippedLine.length > 0) {
    parts.push(`clipped line: ${clippedLine.join(", ")}`);
  }
  return parts.join("; ");
}

function indexEntriesById(
  entries: readonly IndexEntry[],
): Map<string, IndexEntry> {
  const byId = new Map<string, IndexEntry>();
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new TypeError("entries must contain only entry objects");
    }
    if (!byId.has(entry.id)) {
      byId.set(entry.id, entry);
    }
  }
  return byId;
}

/**
 * Build on-demand plain-text description context for a single `searchIndex` hit
 * against its entry from the same snapshot.
 *
 * When a hit's entry is missing or exact description evidence cannot be located,
 * no quote is invented.
 */
export function explainHitWordContext(
  hit: IndexHit,
  entry: IndexEntry | undefined,
  options?: WordContextOptions,
): HitWordContext {
  assertHit(hit);
  const resolved = resolveOptions(options);
  const matched = hit.matched.map((match) => ({ ...match }));

  if (entry === undefined) {
    return {
      id: hit.id,
      line: hit.line,
      matched,
      status: "missing-entry",
      text: "entry missing from snapshot",
    };
  }

  const explanation = explainTruncatedHit(hit, entry);
  if (explanation === undefined) {
    return {
      id: hit.id,
      line: hit.line,
      matched,
      status: "visible",
    };
  }

  const missingDescriptionWords: string[] = [];
  const seen = new Set<string>();
  for (const match of explanation.matches) {
    if (match.field !== "description") continue;
    if (seen.has(match.word)) continue;
    seen.add(match.word);
    missingDescriptionWords.push(match.word);
  }

  if (missingDescriptionWords.length === 0) {
    return {
      id: hit.id,
      line: hit.line,
      matched,
      status: "explanation",
      explanation,
      text: explanation.text,
    };
  }

  const description = entry.description;
  const result =
    typeof description === "string"
      ? buildDescriptionExcerpt(description, missingDescriptionWords, resolved)
      : { locatedWords: [], unlocatedWords: [...missingDescriptionWords] };

  if (result.excerpt === undefined) {
    return {
      id: hit.id,
      line: hit.line,
      matched,
      status: "explanation",
      explanation,
      unlocatedDescriptionWords: result.unlocatedWords,
      text: explanation.text,
    };
  }

  const locatedWords = new Set(result.locatedWords);
  const remainingText = formatFallbackText(explanation, locatedWords);
  const text =
    remainingText === undefined
      ? result.excerpt
      : `${result.excerpt} (${remainingText})`;

  const detail: HitWordContext = {
    id: hit.id,
    line: hit.line,
    matched,
    status: "excerpt",
    excerpt: result.excerpt,
    windows: result.windows,
    explanation,
    text,
  };
  if (result.unlocatedWords.length > 0) {
    detail.unlocatedDescriptionWords = result.unlocatedWords;
  }
  return detail;
}

/**
 * Attach on-demand description word-context details to a `searchIndex` result
 * using the same entry snapshot.
 *
 * Preserves the original short `line` text, hit ordering, `total`, `nextOffset`,
 * and `hidden` summary without mutating the inputs.
 */
export function explainQueryWordContext(
  result: IndexSearchResult,
  entries: readonly IndexEntry[],
  options?: WordContextOptions,
): QueryWordContextResult {
  if (result === null || typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError("result must be a search result object");
  }
  if (!Array.isArray(result.hits)) {
    throw new TypeError("result.hits must be an array");
  }
  if (!Array.isArray(entries)) {
    throw new TypeError("entries must be an array");
  }

  const resolved = resolveOptions(options);
  const byId = indexEntriesById(entries);

  let excerptCount = 0;
  let missingEntryCount = 0;

  const hits = result.hits.map((hit) => {
    const detail = explainHitWordContext(hit, byId.get(hit.id), resolved);
    if (detail.status === "excerpt") excerptCount += 1;
    if (detail.status === "missing-entry") missingEntryCount += 1;
    return detail;
  });

  const out: QueryWordContextResult = {
    hits,
    total: result.total,
    hidden: {
      total: result.hidden.total,
      best: result.hidden.best.map((item) => ({
        id: item.id,
        line: item.line,
        hiddenBy: [...item.hiddenBy],
      })),
    },
    excerptCount,
    missingEntryCount,
  };
  if (result.nextOffset !== undefined) {
    out.nextOffset = result.nextOffset;
  }
  return out;
}
