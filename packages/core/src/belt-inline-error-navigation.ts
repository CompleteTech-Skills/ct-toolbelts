import {
  readBeltWithDiagnosticColumns,
  type LocatedBeltProblem,
} from "./belt-diagnostic-column-locator.ts";
import { orderBeltProblemsBySourceLine } from "./belt-diagnostic-source-order.ts";
import type { Belt, ReadBeltResult } from "./belt-reader.ts";

export type BeltInlineErrorStop = LocatedBeltProblem & {
  position: { kind: "column"; column: number } | { kind: "unresolved" };
};

export type BeltInlineErrorState =
  | {
      ok: true;
      belt: Belt;
      current: null;
      problems: [];
      index: 0;
      total: 0;
    }
  | {
      ok: false;
      current: BeltInlineErrorStop | null;
      problems: BeltInlineErrorStop[];
      index: number;
      total: number;
    };

export type BeltInlineErrorNavigation = {
  state(): BeltInlineErrorState;
  next(): BeltInlineErrorState;
  update(text: string): BeltInlineErrorState;
};

function copyStop(problem: LocatedBeltProblem): BeltInlineErrorStop {
  const base: BeltInlineErrorStop = {
    line: problem.line,
    field: problem.field,
    message: problem.message,
    fix: problem.fix,
    position:
      problem.column === undefined
        ? { kind: "unresolved" }
        : { kind: "column", column: problem.column },
  };
  if (problem.column !== undefined) base.column = problem.column;
  return base;
}

function orderProblems(
  result: Exclude<ReadBeltResult, { ok: true }>,
  located: readonly LocatedBeltProblem[],
): BeltInlineErrorStop[] {
  const grouped = orderBeltProblemsBySourceLine(result);
  return grouped.flatMap((group) =>
    orderBeltInlineErrorStops(
      located.filter((problem) => problem.line === group.line),
    ),
  );
}

/** Order supplied diagnostics without collapsing equal or unresolved places. */
export function orderBeltInlineErrorStops(
  problems: readonly LocatedBeltProblem[],
): BeltInlineErrorStop[] {
  const byLine = new Map<
    number,
    Array<{ problem: LocatedBeltProblem; order: number }>
  >();
  problems.forEach((problem, order) => {
    const entries = byLine.get(problem.line) ?? [];
    entries.push({ problem, order });
    byLine.set(problem.line, entries);
  });
  const ordered: BeltInlineErrorStop[] = [];
  for (const line of [...byLine.keys()].sort((a, b) => a - b)) {
    const entries = byLine.get(line)!;
    entries.sort(
      (a, b) =>
        (a.problem.column ?? Number.MAX_SAFE_INTEGER) -
          (b.problem.column ?? Number.MAX_SAFE_INTEGER) || a.order - b.order,
    );
    for (const entry of entries) ordered.push(copyStop(entry.problem));
  }
  return ordered;
}

/** Navigate every validation problem in source order, retaining unresolved places. */
export function createBeltInlineErrorNavigation(
  initialText: string,
  mode: "local" | "portable",
): BeltInlineErrorNavigation {
  let stops: BeltInlineErrorStop[] = [];
  let belt: Belt | undefined;
  let index = 0;

  function parse(text: string): void {
    const located = readBeltWithDiagnosticColumns(text, mode);
    if (located.ok) {
      belt = located.belt;
      stops = [];
    } else {
      belt = undefined;
      const raw: ReadBeltResult = {
        ok: false,
        problems: located.problems.map(({ line, field, message, fix }) => ({
          line,
          field,
          message,
          fix,
        })),
      };
      stops = orderProblems(raw, located.problems);
    }
    index = 0;
  }

  function state(): BeltInlineErrorState {
    if (belt !== undefined) {
      return {
        ok: true,
        belt,
        current: null,
        problems: [],
        index: 0,
        total: 0,
      };
    }
    return {
      ok: false,
      current: stops[index] === undefined ? null : copyStop(stops[index]!),
      problems: stops.map((stop) => ({
        ...stop,
        position: { ...stop.position },
      })),
      index: stops.length === 0 ? 0 : index + 1,
      total: stops.length,
    };
  }

  parse(initialText);
  return {
    state,
    next() {
      if (stops.length > 0) index = Math.min(index + 1, stops.length - 1);
      return state();
    },
    update(text) {
      parse(text);
      return state();
    },
  };
}
