import type { BeltProblem, ReadBeltResult } from "./belt-reader.ts";
import {
  trackBeltDiagnosticEdits,
  type BeltDiagnosticEditSummary,
  type TrackedBeltDiagnostic,
} from "./belt-diagnostic-edit-tracking.ts";
import {
  groupRepeatedBeltProblems,
  type BeltDiagnosticGroup,
  type BeltDiagnosticLocation,
} from "./belt-diagnostic-repeated-fixes.ts";

export type BeltRepeatFixStatus =
  | "resolved"
  | "shrunk"
  | "persisting"
  | "expanded"
  | "introduced"
  | "interrupted"
  | "unverified";

export type BeltRepeatFixGroupProgress = {
  fieldShape: string;
  message: string;
  fix: string;
  status: BeltRepeatFixStatus;
  previousCount: number;
  currentCount: number;
  survivingCount: number;
  resolvedCount: number;
  introducedCount: number;
  previousLocations: BeltDiagnosticLocation[];
  currentLocations: BeltDiagnosticLocation[];
  survivingLocations: BeltDiagnosticLocation[];
  resolvedLocations: BeltDiagnosticLocation[];
  introducedLocations: BeltDiagnosticLocation[];
  tracked: {
    unchanged: TrackedBeltDiagnostic[];
    moved: TrackedBeltDiagnostic[];
    disappeared: TrackedBeltDiagnostic[];
    added: TrackedBeltDiagnostic[];
    ambiguous: TrackedBeltDiagnostic[];
  };
};

export type BeltRepeatFixProgress = {
  previousOk: boolean;
  currentOk: boolean;
  interrupted: boolean;
  allResolved: boolean;
  previousDiagnosticCount: number;
  currentDiagnosticCount: number;
  interruptionProblems: BeltProblem[];
  groups: BeltRepeatFixGroupProgress[];
  edits: BeltDiagnosticEditSummary;
};

function isQuotedField(field: string): boolean {
  return field.length >= 2 && field.startsWith('"') && field.endsWith('"');
}

function toFieldShape(field: string): string {
  if (isQuotedField(field)) return field;
  return field.replace(/\[\d+\]/g, "[]");
}

function toEntryPath(field: string): string {
  if (isQuotedField(field)) return "$";
  let lastIndexEnd = -1;
  for (const match of field.matchAll(/\[\d+\]/g)) {
    lastIndexEnd = (match.index ?? 0) + match[0].length;
  }
  return lastIndexEnd >= 0 ? field.slice(0, lastIndexEnd) : "$";
}

function groupKey(fieldShape: string, message: string, fix: string): string {
  return JSON.stringify([fieldShape, message, fix]);
}

function copyProblem(problem: BeltProblem): BeltProblem {
  return {
    line: problem.line,
    field: problem.field,
    message: problem.message,
    fix: problem.fix,
  };
}

function copyLocation(
  location: BeltDiagnosticLocation,
): BeltDiagnosticLocation {
  return {
    line: location.line,
    field: location.field,
    entry: location.entry,
  };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareLocations(
  a: BeltDiagnosticLocation,
  b: BeltDiagnosticLocation,
): number {
  return (
    a.line - b.line ||
    compareText(a.field, b.field) ||
    compareText(a.entry, b.entry)
  );
}

const parseFailureMessages = new Set([
  "Belt text could not be parsed.",
  "Belt is empty.",
  "Block scalars are not supported.",
  "Duplicate mapping key.",
  "Malformed flow collection.",
  "Malformed quoted scalar.",
  "Maximum nesting depth exceeded.",
  "Mapping keys must be safe strings.",
  "Multiline scalars are not supported.",
  "Tab indentation is not supported.",
  "Unsupported YAML feature.",
  "Unexpected indentation.",
  "Expected a mapping entry.",
  "YAML directives and document markers are not supported.",
  "Belt exceeds the maximum size.",
  "Complex keys or malformed flow syntax are not supported.",
  "Nested sequence indicators are not supported.",
  "Unexpected indentation or multiple documents.",
]);

function isUnreadable(result: ReadBeltResult): boolean {
  return (
    !result.ok &&
    result.problems.some((problem) => parseFailureMessages.has(problem.message))
  );
}

function trackedToLocation(
  item: TrackedBeltDiagnostic,
  side: "previous" | "current",
): BeltDiagnosticLocation | undefined {
  const line =
    side === "previous"
      ? (item.previousLine ?? item.previousLines?.[0])
      : (item.line ?? item.currentLines?.[0]);
  if (line === undefined) return undefined;
  return {
    line,
    field: item.field,
    entry: toEntryPath(item.field),
  };
}

function bucketTrackedByGroup(
  items: readonly TrackedBeltDiagnostic[],
): Map<string, TrackedBeltDiagnostic[]> {
  const map = new Map<string, TrackedBeltDiagnostic[]>();
  for (const item of items) {
    const key = groupKey(toFieldShape(item.field), item.message, item.fix);
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  return map;
}

function resolveStatus(
  previousCount: number,
  currentCount: number,
): BeltRepeatFixStatus {
  if (previousCount === 0) return "introduced";
  if (currentCount === 0) return "resolved";
  if (currentCount < previousCount) return "shrunk";
  if (currentCount > previousCount) return "expanded";
  return "persisting";
}

// Matching field and line numbers alone cannot distinguish deleting the first
// broken item from fixing the last one. Only attribute a partial change when
// the tracker pairs the smaller side and an unchanged occurrence before the
// gap and a moved occurrence after it locate the change (e.g. a middle fix).
function canLocateChange(
  status: "shrunk" | "expanded",
  unchanged: TrackedBeltDiagnostic[],
  moved: TrackedBeltDiagnostic[],
  disappeared: TrackedBeltDiagnostic[],
  added: TrackedBeltDiagnostic[],
): boolean {
  const shrinking = status === "shrunk";
  const side = shrinking ? "previousLine" : "line";
  const changes = shrinking ? disappeared : added;
  const unmatched = shrinking ? added : disappeared;
  const before = unchanged[0]?.[side];
  const after = moved.at(-1)?.[side];
  if (unmatched.length || before === undefined || after === undefined) {
    return false;
  }
  return changes.every((change) => {
    const line = change[side];
    return line !== undefined && before < line && line < after;
  });
}

function buildGroupProgress(
  key: string,
  prevGroup: BeltDiagnosticGroup | undefined,
  currGroup: BeltDiagnosticGroup | undefined,
  interrupted: boolean,
  previousUnreadable: boolean,
  unchangedByKey: Map<string, TrackedBeltDiagnostic[]>,
  movedByKey: Map<string, TrackedBeltDiagnostic[]>,
  disappearedByKey: Map<string, TrackedBeltDiagnostic[]>,
  addedByKey: Map<string, TrackedBeltDiagnostic[]>,
  ambiguousByKey: Map<string, TrackedBeltDiagnostic[]>,
): BeltRepeatFixGroupProgress {
  const source = prevGroup ?? currGroup!;
  const previousLocations = prevGroup
    ? prevGroup.locations.map(copyLocation)
    : [];
  const currentLocations = currGroup
    ? currGroup.locations.map(copyLocation)
    : [];

  const unchanged = unchangedByKey.get(key) ?? [];
  const moved = [...(movedByKey.get(key) ?? [])];
  const disappeared = [...(disappearedByKey.get(key) ?? [])];
  const added = [...(addedByKey.get(key) ?? [])];
  const ambiguous = ambiguousByKey.get(key) ?? [];

  if (interrupted) {
    return {
      fieldShape: source.fieldShape,
      message: source.message,
      fix: source.fix,
      status: prevGroup ? "interrupted" : "introduced",
      previousCount: previousLocations.length,
      currentCount: prevGroup ? 0 : currentLocations.length,
      survivingCount: 0,
      resolvedCount: 0,
      introducedCount: prevGroup ? 0 : currentLocations.length,
      previousLocations,
      currentLocations: prevGroup ? [] : currentLocations,
      survivingLocations: [],
      resolvedLocations: [],
      introducedLocations: prevGroup ? [] : currentLocations,
      tracked: {
        unchanged: [],
        moved: [],
        disappeared: [],
        added: prevGroup ? [] : added,
        ambiguous: [],
      },
    };
  }

  if (previousUnreadable) {
    return {
      fieldShape: source.fieldShape,
      message: source.message,
      fix: source.fix,
      status: "unverified",
      previousCount: previousLocations.length,
      currentCount: currentLocations.length,
      survivingCount: 0,
      resolvedCount: 0,
      introducedCount: 0,
      previousLocations,
      currentLocations,
      survivingLocations: [],
      resolvedLocations: [],
      introducedLocations: [],
      tracked: {
        unchanged: [],
        moved: [],
        disappeared: [],
        added: [],
        ambiguous: [],
      },
    };
  }

  const previousCount = previousLocations.length;
  const currentCount = currentLocations.length;
  const status = resolveStatus(previousCount, currentCount);
  if (
    (status === "shrunk" || status === "expanded") &&
    (ambiguous.length > 0 ||
      !canLocateChange(status, unchanged, moved, disappeared, added))
  ) {
    const previousLines = previousLocations.map((location) => location.line);
    const currentLines = currentLocations.map((location) => location.line);
    const ambiguousOccurrences = currentLocations.map((location) => ({
      status: "ambiguous" as const,
      field: location.field,
      message: source.message,
      fix: source.fix,
      line: location.line,
      previousLines,
      currentLines,
    }));
    return {
      fieldShape: source.fieldShape,
      message: source.message,
      fix: source.fix,
      status,
      previousCount,
      currentCount,
      survivingCount: currentCount,
      resolvedCount: 0,
      introducedCount: 0,
      previousLocations,
      currentLocations,
      survivingLocations: currentLocations.map(copyLocation),
      resolvedLocations: [],
      introducedLocations: [],
      tracked: {
        unchanged: [],
        moved: [],
        disappeared: [],
        added: [],
        ambiguous: ambiguousOccurrences,
      },
    };
  }

  // The edit tracker intentionally matches exact field paths. When an item is
  // inserted or deleted above a still-broken item, its indexed field changes
  // even though the same group occurrence remains. Pair those unmatched group
  // occurrences in document order before calling them resolved or introduced.
  disappeared.sort(
    (a, b) =>
      (a.previousLine ?? a.previousLines?.[0] ?? 0) -
      (b.previousLine ?? b.previousLines?.[0] ?? 0),
  );
  added.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  // The tracker has already made any safe one-to-one move. Pair remaining
  // unmatched occurrences in document order even when another occurrence was
  // tracked as moved; otherwise a shifted block can be mistaken for a fix and
  // a new occurrence. With only diagnostic results, this pairing can still be
  // indistinguishable from a fix and an addition (see the documented limit).
  const pairedCount =
    ambiguous.length === 0 ? Math.min(disappeared.length, added.length) : 0;
  for (let index = 0; index < pairedCount; index++) {
    const previous = disappeared[index]!;
    const current = added[index]!;
    const previousLine = previous.previousLine ?? previous.previousLines?.[0];
    const line = current.line ?? current.currentLines?.[0];
    if (previousLine === undefined || line === undefined) continue;
    moved.push({
      status: "moved",
      field: current.field,
      message: current.message,
      fix: current.fix,
      line,
      previousLine,
    });
  }
  disappeared.splice(0, pairedCount);
  added.splice(0, pairedCount);

  const survivingLocations: BeltDiagnosticLocation[] = [];
  for (const item of [...unchanged, ...moved, ...ambiguous]) {
    const loc = trackedToLocation(item, "current");
    if (loc) survivingLocations.push(loc);
  }
  survivingLocations.sort(compareLocations);

  const resolvedLocations: BeltDiagnosticLocation[] = [];
  for (const item of disappeared) {
    const loc = trackedToLocation(item, "previous");
    if (loc) resolvedLocations.push(loc);
  }
  resolvedLocations.sort(compareLocations);

  const introducedLocations: BeltDiagnosticLocation[] = [];
  for (const item of added) {
    const loc = trackedToLocation(item, "current");
    if (loc) introducedLocations.push(loc);
  }
  introducedLocations.sort(compareLocations);

  return {
    fieldShape: source.fieldShape,
    message: source.message,
    fix: source.fix,
    status,
    previousCount,
    currentCount,
    survivingCount: survivingLocations.length,
    resolvedCount: resolvedLocations.length,
    introducedCount: introducedLocations.length,
    previousLocations,
    currentLocations,
    survivingLocations,
    resolvedLocations,
    introducedLocations,
    tracked: {
      unchanged,
      moved,
      disappeared,
      added,
      ambiguous,
    },
  };
}

/**
 * Compare two actual `readBelt` results by combining repeated-fix grouping
 * (`groupRepeatedBeltProblems`) with edit tracking (`trackBeltDiagnosticEdits`).
 * Preserves original field and line references for each side, reports surviving,
 * resolved, and newly introduced occurrences per repeated fix group (including
 * groups that shrink to a single problem). Indistinguishable insertions and
 * deletions retain current locations and before/after counts without naming
 * a specific repair or addition. Unreadable replacements interrupt validation.
 * Never edits or partly loads a belt.
 */
export function summarizeBeltRepeatFixProgress(
  previous: ReadBeltResult,
  current: ReadBeltResult,
): BeltRepeatFixProgress {
  const previousProblems = previous.ok
    ? []
    : previous.problems.map(copyProblem);
  const currentProblems = current.ok ? [] : current.problems.map(copyProblem);

  const prevSummary = groupRepeatedBeltProblems(previousProblems);
  const currSummary = groupRepeatedBeltProblems(currentProblems);
  const edits = trackBeltDiagnosticEdits(previous, current);

  const interrupted = isUnreadable(current);
  const previousUnreadable = isUnreadable(previous);
  const interruptionProblems = interrupted ? currentProblems : [];

  const prevByKey = new Map<string, BeltDiagnosticGroup>();
  for (const group of prevSummary.groups) {
    prevByKey.set(groupKey(group.fieldShape, group.message, group.fix), group);
  }

  const currByKey = new Map<string, BeltDiagnosticGroup>();
  for (const group of currSummary.groups) {
    currByKey.set(groupKey(group.fieldShape, group.message, group.fix), group);
  }

  const unchangedByKey = bucketTrackedByGroup(edits.unchanged);
  const movedByKey = bucketTrackedByGroup(edits.moved);
  const disappearedByKey = bucketTrackedByGroup(edits.disappeared);
  const addedByKey = bucketTrackedByGroup(edits.added);
  const ambiguousByKey = bucketTrackedByGroup(edits.ambiguous);

  const allKeys = new Set<string>([...prevByKey.keys(), ...currByKey.keys()]);
  const groups: BeltRepeatFixGroupProgress[] = [];

  for (const key of allKeys) {
    const prevGroup = prevByKey.get(key);
    const currGroup = currByKey.get(key);
    if (interrupted && !prevGroup) continue;
    groups.push(
      buildGroupProgress(
        key,
        prevGroup,
        currGroup,
        interrupted,
        previousUnreadable,
        unchangedByKey,
        movedByKey,
        disappearedByKey,
        addedByKey,
        ambiguousByKey,
      ),
    );
  }

  groups.sort((a, b) => {
    const aLine =
      a.currentLocations[0]?.line ?? a.previousLocations[0]?.line ?? 0;
    const bLine =
      b.currentLocations[0]?.line ?? b.previousLocations[0]?.line ?? 0;
    return (
      aLine - bLine ||
      compareText(a.fieldShape, b.fieldShape) ||
      compareText(a.message, b.message) ||
      compareText(a.fix, b.fix)
    );
  });

  return {
    previousOk: previous.ok,
    currentOk: current.ok,
    interrupted,
    allResolved: !interrupted && current.ok,
    previousDiagnosticCount: previousProblems.length,
    currentDiagnosticCount: currentProblems.length,
    interruptionProblems,
    groups,
    edits,
  };
}

function formatLocations(locations: readonly BeltDiagnosticLocation[]): string {
  if (locations.length === 0) return "none";
  return locations.map((loc) => `${loc.field} (line ${loc.line})`).join(", ");
}

/**
 * Format repeated-fix edit progress as plain text while clearly reporting
 * unreadable replacements as interruptions instead of resolved repairs.
 */
export function formatBeltRepeatFixProgress(
  progress: BeltRepeatFixProgress,
): string {
  if (progress.interrupted) {
    const lines = [
      "Validation interrupted: replacement belt could not be read. No repairs are confirmed.",
    ];
    for (const problem of progress.interruptionProblems) {
      lines.push(
        `  - line ${problem.line} | ${problem.field}: ${problem.message}`,
      );
      lines.push(`    fix: ${problem.fix}`);
    }
    if (progress.groups.length > 0) {
      lines.push("Previously reported groups remain unverified:");
      for (const group of progress.groups) {
        lines.push(
          `  - ${group.fieldShape} (${group.previousCount} previous): ${formatLocations(group.previousLocations)}`,
        );
      }
    }
    return lines.join("\n");
  }

  if (
    !progress.previousOk &&
    progress.groups.some((group) => group.status === "unverified")
  ) {
    const lines = [
      "Previous belt could not be fully read. Changes are unverified; no repairs or new problems are confirmed.",
    ];
    for (const group of progress.groups) {
      lines.push(
        `  - ${group.fieldShape} [unverified] (${group.previousCount} visible before -> ${group.currentCount} now): ${group.message}`,
      );
      lines.push(`    fix: ${group.fix}`);
      if (group.previousLocations.length > 0) {
        lines.push(`    previous: ${formatLocations(group.previousLocations)}`);
      }
      if (group.currentLocations.length > 0) {
        lines.push(`    current: ${formatLocations(group.currentLocations)}`);
      }
    }
    return lines.join("\n");
  }

  if (progress.allResolved) {
    if (progress.previousOk) {
      return "No validation problems.";
    }
    const lines = [
      `Document is now valid (${progress.previousDiagnosticCount} problem${progress.previousDiagnosticCount === 1 ? "" : "s"} resolved).`,
    ];
    for (const group of progress.groups) {
      lines.push(
        `  - ${group.fieldShape} [resolved]: ${formatLocations(group.resolvedLocations)}`,
      );
    }
    return lines.join("\n");
  }

  const lines: string[] = [];
  for (const group of progress.groups) {
    lines.push(
      `${group.fieldShape} [${group.status}] (${group.previousCount} -> ${group.currentCount}): ${group.message}`,
    );
    lines.push(`  fix: ${group.fix}`);
    if (group.survivingLocations.length > 0) {
      lines.push(`  surviving: ${formatLocations(group.survivingLocations)}`);
    }
    if (group.resolvedLocations.length > 0) {
      lines.push(`  resolved: ${formatLocations(group.resolvedLocations)}`);
    }
    if (group.introducedLocations.length > 0) {
      lines.push(`  new: ${formatLocations(group.introducedLocations)}`);
    }
  }
  return lines.join("\n");
}
