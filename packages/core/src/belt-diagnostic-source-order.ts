import type { BeltProblem, ReadBeltResult } from "./belt-reader.ts";

export type BeltDiagnosticSourceOrderProblem = BeltProblem & {
  documentWide: boolean;
};

export type BeltDiagnosticSourceOrderGroup = {
  line: number;
  problems: BeltDiagnosticSourceOrderProblem[];
};

/**
 * Group failed belt validation problems by physical source line. Problems on
 * each line retain the order supplied by readBelt, and document-wide problems
 * (those reported at "$" rather than a field path) are marked explicitly.
 */
export function orderBeltProblemsBySourceLine(
  result: ReadBeltResult,
): BeltDiagnosticSourceOrderGroup[] {
  if (result.ok) return [];

  const groups = new Map<number, BeltDiagnosticSourceOrderProblem[]>();
  for (const problem of result.problems) {
    const group = groups.get(problem.line) ?? [];
    group.push({
      line: problem.line,
      field: problem.field,
      message: problem.message,
      fix: problem.fix,
      documentWide: problem.field === "$",
    });
    groups.set(problem.line, group);
  }

  return [...groups]
    .sort(([left], [right]) => left - right)
    .map(([line, problems]) => ({ line, problems }));
}
