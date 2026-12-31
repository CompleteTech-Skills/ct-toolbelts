import type { IndexEntry } from "./index-entry.ts";
import type { FieldMatch, IndexHit } from "./index-search.ts";
import type { LocalQuerySession } from "./local-query-pages.ts";

export type QueryNextFieldMatchDirection = "previous" | "next";
export type QueryNextFieldMatchField = FieldMatch["field"];

export type QueryNextFieldMatchResult =
  | { status: "unavailable"; total: number; matchTotal: number }
  | {
      status: "no-further-match";
      ref: string;
      direction: QueryNextFieldMatchDirection;
      position: number;
      total: number;
      matchPosition: number;
      matchTotal: number;
    }
  | {
      status: "found";
      ref: string;
      position: number;
      total: number;
      matchPosition: number;
      matchTotal: number;
      details: IndexEntry;
      matched: readonly FieldMatch[];
    };

export type QueryNextFieldMatchNavigation = {
  move(
    ref: string,
    direction: QueryNextFieldMatchDirection,
  ): QueryNextFieldMatchResult;
};

const DEFAULT_PAGE_SIZE = 5;

function isMatchingHit(
  hit: IndexHit,
  field: QueryNextFieldMatchField,
  word: string,
): boolean {
  const wanted = word.normalize("NFKC").toLowerCase();
  return hit.matched.some(
    (match) =>
      match.field === field &&
      match.word.normalize("NFKC").toLowerCase() === wanted,
  );
}

/** Navigate visible hits whose session evidence contains one field and word. */
export function createQueryNextFieldMatch(
  session: LocalQuerySession,
  field: QueryNextFieldMatchField,
  word: string,
): QueryNextFieldMatchNavigation {
  if (
    session === null ||
    typeof session !== "object" ||
    typeof session.readPage !== "function" ||
    typeof session.details !== "function" ||
    session.result === undefined
  ) {
    throw new TypeError("session must be a local query session");
  }
  if (
    typeof field !== "string" ||
    typeof word !== "string" ||
    word.length === 0
  ) {
    throw new TypeError("field and word must be non-empty strings");
  }

  const total = session.result.total;
  const pageSize = session.result.hits.length || DEFAULT_PAGE_SIZE;
  const matches: { hit: IndexHit; position: number }[] = [];
  for (let offset = 0; offset < total; offset += pageSize) {
    const page = session.readPage({ offset, limit: pageSize });
    page.hits.forEach((hit, localIndex) => {
      if (isMatchingHit(hit, field, word)) {
        matches.push({ hit, position: offset + localIndex + 1 });
      }
    });
  }

  return {
    move(ref, direction) {
      if (direction !== "previous" && direction !== "next") {
        throw new TypeError('direction must be "previous" or "next"');
      }
      if (typeof ref !== "string" || ref.length === 0) {
        return { status: "unavailable", total, matchTotal: matches.length };
      }
      const currentIndex = matches.findIndex(({ hit }) => hit.id === ref);
      if (currentIndex === -1) {
        return { status: "unavailable", total, matchTotal: matches.length };
      }

      const targetIndex = currentIndex + (direction === "next" ? 1 : -1);
      const current = matches[currentIndex];
      if (targetIndex < 0 || targetIndex >= matches.length) {
        return {
          status: "no-further-match",
          ref,
          direction,
          position: current.position,
          total,
          matchPosition: currentIndex + 1,
          matchTotal: matches.length,
        };
      }

      const target = matches[targetIndex];
      const details = session.details(target.hit.id);
      if (details === undefined) {
        return { status: "unavailable", total, matchTotal: matches.length };
      }
      return {
        status: "found",
        ref: target.hit.id,
        position: target.position,
        total,
        matchPosition: targetIndex + 1,
        matchTotal: matches.length,
        details,
        matched: target.hit.matched.map((match) => ({ ...match })),
      };
    },
  };
}
