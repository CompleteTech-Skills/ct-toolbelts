import {
  loadedItemsView,
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
} from "./loaded-items.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import type { ScoreWarning } from "./score-warning.ts";

export type RowLocation = "loaded" | "staying";

export type UnloadActionStep = {
  /** Exact selected item identity (LoadedRow.id). */
  readonly selectedId: string;
  /** Snapshot observed immediately before the unload action; undefined if missing. */
  readonly before: LoadedSnapshot | undefined;
  /** Snapshot observed immediately after the unload action; undefined if refresh failed. */
  readonly after: LoadedSnapshot | undefined;
  /** Whether the unload action was accepted. Defaults to true when omitted. */
  readonly unloadAccepted?: boolean;
};

export type ConcurrentChange = {
  readonly id: string;
  readonly kind: LoadedRow["kind"];
  readonly name: string;
  readonly change: "added" | "removed" | "resized" | "moved";
  readonly beforeTokens: number | null;
  readonly afterTokens: number | null;
  readonly delta: number;
  readonly beforeLocation: RowLocation | null;
  readonly afterLocation: RowLocation | null;
};

export type TargetOutcome =
  | "removed"
  | "retained"
  | "still-loaded"
  | "missing-observation"
  | "not-accepted"
  | "unknown-target";

export type UnloadReturnPerItemEntry = {
  readonly selectedId: string;
  readonly kind: LoadedRow["kind"] | null;
  readonly name: string | null;
  readonly outcome: TargetOutcome;
  /** Target's reported size in the before snapshot, or null when unobserved. */
  readonly previousSize: number | null;
  /** Target's remaining reported size in the after snapshot (0 if removed), or null when unobserved. */
  readonly remainingSize: number | null;
  /** Reported change for the selected row alone (remainingSize - previousSize), or null when unobserved. */
  readonly targetDelta: number | null;
  /** Reported change across all rows (afterTotal - beforeTotal), or null when either snapshot is missing. */
  readonly overallDelta: number | null;
  /** Net reported change across all non-target rows, or null when unavailable. */
  readonly unrelatedDelta: number | null;
  /** Concurrent changes observed on non-target rows between before and after. */
  readonly unrelatedChanges: readonly ConcurrentChange[];
  /** True when a required snapshot or the target before-observation is missing. */
  readonly missingObservation: boolean;
  /** True when any non-target row was added, removed, resized, or moved concurrently. */
  readonly hasUnrelatedChanges: boolean;
  /** True only when the unload succeeded, both snapshots exist, and no unrelated size changes occurred. */
  readonly attributableToTargetOnly: boolean;
  /** Plain-language summary that separates target size, retained size, overall change, and caveats. */
  readonly note: string;
};

export type UnloadReturnPerItemReport = {
  readonly entries: readonly UnloadReturnPerItemEntry[];
  readonly loaded: readonly LoadedRow[];
  readonly staying: readonly LoadedRow[];
  readonly warning: ScoreWarning | null;
};

type LocatedRow = {
  readonly row: LoadedRow;
  readonly location: RowLocation;
};

function indexSnapshot(snapshot: LoadedSnapshot): Map<string, LocatedRow> {
  const byId = new Map<string, LocatedRow>();
  for (const row of sortBySize(snapshot.loaded)) {
    if (byId.has(row.id)) {
      throw new RangeError(`Repeated item id in snapshot: ${row.id}`);
    }
    byId.set(row.id, { row, location: "loaded" });
  }
  for (const row of sortBySize(snapshot.staying)) {
    if (byId.has(row.id)) {
      throw new RangeError(`Repeated item id in snapshot: ${row.id}`);
    }
    byId.set(row.id, { row, location: "staying" });
  }
  return byId;
}

function sumTokens(rows: Iterable<LocatedRow>): number {
  let total = 0;
  for (const entry of rows) {
    total += entry.row.tokens;
  }
  return total;
}

function formatSigned(value: number): string {
  return value > 0 ? `+${value}` : `${value}`;
}

function formatRowLabel(
  kind: LoadedRow["kind"] | null,
  name: string | null,
  id: string,
): string {
  if (kind === null || name === null) {
    return `id ${id}`;
  }
  return `${kind} ${name} (id ${id})`;
}

function compareChanges(a: ConcurrentChange, b: ConcurrentChange): number {
  const magDiff = Math.abs(b.delta) - Math.abs(a.delta);
  if (magDiff !== 0) return magDiff;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

function describeUnrelatedChanges(
  changes: readonly ConcurrentChange[],
): string {
  return changes
    .map((change) => {
      const target = formatRowLabel(change.kind, change.name, change.id);
      if (change.change === "added") {
        return `${target} added (${formatSigned(change.delta)} tokens)`;
      }
      if (change.change === "removed") {
        return `${target} removed (${formatSigned(change.delta)} tokens)`;
      }
      if (change.change === "moved") {
        return `${target} moved from ${change.beforeLocation} to ${change.afterLocation} (${formatSigned(change.delta)} tokens)`;
      }
      return `${target} changed from ${change.beforeTokens} to ${change.afterTokens} tokens (${formatSigned(change.delta)})`;
    })
    .join("; ");
}

function analyzeStep(step: UnloadActionStep): UnloadReturnPerItemEntry {
  const accepted = step.unloadAccepted ?? true;
  const beforeMap = step.before ? indexSnapshot(step.before) : null;
  const afterMap = step.after ? indexSnapshot(step.after) : null;
  const targetBefore = beforeMap?.get(step.selectedId);
  const targetAfter = afterMap?.get(step.selectedId);
  const kind = targetBefore?.row.kind ?? targetAfter?.row.kind ?? null;
  const name = targetBefore?.row.name ?? targetAfter?.row.name ?? null;
  const label = formatRowLabel(kind, name, step.selectedId);

  if (beforeMap === null || afterMap === null) {
    const missing =
      beforeMap === null && afterMap === null
        ? "Both before and after snapshots are missing."
        : beforeMap === null
          ? "The before snapshot is missing."
          : "The refreshed after snapshot is missing (refresh failed).";
    return {
      selectedId: step.selectedId,
      kind,
      name,
      outcome: "missing-observation",
      previousSize: targetBefore?.row.tokens ?? null,
      remainingSize: targetAfter?.row.tokens ?? null,
      targetDelta: null,
      overallDelta: null,
      unrelatedDelta: null,
      unrelatedChanges: [],
      missingObservation: true,
      hasUnrelatedChanges: false,
      attributableToTargetOnly: false,
      note: `${label}: missing observation. ${missing} Previous reported size: ${targetBefore === undefined ? "unknown" : `about ${targetBefore.row.tokens} tokens`}. Remaining reported size: ${targetAfter === undefined ? "unknown" : `about ${targetAfter.row.tokens} tokens`}. Overall change cannot be attributed to this action.`,
    };
  }

  const beforeTotal = sumTokens(beforeMap.values());
  const afterTotal = sumTokens(afterMap.values());
  const overallDelta = afterTotal - beforeTotal;

  const unrelatedChanges: ConcurrentChange[] = [];
  for (const [id, previous] of beforeMap) {
    if (id === step.selectedId) continue;
    const current = afterMap.get(id);
    if (current === undefined) {
      unrelatedChanges.push({
        id,
        kind: previous.row.kind,
        name: previous.row.name,
        change: "removed",
        beforeTokens: previous.row.tokens,
        afterTokens: null,
        delta: -previous.row.tokens,
        beforeLocation: previous.location,
        afterLocation: null,
      });
    } else if (current.row.tokens !== previous.row.tokens) {
      unrelatedChanges.push({
        id,
        kind: current.row.kind,
        name: current.row.name,
        change: "resized",
        beforeTokens: previous.row.tokens,
        afterTokens: current.row.tokens,
        delta: current.row.tokens - previous.row.tokens,
        beforeLocation: previous.location,
        afterLocation: current.location,
      });
    } else if (current.location !== previous.location) {
      unrelatedChanges.push({
        id,
        kind: current.row.kind,
        name: current.row.name,
        change: "moved",
        beforeTokens: previous.row.tokens,
        afterTokens: current.row.tokens,
        delta: 0,
        beforeLocation: previous.location,
        afterLocation: current.location,
      });
    }
  }
  for (const [id, current] of afterMap) {
    if (id === step.selectedId || beforeMap.has(id)) continue;
    unrelatedChanges.push({
      id,
      kind: current.row.kind,
      name: current.row.name,
      change: "added",
      beforeTokens: null,
      afterTokens: current.row.tokens,
      delta: current.row.tokens,
      beforeLocation: null,
      afterLocation: current.location,
    });
  }
  unrelatedChanges.sort(compareChanges);

  const hasUnrelatedChanges = unrelatedChanges.length > 0;
  const hasUnrelatedSizeChange = unrelatedChanges.some(
    (change) => change.delta !== 0,
  );
  const unrelatedDelta = unrelatedChanges.reduce(
    (sum, change) => sum + change.delta,
    0,
  );

  if (targetBefore === undefined) {
    const caveat = hasUnrelatedChanges
      ? ` Unrelated concurrent changes: ${describeUnrelatedChanges(unrelatedChanges)}.`
      : "";
    return {
      selectedId: step.selectedId,
      kind,
      name,
      outcome: "unknown-target",
      previousSize: null,
      remainingSize: targetAfter?.row.tokens ?? null,
      targetDelta: null,
      overallDelta,
      unrelatedDelta,
      unrelatedChanges,
      missingObservation: true,
      hasUnrelatedChanges,
      attributableToTargetOnly: false,
      note: `${label}: missing observation — the selected id was not present before the action. Overall change: ${formatSigned(overallDelta)} tokens.${caveat} This view does not attribute the overall difference to this action.`,
    };
  }

  const previousSize = targetBefore.row.tokens;
  const remainingSize = targetAfter?.row.tokens ?? 0;
  const targetDelta = remainingSize - previousSize;

  let outcome: TargetOutcome;
  let statusText: string;
  if (!accepted) {
    outcome = "not-accepted";
    statusText = "unload was not accepted";
  } else if (targetAfter === undefined) {
    outcome = "removed";
    statusText = "removed from refreshed snapshot";
  } else if (targetAfter.location === "staying") {
    outcome = "retained";
    statusText = "still in context (retained)";
  } else {
    outcome = "still-loaded";
    statusText = "still loaded (for example, shared or still active)";
  }

  const attributableToTargetOnly = accepted && !hasUnrelatedSizeChange;
  const parts = [
    `${label}: ${statusText}.`,
    `Previous size: about ${previousSize} tokens.`,
    `Remaining retained size: about ${remainingSize} tokens.`,
    `Selected item change: ${formatSigned(targetDelta)} tokens.`,
    `Overall change: ${formatSigned(overallDelta)} tokens.`,
  ];

  if (!accepted) {
    parts.push(
      "Because the unload was not accepted, the overall change is not attributed to this button.",
    );
  }
  if (hasUnrelatedChanges) {
    parts.push(
      `Unrelated concurrent changes (${formatSigned(unrelatedDelta)} tokens net): ${describeUnrelatedChanges(unrelatedChanges)}.`,
    );
    parts.push(
      "The overall difference is not attributed to this button alone.",
    );
  }

  return {
    selectedId: step.selectedId,
    kind,
    name,
    outcome,
    previousSize,
    remainingSize,
    targetDelta,
    overallDelta,
    unrelatedDelta,
    unrelatedChanges,
    missingObservation: false,
    hasUnrelatedChanges,
    attributableToTargetOnly,
    note: parts.join(" "),
  };
}

/**
 * Compare consecutive unload snapshots by exact selected identity without
 * invoking any unload. Returns separate per-item previous, remaining, target
 * delta, and overall change figures plus the latest successful snapshot's
 * largest-first rows and warning.
 */
export function analyzeUnloadReturnPerItem(
  steps: readonly UnloadActionStep[],
): UnloadReturnPerItemReport {
  const entries = steps.map(analyzeStep);
  let latest: LoadedSnapshot | null = null;
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step.after !== undefined) {
      latest = step.after;
      break;
    }
    if (step.before !== undefined) {
      latest = step.before;
      break;
    }
  }
  return {
    entries,
    loaded: latest === null ? [] : sortBySize(latest.loaded),
    staying: latest === null ? [] : sortBySize(latest.staying),
    warning: latest === null ? null : latest.warning,
  };
}

/**
 * Render the existing largest-first loaded items view and refreshed warning,
 * followed by a read-only breakdown of reported return per selected action.
 */
export function renderUnloadReturnPerItemView(
  refreshed: LoadedSnapshot,
  steps: readonly UnloadActionStep[],
  notice?: string,
): PickerView {
  const base = loadedItemsView(refreshed, notice);
  const report = analyzeUnloadReturnPerItem(steps);
  if (report.entries.length === 0) {
    return base;
  }

  const items: ViewNode[] = report.entries.map((entry) => {
    const details: string[] = [entry.note];
    if (entry.missingObservation) {
      details.push("[missing observation]");
    }
    if (entry.hasUnrelatedChanges) {
      details.push("[unrelated concurrent change]");
    }
    return el("li", {}, details.join(" "));
  });

  const section = el(
    "section",
    {},
    el("h2", {}, "Reported return per unload action"),
    el("ul", {}, ...items),
  );

  return {
    ...base,
    body: [...base.body, section],
  };
}
