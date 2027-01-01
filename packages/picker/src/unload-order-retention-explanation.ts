import {
  loadedItemsView,
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
} from "./loaded-items.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";
import type { NewSessionSupport } from "./retained-items.ts";

export type UnloadOrderStatus =
  "empty" | "only-retained" | "actionable-first" | "retained-before-actionable";

export type UnloadOrderEntry = {
  row: LoadedRow;
  status: "actionable" | "retained";
};

export type UnloadOrderRetentionExplanation = {
  status: UnloadOrderStatus;
  orderedRows: readonly UnloadOrderEntry[];
  firstActionable: LoadedRow | null;
  precedingRetainedRows: readonly LoadedRow[];
  precedingRetainedCount: number;
  precedingRetainedTokens: number;
  largerRetainedRows: readonly LoadedRow[];
  largerRetainedCount: number;
  largerRetainedTokens: number;
  tiedPrecedingRetainedRows: readonly LoadedRow[];
  tiedPrecedingRetainedCount: number;
  tiedPrecedingRetainedTokens: number;
};

export type UnloadOrderRetentionResult = {
  snapshot: LoadedSnapshot;
  explanation: UnloadOrderRetentionExplanation;
  view: PickerView;
};

function rowKey(row: LoadedRow): string {
  return JSON.stringify([row.id, row.kind, row.name, row.tokens]);
}

function sumTokens(rows: readonly LoadedRow[]): number {
  let total = 0;
  for (const row of rows) total += row.tokens;
  return total;
}

function rowLabel(row: LoadedRow): string {
  return `${row.kind}: ${row.name} — about ${row.tokens} tokens (estimate)`;
}

function pluralRows(count: number): string {
  return count === 1 ? "1 row" : `${count} rows`;
}

/**
 * Explains a largest-first loaded/retained list built with sortBySize from an
 * existing LoadedSnapshot without mutating or reordering the picker view.
 */
export function explainUnloadOrderRetention(
  snapshot: LoadedSnapshot,
): UnloadOrderRetentionExplanation {
  const statusQueues = new Map<string, Array<"actionable" | "retained">>();
  const enqueue = (row: LoadedRow, status: "actionable" | "retained") => {
    const key = rowKey(row);
    let queue = statusQueues.get(key);
    if (queue === undefined) {
      queue = [];
      statusQueues.set(key, queue);
    }
    queue.push(status);
  };

  for (const row of snapshot.loaded) enqueue(row, "actionable");
  for (const row of snapshot.staying) enqueue(row, "retained");

  const sorted = sortBySize([...snapshot.loaded, ...snapshot.staying]);
  const orderedRows: UnloadOrderEntry[] = sorted.map((row) => {
    const queue = statusQueues.get(rowKey(row));
    const status = queue?.shift() ?? "retained";
    return { row, status };
  });

  if (orderedRows.length === 0) {
    return {
      status: "empty",
      orderedRows,
      firstActionable: null,
      precedingRetainedRows: [],
      precedingRetainedCount: 0,
      precedingRetainedTokens: 0,
      largerRetainedRows: [],
      largerRetainedCount: 0,
      largerRetainedTokens: 0,
      tiedPrecedingRetainedRows: [],
      tiedPrecedingRetainedCount: 0,
      tiedPrecedingRetainedTokens: 0,
    };
  }

  const firstIndex = orderedRows.findIndex(
    (entry) => entry.status === "actionable",
  );
  if (firstIndex === -1) {
    const precedingRetainedRows = orderedRows.map((entry) => entry.row);
    return {
      status: "only-retained",
      orderedRows,
      firstActionable: null,
      precedingRetainedRows,
      precedingRetainedCount: precedingRetainedRows.length,
      precedingRetainedTokens: sumTokens(precedingRetainedRows),
      largerRetainedRows: [],
      largerRetainedCount: 0,
      largerRetainedTokens: 0,
      tiedPrecedingRetainedRows: [],
      tiedPrecedingRetainedCount: 0,
      tiedPrecedingRetainedTokens: 0,
    };
  }

  const firstActionable = orderedRows[firstIndex].row;
  const precedingRetainedRows = orderedRows
    .slice(0, firstIndex)
    .map((entry) => entry.row);
  const largerRetainedRows = precedingRetainedRows.filter(
    (row) => row.tokens > firstActionable.tokens,
  );
  const tiedPrecedingRetainedRows = precedingRetainedRows.filter(
    (row) => row.tokens === firstActionable.tokens,
  );

  return {
    status:
      firstIndex === 0 ? "actionable-first" : "retained-before-actionable",
    orderedRows,
    firstActionable,
    precedingRetainedRows,
    precedingRetainedCount: precedingRetainedRows.length,
    precedingRetainedTokens: sumTokens(precedingRetainedRows),
    largerRetainedRows,
    largerRetainedCount: largerRetainedRows.length,
    largerRetainedTokens: sumTokens(largerRetainedRows),
    tiedPrecedingRetainedRows,
    tiedPrecedingRetainedCount: tiedPrecedingRetainedRows.length,
    tiedPrecedingRetainedTokens: sumTokens(tiedPrecedingRetainedRows),
  };
}

/**
 * Renders a read-only explanation alongside the existing loaded items view
 * describing retained entries that precede the first actionable row in a
 * hypothetical combined largest-first order.
 */
export function unloadOrderRetentionSection(
  snapshot: LoadedSnapshot,
): ViewElement {
  const explanation = explainUnloadOrderRetention(snapshot);
  const children = [
    el("h2", {}, "Retained rows in a combined largest-first order"),
  ];

  if (explanation.status === "empty") {
    children.push(el("p", {}, "No loaded or retained items are listed."));
  } else if (explanation.status === "only-retained") {
    children.push(
      el(
        "p",
        {},
        `No loaded row can currently be unloaded. ${pluralRows(explanation.precedingRetainedCount)} retained in context still occupy about ${explanation.precedingRetainedTokens} tokens (estimate).`,
      ),
    );
    children.push(
      el(
        "ul",
        {},
        ...explanation.precedingRetainedRows.map((row) =>
          el(
            "li",
            {},
            `${rowLabel(row)} (retained, cannot currently be unloaded)`,
          ),
        ),
      ),
    );
  } else if (explanation.firstActionable !== null) {
    children.push(
      el(
        "p",
        {},
        `First actionable row: ${rowLabel(explanation.firstActionable)}.`,
      ),
    );
    if (explanation.status === "actionable-first") {
      children.push(
        el(
          "p",
          {},
          "In a combined largest-first order, 0 larger retained rows would precede the first actionable row.",
        ),
      );
    } else if (
      explanation.largerRetainedCount > 0 &&
      explanation.tiedPrecedingRetainedCount === 0
    ) {
      children.push(
        el(
          "p",
          {},
          `In a combined largest-first order, ${explanation.largerRetainedCount} larger retained ${explanation.largerRetainedCount === 1 ? "row would precede" : "rows would precede"} it, still occupying about ${explanation.largerRetainedTokens} tokens (estimate).`,
        ),
      );
    } else if (
      explanation.largerRetainedCount === 0 &&
      explanation.tiedPrecedingRetainedCount > 0
    ) {
      children.push(
        el(
          "p",
          {},
          `In a combined largest-first order, 0 larger retained rows would precede it. ${explanation.tiedPrecedingRetainedCount} same-size retained ${explanation.tiedPrecedingRetainedCount === 1 ? "row would precede" : "rows would precede"} it due to tie-breaking order, still occupying about ${explanation.tiedPrecedingRetainedTokens} tokens (estimate).`,
        ),
      );
    } else {
      children.push(
        el(
          "p",
          {},
          `In a combined largest-first order, ${explanation.largerRetainedCount} larger retained ${explanation.largerRetainedCount === 1 ? "row would precede" : "rows would precede"} it (about ${explanation.largerRetainedTokens} tokens (estimate)) and ${explanation.tiedPrecedingRetainedCount} same-size retained ${explanation.tiedPrecedingRetainedCount === 1 ? "row would precede" : "rows would precede"} it due to tie-breaking order (about ${explanation.tiedPrecedingRetainedTokens} tokens (estimate)). Total preceding retained in that order: ${pluralRows(explanation.precedingRetainedCount)}, about ${explanation.precedingRetainedTokens} tokens (estimate).`,
        ),
      );
    }

    if (explanation.precedingRetainedRows.length > 0) {
      children.push(
        el(
          "ul",
          {},
          ...explanation.precedingRetainedRows.map((row) =>
            el(
              "li",
              {},
              `${rowLabel(row)} (retained, cannot currently be unloaded)`,
            ),
          ),
        ),
      );
    }
  }

  children.push(
    el(
      "p",
      {},
      "These estimates describe current size and order only; they do not promise a token reduction.",
    ),
  );

  return el(
    "section",
    {
      "aria-label":
        "Hypothetical combined largest-first order for retained rows",
    },
    ...children,
  );
}

/**
 * Adds the read-only retention order explanation alongside the existing loaded
 * items view without moving buttons, changing ordering, or altering notices.
 * Its largest-first comparison is hypothetical; it does not describe the
 * rendered order of loaded and retained sections.
 */
export function loadedItemsWithUnloadOrderRetention(
  snapshot: LoadedSnapshot,
  notice?: string,
  newSession?: NewSessionSupport,
): PickerView {
  const base = loadedItemsView(snapshot, notice, newSession);
  return {
    title: base.title,
    body: [...base.body, unloadOrderRetentionSection(snapshot)],
    announcement: base.announcement,
  };
}

/**
 * Recomputes the explanation and view from a supplied snapshot reader without
 * invoking any unload handler.
 */
export async function refreshUnloadOrderRetention(
  read: () => Promise<LoadedSnapshot>,
  notice?: string,
  newSession?: NewSessionSupport,
): Promise<UnloadOrderRetentionResult> {
  const snapshot = await read();
  return {
    snapshot,
    explanation: explainUnloadOrderRetention(snapshot),
    view: loadedItemsWithUnloadOrderRetention(snapshot, notice, newSession),
  };
}
