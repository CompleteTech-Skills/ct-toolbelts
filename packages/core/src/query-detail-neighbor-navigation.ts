import type { IndexEntry } from "./index-entry.ts";
import type { FieldMatch } from "./index-search.ts";
import type { LocalQuerySession } from "./local-query-pages.ts";

export type QueryDetailNeighborDirection = "previous" | "next";

export type QueryDetailNeighborResult =
  | { status: "unavailable"; total: number }
  | { status: "boundary"; ref: string; position: number; total: number }
  | {
      status: "found";
      ref: string;
      position: number;
      total: number;
      details: IndexEntry;
      matched: readonly FieldMatch[];
    };

export type QueryDetailNeighborNavigation = {
  move(
    ref: string,
    direction: QueryDetailNeighborDirection,
  ): QueryDetailNeighborResult;
};

const NAVIGATION_PAGE_SIZE = 50;

/** Navigate the visible, filtered hits held by one local query snapshot. */
export function createQueryDetailNeighborNavigation(
  session: LocalQuerySession,
): QueryDetailNeighborNavigation {
  if (
    session === null ||
    typeof session !== "object" ||
    typeof session.readPage !== "function" ||
    typeof session.details !== "function" ||
    session.result === undefined
  ) {
    throw new TypeError("session must be a local query session");
  }

  const total = session.result.total;

  return {
    move(ref, direction) {
      if (direction !== "previous" && direction !== "next") {
        throw new TypeError('direction must be "previous" or "next"');
      }
      if (typeof ref !== "string" || ref.length === 0) {
        return { status: "unavailable", total };
      }

      let position = -1;
      for (let offset = 0; offset < total; offset += NAVIGATION_PAGE_SIZE) {
        const page = session.readPage({ offset, limit: NAVIGATION_PAGE_SIZE });
        const localIndex = page.hits.findIndex((hit) => hit.id === ref);
        if (localIndex !== -1) {
          position = offset + localIndex;
          break;
        }
      }
      if (position === -1) return { status: "unavailable", total };

      const targetPosition =
        direction === "previous" ? position - 1 : position + 1;
      if (targetPosition < 0 || targetPosition >= total) {
        return { status: "boundary", ref, position: position + 1, total };
      }

      const targetPage = session.readPage({
        offset: targetPosition,
        limit: 1,
      });
      const hit = targetPage.hits[0];
      if (hit === undefined) return { status: "unavailable", total };
      const details = session.details(hit.id);
      if (details === undefined) return { status: "unavailable", total };

      return {
        status: "found",
        ref: hit.id,
        position: targetPosition + 1,
        total,
        details,
        matched: hit.matched.map((match) => ({ ...match })),
      };
    },
  };
}
