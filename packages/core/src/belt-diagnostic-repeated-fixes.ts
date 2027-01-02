import type { BeltProblem } from "./belt-reader.ts";

export type BeltDiagnosticLocation = {
  line: number;
  field: string;
  entry: string;
};

export type BeltDiagnosticGroup = {
  fieldShape: string;
  message: string;
  fix: string;
  diagnosticCount: number;
  affectedEntryCount: number;
  affectedEntries: string[];
  locations: BeltDiagnosticLocation[];
  problems: BeltProblem[];
};

export type BeltRepeatedFixSummary = {
  diagnosticCount: number;
  affectedEntryCount: number;
  groups: BeltDiagnosticGroup[];
};

function analyzeFieldPath(field: string): {
  fieldShape: string;
  entry: string;
} {
  let shape = "";
  let lastIndexEnd = -1;
  let inQuotes = false;
  let i = 0;

  while (i < field.length) {
    const ch = field[i];
    if (inQuotes) {
      if (ch === "\\" && i + 1 < field.length) {
        shape += field.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === '"') {
        inQuotes = false;
      }
      shape += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      shape += ch;
      i += 1;
      continue;
    }

    if (ch === "[") {
      let j = i + 1;
      while (j < field.length && field[j] >= "0" && field[j] <= "9") {
        j += 1;
      }
      if (j > i + 1 && j < field.length && field[j] === "]") {
        shape += "[]";
        lastIndexEnd = j + 1;
        i = j + 1;
        continue;
      }
    }

    shape += ch;
    i += 1;
  }

  return {
    fieldShape: shape,
    entry: lastIndexEnd >= 0 ? field.slice(0, lastIndexEnd) : "$",
  };
}

function groupKey(fieldShape: string, message: string, fix: string): string {
  return JSON.stringify([fieldShape, message, fix]);
}

/**
 * Group repeated `readBelt` diagnostics by field shape, message, and fix
 * while keeping every original field and line in document order and tracking
 * affected entries separately from diagnostic counts.
 */
export function groupRepeatedBeltProblems(
  problems: readonly BeltProblem[],
): BeltRepeatedFixSummary {
  const ordered = problems
    .map((problem, index) => ({
      index,
      problem: {
        line: problem.line,
        field: problem.field,
        message: problem.message,
        fix: problem.fix,
      },
    }))
    .sort((a, b) => a.problem.line - b.problem.line || a.index - b.index);

  const allEntries = new Set<string>();
  const groupMap = new Map<
    string,
    { group: BeltDiagnosticGroup; entrySet: Set<string> }
  >();

  for (const { problem } of ordered) {
    const { fieldShape, entry } = analyzeFieldPath(problem.field);
    const key = groupKey(fieldShape, problem.message, problem.fix);

    allEntries.add(entry);

    let bucket = groupMap.get(key);
    if (!bucket) {
      bucket = {
        group: {
          fieldShape,
          message: problem.message,
          fix: problem.fix,
          diagnosticCount: 0,
          affectedEntryCount: 0,
          affectedEntries: [],
          locations: [],
          problems: [],
        },
        entrySet: new Set<string>(),
      };
      groupMap.set(key, bucket);
    }

    bucket.group.diagnosticCount += 1;
    if (!bucket.entrySet.has(entry)) {
      bucket.entrySet.add(entry);
      bucket.group.affectedEntries.push(entry);
      bucket.group.affectedEntryCount = bucket.group.affectedEntries.length;
    }
    bucket.group.locations.push({
      line: problem.line,
      field: problem.field,
      entry,
    });
    bucket.group.problems.push(problem);
  }

  return {
    diagnosticCount: ordered.length,
    affectedEntryCount: allEntries.size,
    groups: [...groupMap.values()].map(({ group }) => group),
  };
}
