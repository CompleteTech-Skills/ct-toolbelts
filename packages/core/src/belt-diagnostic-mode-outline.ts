import type { Belt, BeltProblem, ReadBeltResult } from "./belt-reader.ts";
import { readBelt } from "./belt-reader.ts";
import {
  buildBeltDiagnosticOutline,
  formatBeltDiagnosticOutline,
  type BeltDiagnosticGroup,
} from "./belt-diagnostic-outline.ts";
import { compareBeltPortability } from "./belt-portability-diagnostics.ts";

export { buildBeltDiagnosticOutline, formatBeltDiagnosticOutline };

export type BeltDiagnosticMode = "shared" | "local" | "portable";
export type BeltModeProblem = BeltProblem & { mode: BeltDiagnosticMode };
export type BeltModeDiagnosticGroup = Omit<BeltDiagnosticGroup, "problems"> & {
  problems: BeltModeProblem[];
};

export type BeltDiagnosticModeOutline =
  | {
      ok: true;
      belt: Belt;
      groups: [];
      totals: {
        local: 0;
        portable: 0;
        shared: 0;
        localOnly: 0;
        portableOnly: 0;
      };
    }
  | {
      ok: false;
      groups: BeltModeDiagnosticGroup[];
      totals: {
        local: number;
        portable: number;
        shared: number;
        localOnly: number;
        portableOnly: number;
      };
    };

function problemKey(problem: BeltProblem): string {
  return JSON.stringify([
    problem.line,
    problem.field,
    problem.message,
    problem.fix,
  ]);
}

function classifyProblems(
  portability: ReturnType<typeof compareBeltPortability>,
): BeltModeProblem[] {
  if (portability.ok) return [];
  const sharedCounts = new Map<string, number>();
  for (const problem of portability.sharedProblems) {
    const key = problemKey(problem);
    sharedCounts.set(key, (sharedCounts.get(key) ?? 0) + 1);
  }
  const localCounts = new Map<string, number>();
  for (const problem of portability.localOnlyProblems) {
    const key = problemKey(problem);
    localCounts.set(key, (localCounts.get(key) ?? 0) + 1);
  }
  const portableCounts = new Map<string, number>();
  for (const problem of portability.portableOnlyProblems) {
    const key = problemKey(problem);
    portableCounts.set(key, (portableCounts.get(key) ?? 0) + 1);
  }

  const result: BeltModeProblem[] = [];
  for (const [problems, mode, counts] of [
    [portability.sharedProblems, "shared", sharedCounts],
    [portability.localOnlyProblems, "local", localCounts],
    [portability.portableOnlyProblems, "portable", portableCounts],
  ] as const) {
    for (const problem of problems) {
      const remaining = counts.get(problemKey(problem)) ?? 0;
      if (remaining === 0) continue;
      counts.set(problemKey(problem), remaining - 1);
      result.push({ ...problem, mode });
    }
  }
  return result;
}

function totalsFrom(
  local: ReadBeltResult,
  portable: ReadBeltResult,
  portability: ReturnType<typeof compareBeltPortability>,
): BeltDiagnosticModeOutline["totals"] {
  if (portability.ok) {
    return { local: 0, portable: 0, shared: 0, localOnly: 0, portableOnly: 0 };
  }
  const shared = portability.sharedProblems.length;
  const localOnly = portability.localOnlyProblems.length;
  const portableOnly = portability.portableOnlyProblems.length;
  return {
    local: local.ok ? 0 : local.problems.length,
    portable: portable.ok ? 0 : portable.problems.length,
    shared,
    localOnly,
    portableOnly,
  };
}

/** Combine local and portable validation into one ordered repair outline. */
export function buildBeltDiagnosticModeOutline(
  text: string,
): BeltDiagnosticModeOutline {
  const local = readBelt(text, "local");
  const portable = readBelt(text, "portable");
  const portability = compareBeltPortability(text);
  if (local.ok && portable.ok && portability.ok) {
    return {
      ok: true,
      belt: portability.belt,
      groups: [],
      totals: {
        local: 0,
        portable: 0,
        shared: 0,
        localOnly: 0,
        portableOnly: 0,
      },
    };
  }

  const classified = classifyProblems(portability);
  const rawOutline = buildBeltDiagnosticOutline({
    ok: false,
    problems: classified,
  });
  const queues = new Map<string, BeltDiagnosticMode[]>();
  for (const problem of classified) {
    const key = problemKey(problem);
    const queue = queues.get(key) ?? [];
    queue.push(problem.mode);
    queues.set(key, queue);
  }
  const groups = rawOutline.groups.map((group) => ({
    ...group,
    problems: group.problems.map((problem) => {
      const queue = queues.get(problemKey(problem))!;
      return { ...problem, mode: queue.shift()! };
    }),
  }));

  return {
    ok: false,
    groups,
    totals: totalsFrom(local, portable, portability),
  };
}

/** Format diagnostics with explicit local versus sharing repair scope. */
export function formatBeltDiagnosticModeOutline(text: string): string {
  const outline = buildBeltDiagnosticModeOutline(text);
  if (outline.ok) return "No validation problems.";
  if (outline.groups.length === 0) {
    return "Belt validation failed with no reported details.";
  }

  return outline.groups
    .map((group) => {
      const lines = [`${group.label} (first line ${group.firstLine}):`];
      for (const problem of group.problems) {
        const scope =
          problem.mode === "shared"
            ? "local and sharing"
            : problem.mode === "portable"
              ? "sharing"
              : "local";
        lines.push(
          `  - ${scope} | line ${problem.line} | ${problem.field}: ${problem.message}`,
        );
        lines.push(`    fix: ${problem.fix}`);
      }
      return lines.join("\n");
    })
    .join("\n\n");
}
