import {
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
} from "./loaded-items.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";
import { scoreWarningText, type ScoreWarning } from "./score-warning.ts";

export type SizeOrderMovementCause =
  "removed-leader" | "size-changed" | "newly-loaded";

export type SizeOrderMovementKind =
  | "no-active-items"
  | "unchanged"
  | "removal-only"
  | "size-change"
  | "newly-loaded"
  | "mixed";

export type SizeDelta = {
  readonly id: string;
  readonly kind: LoadedRow["kind"];
  readonly name: string;
  readonly beforeTokens: number;
  readonly afterTokens: number;
  readonly deltaTokens: number;
};

export type UnloadSizeOrderMovement = {
  readonly kind: SizeOrderMovementKind;
  readonly causes: readonly SizeOrderMovementCause[];
  readonly leaderSetChanged: boolean;
  readonly beforeLeaders: readonly LoadedRow[];
  readonly afterLeaders: readonly LoadedRow[];
  readonly beforeTied: boolean;
  readonly afterTied: boolean;
  readonly removedLeaders: readonly LoadedRow[];
  readonly removedLeadersStillCounting: readonly LoadedRow[];
  readonly newlyLoadedLeaders: readonly LoadedRow[];
  readonly expandedLeaders: readonly SizeDelta[];
  readonly shrunkPreviousLeaders: readonly SizeDelta[];
  readonly leaderSizeChanges: readonly SizeDelta[];
  readonly stayingRows: readonly LoadedRow[];
  readonly activeCount: number;
  readonly stayingCount: number;
  readonly warning: ScoreWarning;
  readonly scoreText: string;
  readonly summary: string;
};

function copyRow(row: LoadedRow): LoadedRow {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    tokens: row.tokens,
  };
}

function copyWarning(warning: ScoreWarning): ScoreWarning {
  return {
    score: warning.score,
    level: warning.level,
    label: warning.label,
    symbol: warning.symbol,
    message: warning.message,
    note: warning.note,
    confirm: warning.confirm,
  };
}

function validateAndSortSnapshot(
  snapshot: LoadedSnapshot,
  label: string,
): {
  readonly loaded: readonly LoadedRow[];
  readonly staying: readonly LoadedRow[];
} {
  const loaded = sortBySize(snapshot.loaded).map(copyRow);
  const staying = sortBySize(snapshot.staying).map(copyRow);
  const seenLoaded = new Set<string>();
  const seenStaying = new Set<string>();

  for (const row of loaded) {
    if (seenLoaded.has(row.id)) {
      throw new RangeError(
        `${label} snapshot contains repeated loaded item id: ${row.id}`,
      );
    }
    seenLoaded.add(row.id);
  }
  for (const row of staying) {
    if (seenStaying.has(row.id)) {
      throw new RangeError(
        `${label} snapshot contains repeated staying item id: ${row.id}`,
      );
    }
    if (seenLoaded.has(row.id)) {
      throw new RangeError(
        `${label} snapshot lists item id as both loaded and staying: ${row.id}`,
      );
    }
    seenStaying.add(row.id);
  }

  return { loaded, staying };
}

function largestRows(sortedRows: readonly LoadedRow[]): LoadedRow[] {
  if (sortedRows.length === 0) return [];
  const maxTokens = sortedRows[0]!.tokens;
  return sortedRows.filter((row) => row.tokens === maxTokens).map(copyRow);
}

function sameIdSet(
  left: readonly LoadedRow[],
  right: readonly LoadedRow[],
): boolean {
  if (left.length !== right.length) return false;
  const leftIds = new Set(left.map((row) => row.id));
  if (leftIds.size !== right.length) return false;
  for (const row of right) {
    if (!leftIds.has(row.id)) return false;
  }
  return true;
}

function buildNameCounts(rows: readonly LoadedRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.name, (counts.get(row.name) ?? 0) + 1);
  }
  return counts;
}

function formatRowLabel(
  row: LoadedRow,
  nameCounts: ReadonlyMap<string, number>,
): string {
  const repeated = (nameCounts.get(row.name) ?? 0) > 1;
  if (repeated) {
    return `${row.kind} ${row.name} (${row.id})`;
  }
  return `${row.kind} ${row.name}`;
}

function formatRowList(
  rows: readonly LoadedRow[],
  nameCounts: ReadonlyMap<string, number>,
): string {
  return rows.map((row) => formatRowLabel(row, nameCounts)).join(", ");
}

function formatDeltaList(
  deltas: readonly SizeDelta[],
  nameCounts: ReadonlyMap<string, number>,
): string {
  return deltas
    .map((delta) => {
      const label = formatRowLabel(
        {
          id: delta.id,
          kind: delta.kind,
          name: delta.name,
          tokens: delta.afterTokens,
        },
        nameCounts,
      );
      return `${label} (${delta.beforeTokens} to ${delta.afterTokens} tokens)`;
    })
    .join(", ");
}

function buildSummary(
  kind: SizeOrderMovementKind,
  beforeLeaders: readonly LoadedRow[],
  afterLeaders: readonly LoadedRow[],
  beforeTied: boolean,
  afterTied: boolean,
  removedLeaders: readonly LoadedRow[],
  removedLeadersStillCounting: readonly LoadedRow[],
  newlyLoadedLeaders: readonly LoadedRow[],
  expandedLeaders: readonly SizeDelta[],
  shrunkPreviousLeaders: readonly SizeDelta[],
  leaderSizeChanges: readonly SizeDelta[],
  stayingRows: readonly LoadedRow[],
  scoreText: string,
  nameCounts: ReadonlyMap<string, number>,
): string {
  const parts: string[] = [];

  if (kind === "no-active-items") {
    parts.push("No active loaded items remain.");
    if (stayingRows.length > 0) {
      parts.push(
        `Still counting in context (${stayingRows.length}): ${formatRowList(stayingRows, nameCounts)}.`,
      );
    }
    parts.push(`Score: ${scoreText}.`);
    return parts.join(" ");
  }

  const afterTokens = afterLeaders[0]!.tokens;
  const afterLabel = formatRowList(afterLeaders, nameCounts);
  const afterLeadPhrase = afterTied
    ? `Largest active items are tied at about ${afterTokens} tokens: ${afterLabel}.`
    : `Largest active item is ${afterLabel} at about ${afterTokens} tokens.`;

  if (kind === "unchanged") {
    parts.push(
      afterTied
        ? `Largest active items are unchanged and tied at about ${afterTokens} tokens: ${afterLabel}.`
        : `Largest active item is unchanged: ${afterLabel} at about ${afterTokens} tokens.`,
    );
  } else if (kind === "removal-only") {
    const removedPhrase =
      removedLeaders.length === 1
        ? `${formatRowList(removedLeaders, nameCounts)} was removed from active items.`
        : `${formatRowList(removedLeaders, nameCounts)} were removed from active items.`;
    parts.push(
      `${afterLeadPhrase} This changed solely because ${removedPhrase}`,
    );
  } else if (kind === "newly-loaded") {
    if (beforeLeaders.length === 0) {
      parts.push(
        `${afterLeadPhrase} This became largest because it was newly loaded.`,
      );
    } else {
      const reasonParts: string[] = [
        `newly loaded: ${formatRowList(newlyLoadedLeaders, nameCounts)}`,
      ];
      if (removedLeaders.length > 0) {
        reasonParts.push(
          `removed from active items: ${formatRowList(removedLeaders, nameCounts)}`,
        );
      }
      parts.push(
        `${afterLeadPhrase} This changed because of ${reasonParts.join("; ")}.`,
      );
    }
  } else if (kind === "size-change") {
    const reasonParts: string[] = [];
    if (expandedLeaders.length > 0) {
      reasonParts.push(
        `reported size increased: ${formatDeltaList(expandedLeaders, nameCounts)}`,
      );
    }
    if (shrunkPreviousLeaders.length > 0) {
      reasonParts.push(
        `previous largest size decreased: ${formatDeltaList(shrunkPreviousLeaders, nameCounts)}`,
      );
    }
    if (reasonParts.length === 0 && leaderSizeChanges.length > 0) {
      reasonParts.push(
        `reported size changed: ${formatDeltaList(leaderSizeChanges, nameCounts)}`,
      );
    }
    if (removedLeaders.length > 0) {
      reasonParts.push(
        `removed from active items: ${formatRowList(removedLeaders, nameCounts)}`,
      );
    }
    if (beforeTied && afterTied) {
      reasonParts.push("previous and refreshed largest items remain tied");
    }
    parts.push(
      `${afterLeadPhrase} This changed because of ${reasonParts.join("; ")}.`,
    );
  } else {
    const reasonParts: string[] = [];
    if (newlyLoadedLeaders.length > 0) {
      reasonParts.push(
        `newly loaded: ${formatRowList(newlyLoadedLeaders, nameCounts)}`,
      );
    }
    if (expandedLeaders.length > 0) {
      reasonParts.push(
        `reported size increased: ${formatDeltaList(expandedLeaders, nameCounts)}`,
      );
    }
    if (shrunkPreviousLeaders.length > 0) {
      reasonParts.push(
        `previous largest size decreased: ${formatDeltaList(shrunkPreviousLeaders, nameCounts)}`,
      );
    }
    if (removedLeaders.length > 0) {
      reasonParts.push(
        `removed from active items: ${formatRowList(removedLeaders, nameCounts)}`,
      );
    }
    parts.push(
      `${afterLeadPhrase} This changed because of ${reasonParts.join("; ")}.`,
    );
  }

  if (removedLeadersStillCounting.length > 0) {
    parts.push(
      `Still counting in context after unload: ${formatRowList(removedLeadersStillCounting, nameCounts)}.`,
    );
  } else if (stayingRows.length > 0) {
    parts.push(
      `Still counting in context (${stayingRows.length}): ${formatRowList(stayingRows, nameCounts)}.`,
    );
  }

  parts.push(`Score: ${scoreText}.`);
  return parts.join(" ");
}

export function explainUnloadSizeOrderMovement(
  before: LoadedSnapshot,
  after: LoadedSnapshot,
): UnloadSizeOrderMovement {
  const beforeData = validateAndSortSnapshot(before, "Previous");
  const afterData = validateAndSortSnapshot(after, "Refreshed");

  const beforeLoadedById = new Map(
    beforeData.loaded.map((row) => [row.id, row]),
  );
  const afterLoadedById = new Map(afterData.loaded.map((row) => [row.id, row]));
  const afterStayingById = new Map(
    afterData.staying.map((row) => [row.id, row]),
  );

  const beforeLeaders = largestRows(beforeData.loaded);
  const afterLeaders = largestRows(afterData.loaded);
  const beforeTied = beforeLeaders.length > 1;
  const afterTied = afterLeaders.length > 1;

  const leaderSetChanged = !sameIdSet(beforeLeaders, afterLeaders);

  const removedLeaders: LoadedRow[] = [];
  const removedLeadersStillCounting: LoadedRow[] = [];
  const shrunkPreviousLeaders: SizeDelta[] = [];
  const leaderSizeChanges: SizeDelta[] = [];

  for (const prev of beforeLeaders) {
    const next = afterLoadedById.get(prev.id);
    if (next === undefined) {
      removedLeaders.push(copyRow(prev));
      const staying = afterStayingById.get(prev.id);
      if (staying !== undefined) {
        removedLeadersStillCounting.push(copyRow(staying));
      }
    } else if (next.tokens !== prev.tokens) {
      const delta: SizeDelta = {
        id: next.id,
        kind: next.kind,
        name: next.name,
        beforeTokens: prev.tokens,
        afterTokens: next.tokens,
        deltaTokens: next.tokens - prev.tokens,
      };
      leaderSizeChanges.push(delta);
      if (next.tokens < prev.tokens) {
        shrunkPreviousLeaders.push(delta);
      }
    }
  }

  const newlyLoadedLeaders: LoadedRow[] = [];
  const expandedLeaders: SizeDelta[] = [];
  const leaderSizeChangeIds = new Set(leaderSizeChanges.map((d) => d.id));

  for (const next of afterLeaders) {
    const prev = beforeLoadedById.get(next.id);
    if (prev === undefined) {
      newlyLoadedLeaders.push(copyRow(next));
    } else if (next.tokens !== prev.tokens) {
      const delta: SizeDelta = {
        id: next.id,
        kind: next.kind,
        name: next.name,
        beforeTokens: prev.tokens,
        afterTokens: next.tokens,
        deltaTokens: next.tokens - prev.tokens,
      };
      if (!leaderSizeChangeIds.has(next.id)) {
        leaderSizeChanges.push(delta);
        leaderSizeChangeIds.add(next.id);
      }
      if (next.tokens > prev.tokens) {
        expandedLeaders.push(delta);
      }
    }
  }

  const causes: SizeOrderMovementCause[] = [];
  if (removedLeaders.length > 0 && leaderSetChanged) {
    causes.push("removed-leader");
  }
  if (leaderSizeChanges.length > 0) {
    causes.push("size-changed");
  }
  if (newlyLoadedLeaders.length > 0) {
    causes.push("newly-loaded");
  }

  let kind: SizeOrderMovementKind;
  if (afterLeaders.length === 0) {
    kind = "no-active-items";
  } else if (!leaderSetChanged) {
    kind = leaderSizeChanges.length > 0 ? "size-change" : "unchanged";
  } else if (newlyLoadedLeaders.length > 0 && leaderSizeChanges.length > 0) {
    kind = "mixed";
  } else if (newlyLoadedLeaders.length > 0) {
    kind = "newly-loaded";
  } else if (leaderSizeChanges.length > 0) {
    kind = "size-change";
  } else {
    kind = "removal-only";
  }

  const allDistinctRows = new Map<string, LoadedRow>();
  for (const row of [
    ...beforeData.loaded,
    ...beforeData.staying,
    ...afterData.loaded,
    ...afterData.staying,
  ]) {
    if (!allDistinctRows.has(row.id)) {
      allDistinctRows.set(row.id, row);
    }
  }
  const nameCounts = buildNameCounts([...allDistinctRows.values()]);

  const warning = copyWarning(after.warning);
  const scoreText = scoreWarningText(warning);

  const summary = buildSummary(
    kind,
    beforeLeaders,
    afterLeaders,
    beforeTied,
    afterTied,
    removedLeaders,
    removedLeadersStillCounting,
    newlyLoadedLeaders,
    expandedLeaders,
    shrunkPreviousLeaders,
    leaderSizeChanges,
    afterData.staying,
    scoreText,
    nameCounts,
  );

  return {
    kind,
    causes,
    leaderSetChanged,
    beforeLeaders,
    afterLeaders,
    beforeTied,
    afterTied,
    removedLeaders,
    removedLeadersStillCounting,
    newlyLoadedLeaders,
    expandedLeaders,
    shrunkPreviousLeaders,
    leaderSizeChanges,
    stayingRows: afterData.staying,
    activeCount: afterData.loaded.length,
    stayingCount: afterData.staying.length,
    warning,
    scoreText,
    summary,
  };
}

export function unloadSizeOrderMovementSection(
  movement: UnloadSizeOrderMovement,
): ViewElement {
  const allRows = new Map<string, LoadedRow>();
  for (const row of [
    ...movement.beforeLeaders,
    ...movement.afterLeaders,
    ...movement.removedLeaders,
    ...movement.removedLeadersStillCounting,
    ...movement.newlyLoadedLeaders,
    ...movement.stayingRows,
  ]) {
    if (!allRows.has(row.id)) {
      allRows.set(row.id, row);
    }
  }
  const nameCounts = buildNameCounts([...allRows.values()]);

  const children = [
    el("h2", {}, "Largest remaining item"),
    el("p", { role: "status" }, movement.summary),
    el(
      "p",
      {},
      el("strong", {}, `${movement.warning.symbol} ${movement.warning.label}`),
      ` ${movement.warning.score}`,
    ),
  ];

  if (movement.afterLeaders.length > 0) {
    children.push(
      el(
        "section",
        {},
        el(
          "h3",
          {},
          movement.afterTied
            ? "Active largest items (tied)"
            : "Active largest item",
        ),
        el(
          "ul",
          {},
          ...movement.afterLeaders.map((row) =>
            el(
              "li",
              {},
              `${formatRowLabel(row, nameCounts)} — about ${row.tokens} tokens (estimate)`,
            ),
          ),
        ),
      ),
    );
  }

  if (movement.stayingRows.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h3", {}, "Unloaded, still counting"),
        el(
          "ul",
          {},
          ...movement.stayingRows.map((row) =>
            el(
              "li",
              {},
              `${formatRowLabel(row, nameCounts)} — about ${row.tokens} tokens (estimate)`,
            ),
          ),
        ),
      ),
    );
  }

  return el("section", {}, ...children);
}

export function renderUnloadSizeOrderMovementView(
  before: LoadedSnapshot,
  after: LoadedSnapshot,
): PickerView {
  const movement = explainUnloadSizeOrderMovement(before, after);
  return {
    title: "Largest remaining item",
    body: [unloadSizeOrderMovementSection(movement)],
    announcement: movement.summary,
  };
}
