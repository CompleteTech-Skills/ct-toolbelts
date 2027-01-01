/** Read-only delta explaining how the live save selection differs from initial used-item checks. */

import type { BeltItem, ToolServerItem } from "../../core/src/belt-reader.ts";
import type {
  SaveQuestion,
  SaveQuestionItem,
} from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type SaveQuestionUsedSelectionDeltaItem = {
  readonly ref: ItemRef;
  readonly kind: BeltItem["kind"];
  readonly label: string;
  readonly displayLabel: string;
  readonly context: string;
};

export type SaveQuestionUsedSelectionDelta = {
  readonly hasChanges: boolean;
  readonly isEmptySelection: boolean;
  readonly initialCheckedCount: number;
  readonly currentSelectedCount: number;
  readonly leftOutUsed: readonly SaveQuestionUsedSelectionDeltaItem[];
  readonly addedUnused: readonly SaveQuestionUsedSelectionDeltaItem[];
  readonly summaryText: string;
};

type RawDeltaItem = {
  key: string;
  ref: ItemRef;
  kind: BeltItem["kind"];
  label: string;
  context: string;
  sourceDetail: string | null;
  baseDisplayLabel: string;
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

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function skillContext(item: Extract<BeltItem, { kind: "skill" }>): string {
  return `${item.repo}/${item.path}`;
}

function baseSkillDisplayLabel(label: string, context: string): string {
  return label.includes(context) ? label : `${label} (${context})`;
}

function toolServerKey(ref: ItemRef, item: ToolServerItem): string {
  return JSON.stringify([
    refKey(ref),
    "tool",
    item.server,
    item.package,
    item.url,
  ]);
}

function expandDeltaItems(
  entry: SaveQuestionItem,
  serversWithTools: ReadonlySet<string>,
): RawDeltaItem[] {
  const ref = freezeRef(entry.ref);
  if (entry.item.kind === "skill") {
    const { name, repo, path } = entry.item;
    const context = skillContext(entry.item);
    return [
      {
        key: JSON.stringify([refKey(ref), "skill", name, repo, path]),
        ref,
        kind: "skill",
        label: entry.label,
        context,
        sourceDetail: null,
        baseDisplayLabel: baseSkillDisplayLabel(entry.label, context),
      },
    ];
  }

  const toolItem = entry.item;
  const serverKey = toolServerKey(ref, toolItem);
  const sourceDetail = toolItem.package ?? toolItem.url ?? "local";
  if (toolItem.tools.length === 0) {
    if (serversWithTools.has(serverKey)) return [];
    const context = toolItem.server;
    const baseDisplayLabel = entry.label.includes(context)
      ? entry.label
      : `${entry.label} (${context})`;
    return [
      {
        key: serverKey,
        ref,
        kind: "tool",
        label: entry.label,
        context,
        sourceDetail,
        baseDisplayLabel,
      },
    ];
  }

  return toolItem.tools.map((tool) => {
    const context = `${toolItem.server}/${tool.name}`;
    return {
      key: JSON.stringify([serverKey, tool.name]),
      ref,
      kind: "tool",
      label: context,
      context,
      sourceDetail,
      baseDisplayLabel: context,
    };
  });
}

type FinalizedDeltaEntry = {
  readonly status: "left" | "added" | "same";
  readonly item: SaveQuestionUsedSelectionDeltaItem;
};

function finalizeDisplayLabels(
  items: ReadonlyArray<{
    raw: RawDeltaItem;
    status: "left" | "added" | "same";
  }>,
): FinalizedDeltaEntry[] {
  const baseCounts = new Map<string, number>();
  for (const { raw } of items) {
    baseCounts.set(
      raw.baseDisplayLabel,
      (baseCounts.get(raw.baseDisplayLabel) ?? 0) + 1,
    );
  }

  const withSource = items.map(({ raw, status }) => {
    const needsSource =
      (baseCounts.get(raw.baseDisplayLabel) ?? 0) > 1 &&
      raw.sourceDetail !== null;
    const candidate = needsSource
      ? `${raw.baseDisplayLabel} (${raw.sourceDetail})`
      : raw.baseDisplayLabel;
    return { raw, status, candidate };
  });

  const candidateCounts = new Map<string, number>();
  for (const entry of withSource) {
    candidateCounts.set(
      entry.candidate,
      (candidateCounts.get(entry.candidate) ?? 0) + 1,
    );
  }

  return withSource
    .map(({ raw, status, candidate }) => {
      const displayLabel =
        (candidateCounts.get(candidate) ?? 0) > 1
          ? `${candidate} (${raw.ref.kind} ID ${raw.ref.id})`
          : candidate;
      return {
        status,
        item: Object.freeze({
          ref: raw.ref,
          kind: raw.kind,
          label: raw.label,
          displayLabel,
          context: raw.context,
        }),
      };
    })
    .sort(
      (a, b) =>
        compareText(a.item.displayLabel, b.item.displayLabel) ||
        compareText(a.item.ref.kind, b.item.ref.kind) ||
        compareText(a.item.ref.id, b.item.ref.id),
    );
}

function formatSummaryList(
  items: readonly SaveQuestionUsedSelectionDeltaItem[],
): string {
  return items.map((item) => item.displayLabel).join(", ");
}

function buildSummaryText(
  isEmptySelection: boolean,
  leftOutUsed: readonly SaveQuestionUsedSelectionDeltaItem[],
  addedUnused: readonly SaveQuestionUsedSelectionDeltaItem[],
): string {
  if (leftOutUsed.length === 0 && addedUnused.length === 0) {
    return "";
  }

  const parts: string[] = [];
  if (leftOutUsed.length > 0) {
    parts.push(
      `left out ${formatCount(leftOutUsed.length, "used item", "used items")} (${formatSummaryList(leftOutUsed)})`,
    );
  }
  if (addedUnused.length > 0) {
    parts.push(
      `added ${formatCount(addedUnused.length, "unused item", "unused items")} (${formatSummaryList(addedUnused)})`,
    );
  }

  const prefix = isEmptySelection
    ? "No items selected. Changes from used items: "
    : "Changes from used items: ";
  return `${prefix}${parts.join("; ")}.`;
}

/**
 * Compare the live `selected` references against `question`'s initial checked
 * used items. For each typed reference, count each named skill per folder
 * and each named tool per server origin once. Only show the server itself
 * when none of its rows name tools. A checked row marks its whole reference
 * as used, just as in the default selection. The save path checks revisions
 * for conflicts. Results are independent of candidate order. This comparison
 * never mutates inputs or writes to storage.
 */
export function compareSaveQuestionUsedSelection(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): SaveQuestionUsedSelectionDelta {
  const initialKeys = new Set<string>();
  const serversWithTools = new Set<string>();
  for (const { ref, checked, item } of question.items) {
    if (checked) initialKeys.add(refKey(ref));
    if (item.kind === "tool" && item.tools.length > 0) {
      serversWithTools.add(toolServerKey(ref, item));
    }
  }

  const selectedKeys = new Set<string>();
  for (const ref of selected ?? []) {
    if (
      ref &&
      typeof ref === "object" &&
      typeof ref.kind === "string" &&
      typeof ref.id === "string"
    ) {
      selectedKeys.add(refKey(ref));
    }
  }

  const distinct = new Map<string, RawDeltaItem>();
  for (const entry of question.items) {
    for (const raw of expandDeltaItems(entry, serversWithTools)) {
      const previous = distinct.get(raw.key);
      // A short label sorts before its folder-qualified variants.
      if (!previous || compareText(raw.label, previous.label) < 0) {
        distinct.set(raw.key, raw);
      }
    }
  }

  let initialCheckedCount = 0;
  let currentSelectedCount = 0;
  const rawMeta: Array<{
    raw: RawDeltaItem;
    status: "left" | "added" | "same";
  }> = [];

  for (const raw of distinct.values()) {
    const key = refKey(raw.ref);
    const wasChecked = initialKeys.has(key);
    const isSelected = selected ? selectedKeys.has(key) : wasChecked;
    if (wasChecked) initialCheckedCount++;
    if (isSelected) currentSelectedCount++;
    const status =
      wasChecked === isSelected ? "same" : wasChecked ? "left" : "added";
    rawMeta.push({ raw, status });
  }

  const finalized = finalizeDisplayLabels(rawMeta);
  const leftOutUsed: SaveQuestionUsedSelectionDeltaItem[] = [];
  const addedUnused: SaveQuestionUsedSelectionDeltaItem[] = [];
  for (const entry of finalized) {
    if (entry.status === "left") leftOutUsed.push(entry.item);
    else if (entry.status === "added") addedUnused.push(entry.item);
  }
  const hasChanges = leftOutUsed.length > 0 || addedUnused.length > 0;
  const isEmptySelection = currentSelectedCount === 0;

  return Object.freeze({
    hasChanges,
    isEmptySelection,
    initialCheckedCount,
    currentSelectedCount,
    leftOutUsed: Object.freeze(leftOutUsed),
    addedUnused: Object.freeze(addedUnused),
    summaryText: buildSummaryText(isEmptySelection, leftOutUsed, addedUnused),
  });
}

function renderDeltaList(
  heading: string,
  items: readonly SaveQuestionUsedSelectionDeltaItem[],
): ViewNode[] {
  if (items.length === 0) return [];
  return [
    el("h4", {}, `${heading} (${items.length})`),
    el("ul", {}, ...items.map((item) => el("li", {}, item.displayLabel))),
  ];
}

/**
 * Render a concise, read-only accessible summary of how the live selection
 * differs from the initial used-item checkboxes. Returns `null` when the
 * selection matches the initial used items so the summary disappears.
 */
export function saveQuestionUsedSelectionDeltaView(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): ViewElement | null {
  const delta = compareSaveQuestionUsedSelection(question, selected);
  if (!delta.hasChanges) return null;

  return el(
    "section",
    {
      "aria-label": "Selection changes from used items",
      role: "status",
      "aria-live": "polite",
      "aria-atomic": "true",
    },
    el("p", {}, delta.summaryText),
    ...renderDeltaList("Used items left out", delta.leftOutUsed),
    ...renderDeltaList("Unused items added", delta.addedUnused),
  );
}
