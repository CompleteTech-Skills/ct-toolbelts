import type { IndexEntry } from "./index-entry.ts";
import type { FieldMatch, RankedEvidence } from "./index-search.ts";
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

/** Navigate visible hits whose session evidence contains one field and word. */
export function createQueryNextFieldMatch(
  session: LocalQuerySession,
  field: QueryNextFieldMatchField,
  word: string,
): QueryNextFieldMatchNavigation {
  if (
    session === null ||
    typeof session !== "object" ||
    typeof session.rankedEvidence !== "function" ||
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

  const evidence = session.rankedEvidence();
  const total = evidence.length;
  const wanted = word.normalize("NFKC").toLowerCase();
  const matches: { hit: RankedEvidence; position: number }[] = [];
  evidence.forEach((hit, index) => {
    if (
      hit.matched.some(
        (match) =>
          match.field === field &&
          match.word.normalize("NFKC").toLowerCase() === wanted,
      )
    ) {
      matches.push({ hit, position: index + 1 });
    }
  });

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
