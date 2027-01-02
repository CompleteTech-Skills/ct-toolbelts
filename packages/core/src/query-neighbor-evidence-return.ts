import type { FieldOrigin, IndexEntry } from "./index-entry.ts";
import type { FieldMatch, IndexHit, IndexQuery } from "./index-search.ts";
import type { LocalIndex } from "./local-index.ts";
import {
  startLocalQuery,
  type LocalQuerySession,
} from "./local-query-pages.ts";
import {
  createQueryDetailNeighborNavigation,
  type QueryDetailNeighborDirection,
  type QueryDetailNeighborNavigation,
} from "./query-detail-neighbor-navigation.ts";
import { locateQueryMatches } from "./query-match-locations.ts";

export type MatchEvidenceOccurrence = {
  occurrenceIndex: number;
  field: FieldMatch["field"];
  word: string;
  locationIndex: number;
  value: string;
  origin?: FieldOrigin;
};

export type MatchEvidenceView = {
  ref: string;
  occurrences: readonly MatchEvidenceOccurrence[];
  occurrenceIndex?: number;
  occurrence?: MatchEvidenceOccurrence;
};

export type InspectEvidenceResult =
  | { status: "unavailable"; total: number }
  | {
      status: "found";
      ref: string;
      position: number;
      total: number;
      details: IndexEntry;
      matched: readonly FieldMatch[];
      evidence: MatchEvidenceView;
    };

export type NeighborEvidenceResult =
  | { status: "unavailable"; total: number }
  | { status: "boundary"; ref: string; position: number; total: number }
  | {
      status: "found";
      ref: string;
      position: number;
      total: number;
      details: IndexEntry;
      matched: readonly FieldMatch[];
      evidence: MatchEvidenceView;
    };

export type MoveEvidenceResult =
  | { status: "unavailable"; total: number }
  | { status: "empty"; ref: string }
  | {
      status: "boundary";
      ref: string;
      occurrenceIndex: number;
      occurrenceCount: number;
      occurrence: MatchEvidenceOccurrence;
    }
  | {
      status: "found";
      ref: string;
      occurrenceIndex: number;
      occurrenceCount: number;
      occurrence: MatchEvidenceOccurrence;
    };

export type QueryNeighborEvidenceReturn = {
  readonly session: LocalQuerySession;
  openQuery(query: IndexQuery): LocalQuerySession;
  inspect(ref: string): InspectEvidenceResult;
  move(
    ref: string,
    direction: QueryDetailNeighborDirection,
  ): NeighborEvidenceResult;
  moveEvidence(
    ref: string,
    direction: QueryDetailNeighborDirection,
  ): MoveEvidenceResult;
  selectOccurrence(ref: string, occurrenceIndex: number): MoveEvidenceResult;
  savedOccurrenceIndex(ref: string): number | undefined;
};

const LOOKUP_PAGE_SIZE = 50;

function cloneQuery(query: IndexQuery): IndexQuery {
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("query must be an object");
  }
  const cloned: IndexQuery = {};
  if (query.text !== undefined) cloned.text = query.text;
  if (query.limit !== undefined) cloned.limit = query.limit;
  if (query.offset !== undefined) cloned.offset = query.offset;
  if (query.filters !== undefined) {
    if (
      query.filters === null ||
      typeof query.filters !== "object" ||
      Array.isArray(query.filters)
    ) {
      throw new TypeError("query.filters must be an object");
    }
    cloned.filters = { ...query.filters };
  }
  return cloned;
}

function findHit(
  session: LocalQuerySession,
  ref: string,
): { hit: IndexHit; position: number } | undefined {
  if (typeof ref !== "string" || ref.length === 0) return undefined;
  const total = session.result.total;
  for (let offset = 0; offset < total; offset += LOOKUP_PAGE_SIZE) {
    const page = session.readPage({ offset, limit: LOOKUP_PAGE_SIZE });
    const localIndex = page.hits.findIndex((hit) => hit.id === ref);
    if (localIndex !== -1) {
      return {
        hit: page.hits[localIndex],
        position: offset + localIndex + 1,
      };
    }
  }
  return undefined;
}

function flattenOccurrences(
  hit: IndexHit,
  details: IndexEntry,
  query: IndexQuery,
): MatchEvidenceOccurrence[] {
  const located = locateQueryMatches(hit, details, query);
  const occurrences: MatchEvidenceOccurrence[] = [];
  for (const fieldMatch of located.matches) {
    for (const location of fieldMatch.locations) {
      const origin = location.origin ?? fieldMatch.origin;
      const item: MatchEvidenceOccurrence = {
        occurrenceIndex: occurrences.length,
        field: fieldMatch.field,
        word: fieldMatch.word,
        locationIndex: location.index,
        value: location.value,
      };
      if (origin !== undefined) {
        item.origin = origin;
      }
      occurrences.push(item);
    }
  }
  return occurrences;
}

function buildEvidenceView(
  ref: string,
  occurrences: readonly MatchEvidenceOccurrence[],
  savedIndex: number | undefined,
): MatchEvidenceView {
  if (occurrences.length === 0) {
    return { ref, occurrences };
  }
  const index =
    savedIndex !== undefined &&
    savedIndex >= 0 &&
    savedIndex < occurrences.length
      ? savedIndex
      : 0;
  return {
    ref,
    occurrences,
    occurrenceIndex: index,
    occurrence: occurrences[index],
  };
}

/**
 * Connects local query neighbor navigation to on-demand match locations so a
 * reader can move between visible results and return to the exact word
 * occurrence previously inspected for each result in the active snapshot.
 */
export function createQueryNeighborEvidenceReturn(
  index: Pick<LocalIndex, "all">,
  initialQuery: IndexQuery,
): QueryNeighborEvidenceReturn {
  if (
    index === null ||
    typeof index !== "object" ||
    typeof index.all !== "function"
  ) {
    throw new TypeError("index must provide an all() method");
  }

  let activeQuery: IndexQuery = cloneQuery(initialQuery);
  let session: LocalQuerySession = startLocalQuery(index, activeQuery);
  let navigation: QueryDetailNeighborNavigation =
    createQueryDetailNeighborNavigation(session);
  const savedPositions = new Map<string, number>();

  function loadEvidence(
    ref: string,
    hit: IndexHit,
    details: IndexEntry,
  ): MatchEvidenceView {
    const occurrences = flattenOccurrences(hit, details, activeQuery);
    return buildEvidenceView(ref, occurrences, savedPositions.get(ref));
  }

  function openQuery(query: IndexQuery): LocalQuerySession {
    const nextQuery = cloneQuery(query);
    const nextSession = startLocalQuery(index, nextQuery);
    activeQuery = nextQuery;
    session = nextSession;
    navigation = createQueryDetailNeighborNavigation(nextSession);
    savedPositions.clear();
    return nextSession;
  }

  function inspect(ref: string): InspectEvidenceResult {
    const total = session.result.total;
    const found = findHit(session, ref);
    if (found === undefined) {
      return { status: "unavailable", total };
    }
    const details = session.details(found.hit.id);
    if (details === undefined) {
      return { status: "unavailable", total };
    }
    return {
      status: "found",
      ref: found.hit.id,
      position: found.position,
      total,
      details,
      matched: found.hit.matched.map((match) => ({ ...match })),
      evidence: loadEvidence(found.hit.id, found.hit, details),
    };
  }

  function move(
    ref: string,
    direction: QueryDetailNeighborDirection,
  ): NeighborEvidenceResult {
    const result = navigation.move(ref, direction);
    if (result.status !== "found") {
      return result;
    }
    const evidence = loadEvidence(
      result.ref,
      { id: result.ref, line: "", matched: [...result.matched] },
      result.details,
    );
    return {
      ...result,
      evidence,
    };
  }

  function moveEvidence(
    ref: string,
    direction: QueryDetailNeighborDirection,
  ): MoveEvidenceResult {
    if (direction !== "previous" && direction !== "next") {
      throw new TypeError('direction must be "previous" or "next"');
    }
    const total = session.result.total;
    const found = findHit(session, ref);
    if (found === undefined) {
      return { status: "unavailable", total };
    }
    const details = session.details(found.hit.id);
    if (details === undefined) {
      return { status: "unavailable", total };
    }
    const occurrences = flattenOccurrences(found.hit, details, activeQuery);
    if (occurrences.length === 0) {
      return { status: "empty", ref: found.hit.id };
    }

    const current = savedPositions.get(found.hit.id);
    const currentIndex =
      current !== undefined && current >= 0 && current < occurrences.length
        ? current
        : 0;
    const targetIndex =
      direction === "previous" ? currentIndex - 1 : currentIndex + 1;

    if (targetIndex < 0 || targetIndex >= occurrences.length) {
      return {
        status: "boundary",
        ref: found.hit.id,
        occurrenceIndex: currentIndex,
        occurrenceCount: occurrences.length,
        occurrence: occurrences[currentIndex],
      };
    }

    savedPositions.set(found.hit.id, targetIndex);
    return {
      status: "found",
      ref: found.hit.id,
      occurrenceIndex: targetIndex,
      occurrenceCount: occurrences.length,
      occurrence: occurrences[targetIndex],
    };
  }

  function selectOccurrence(
    ref: string,
    occurrenceIndex: number,
  ): MoveEvidenceResult {
    if (!Number.isInteger(occurrenceIndex) || occurrenceIndex < 0) {
      throw new RangeError("occurrenceIndex must be a non-negative integer");
    }
    const total = session.result.total;
    const found = findHit(session, ref);
    if (found === undefined) {
      return { status: "unavailable", total };
    }
    const details = session.details(found.hit.id);
    if (details === undefined) {
      return { status: "unavailable", total };
    }
    const occurrences = flattenOccurrences(found.hit, details, activeQuery);
    if (occurrences.length === 0) {
      return { status: "empty", ref: found.hit.id };
    }
    if (occurrenceIndex >= occurrences.length) {
      return { status: "unavailable", total: occurrences.length };
    }

    savedPositions.set(found.hit.id, occurrenceIndex);
    return {
      status: "found",
      ref: found.hit.id,
      occurrenceIndex,
      occurrenceCount: occurrences.length,
      occurrence: occurrences[occurrenceIndex],
    };
  }

  return {
    get session() {
      return session;
    },
    openQuery,
    inspect,
    move,
    moveEvidence,
    selectOccurrence,
    savedOccurrenceIndex(ref: string): number | undefined {
      return savedPositions.get(ref);
    },
  };
}
