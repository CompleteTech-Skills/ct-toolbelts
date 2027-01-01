import type { IndexEntry } from "./index-entry.ts";
import {
  cleanOneLine,
  indexFieldValueMatchesWord,
  type FieldMatch,
  type IndexHit,
  type IndexSearchResult,
} from "./index-search.ts";
import type { LocalQuerySession } from "./local-query-pages.ts";

export type MissingMatchReason =
  "omitted-field" | "clipped-description" | "clipped-name" | "clipped-line";

export type MissingFieldMatch = {
  field: FieldMatch["field"];
  word: string;
  reason: MissingMatchReason;
};

export type TruncatedHitExplanation = {
  id: string;
  matches: MissingFieldMatch[];
  omittedFields: FieldMatch["field"][];
  clippedFields: FieldMatch["field"][];
  words: string[];
  text: string;
};

export type ExplainedIndexHit = {
  id: string;
  line: string;
  matched: FieldMatch[];
  explanation?: TruncatedHitExplanation;
};

export type QueryTruncatedEvidence = {
  hits: ExplainedIndexHit[];
  explainedCount: number;
};

type FieldVisibility = {
  name: "visible" | "clipped";
  description: "absent" | "visible" | "clipped" | "omitted";
  suffix: "visible" | "clipped";
};

const MAX_LINE_LENGTH = 160;

function computeVisibility(entry: IndexEntry): FieldVisibility {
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
    return {
      name: "clipped",
      description: description === undefined ? "absent" : "omitted",
      suffix: maxName > 1 ? "visible" : "clipped",
    };
  }

  if (description === undefined) {
    return { name: "visible", description: "absent", suffix: "visible" };
  }

  const fullLength = headerLength + 3 + description.length;
  return {
    name: "visible",
    description: fullLength <= MAX_LINE_LENGTH ? "visible" : "clipped",
    suffix: "visible",
  };
}

function isWordVisibleInLine(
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

function classifyMissingReason(
  match: FieldMatch,
  entry: IndexEntry,
  visibility: FieldVisibility,
): MissingMatchReason {
  switch (match.field) {
    case "task":
    case "useCase":
    case "tag":
      return "omitted-field";
    case "description":
      return visibility.description === "clipped"
        ? "clipped-description"
        : "omitted-field";
    case "name":
      return visibility.name === "clipped" ? "clipped-name" : "clipped-line";
    case "category": {
      const inRenderedCategory =
        entry.category !== undefined &&
        (entry.category.value === match.word ||
          indexFieldValueMatchesWord(entry.category.value, match.word));
      if (!inRenderedCategory) return "omitted-field";
      return visibility.suffix === "clipped" ? "clipped-line" : "omitted-field";
    }
    case "kind":
      return visibility.suffix === "clipped" ? "clipped-line" : "omitted-field";
  }
}

function uniquePush<T>(list: T[], seen: Set<T>, value: T): void {
  if (seen.has(value)) return;
  seen.add(value);
  list.push(value);
}

function formatExplanationText(matches: readonly MissingFieldMatch[]): string {
  const omitted: string[] = [];
  const clippedDescription: string[] = [];
  const clippedName: string[] = [];
  const clippedLine: string[] = [];

  for (const match of matches) {
    const token = `${match.field}(${match.word})`;
    if (match.reason === "omitted-field") omitted.push(token);
    else if (match.reason === "clipped-description")
      clippedDescription.push(token);
    else if (match.reason === "clipped-name") clippedName.push(token);
    else clippedLine.push(token);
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

/**
 * Explain which matched words and fields are absent from a hit's short line.
 *
 * Returns `undefined` when every matched word is already visible in `hit.line`.
 */
export function explainTruncatedHit(
  hit: IndexHit,
  entry: IndexEntry,
): TruncatedHitExplanation | undefined {
  if (hit === null || typeof hit !== "object" || Array.isArray(hit)) {
    throw new TypeError("hit must be an object");
  }
  if (typeof hit.line !== "string") {
    throw new TypeError("hit.line must be a string");
  }
  if (!Array.isArray(hit.matched)) {
    throw new TypeError("hit.matched must be an array");
  }
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw new TypeError("entry must be an object");
  }

  const visibility = computeVisibility(entry);
  const matches: MissingFieldMatch[] = [];
  const seenPairs = new Set<string>();
  const omittedFields: FieldMatch["field"][] = [];
  const seenOmitted = new Set<FieldMatch["field"]>();
  const clippedFields: FieldMatch["field"][] = [];
  const seenClipped = new Set<FieldMatch["field"]>();
  const words: string[] = [];
  const seenWords = new Set<string>();

  for (const match of hit.matched) {
    const pairKey = `${match.field}\0${match.word}`;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);

    if (isWordVisibleInLine(hit.line, match, entry)) continue;

    const reason = classifyMissingReason(match, entry, visibility);
    matches.push({ field: match.field, word: match.word, reason });
    uniquePush(words, seenWords, match.word);
    if (reason === "omitted-field") {
      uniquePush(omittedFields, seenOmitted, match.field);
    } else {
      uniquePush(clippedFields, seenClipped, match.field);
    }
  }

  if (matches.length === 0) return undefined;

  return {
    id: hit.id,
    matches,
    omittedFields,
    clippedFields,
    words,
    text: formatExplanationText(matches),
  };
}

/**
 * Produce optional explanations for hits whose matched words are missing from
 * their short line, using one local query session's immutable snapshot.
 *
 * Preserves the default one-line text, hit order, and session cursor.
 */
export function explainQueryTruncatedEvidence(
  session: LocalQuerySession,
  result?: IndexSearchResult,
): QueryTruncatedEvidence {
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

  let explainedCount = 0;
  const hits: ExplainedIndexHit[] = page.hits.map((hit) => {
    const entry = session.details(hit.id);
    if (entry === undefined) {
      throw new TypeError(
        `search hit ${hit.id} is missing from session snapshot`,
      );
    }

    const explanation = explainTruncatedHit(hit, entry);
    if (explanation !== undefined) explainedCount += 1;

    const explained: ExplainedIndexHit = {
      id: hit.id,
      line: hit.line,
      matched: hit.matched.map((match) => ({ ...match })),
    };
    if (explanation !== undefined) explained.explanation = explanation;
    return explained;
  });

  return { hits, explainedCount };
}
