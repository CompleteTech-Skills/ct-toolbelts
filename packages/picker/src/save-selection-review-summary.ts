/** Read-only summary fragment showing how a save selection differs from initial used-item checks. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type SaveSelectionItemSummary = {
  readonly ref: ItemRef;
  readonly label: string;
};

export type SaveSelectionServerGroup = {
  readonly server: string;
  readonly toolCount: number;
  readonly tools: readonly string[];
};

export type SaveSelectionState = "empty" | "all" | "partial";

export type SaveSelectionReviewSummary = {
  readonly suggestedName: string;
  readonly selectionState: SaveSelectionState;
  readonly totalCount: number;
  readonly selectedCount: number;
  readonly initialCheckedCount: number;
  readonly skillCount: number;
  readonly toolCount: number;
  readonly serverCount: number;
  readonly serverGroups: readonly SaveSelectionServerGroup[];
  readonly leftOut: readonly SaveSelectionItemSummary[];
  readonly included: readonly SaveSelectionItemSummary[];
  readonly hasChanges: boolean;
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function freezeRef(ref: ItemRef): ItemRef {
  return Object.freeze({ kind: ref.kind, id: ref.id });
}

function formatCount(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function selectionStatusText(summary: SaveSelectionReviewSummary): string {
  if (summary.totalCount === 0) {
    return "No items available to select (0 of 0).";
  }
  if (summary.selectionState === "empty") {
    return `No items selected (0 of ${summary.totalCount}).`;
  }
  if (summary.selectionState === "all") {
    return `All items selected (${summary.selectedCount} of ${summary.totalCount}).`;
  }
  return `${summary.selectedCount} of ${summary.totalCount} items selected.`;
}

function selectedBreakdownParts(summary: SaveSelectionReviewSummary): string[] {
  const parts: string[] = [];
  if (summary.skillCount > 0) {
    parts.push(formatCount(summary.skillCount, "skill", "skills"));
  }
  if (summary.toolCount > 0) {
    parts.push(
      `${formatCount(summary.toolCount, "tool", "tools")} across ${formatCount(summary.serverCount, "server", "servers")}`,
    );
  }
  return parts;
}

function renderItemList(
  heading: string,
  items: readonly SaveSelectionItemSummary[],
): ViewNode[] {
  if (items.length === 0) return [];
  return [
    el("h4", {}, `${heading} (${items.length})`),
    el(
      "ul",
      {},
      ...items.map((item) =>
        el(
          "li",
          {},
          item.label,
          el("small", {}, ` (${item.ref.kind}: ${item.ref.id})`),
        ),
      ),
    ),
  ];
}

/**
 * Summarize how `selected` differs from `question`'s initial checked items.
 *
 * Matches strictly by typed `ItemRef` (`kind` and `id`), counts individual
 * tools before grouping them by server, preserves `question.suggestedName`,
 * and distinguishes an empty selection from all items selected. Never mutates
 * `question` or `selected`.
 */
export function summarizeSaveSelection(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): SaveSelectionReviewSummary {
  const knownKeys = new Set(question.items.map((entry) => refKey(entry.ref)));
  const selectedKeys = new Set<string>();
  const sourceSelection =
    selected ??
    question.items.filter((entry) => entry.checked).map((entry) => entry.ref);

  for (const ref of sourceSelection) {
    if (
      ref &&
      typeof ref === "object" &&
      typeof ref.kind === "string" &&
      typeof ref.id === "string"
    ) {
      const key = refKey(ref);
      if (knownKeys.has(key)) {
        selectedKeys.add(key);
      }
    }
  }

  let initialCheckedCount = 0;
  let selectedCount = 0;
  let skillCount = 0;
  let toolCount = 0;
  const serverTools = new Map<string, string[]>();
  const leftOut: SaveSelectionItemSummary[] = [];
  const included: SaveSelectionItemSummary[] = [];

  for (const entry of question.items) {
    const key = refKey(entry.ref);
    const isSelected = selectedKeys.has(key);
    if (entry.checked) initialCheckedCount++;
    if (isSelected) {
      selectedCount++;
      if (entry.item.kind === "skill") {
        skillCount++;
      } else {
        for (const tool of entry.item.tools) {
          toolCount++;
          const list = serverTools.get(entry.item.server);
          if (list) {
            list.push(tool.name);
          } else {
            serverTools.set(entry.item.server, [tool.name]);
          }
        }
      }
    }
    if (entry.checked && !isSelected) {
      leftOut.push(
        Object.freeze({ ref: freezeRef(entry.ref), label: entry.label }),
      );
    } else if (!entry.checked && isSelected) {
      included.push(
        Object.freeze({ ref: freezeRef(entry.ref), label: entry.label }),
      );
    }
  }

  const totalCount = question.items.length;
  const selectionState: SaveSelectionState =
    totalCount === 0 || selectedCount === 0
      ? "empty"
      : selectedCount === totalCount
        ? "all"
        : "partial";

  const serverGroups: SaveSelectionServerGroup[] = [];
  for (const [server, tools] of serverTools) {
    serverGroups.push(
      Object.freeze({
        server,
        toolCount: tools.length,
        tools: Object.freeze([...tools]),
      }),
    );
  }

  return Object.freeze({
    suggestedName: question.suggestedName,
    selectionState,
    totalCount,
    selectedCount,
    initialCheckedCount,
    skillCount,
    toolCount,
    serverCount: serverGroups.length,
    serverGroups: Object.freeze(serverGroups),
    leftOut: Object.freeze(leftOut),
    included: Object.freeze(included),
    hasChanges: leftOut.length > 0 || included.length > 0,
  });
}

/**
 * Render a read-only picker fragment summarizing how the current selection
 * differs from the save question's initial used-item checks.
 */
export function saveSelectionReviewSummary(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): ViewElement {
  const summary = summarizeSaveSelection(question, selected);
  const children: ViewNode[] = [
    el("h3", {}, "Selection review summary"),
    el("p", {}, "Suggested name: ", el("code", {}, summary.suggestedName)),
    el("p", {}, selectionStatusText(summary)),
  ];

  const breakdownParts = selectedBreakdownParts(summary);
  if (breakdownParts.length > 0) {
    children.push(
      el("p", {}, `Selected items: ${breakdownParts.join(" and ")}.`),
    );
  }

  if (summary.serverGroups.length > 0) {
    children.push(
      el(
        "ul",
        {},
        ...summary.serverGroups.map((group) =>
          el(
            "li",
            {},
            `${group.server}: ${formatCount(group.toolCount, "tool", "tools")} (${group.tools.join(", ")})`,
          ),
        ),
      ),
    );
  }

  if (!summary.hasChanges) {
    children.push(el("p", {}, "No changes from the initial used-item checks."));
  } else {
    children.push(
      ...renderItemList("Used items left out", summary.leftOut),
      ...renderItemList("Unused items included", summary.included),
    );
  }

  return el(
    "section",
    { "aria-label": "Selection review summary" },
    ...children,
  );
}
