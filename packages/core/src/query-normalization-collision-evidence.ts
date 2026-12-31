import type {
  FieldMatch,
  IndexHit,
  IndexQuery,
  IndexSearchResult,
} from "./index-search.ts";

export type NormalizationStep = "nfkc" | "case";

export type CollapseReason =
  "none" | "normalization" | "stemming" | "normalization-and-stemming";

export type NormalizationCollisionSpelling = {
  /** Exact token substring from the original query text (not normalized). */
  readonly original: string;
  /** Number of times this exact spelling appeared in the effective query tokens. */
  readonly occurrences: number;
  /** Result of `original.normalize("NFKC")`. */
  readonly nfkc: string;
  /** Result of `original.normalize("NFKC").toLowerCase()`. */
  readonly normalized: string;
  /** Exact normalization steps that changed this spelling relative to `original`. */
  readonly steps: readonly NormalizationStep[];
  /** Whether `original` changed under NFKC normalization alone. */
  readonly changedByNfkc: boolean;
  /** Whether `original.normalize("NFKC")` changed under `.toLowerCase()`. */
  readonly changedByCase: boolean;
  /** True when this spelling's normalized form was reduced by plural `-s` stemming to `scoringKey`. */
  readonly stemmed: boolean;
};

export type NormalizationSubgroup = {
  /** Exact normalized text (`NFKC` + `.toLowerCase()`) shared by these spellings. */
  readonly normalized: string;
  /** Distinct original spellings in first-seen order that produced this normalized form. */
  readonly originalSpellings: readonly string[];
  /** Total token occurrences across all spellings in this normalized subgroup. */
  readonly totalOccurrences: number;
  /** True when two or more distinct original spellings collapsed to this same normalized form. */
  readonly hasNormalizationCollision: boolean;
  /** Normalization steps observed among the spellings in this subgroup. */
  readonly steps: readonly NormalizationStep[];
};

export type NormalizationCollisionGroup = {
  /** Exact scoring key used by `index-search.ts` (`stemPluralS(raw)` unless CJK/Thai substring). */
  readonly scoringKey: string;
  /** Exact scoring word (`raw`) emitted by `index-search.ts` (first normalized token for `scoringKey`). */
  readonly scoringWord: string;
  /** Whether `index-search.ts` treats this word as a CJK/Thai substring match. */
  readonly substring: boolean;
  /** Distinct original spellings across this scoring group in first-seen order. */
  readonly originalSpellings: readonly string[];
  /** Detailed per-spelling metadata in first-seen order. */
  readonly spellings: readonly NormalizationCollisionSpelling[];
  /** Subgroups partitioned by exact `normalized` form (`NFKC` + `.toLowerCase()`). */
  readonly normalizationGroups: readonly NormalizationSubgroup[];
  /** Distinct normalized forms that mapped to this scoring key in first-seen order. */
  readonly normalizedForms: readonly string[];
  /** Total occurrences of all tokens (including exact repeats) in this scoring group. */
  readonly totalOccurrences: number;
  /** Exact repeated occurrences beyond each distinct original spelling's first appearance. */
  readonly repeatedOccurrences: number;
  /** True when two or more distinct original spellings shared the same `normalized` form. */
  readonly collapsedByNormalization: boolean;
  /** True when two or more distinct `normalized` forms collapsed via plural `-s` stemming. */
  readonly collapsedByStemming: boolean;
  /** Summary classifying why multiple spellings or forms collapsed into one scoring word. */
  readonly collapseReason: CollapseReason;
  /** Whether this scoring word matched at least one field on the supplied hit. */
  readonly status: "matched" | "unmatched";
  /** Existing `FieldMatch` entries from `hit.matched` associated with this scoring word. */
  readonly matched: readonly FieldMatch[];
  /** Deduplicated field names from `matched` in hit order. */
  readonly matchedFields: readonly FieldMatch["field"][];
  /** Short plain-English explanation of why these terms produced one scoring word. */
  readonly explanation: string;
};

export type QueryNormalizationCollisionEvidence = {
  /** The id of the supplied index hit. */
  readonly id: string;
  /** Original hit line text, preserved verbatim. */
  readonly line: string;
  /** Exact `query.text` supplied by the caller, preserved verbatim. */
  readonly queryText: string;
  /** One group per effective scoring word produced by `index-search.ts` semantics, in first-seen order. */
  readonly groups: readonly NormalizationCollisionGroup[];
  /** Subset of `groups` where two or more distinct original spellings collapsed by NFKC/case normalization. */
  readonly normalizationCollisions: readonly NormalizationCollisionGroup[];
  /** Subset of `groups` where two or more distinct normalized forms collapsed by plural `-s` stemming. */
  readonly stemmingCollisions: readonly NormalizationCollisionGroup[];
  /** Subset of `groups` with no matching field on the supplied hit. */
  readonly unmatchedGroups: readonly NormalizationCollisionGroup[];
  /** Total number of effective query tokens before deduplication. */
  readonly effectiveTokenCount: number;
  /** Total number of scoring words produced (always equals `groups.length`). */
  readonly scoringWordCount: number;
};

export type HitWithNormalizationCollisions = {
  readonly id: string;
  readonly line: string;
  readonly matched: readonly FieldMatch[];
  readonly normalizationCollisions: QueryNormalizationCollisionEvidence;
};

export type QueryNormalizationCollisionResult = {
  readonly hits: readonly HitWithNormalizationCollisions[];
  readonly total: number;
  readonly nextOffset?: number;
  readonly hidden: IndexSearchResult["hidden"];
};

const WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;
const CJK_OR_THAI_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

const STOP_WORDS: ReadonlySet<string> = new Set([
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

const VALID_FIELDS: ReadonlySet<string> = new Set<FieldMatch["field"]>([
  "name",
  "task",
  "useCase",
  "category",
  "tag",
  "description",
  "kind",
]);

type ExtractedToken = {
  original: string;
  nfkc: string;
  normalized: string;
  changedByNfkc: boolean;
  changedByCase: boolean;
};

type MutableSpelling = {
  original: string;
  occurrences: number;
  nfkc: string;
  normalized: string;
  changedByNfkc: boolean;
  changedByCase: boolean;
};

type MutableSubgroup = {
  normalized: string;
  originalSpellings: string[];
  totalOccurrences: number;
  steps: Set<NormalizationStep>;
};

type MutableGroup = {
  scoringKey: string;
  scoringWord: string;
  substring: boolean;
  originalSpellings: string[];
  spellingsByOriginal: Map<string, MutableSpelling>;
  subgroupsByNormalized: Map<string, MutableSubgroup>;
  normalizedForms: string[];
  totalOccurrences: number;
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

function assertQuery(query: IndexQuery): string {
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("query must be an object");
  }
  if (query.text !== undefined && typeof query.text !== "string") {
    throw new TypeError("query.text must be a string when provided");
  }
  return query.text ?? "";
}

function assertHit(hit: IndexHit, label = "hit"): void {
  if (hit === null || typeof hit !== "object" || Array.isArray(hit)) {
    throw new TypeError(`${label} must be an object`);
  }
  if (typeof hit.id !== "string" || hit.id.length === 0) {
    throw new TypeError(`${label}.id must be a non-empty string`);
  }
  if (typeof hit.line !== "string") {
    throw new TypeError(`${label}.line must be a string`);
  }
  if (!Array.isArray(hit.matched)) {
    throw new TypeError(`${label}.matched must be an array`);
  }
  for (let i = 0; i < hit.matched.length; i += 1) {
    const match = hit.matched[i];
    if (match === null || typeof match !== "object" || Array.isArray(match)) {
      throw new TypeError(`${label}.matched[${i}] must be an object`);
    }
    if (typeof match.field !== "string" || !VALID_FIELDS.has(match.field)) {
      throw new TypeError(`${label}.matched[${i}].field is invalid`);
    }
    if (typeof match.word !== "string") {
      throw new TypeError(`${label}.matched[${i}].word must be a string`);
    }
  }
}

function assertSearchResult(result: IndexSearchResult): void {
  if (result === null || typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError("result must be an object");
  }
  if (!Array.isArray(result.hits)) {
    throw new TypeError("result.hits must be an array");
  }
  if (
    typeof result.total !== "number" ||
    !Number.isSafeInteger(result.total) ||
    result.total < 0
  ) {
    throw new RangeError("result.total must be a non-negative safe integer");
  }
  if (
    result.nextOffset !== undefined &&
    (typeof result.nextOffset !== "number" ||
      !Number.isSafeInteger(result.nextOffset) ||
      result.nextOffset < 0)
  ) {
    throw new RangeError(
      "result.nextOffset must be a non-negative safe integer when provided",
    );
  }
  if (
    result.hidden === null ||
    typeof result.hidden !== "object" ||
    Array.isArray(result.hidden) ||
    typeof result.hidden.total !== "number" ||
    !Number.isSafeInteger(result.hidden.total) ||
    result.hidden.total < 0 ||
    !Array.isArray(result.hidden.best)
  ) {
    throw new TypeError("result.hidden must be a valid hidden summary");
  }
  for (let i = 0; i < result.hits.length; i += 1) {
    assertHit(result.hits[i]!, `result.hits[${i}]`);
  }
}

function extractEffectiveTokens(text: string): ExtractedToken[] {
  if (text.length === 0) return [];

  const canonicalNormalized = normalizeText(text).match(WORD_RE) ?? [];
  if (canonicalNormalized.length === 0) return [];

  const originalMatches = text.match(WORD_RE) ?? [];
  const paired: ExtractedToken[] = [];
  for (const original of originalMatches) {
    const nfkc = original.normalize("NFKC");
    const lowered = nfkc.toLowerCase();
    const parts = lowered.match(WORD_RE) ?? [];
    const changedByNfkc = nfkc !== original;
    const changedByCase = lowered !== nfkc;
    for (const part of parts) {
      paired.push({
        original,
        nfkc,
        normalized: part,
        changedByNfkc,
        changedByCase,
      });
    }
  }

  const aligned =
    paired.length === canonicalNormalized.length &&
    paired.every(
      (token, index) => token.normalized === canonicalNormalized[index],
    );

  const tokens = aligned
    ? paired
    : canonicalNormalized.map((normalized) => ({
        original: normalized,
        nfkc: normalized,
        normalized,
        changedByNfkc: false,
        changedByCase: false,
      }));

  const nonStop = tokens.filter((token) => !STOP_WORDS.has(token.normalized));
  return nonStop.length > 0 ? nonStop : tokens;
}

function formatStepList(steps: readonly NormalizationStep[]): string {
  if (steps.length === 2) return "NFKC and case";
  if (steps[0] === "nfkc") return "NFKC";
  if (steps[0] === "case") return "case";
  return "no";
}

function buildExplanation(
  group: {
    scoringKey: string;
    scoringWord: string;
    originalSpellings: readonly string[];
    normalizedForms: readonly string[];
    totalOccurrences: number;
    repeatedOccurrences: number;
    collapsedByNormalization: boolean;
    collapsedByStemming: boolean;
    collapseReason: CollapseReason;
    steps: readonly NormalizationStep[];
  },
  matchedFields: readonly FieldMatch["field"][],
): string {
  const matchSuffix =
    matchedFields.length > 0
      ? ` Matched fields: ${matchedFields.join(", ")}.`
      : " Unmatched on this hit.";
  const quotedSpellings = group.originalSpellings
    .map((spelling) => `"${spelling}"`)
    .join(", ");
  const quotedForms = group.normalizedForms
    .map((form) => `"${form}"`)
    .join(", ");

  if (group.collapseReason === "normalization-and-stemming") {
    return `${quotedSpellings} collapsed by ${formatStepList(group.steps)} normalization and plural stemming to scoring word "${group.scoringWord}" (key "${group.scoringKey}").${matchSuffix}`;
  }
  if (group.collapseReason === "normalization") {
    return `${quotedSpellings} collapsed by ${formatStepList(group.steps)} normalization to scoring word "${group.scoringWord}".${matchSuffix}`;
  }
  if (group.collapseReason === "stemming") {
    return `${quotedForms} collapsed by plural stemming to scoring key "${group.scoringKey}" (scoring word "${group.scoringWord}").${matchSuffix}`;
  }
  if (group.repeatedOccurrences > 0) {
    return `"${group.originalSpellings[0]}" appeared ${group.totalOccurrences} times with the same original spelling as scoring word "${group.scoringWord}" (exact repeat, not a normalization collision).${matchSuffix}`;
  }
  return `"${group.originalSpellings[0]}" produced scoring word "${group.scoringWord}" with no collision.${matchSuffix}`;
}

function cloneHidden(
  hidden: IndexSearchResult["hidden"],
): IndexSearchResult["hidden"] {
  return Object.freeze({
    total: hidden.total,
    best: Object.freeze(
      hidden.best.map((item) =>
        Object.freeze({
          id: item.id,
          line: item.line,
          hiddenBy: Object.freeze([...item.hiddenBy]),
        }),
      ),
    ),
  }) as IndexSearchResult["hidden"];
}

/**
 * Optional detail projection for a supplied `IndexQuery` and actual `IndexHit`.
 *
 * Mirrors `index-search.ts` tokenization, stop-word filtering, NFKC + case
 * normalization, and plural `-s` stemming without running a parallel ranker.
 * Groups original query spellings that collapsed into a single scoring word,
 * associates each group with the hit's existing `matched` fields, and
 * distinguishes NFKC/case normalization collisions from plural stemming.
 */
export function explainQueryNormalizationCollisions(
  query: IndexQuery,
  hit: IndexHit,
): QueryNormalizationCollisionEvidence {
  const queryText = assertQuery(query);
  assertHit(hit);

  const effectiveTokens = extractEffectiveTokens(queryText);
  const groupsByKey = new Map<string, MutableGroup>();
  const keyOrder: string[] = [];

  for (const token of effectiveTokens) {
    const substring = CJK_OR_THAI_RE.test(token.normalized);
    const scoringKey = substring
      ? token.normalized
      : stemPluralS(token.normalized);

    let group = groupsByKey.get(scoringKey);
    if (group === undefined) {
      group = {
        scoringKey,
        scoringWord: token.normalized,
        substring,
        originalSpellings: [],
        spellingsByOriginal: new Map(),
        subgroupsByNormalized: new Map(),
        normalizedForms: [],
        totalOccurrences: 0,
      };
      groupsByKey.set(scoringKey, group);
      keyOrder.push(scoringKey);
    }

    group.totalOccurrences += 1;

    let spelling = group.spellingsByOriginal.get(token.original);
    if (spelling === undefined) {
      spelling = {
        original: token.original,
        occurrences: 0,
        nfkc: token.nfkc,
        normalized: token.normalized,
        changedByNfkc: token.changedByNfkc,
        changedByCase: token.changedByCase,
      };
      group.spellingsByOriginal.set(token.original, spelling);
      group.originalSpellings.push(token.original);
    }
    spelling.occurrences += 1;

    let subgroup = group.subgroupsByNormalized.get(token.normalized);
    if (subgroup === undefined) {
      subgroup = {
        normalized: token.normalized,
        originalSpellings: [],
        totalOccurrences: 0,
        steps: new Set(),
      };
      group.subgroupsByNormalized.set(token.normalized, subgroup);
      group.normalizedForms.push(token.normalized);
    }
    subgroup.totalOccurrences += 1;
    if (!subgroup.originalSpellings.includes(token.original)) {
      subgroup.originalSpellings.push(token.original);
    }
    if (token.changedByNfkc) subgroup.steps.add("nfkc");
    if (token.changedByCase) subgroup.steps.add("case");
  }

  const groups: NormalizationCollisionGroup[] = [];
  const normalizationCollisions: NormalizationCollisionGroup[] = [];
  const stemmingCollisions: NormalizationCollisionGroup[] = [];
  const unmatchedGroups: NormalizationCollisionGroup[] = [];

  for (const key of keyOrder) {
    const raw = groupsByKey.get(key)!;
    const spellings: NormalizationCollisionSpelling[] = [];
    const groupSteps = new Set<NormalizationStep>();

    for (const original of raw.originalSpellings) {
      const spelling = raw.spellingsByOriginal.get(original)!;
      const steps: NormalizationStep[] = [];
      if (spelling.changedByNfkc) {
        steps.push("nfkc");
        groupSteps.add("nfkc");
      }
      if (spelling.changedByCase) {
        steps.push("case");
        groupSteps.add("case");
      }
      const stemmed = !raw.substring && spelling.normalized !== raw.scoringKey;
      spellings.push(
        Object.freeze({
          original: spelling.original,
          occurrences: spelling.occurrences,
          nfkc: spelling.nfkc,
          normalized: spelling.normalized,
          steps: Object.freeze(steps),
          changedByNfkc: spelling.changedByNfkc,
          changedByCase: spelling.changedByCase,
          stemmed,
        }),
      );
    }

    const normalizationGroups: NormalizationSubgroup[] = [];
    let collapsedByNormalization = false;
    for (const normalized of raw.normalizedForms) {
      const subgroup = raw.subgroupsByNormalized.get(normalized)!;
      const hasNormalizationCollision = subgroup.originalSpellings.length > 1;
      if (hasNormalizationCollision) {
        collapsedByNormalization = true;
      }
      const orderedSteps: NormalizationStep[] = [];
      if (subgroup.steps.has("nfkc")) orderedSteps.push("nfkc");
      if (subgroup.steps.has("case")) orderedSteps.push("case");
      normalizationGroups.push(
        Object.freeze({
          normalized,
          originalSpellings: Object.freeze([...subgroup.originalSpellings]),
          totalOccurrences: subgroup.totalOccurrences,
          hasNormalizationCollision,
          steps: Object.freeze(orderedSteps),
        }),
      );
    }

    const collapsedByStemming = raw.normalizedForms.length > 1;
    const collapseReason: CollapseReason =
      collapsedByNormalization && collapsedByStemming
        ? "normalization-and-stemming"
        : collapsedByNormalization
          ? "normalization"
          : collapsedByStemming
            ? "stemming"
            : "none";

    const repeatedOccurrences =
      raw.totalOccurrences - raw.originalSpellings.length;

    const matched: FieldMatch[] = [];
    const matchedFields: FieldMatch["field"][] = [];
    const seenFields = new Set<FieldMatch["field"]>();
    for (const match of hit.matched) {
      if (match.word !== raw.scoringWord) continue;
      matched.push(Object.freeze({ field: match.field, word: match.word }));
      if (!seenFields.has(match.field)) {
        seenFields.add(match.field);
        matchedFields.push(match.field);
      }
    }

    const status = matched.length > 0 ? "matched" : "unmatched";
    const orderedGroupSteps: NormalizationStep[] = [];
    if (groupSteps.has("nfkc")) orderedGroupSteps.push("nfkc");
    if (groupSteps.has("case")) orderedGroupSteps.push("case");

    const frozenGroup: NormalizationCollisionGroup = Object.freeze({
      scoringKey: raw.scoringKey,
      scoringWord: raw.scoringWord,
      substring: raw.substring,
      originalSpellings: Object.freeze([...raw.originalSpellings]),
      spellings: Object.freeze(spellings),
      normalizationGroups: Object.freeze(normalizationGroups),
      normalizedForms: Object.freeze([...raw.normalizedForms]),
      totalOccurrences: raw.totalOccurrences,
      repeatedOccurrences,
      collapsedByNormalization,
      collapsedByStemming,
      collapseReason,
      status,
      matched: Object.freeze(matched),
      matchedFields: Object.freeze(matchedFields),
      explanation: buildExplanation(
        {
          scoringKey: raw.scoringKey,
          scoringWord: raw.scoringWord,
          originalSpellings: raw.originalSpellings,
          normalizedForms: raw.normalizedForms,
          totalOccurrences: raw.totalOccurrences,
          repeatedOccurrences,
          collapsedByNormalization,
          collapsedByStemming,
          collapseReason,
          steps: orderedGroupSteps,
        },
        matchedFields,
      ),
    });

    groups.push(frozenGroup);
    if (collapsedByNormalization) normalizationCollisions.push(frozenGroup);
    if (collapsedByStemming) stemmingCollisions.push(frozenGroup);
    if (status === "unmatched") unmatchedGroups.push(frozenGroup);
  }

  return Object.freeze({
    id: hit.id,
    line: hit.line,
    queryText,
    groups: Object.freeze(groups),
    normalizationCollisions: Object.freeze(normalizationCollisions),
    stemmingCollisions: Object.freeze(stemmingCollisions),
    unmatchedGroups: Object.freeze(unmatchedGroups),
    effectiveTokenCount: effectiveTokens.length,
    scoringWordCount: groups.length,
  });
}

/**
 * Attach optional normalization-collision details to each visible hit in a
 * `searchIndex` result without changing hit ordering, `total`, `nextOffset`,
 * short `line` text, or `hidden` summary.
 */
export function projectNormalizationCollisionDetails(
  query: IndexQuery,
  result: IndexSearchResult,
): QueryNormalizationCollisionResult {
  assertQuery(query);
  assertSearchResult(result);

  const hits = result.hits.map((hit) =>
    Object.freeze({
      id: hit.id,
      line: hit.line,
      matched: Object.freeze(
        hit.matched.map((match) =>
          Object.freeze({ field: match.field, word: match.word }),
        ),
      ),
      normalizationCollisions: explainQueryNormalizationCollisions(query, hit),
    }),
  );

  const out: QueryNormalizationCollisionResult =
    result.nextOffset === undefined
      ? {
          hits: Object.freeze(hits),
          total: result.total,
          hidden: cloneHidden(result.hidden),
        }
      : {
          hits: Object.freeze(hits),
          total: result.total,
          nextOffset: result.nextOffset,
          hidden: cloneHidden(result.hidden),
        };

  return Object.freeze(out);
}
