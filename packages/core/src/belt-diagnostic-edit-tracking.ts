import type { BeltProblem, ReadBeltResult } from "./belt-reader.ts";

export type BeltDiagnosticChangeStatus =
  "unchanged" | "moved" | "disappeared" | "new" | "ambiguous";

export type TrackedBeltDiagnostic = {
  status: BeltDiagnosticChangeStatus;
  field: string;
  message: string;
  fix: string;
  line?: number;
  previousLine?: number;
  previousLines?: number[];
  currentLines?: number[];
};

export type AmbiguousBeltDiagnosticGroup = {
  field: string;
  message: string;
  fix: string;
  previousLines: number[];
  currentLines: number[];
  ambiguousCount: number;
  disappearedCount: number;
  addedCount: number;
};

export type CompactBeltDiagnosticEditSummary = {
  previousOk: boolean;
  currentOk: boolean;
  previousCount: number;
  currentCount: number;
  unchanged: TrackedBeltDiagnostic[];
  moved: TrackedBeltDiagnostic[];
  disappeared: TrackedBeltDiagnostic[];
  added: TrackedBeltDiagnostic[];
  ambiguousGroups: AmbiguousBeltDiagnosticGroup[];
};

export type BeltDiagnosticEditSummary = {
  previousOk: boolean;
  currentOk: boolean;
  previousCount: number;
  currentCount: number;
  unchanged: TrackedBeltDiagnostic[];
  moved: TrackedBeltDiagnostic[];
  disappeared: TrackedBeltDiagnostic[];
  added: TrackedBeltDiagnostic[];
  ambiguous: TrackedBeltDiagnostic[];
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function copyProblem(problem: BeltProblem): BeltProblem {
  return {
    line: problem.line,
    field: problem.field,
    message: problem.message,
    fix: problem.fix,
  };
}

function problemSignature(problem: BeltProblem): string {
  return JSON.stringify([problem.field, problem.message, problem.fix]);
}

function compareTracked(
  a: TrackedBeltDiagnostic,
  b: TrackedBeltDiagnostic,
): number {
  return (
    (a.line ?? a.previousLine ?? a.previousLines?.[0] ?? 0) -
      (b.line ?? b.previousLine ?? b.previousLines?.[0] ?? 0) ||
    (a.previousLine ?? a.previousLines?.[0] ?? 0) -
      (b.previousLine ?? b.previousLines?.[0] ?? 0) ||
    compareText(a.field, b.field) ||
    compareText(a.message, b.message) ||
    compareText(a.fix, b.fix)
  );
}

function compareAmbiguousGroups(
  a: AmbiguousBeltDiagnosticGroup,
  b: AmbiguousBeltDiagnosticGroup,
): number {
  return (
    (a.currentLines[0] ?? 0) - (b.currentLines[0] ?? 0) ||
    (a.previousLines[0] ?? 0) - (b.previousLines[0] ?? 0) ||
    compareText(a.field, b.field) ||
    compareText(a.message, b.message) ||
    compareText(a.fix, b.fix)
  );
}

type IndexedProblem = {
  problem: BeltProblem;
  order: number;
};

type SignatureBucket = {
  field: string;
  message: string;
  fix: string;
  previous: IndexedProblem[];
  current: IndexedProblem[];
};

function sortByLineAndOrder(entries: IndexedProblem[]): void {
  entries.sort((a, b) => a.problem.line - b.problem.line || a.order - b.order);
}

/**
 * Compare two readBelt results across an edit step without reparsing input or
 * returning any partial belt. Matches strictly by field, message, and fix with
 * multiplicity, returning one compact group per ambiguous repeated signature
 * without expanding per-occurrence line lists.
 */
export function trackCompactBeltDiagnosticEdits(
  previous: ReadBeltResult,
  current: ReadBeltResult,
): CompactBeltDiagnosticEditSummary {
  const previousProblems = previous.ok
    ? []
    : previous.problems.map(copyProblem);
  const currentProblems = current.ok ? [] : current.problems.map(copyProblem);

  const buckets = new Map<string, SignatureBucket>();
  const getBucket = (problem: BeltProblem): SignatureBucket => {
    const key = problemSignature(problem);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        field: problem.field,
        message: problem.message,
        fix: problem.fix,
        previous: [],
        current: [],
      };
      buckets.set(key, bucket);
    }
    return bucket;
  };

  previousProblems.forEach((problem, order) => {
    getBucket(problem).previous.push({ problem, order });
  });
  currentProblems.forEach((problem, order) => {
    getBucket(problem).current.push({ problem, order });
  });

  const unchanged: TrackedBeltDiagnostic[] = [];
  const moved: TrackedBeltDiagnostic[] = [];
  const disappeared: TrackedBeltDiagnostic[] = [];
  const added: TrackedBeltDiagnostic[] = [];
  const ambiguousGroups: AmbiguousBeltDiagnosticGroup[] = [];

  for (const bucket of buckets.values()) {
    sortByLineAndOrder(bucket.previous);
    sortByLineAndOrder(bucket.current);

    const usedPrev = new Set<number>();
    const usedCurr = new Set<number>();

    // Repeated signatures can only be paired by line when their complete line
    // lists are identical. Otherwise even an exact-line overlap may be a guess
    // (for example, [5, 6] becoming [6, 7] after inserting a line above).
    const repeatedLinesAreIdentical =
      bucket.previous.length > 1 &&
      bucket.previous.length === bucket.current.length &&
      bucket.previous.every(
        (entry, index) =>
          entry.problem.line === bucket.current[index]!.problem.line,
      );
    if (
      (bucket.previous.length === 1 && bucket.current.length === 1) ||
      repeatedLinesAreIdentical
    ) {
      for (let index = 0; index < bucket.previous.length; index++) {
        const prevLine = bucket.previous[index]!.problem.line;
        const currLine = bucket.current[index]!.problem.line;
        if (currLine !== prevLine) continue;
        usedPrev.add(index);
        usedCurr.add(index);
        unchanged.push({
          status: "unchanged",
          field: bucket.field,
          message: bucket.message,
          fix: bucket.fix,
          line: currLine,
          previousLine: prevLine,
        });
      }
    }

    const prevRem = bucket.previous.filter((_, index) => !usedPrev.has(index));
    const currRem = bucket.current.filter((_, index) => !usedCurr.has(index));

    if (prevRem.length === 0) {
      for (const entry of currRem) {
        added.push({
          status: "new",
          field: bucket.field,
          message: bucket.message,
          fix: bucket.fix,
          line: entry.problem.line,
        });
      }
      continue;
    }

    if (currRem.length === 0) {
      for (const entry of prevRem) {
        disappeared.push({
          status: "disappeared",
          field: bucket.field,
          message: bucket.message,
          fix: bucket.fix,
          previousLine: entry.problem.line,
        });
      }
      continue;
    }

    if (prevRem.length === 1 && currRem.length === 1) {
      moved.push({
        status: "moved",
        field: bucket.field,
        message: bucket.message,
        fix: bucket.fix,
        line: currRem[0]!.problem.line,
        previousLine: prevRem[0]!.problem.line,
      });
      continue;
    }

    // Multiple unmatched diagnostics share the same field and detail across
    // shifted lines: store one ordered pair of line lists and one fix.
    const previousLines = prevRem.map((entry) => entry.problem.line);
    const currentLines = currRem.map((entry) => entry.problem.line);
    const ambiguousCount = Math.min(prevRem.length, currRem.length);

    ambiguousGroups.push({
      field: bucket.field,
      message: bucket.message,
      fix: bucket.fix,
      previousLines,
      currentLines,
      ambiguousCount,
      disappearedCount: prevRem.length - ambiguousCount,
      addedCount: currRem.length - ambiguousCount,
    });
  }

  unchanged.sort(compareTracked);
  moved.sort(compareTracked);
  disappeared.sort(compareTracked);
  added.sort(compareTracked);
  ambiguousGroups.sort(compareAmbiguousGroups);

  return {
    previousOk: previous.ok,
    currentOk: current.ok,
    previousCount: previousProblems.length,
    currentCount: currentProblems.length,
    unchanged,
    moved,
    disappeared,
    added,
    ambiguousGroups,
  };
}

/**
 * Compare two readBelt results across an edit step without reparsing input or
 * returning any partial belt. Matches strictly by field, message, and fix with
 * multiplicity, marking ambiguous line pairings instead of claiming a definite
 * match when repeated diagnostics shift.
 */
export function trackBeltDiagnosticEdits(
  previous: ReadBeltResult,
  current: ReadBeltResult,
): BeltDiagnosticEditSummary {
  const compact = trackCompactBeltDiagnosticEdits(previous, current);
  const ambiguous: TrackedBeltDiagnostic[] = [];
  const disappeared = [...compact.disappeared];
  const added = [...compact.added];

  for (const group of compact.ambiguousGroups) {
    for (let i = 0; i < group.ambiguousCount; i++) {
      ambiguous.push({
        status: "ambiguous",
        field: group.field,
        message: group.message,
        fix: group.fix,
        line: group.currentLines[i]!,
        previousLines: [...group.previousLines],
        currentLines: [...group.currentLines],
      });
    }

    for (let i = 0; i < group.disappearedCount; i++) {
      disappeared.push({
        status: "disappeared",
        field: group.field,
        message: group.message,
        fix: group.fix,
        previousLines: [...group.previousLines],
      });
    }

    for (let i = 0; i < group.addedCount; i++) {
      added.push({
        status: "new",
        field: group.field,
        message: group.message,
        fix: group.fix,
        line: group.currentLines[group.ambiguousCount + i]!,
        currentLines: [...group.currentLines],
      });
    }
  }

  disappeared.sort(compareTracked);
  added.sort(compareTracked);
  ambiguous.sort(compareTracked);

  return {
    previousOk: compact.previousOk,
    currentOk: compact.currentOk,
    previousCount: compact.previousCount,
    currentCount: compact.currentCount,
    unchanged: compact.unchanged,
    moved: compact.moved,
    disappeared,
    added,
    ambiguous,
  };
}

function formatLineList(lines: number[] | undefined): string {
  return lines && lines.length > 0 ? lines.join(", ") : "unknown";
}

function formatAmbiguousGroupCounts(
  group: AmbiguousBeltDiagnosticGroup,
): string {
  const parts = [`${group.ambiguousCount} ambiguous`];
  if (group.disappearedCount > 0) {
    parts.push(`${group.disappearedCount} disappeared`);
  }
  if (group.addedCount > 0) {
    parts.push(`${group.addedCount} new`);
  }
  return parts.join(", ");
}

/**
 * Format the comparison between two readBelt results as plain text, grouping
 * repeated ambiguous diagnostics so each group prints one ordered pair of line
 * lists and one fix without building the expanded representation first.
 */
export function formatCompactBeltDiagnosticEditSummary(
  previous: ReadBeltResult,
  current: ReadBeltResult,
): string {
  const summary = trackCompactBeltDiagnosticEdits(previous, current);

  if (summary.currentOk) {
    if (summary.previousOk) {
      return "No validation problems.";
    }
    const lines = [
      `Document is now valid (${summary.disappeared.length} problem${summary.disappeared.length === 1 ? "" : "s"} disappeared).`,
    ];
    for (const item of summary.disappeared) {
      const where =
        item.previousLine !== undefined
          ? `line ${item.previousLine}`
          : `lines ${formatLineList(item.previousLines)}`;
      lines.push(`  - ${where} | ${item.field}: ${item.message}`);
    }
    return lines.join("\n");
  }

  const sections: string[] = [];

  if (summary.disappeared.length > 0) {
    const lines = [`Disappeared (${summary.disappeared.length}):`];
    for (const item of summary.disappeared) {
      const where =
        item.previousLine !== undefined
          ? `line ${item.previousLine}`
          : `lines ${formatLineList(item.previousLines)}`;
      lines.push(`  - ${where} | ${item.field}: ${item.message}`);
    }
    sections.push(lines.join("\n"));
  }

  if (summary.moved.length > 0) {
    const lines = [`Moved (${summary.moved.length}):`];
    for (const item of summary.moved) {
      lines.push(
        `  - line ${item.previousLine} -> ${item.line} | ${item.field}: ${item.message}`,
      );
      lines.push(`    fix: ${item.fix}`);
    }
    sections.push(lines.join("\n"));
  }

  if (summary.ambiguousGroups.length > 0) {
    const lines = [`Ambiguous groups (${summary.ambiguousGroups.length}):`];
    for (const group of summary.ambiguousGroups) {
      lines.push(
        `  - previous lines ${formatLineList(group.previousLines)} -> current lines ${formatLineList(group.currentLines)} (${formatAmbiguousGroupCounts(group)}) | ${group.field}: ${group.message}`,
      );
      lines.push(`    fix: ${group.fix}`);
    }
    sections.push(lines.join("\n"));
  }

  if (summary.unchanged.length > 0) {
    const lines = [`Unchanged (${summary.unchanged.length}):`];
    for (const item of summary.unchanged) {
      lines.push(`  - line ${item.line} | ${item.field}: ${item.message}`);
      lines.push(`    fix: ${item.fix}`);
    }
    sections.push(lines.join("\n"));
  }

  if (summary.added.length > 0) {
    const lines = [`New (${summary.added.length}):`];
    for (const item of summary.added) {
      lines.push(`  - line ${item.line} | ${item.field}: ${item.message}`);
      lines.push(`    fix: ${item.fix}`);
    }
    sections.push(lines.join("\n"));
  }

  if (sections.length === 0) {
    return "Belt validation failed with no reported details.";
  }

  return sections.join("\n\n");
}

/**
 * Format the comparison between two readBelt results as plain text showing
 * disappeared, moved, ambiguous, unchanged, and new problems while preserving
 * each current line number and suggested fix.
 */
export function formatBeltDiagnosticEditSummary(
  previous: ReadBeltResult,
  current: ReadBeltResult,
): string {
  const summary = trackBeltDiagnosticEdits(previous, current);

  if (summary.currentOk) {
    if (summary.previousOk) {
      return "No validation problems.";
    }
    const lines = [
      `Document is now valid (${summary.disappeared.length} problem${summary.disappeared.length === 1 ? "" : "s"} disappeared).`,
    ];
    for (const item of summary.disappeared) {
      const where =
        item.previousLine !== undefined
          ? `line ${item.previousLine}`
          : `lines ${formatLineList(item.previousLines)}`;
      lines.push(`  - ${where} | ${item.field}: ${item.message}`);
    }
    return lines.join("\n");
  }

  const sections: string[] = [];

  if (summary.disappeared.length > 0) {
    const lines = [`Disappeared (${summary.disappeared.length}):`];
    for (const item of summary.disappeared) {
      const where =
        item.previousLine !== undefined
          ? `line ${item.previousLine}`
          : `lines ${formatLineList(item.previousLines)}`;
      lines.push(`  - ${where} | ${item.field}: ${item.message}`);
    }
    sections.push(lines.join("\n"));
  }

  if (summary.moved.length > 0) {
    const lines = [`Moved (${summary.moved.length}):`];
    for (const item of summary.moved) {
      lines.push(
        `  - line ${item.previousLine} -> ${item.line} | ${item.field}: ${item.message}`,
      );
      lines.push(`    fix: ${item.fix}`);
    }
    sections.push(lines.join("\n"));
  }

  if (summary.ambiguous.length > 0) {
    const lines = [`Ambiguous (${summary.ambiguous.length}):`];
    for (const item of summary.ambiguous) {
      lines.push(
        `  - line ${item.line} (previous lines ${formatLineList(item.previousLines)}) | ${item.field}: ${item.message}`,
      );
      lines.push(`    fix: ${item.fix}`);
    }
    sections.push(lines.join("\n"));
  }

  if (summary.unchanged.length > 0) {
    const lines = [`Unchanged (${summary.unchanged.length}):`];
    for (const item of summary.unchanged) {
      lines.push(`  - line ${item.line} | ${item.field}: ${item.message}`);
      lines.push(`    fix: ${item.fix}`);
    }
    sections.push(lines.join("\n"));
  }

  if (summary.added.length > 0) {
    const lines = [`New (${summary.added.length}):`];
    for (const item of summary.added) {
      lines.push(`  - line ${item.line} | ${item.field}: ${item.message}`);
      lines.push(`    fix: ${item.fix}`);
    }
    sections.push(lines.join("\n"));
  }

  if (sections.length === 0) {
    return "Belt validation failed with no reported details.";
  }

  return sections.join("\n\n");
}
