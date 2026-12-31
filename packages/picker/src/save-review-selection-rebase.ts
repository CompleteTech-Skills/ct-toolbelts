/** Rebase explicit save-question checkbox edits onto a rebuilt SaveQuestion. */

import type {
  SaveQuestion,
  SaveQuestionItem,
} from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import { saveQuestionView } from "./save-belt-screen.ts";

export type SaveReviewDraft = {
  readonly name?: string;
  readonly selected: readonly ItemRef[];
  readonly message?: string;
};

export type RebasedChangedItem = {
  readonly ref: ItemRef;
  readonly previousItem: SaveQuestionItem;
  readonly nextItem: SaveQuestionItem;
  readonly wasSelected: boolean;
  readonly wasExplicitlyEdited: boolean;
  readonly refreshedChecked: boolean;
};

export type RebasedRemovedItem = {
  readonly ref: ItemRef;
  readonly previousItem: SaveQuestionItem;
  readonly wasSelected: boolean;
  readonly wasExplicitlyEdited: boolean;
};

export type RebasedAddedItem = {
  readonly ref: ItemRef;
  readonly nextItem: SaveQuestionItem;
  readonly selected: boolean;
};

export type SaveReviewSelectionRebase = {
  readonly question: SaveQuestion;
  readonly name: string;
  readonly namePreserved: boolean;
  readonly selected: readonly ItemRef[];
  readonly carriedSelections: readonly ItemRef[];
  readonly carriedDeselections: readonly ItemRef[];
  readonly followedDefaults: readonly ItemRef[];
  readonly removed: readonly RebasedRemovedItem[];
  readonly changed: readonly RebasedChangedItem[];
  readonly added: readonly RebasedAddedItem[];
  readonly reordered: boolean;
  readonly needsFreshReview: boolean;
  readonly message?: string;
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function freezeRef(ref: ItemRef): ItemRef {
  return Object.freeze({ kind: ref.kind, id: ref.id });
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => canonicalValue(entry));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = canonicalValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

function itemDefinitionKey(item: SaveQuestionItem): string {
  return JSON.stringify(canonicalValue(item.item));
}

function indexByRef(
  items: readonly SaveQuestionItem[],
): Map<string, SaveQuestionItem> {
  const map = new Map<string, SaveQuestionItem>();
  for (const item of items) {
    const key = refKey(item.ref);
    if (!map.has(key)) {
      map.set(key, item);
    }
  }
  return map;
}

function selectedKeySet(
  selected: readonly ItemRef[],
  knownKeys: ReadonlySet<string>,
): Set<string> {
  const keys = new Set<string>();
  for (const ref of selected) {
    if (
      ref &&
      typeof ref === "object" &&
      typeof ref.kind === "string" &&
      typeof ref.id === "string"
    ) {
      const key = refKey(ref);
      if (knownKeys.has(key)) {
        keys.add(key);
      }
    }
  }
  return keys;
}

function versionDetail(entry: SaveQuestionItem): string {
  if (entry.item.kind === "skill") {
    return `${entry.item.repo}/${entry.item.path}@${entry.item.commit.slice(0, 12)}`;
  }
  const source = entry.item.package ?? entry.item.url ?? entry.item.server;
  const tools = entry.item.tools
    .map((tool) => `${tool.name} (${tool.fingerprint.slice(0, 19)})`)
    .join(", ");
  return tools ? `${source}: ${tools}` : source;
}

function formatRefSuffix(ref: ItemRef): string {
  return ` (${ref.kind}: ${ref.id})`;
}

/**
 * Rebase a user's explicit checkbox edits and edited belt name from
 * `previousQuestion` onto a rebuilt `refreshedQuestion`.
 *
 * - Matches candidates strictly by `(ref.kind, ref.id)` and exact `item` definition.
 * - Carries explicit selections and deselections across pure reordering.
 * - Leaves previously untouched rows following `refreshedQuestion`'s used defaults.
 * - Calls out changed definitions for fresh review and leaves them unchecked.
 * - Reports removed rows separately and omits them from the rebased selection.
 * - Never mutates inputs, saves automatically, or persists preferences.
 */
export function rebaseSaveReviewSelection(
  previousQuestion: SaveQuestion,
  previousDraft: SaveReviewDraft,
  refreshedQuestion: SaveQuestion,
): SaveReviewSelectionRebase {
  const oldByKey = indexByRef(previousQuestion.items);
  const nextByKey = indexByRef(refreshedQuestion.items);
  const oldKnownKeys = new Set(oldByKey.keys());
  const oldSelectedKeys = selectedKeySet(previousDraft.selected, oldKnownKeys);

  const selected: ItemRef[] = [];
  const carriedSelections: ItemRef[] = [];
  const carriedDeselections: ItemRef[] = [];
  const followedDefaults: ItemRef[] = [];
  const removed: RebasedRemovedItem[] = [];
  const changed: RebasedChangedItem[] = [];
  const added: RebasedAddedItem[] = [];

  const matchedIdenticalKeys = new Set<string>();
  const nextMatchedOrder: string[] = [];

  for (const nextItem of refreshedQuestion.items) {
    const key = refKey(nextItem.ref);
    const oldItem = oldByKey.get(key);
    const frozenRef = freezeRef(nextItem.ref);

    if (!oldItem) {
      const isSelected = nextItem.checked;
      added.push(
        Object.freeze({
          ref: frozenRef,
          nextItem,
          selected: isSelected,
        }),
      );
      if (isSelected) {
        selected.push(frozenRef);
      }
      continue;
    }

    const wasSelected = oldSelectedKeys.has(key);
    const wasExplicitlyEdited = wasSelected !== oldItem.checked;

    if (itemDefinitionKey(oldItem) !== itemDefinitionKey(nextItem)) {
      changed.push(
        Object.freeze({
          ref: frozenRef,
          previousItem: oldItem,
          nextItem,
          wasSelected,
          wasExplicitlyEdited,
          refreshedChecked: nextItem.checked,
        }),
      );
      continue;
    }

    matchedIdenticalKeys.add(key);
    nextMatchedOrder.push(key);

    if (wasExplicitlyEdited) {
      if (wasSelected) {
        carriedSelections.push(frozenRef);
        selected.push(frozenRef);
      } else {
        carriedDeselections.push(frozenRef);
      }
    } else {
      followedDefaults.push(frozenRef);
      if (nextItem.checked) {
        selected.push(frozenRef);
      }
    }
  }

  const oldMatchedOrder: string[] = [];
  for (const oldItem of previousQuestion.items) {
    const key = refKey(oldItem.ref);
    if (matchedIdenticalKeys.has(key)) {
      oldMatchedOrder.push(key);
    }
    if (!nextByKey.has(key)) {
      const wasSelected = oldSelectedKeys.has(key);
      removed.push(
        Object.freeze({
          ref: freezeRef(oldItem.ref),
          previousItem: oldItem,
          wasSelected,
          wasExplicitlyEdited: wasSelected !== oldItem.checked,
        }),
      );
    }
  }

  const reordered = oldMatchedOrder.some(
    (key, index) => key !== nextMatchedOrder[index],
  );
  const namePreserved =
    previousDraft.name !== undefined &&
    previousDraft.name !== previousQuestion.suggestedName;
  const name = namePreserved
    ? previousDraft.name!
    : refreshedQuestion.suggestedName;

  return Object.freeze({
    question: refreshedQuestion,
    name,
    namePreserved,
    selected: Object.freeze(selected),
    carriedSelections: Object.freeze(carriedSelections),
    carriedDeselections: Object.freeze(carriedDeselections),
    followedDefaults: Object.freeze(followedDefaults),
    removed: Object.freeze(removed),
    changed: Object.freeze(changed),
    added: Object.freeze(added),
    reordered,
    needsFreshReview: changed.length > 0,
    ...(previousDraft.message !== undefined
      ? { message: previousDraft.message }
      : {}),
  });
}

function formatCount(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** Render a read-only summary of what changed when the save question was rebuilt. */
export function saveReviewSelectionRebaseSummary(
  rebase: SaveReviewSelectionRebase,
): ViewElement {
  const children: ViewNode[] = [
    el("h3", {}, "Rebuilt save review"),
    el(
      "p",
      {},
      "Nothing has been saved yet. Review the updated list below before choosing Save.",
    ),
  ];

  if (rebase.namePreserved) {
    children.push(
      el("p", {}, "Kept your edited belt name: ", el("code", {}, rebase.name)),
    );
  }

  if (
    rebase.carriedSelections.length > 0 ||
    rebase.carriedDeselections.length > 0
  ) {
    const parts: string[] = [];
    if (rebase.carriedSelections.length > 0) {
      parts.push(
        `${formatCount(rebase.carriedSelections.length, "selection", "selections")} kept`,
      );
    }
    if (rebase.carriedDeselections.length > 0) {
      parts.push(
        `${formatCount(rebase.carriedDeselections.length, "deselection", "deselections")} kept`,
      );
    }
    children.push(
      el(
        "p",
        {},
        rebase.reordered
          ? `Carried your explicit edits across the reordered list: ${parts.join(", ")}.`
          : `Carried your explicit edits: ${parts.join(", ")}.`,
      ),
    );
  }

  if (rebase.changed.length > 0) {
    children.push(
      el(
        "h4",
        {},
        `Changed versions needing fresh review (${rebase.changed.length})`,
      ),
      el(
        "p",
        {},
        "These items changed definition since your earlier edit and were left unchecked for fresh review.",
      ),
      el(
        "ul",
        {},
        ...rebase.changed.map((entry) =>
          el(
            "li",
            {},
            entry.nextItem.label,
            el("small", {}, formatRefSuffix(entry.ref)),
            " — ",
            `previous: ${versionDetail(entry.previousItem)}; refreshed: ${versionDetail(entry.nextItem)}`,
            entry.wasSelected ? " (previously checked)" : "",
          ),
        ),
      ),
    );
  }

  if (rebase.removed.length > 0) {
    children.push(
      el("h4", {}, `Removed items (${rebase.removed.length})`),
      el(
        "ul",
        {},
        ...rebase.removed.map((entry) =>
          el(
            "li",
            {},
            entry.previousItem.label,
            el("small", {}, formatRefSuffix(entry.ref)),
            entry.wasSelected
              ? " (was checked before rebuild; no longer available)"
              : " (no longer available)",
          ),
        ),
      ),
    );
  }

  if (rebase.added.length > 0) {
    children.push(
      el("h4", {}, `Added items (${rebase.added.length})`),
      el(
        "ul",
        {},
        ...rebase.added.map((entry) =>
          el(
            "li",
            {},
            entry.nextItem.label,
            el("small", {}, formatRefSuffix(entry.ref)),
            entry.selected
              ? " (checked: used in this session)"
              : " (unchecked: unused in this session)",
          ),
        ),
      ),
    );
  }

  if (
    rebase.changed.length === 0 &&
    rebase.removed.length === 0 &&
    rebase.added.length === 0 &&
    rebase.carriedSelections.length === 0 &&
    rebase.carriedDeselections.length === 0
  ) {
    children.push(
      el(
        "p",
        {},
        "No explicit checkbox edits needed rebasing; rows follow the refreshed defaults.",
      ),
    );
  }

  return el("section", { "aria-label": "Rebuilt save review" }, ...children);
}

/**
 * Render the refreshed save question form using current form indexes alongside
 * a read-only rebase summary. Has no automatic save or persistence side effects.
 */
export function saveReviewSelectionRebaseView(
  rebase: SaveReviewSelectionRebase,
): PickerView {
  const defaultMessage = rebase.needsFreshReview
    ? "Some items changed version and were left unchecked for fresh review. Nothing was saved."
    : undefined;
  const view = saveQuestionView(rebase.question, {
    name: rebase.name,
    selected: rebase.selected,
    message: rebase.message ?? defaultMessage,
  });
  return {
    ...view,
    body: [...view.body, saveReviewSelectionRebaseSummary(rebase)],
  };
}
