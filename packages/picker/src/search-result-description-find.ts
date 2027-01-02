/**
 * Find phrases inside descriptions of already returned search results
 * without losing current picks or triggering any new search or load.
 */

import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

export const DESCRIPTION_FIND_ACTION = "find-in-descriptions";
export const DESCRIPTION_FIND_PREV_ACTION = "find-in-descriptions-prev";
export const DESCRIPTION_FIND_NEXT_ACTION = "find-in-descriptions-next";
export const DESCRIPTION_FIND_RETURN_ACTION = "find-in-descriptions-return";

const DEFAULT_CONTEXT_GRAPHEMES = 24;
const UNSAFE_TEXT =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;
const INVALID_VALUE = Symbol("invalid action value");
const FINAL_SIGMA = /\u03c2/gu;

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

export type DescriptionFindMatch = {
  readonly resultId: string;
  readonly resultIndex: number;
  readonly occurrenceIndex: number;
  readonly occurrenceCount: number;
  readonly resultName: string;
  readonly provider: string | null;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly before: string;
  readonly match: string;
  readonly after: string;
};

export type DescriptionFindState = {
  readonly query: string;
  readonly matches: readonly DescriptionFindMatch[];
  readonly activeMatchIndex: number | null;
  readonly selectedIds: readonly string[];
  readonly droppedMatch: boolean;
  readonly notice: string | null;
};

export type DescriptionFindActionResult =
  | {
      readonly status: "updated";
      readonly state: DescriptionFindState;
      readonly view: PickerView;
    }
  | {
      readonly status: "returned";
      readonly targetResultId: string;
      readonly targetResultIndex: number;
      readonly state: DescriptionFindState;
      readonly view: PickerView;
    }
  | {
      readonly status: "dropped";
      readonly state: DescriptionFindState;
      readonly view: PickerView;
    }
  | {
      readonly status: "unavailable";
      readonly state: DescriptionFindState;
      readonly view: PickerView;
    }
  | {
      readonly status: "invalid";
      readonly state: DescriptionFindState;
      readonly view: PickerView;
    };

type GraphemeEntry = {
  readonly origStart: number;
  readonly origEnd: number;
  readonly lowerStart: number;
  readonly lowerEnd: number;
};

function clean(value: string): string {
  return value.replace(UNSAFE_TEXT, "");
}

function foldForComparison(value: string): string {
  // Start with equivalent input for casing, then compose again because
  // some letters (such as T with diaeresis) compose only in lowercase.
  return value
    .normalize("NFC")
    .toLocaleLowerCase()
    .replace(FINAL_SIGMA, "\u03c3")
    .normalize("NFC");
}

function hasReturnedResults(
  searchState: SearchState,
): searchState is Extract<SearchState, { state: "results" | "offline" }> {
  return searchState.state === "results" || searchState.state === "offline";
}

function selectedIdsOf(searchState: SearchState): readonly string[] {
  if (!hasReturnedResults(searchState) || !searchState.selectedIds) {
    return Object.freeze([]);
  }
  return Object.freeze([...searchState.selectedIds]);
}

function segmentGraphemes(text: string): {
  entries: GraphemeEntry[];
  lowered: string;
} {
  const entries: GraphemeEntry[] = [];
  let lowered = "";
  for (const part of GRAPHEME_SEGMENTER.segment(text)) {
    // Casing and normalization can change UTF-16 length. Record both
    // boundaries as we append the exact text that will be searched.
    const lowerStart = lowered.length;
    lowered += foldForComparison(part.segment);
    entries.push({
      origStart: part.index,
      origEnd: part.index + part.segment.length,
      lowerStart,
      lowerEnd: lowered.length,
    });
  }
  return { entries, lowered };
}

function findSegmentStartingAt(
  entries: readonly GraphemeEntry[],
  lowerOffset: number,
): number {
  let lo = 0;
  let hi = entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const entry = entries[mid];
    if (entry.lowerStart === lowerOffset) return mid;
    if (entry.lowerStart < lowerOffset) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

function findSegmentEndingAt(
  entries: readonly GraphemeEntry[],
  lowerOffset: number,
): number {
  let lo = 0;
  let hi = entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const entry = entries[mid];
    if (entry.lowerEnd === lowerOffset) return mid;
    if (entry.lowerEnd < lowerOffset) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

function matchRowDescription(
  row: ResultRow,
  resultIndex: number,
  needleLower: string,
  contextGraphemes: number,
): DescriptionFindMatch[] {
  const description = row.description;
  if (description === undefined || description.length === 0) return [];

  const { entries, lowered } = segmentGraphemes(description);
  const rawRanges: Array<{ startSeg: number; endSeg: number }> = [];

  let cursor = 0;
  while (cursor <= lowered.length - needleLower.length) {
    const found = lowered.indexOf(needleLower, cursor);
    if (found === -1) break;
    const endPos = found + needleLower.length;
    const startSeg = findSegmentStartingAt(entries, found);
    const endSegInclusive = findSegmentEndingAt(entries, endPos);
    if (startSeg !== -1 && endSegInclusive !== -1) {
      rawRanges.push({ startSeg, endSeg: endSegInclusive + 1 });
      cursor = endPos;
    } else {
      cursor = found + 1;
    }
  }

  const total = rawRanges.length;
  return rawRanges.map((range, occurrenceIndex) => {
    const contextStart = Math.max(0, range.startSeg - contextGraphemes);
    const contextEnd = Math.min(
      entries.length,
      range.endSeg + contextGraphemes,
    );
    const startOffset = entries[range.startSeg].origStart;
    const endOffset = entries[range.endSeg - 1].origEnd;
    const beforeStart = entries[contextStart].origStart;
    const afterEnd = entries[contextEnd - 1].origEnd;

    const beforePrefix = contextStart > 0 ? "…" : "";
    const afterSuffix = contextEnd < entries.length ? "…" : "";

    return Object.freeze({
      resultId: row.id,
      resultIndex,
      occurrenceIndex,
      occurrenceCount: total,
      resultName: row.name,
      provider: row.provider,
      startOffset,
      endOffset,
      before: `${beforePrefix}${description.slice(beforeStart, startOffset)}`,
      match: description.slice(startOffset, endOffset),
      after: `${description.slice(endOffset, afterEnd)}${afterSuffix}`,
    });
  });
}

function singleValue(
  values: ActionValues,
  key: string,
): string | null | typeof INVALID_VALUE {
  if (!Object.hasOwn(values, key)) return null;
  const entries = values[key];
  if (
    !Array.isArray(entries) ||
    entries.length !== 1 ||
    typeof entries[0] !== "string"
  ) {
    return INVALID_VALUE;
  }
  return entries[0];
}

function buildMatches(
  searchState: SearchState,
  query: string,
  contextGraphemes: number,
): readonly DescriptionFindMatch[] {
  if (!hasReturnedResults(searchState) || query.length === 0) {
    return Object.freeze([]);
  }
  const needleLower = foldForComparison(query);
  const matches: DescriptionFindMatch[] = [];
  for (let i = 0; i < searchState.rows.length; i++) {
    const row = searchState.rows[i];
    matches.push(...matchRowDescription(row, i, needleLower, contextGraphemes));
  }
  return Object.freeze(matches);
}

/** Create an empty local description-find state for the current search results. */
export function createDescriptionFindState(
  searchState: SearchState,
): DescriptionFindState {
  return Object.freeze({
    query: "",
    matches: Object.freeze([]),
    activeMatchIndex: null,
    selectedIds: selectedIdsOf(searchState),
    droppedMatch: false,
    notice: null,
  });
}

/** Find case-insensitive, canonically equivalent phrases in returned descriptions. */
export function findInResultDescriptions(
  searchState: SearchState,
  query: string,
  options?: { readonly contextGraphemes?: number },
): DescriptionFindState {
  const normalized = query.trim();
  const selectedIds = selectedIdsOf(searchState);
  if (normalized.length === 0 || !hasReturnedResults(searchState)) {
    return Object.freeze({
      query: normalized,
      matches: Object.freeze([]),
      activeMatchIndex: null,
      selectedIds,
      droppedMatch: false,
      notice: null,
    });
  }

  const contextGraphemes = Math.max(
    1,
    options?.contextGraphemes ?? DEFAULT_CONTEXT_GRAPHEMES,
  );
  const matches = buildMatches(searchState, normalized, contextGraphemes);
  return Object.freeze({
    query: normalized,
    matches,
    activeMatchIndex: matches.length === 0 ? null : 0,
    selectedIds,
    droppedMatch: false,
    notice: null,
  });
}

/** Move to the previous or next match without changing picks or triggering a search. */
export function stepDescriptionMatch(
  state: DescriptionFindState,
  delta: -1 | 1,
): DescriptionFindState {
  if (state.matches.length === 0 || state.activeMatchIndex === null) {
    return state;
  }
  const nextIndex = Math.max(
    0,
    Math.min(state.matches.length - 1, state.activeMatchIndex + delta),
  );
  if (nextIndex === state.activeMatchIndex) {
    return state;
  }
  return Object.freeze({
    ...state,
    activeMatchIndex: nextIndex,
    droppedMatch: false,
    notice: null,
  });
}

/**
 * Re-evaluate the active phrase against a refreshed SearchState.
 * Keeps the active match when still present; otherwise flags it as dropped.
 */
export function refreshDescriptionFind(
  previous: DescriptionFindState,
  nextSearchState: SearchState,
  options?: { readonly contextGraphemes?: number },
): DescriptionFindState {
  const selectedIds = selectedIdsOf(nextSearchState);
  if (previous.query.length === 0) {
    return Object.freeze({
      query: "",
      matches: Object.freeze([]),
      activeMatchIndex: null,
      selectedIds,
      droppedMatch: false,
      notice: null,
    });
  }

  const contextGraphemes = Math.max(
    1,
    options?.contextGraphemes ?? DEFAULT_CONTEXT_GRAPHEMES,
  );
  const matches = buildMatches(
    nextSearchState,
    previous.query,
    contextGraphemes,
  );
  const priorActive =
    previous.activeMatchIndex === null
      ? null
      : (previous.matches[previous.activeMatchIndex] ?? null);

  if (priorActive === null) {
    return Object.freeze({
      query: previous.query,
      matches,
      activeMatchIndex: matches.length === 0 ? null : 0,
      selectedIds,
      droppedMatch: false,
      notice: null,
    });
  }

  // Only the Unicode representation of the match may change on refresh.
  const preservedIndex = matches.findIndex(
    (entry) =>
      entry.resultId === priorActive.resultId &&
      entry.occurrenceIndex === priorActive.occurrenceIndex &&
      entry.match.normalize("NFC") === priorActive.match.normalize("NFC"),
  );

  if (preservedIndex !== -1) {
    return Object.freeze({
      query: previous.query,
      matches,
      activeMatchIndex: preservedIndex,
      selectedIds,
      droppedMatch: false,
      notice: null,
    });
  }

  return Object.freeze({
    query: previous.query,
    matches,
    activeMatchIndex: matches.length === 0 ? null : 0,
    selectedIds,
    droppedMatch: true,
    notice:
      "The previous match is no longer in the returned results after refresh.",
  });
}

function renderFindSection(
  searchState: SearchState,
  state: DescriptionFindState,
): ViewNode {
  const children: ViewNode[] = [
    el("h2", {}, "Find in descriptions"),
    actionForm(
      DESCRIPTION_FIND_ACTION,
      {},
      el(
        "label",
        { for: "description-find-query" },
        "Phrase in returned descriptions",
      ),
      el("input", {
        id: "description-find-query",
        type: "search",
        name: "query",
        value: clean(state.query),
        maxlength: "200",
      }),
      el("button", { type: "submit", id: "description-find-submit" }, "Find"),
    ),
  ];

  if (state.notice !== null && state.notice.length > 0) {
    children.push(
      el("p", { class: "notice", role: "status" }, clean(state.notice)),
    );
  }

  if (!hasReturnedResults(searchState)) {
    children.push(
      el("p", {}, "No returned results are available to search locally."),
    );
    return el("section", { "aria-label": "Find in descriptions" }, ...children);
  }

  if (state.query.length === 0) {
    return el("section", { "aria-label": "Find in descriptions" }, ...children);
  }

  const total = state.matches.length;
  const activeIndex = state.activeMatchIndex;
  const active =
    activeIndex === null ? null : (state.matches[activeIndex] ?? null);

  if (active === null || activeIndex === null) {
    children.push(
      el("p", {}, "No description matches for ", "“", clean(state.query), "”."),
    );
    return el("section", { "aria-label": "Find in descriptions" }, ...children);
  }

  const positionSummary =
    active.occurrenceCount > 1
      ? `Match ${activeIndex + 1} of ${total} (result ${active.resultIndex + 1} of ${searchState.rows.length}, match ${active.occurrenceIndex + 1} of ${active.occurrenceCount} in this description)`
      : `Match ${activeIndex + 1} of ${total} (result ${active.resultIndex + 1} of ${searchState.rows.length})`;

  children.push(el("p", {}, positionSummary));
  children.push(
    el(
      "div",
      {
        id: `description-find-match-${active.resultIndex}-${active.occurrenceIndex}`,
        "data-return-result-id": active.resultId,
      },
      el(
        "p",
        { "data-description-snippet": "true" },
        clean(active.before),
        el("strong", {}, clean(active.match)),
        clean(active.after),
      ),
      el(
        "dl",
        {},
        el("dt", {}, "Result"),
        el("dd", {}, clean(active.resultName)),
        el("dt", {}, "Provider"),
        el(
          "dd",
          {},
          active.provider === null
            ? "Provider not known"
            : clean(active.provider),
        ),
        el("dt", {}, "Result ID"),
        el("dd", {}, el("code", {}, clean(active.resultId))),
      ),
      actionForm(
        DESCRIPTION_FIND_RETURN_ACTION,
        {
          resultId: active.resultId,
          query: state.query,
        },
        el(
          "button",
          { type: "submit", id: "description-find-return" },
          "Return to result",
        ),
      ),
    ),
  );

  const navControls: ViewNode[] = [];
  if (activeIndex > 0) {
    navControls.push(
      actionForm(
        DESCRIPTION_FIND_PREV_ACTION,
        { query: state.query },
        el(
          "button",
          { type: "submit", id: "description-find-prev" },
          "Previous match",
        ),
      ),
    );
  }
  if (activeIndex < total - 1) {
    navControls.push(
      actionForm(
        DESCRIPTION_FIND_NEXT_ACTION,
        { query: state.query },
        el(
          "button",
          { type: "submit", id: "description-find-next" },
          "Next match",
        ),
      ),
    );
  }
  if (navControls.length > 0) {
    children.push(el("div", {}, ...navControls));
  }

  return el("section", { "aria-label": "Find in descriptions" }, ...children);
}

/**
 * Render the local description-find controls above the unchanged searchView body,
 * preserving original source order, skipped-source explanations, and selected IDs.
 */
export function searchResultDescriptionFindView(
  searchState: SearchState,
  state: DescriptionFindState,
): PickerView {
  const baseView = searchView(searchState);
  const findSection = renderFindSection(searchState, state);

  let announcement: string | null = baseView.announcement;
  if (state.notice !== null && state.notice.length > 0) {
    announcement = state.notice;
  } else if (state.query.length > 0 && hasReturnedResults(searchState)) {
    if (state.activeMatchIndex === null || state.matches.length === 0) {
      announcement = `No description matches for ${clean(state.query)}.`;
    } else {
      const active = state.matches[state.activeMatchIndex];
      announcement = `Match ${state.activeMatchIndex + 1} of ${state.matches.length} in ${clean(active.resultName)}.`;
    }
  }

  return {
    title: baseView.title,
    body: [findSection, ...baseView.body],
    announcement,
  };
}

/** Handle local find, next, previous, and return actions without searching or loading. */
export function readDescriptionFindAction(
  values: ActionValues,
  state: DescriptionFindState,
  searchState: SearchState,
  options?: { readonly contextGraphemes?: number },
): DescriptionFindActionResult {
  if (!hasReturnedResults(searchState)) {
    const unavailable = Object.freeze({
      ...createDescriptionFindState(searchState),
      notice: "No returned results are available to search locally.",
    });
    return {
      status: "unavailable",
      state: unavailable,
      view: searchResultDescriptionFindView(searchState, unavailable),
    };
  }

  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const invalidState = Object.freeze({
      ...state,
      selectedIds: selectedIdsOf(searchState),
      notice: "The submitted action is not valid.",
    });
    return {
      status: "invalid",
      state: invalidState,
      view: searchResultDescriptionFindView(searchState, invalidState),
    };
  }

  const action = singleValue(values, "action");
  if (action === INVALID_VALUE || action === null) {
    const invalidState = Object.freeze({
      ...state,
      selectedIds: selectedIdsOf(searchState),
      notice: "The submitted action is not valid.",
    });
    return {
      status: "invalid",
      state: invalidState,
      view: searchResultDescriptionFindView(searchState, invalidState),
    };
  }

  if (action === DESCRIPTION_FIND_ACTION) {
    const query = singleValue(values, "query");
    if (query === INVALID_VALUE) {
      const invalidState = Object.freeze({
        ...state,
        selectedIds: selectedIdsOf(searchState),
        notice: "The description find phrase is not valid.",
      });
      return {
        status: "invalid",
        state: invalidState,
        view: searchResultDescriptionFindView(searchState, invalidState),
      };
    }
    const next = findInResultDescriptions(searchState, query ?? "", options);
    return {
      status: "updated",
      state: next,
      view: searchResultDescriptionFindView(searchState, next),
    };
  }

  if (
    action === DESCRIPTION_FIND_PREV_ACTION ||
    action === DESCRIPTION_FIND_NEXT_ACTION
  ) {
    const delta: -1 | 1 = action === DESCRIPTION_FIND_NEXT_ACTION ? 1 : -1;
    const synced = refreshDescriptionFind(state, searchState, options);
    if (synced.droppedMatch) {
      return {
        status: "dropped",
        state: synced,
        view: searchResultDescriptionFindView(searchState, synced),
      };
    }
    const next = stepDescriptionMatch(synced, delta);
    return {
      status: "updated",
      state: next,
      view: searchResultDescriptionFindView(searchState, next),
    };
  }

  if (action === DESCRIPTION_FIND_RETURN_ACTION) {
    const resultId = singleValue(values, "resultId");
    if (resultId === INVALID_VALUE || resultId === null || resultId === "") {
      const invalidState = Object.freeze({
        ...state,
        selectedIds: selectedIdsOf(searchState),
        notice: "The return target is not valid.",
      });
      return {
        status: "invalid",
        state: invalidState,
        view: searchResultDescriptionFindView(searchState, invalidState),
      };
    }
    const targetResultIndex = searchState.rows.findIndex(
      (row) => row.id === resultId,
    );
    if (targetResultIndex === -1) {
      const refreshed = refreshDescriptionFind(state, searchState, options);
      const droppedState = Object.freeze({
        ...refreshed,
        droppedMatch: true,
        notice:
          "The previous match is no longer in the returned results after refresh.",
      });
      return {
        status: "dropped",
        state: droppedState,
        view: searchResultDescriptionFindView(searchState, droppedState),
      };
    }
    const synced = refreshDescriptionFind(state, searchState, options);
    if (synced.droppedMatch) {
      return {
        status: "dropped",
        state: synced,
        view: searchResultDescriptionFindView(searchState, synced),
      };
    }
    return {
      status: "returned",
      targetResultId: resultId,
      targetResultIndex,
      state: synced,
      view: searchResultDescriptionFindView(searchState, synced),
    };
  }

  const invalidState = Object.freeze({
    ...state,
    selectedIds: selectedIdsOf(searchState),
    notice: "The submitted action is not valid.",
  });
  return {
    status: "invalid",
    state: invalidState,
    view: searchResultDescriptionFindView(searchState, invalidState),
  };
}
