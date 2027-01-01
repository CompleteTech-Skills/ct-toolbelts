import { readBelt, type Belt, type BeltProblem } from "./belt-reader.ts";

export type BeltPortabilityDiagnostics =
  | {
      ok: true;
      belt: Belt;
      sharedProblems: [];
      localOnlyProblems: [];
      portableOnlyProblems: [];
    }
  | {
      ok: false;
      sharedProblems: BeltProblem[];
      localOnlyProblems: BeltProblem[];
      portableOnlyProblems: BeltProblem[];
    };

function problemKey(problem: BeltProblem): string {
  return JSON.stringify([
    problem.line,
    problem.field,
    problem.message,
    problem.fix,
  ]);
}

/** Compare a belt's local and portable validation without returning a partial belt. */
export function compareBeltPortability(
  text: string,
): BeltPortabilityDiagnostics {
  const local = readBelt(text, "local");
  const portable = readBelt(text, "portable");
  if (local.ok && portable.ok) {
    return {
      ok: true,
      belt: portable.belt,
      sharedProblems: [],
      localOnlyProblems: [],
      portableOnlyProblems: [],
    };
  }

  const localProblems = local.ok ? [] : local.problems;
  const portableProblems = portable.ok ? [] : portable.problems;
  const portableCounts = new Map<string, number>();
  for (const problem of portableProblems) {
    const key = problemKey(problem);
    portableCounts.set(key, (portableCounts.get(key) ?? 0) + 1);
  }

  const sharedProblems: BeltProblem[] = [];
  const localOnlyProblems: BeltProblem[] = [];
  for (const problem of localProblems) {
    const key = problemKey(problem);
    const remaining = portableCounts.get(key) ?? 0;
    if (remaining > 0) {
      sharedProblems.push(problem);
      portableCounts.set(key, remaining - 1);
    } else {
      localOnlyProblems.push(problem);
    }
  }

  const sharedCounts = new Map<string, number>();
  for (const problem of sharedProblems) {
    const key = problemKey(problem);
    sharedCounts.set(key, (sharedCounts.get(key) ?? 0) + 1);
  }
  const portableOnlyProblems: BeltProblem[] = [];
  for (const problem of portableProblems) {
    const key = problemKey(problem);
    const remaining = sharedCounts.get(key) ?? 0;
    if (remaining > 0) sharedCounts.set(key, remaining - 1);
    else portableOnlyProblems.push(problem);
  }

  return {
    ok: false,
    sharedProblems,
    localOnlyProblems,
    portableOnlyProblems,
  };
}
