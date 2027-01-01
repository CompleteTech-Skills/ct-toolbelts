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
import {
  NAME_TAKEN_MESSAGE,
  saveQuestionView,
  saveReferenceGroups,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";

export type SaveReviewContext = {
  readonly rejectedName?: string;
  /** Snapshot even unique references, since a refresh can give them siblings. */
  readonly selectedCandidates?: Readonly<Record<string, readonly string[]>>;
  /** References whose choices must survive independently of use defaults. */
  readonly separateRefs?: readonly string[];
};

export type SaveReviewDraft = SaveReviewContext & {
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
  readonly needsFreshReview?: boolean;
};

export type SaveReviewSelectionRebase = SaveReviewContext & {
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
  readonly withheld: readonly ItemRef[];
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

function candidateIdentity({ ref, item }: SaveQuestionItem): string {
  return JSON.stringify(
    item.kind === "skill"
      ? [refKey(ref), item.kind, item.repo, item.path]
      : [
          refKey(ref),
          item.kind,
          item.server,
          item.tools.map((tool) => tool.name).sort(),
        ],
  );
}

// Match exact definitions first, distinguishing repeated copies by occurrence.
function reviewRowKeys(question: SaveQuestion) {
  const occurrences = new Map<string, number>();
  return question.items.map((row) => {
    // A complete JSON array is an unambiguous prefix for live identity
    // checks. Explicit rebases still compare the entire definition.
    const definition =
      candidateIdentity(row) + JSON.stringify(canonicalValue(row.item));
    const occurrence = occurrences.get(definition) ?? 0;
    occurrences.set(definition, occurrence + 1);
    return definition + occurrence;
  });
}

export function selectionSnapshot(
  question: SaveQuestion,
  keys: readonly string[],
  separate: ReadonlySet<string>,
  checked: readonly boolean[],
) {
  const definitions: Record<string, string[]> = {};
  for (const [index, row] of question.items.entries()) {
    const key = refKey(row.ref);
    if (!checked[index] && !separate.has(key)) continue;
    const candidates = (definitions[key] ??= []);
    if (checked[index]) candidates.push(keys[index]);
  }
  for (const values of Object.values(definitions)) Object.freeze(values);
  return {
    selectedCandidates: Object.freeze(definitions),
    separateRefs: Object.freeze(
      [...separate].filter((key) => Object.hasOwn(definitions, key)),
    ),
  };
}

// Save expands compatible references as a unit. A partial match cannot be
// posted safely, even when one of its members was explicitly selected.
function withheldReferences(
  question: SaveQuestion,
  conflicts: ReadonlySet<string>,
  checked: readonly boolean[],
  requested?: ReadonlySet<string>,
) {
  const included = new Set(requested);
  const excluded = new Set<string>();
  question.items.forEach(({ ref }, index) => {
    const key = refKey(ref);
    if (!conflicts.has(key)) (checked[index] ? included : excluded).add(key);
  });
  return new Set([...included].filter((key) => excluded.has(key)));
}

// Both review forms use the same row choices. Only conflicting rows need
// separate form identities. The posted indexes still refer to the real rows.
export function reviewDraft(
  question: SaveQuestion,
  state: SaveQuestionViewState & SaveReviewContext,
) {
  const { byRef, conflicts } = saveReferenceGroups(question);
  const ambiguousRows = new Map<string, SaveQuestionItem>();
  const original = (ref: ItemRef) => ambiguousRows.get(refKey(ref))?.ref ?? ref;
  const rowKeys = reviewRowKeys(question);
  const separate = new Set(state.separateRefs);
  const selected = new Set(state.selected?.map(refKey));
  const matches = question.items.map((row, index) => {
    const key = refKey(row.ref);
    if (!selected.has(key)) return false;
    const prior = state.selectedCandidates?.[key];
    if (!prior) return true;
    if (prior.includes(rowKeys[index])) return true;
    const count = byRef.get(key)!.length;
    // Live origin or revision changes can affect feedback for an ordinary
    // choice. A reused reference alone cannot identify a replacement.
    if (
      separate.has(key) ||
      prior.length !== count ||
      (count > 1 && !conflicts.has(key))
    )
      return false;
    const identity = candidateIdentity(row);
    return (
      prior.filter((entry) => entry.startsWith(identity)).length ===
      rowKeys.filter((entry) => entry.startsWith(identity)).length
    );
  });
  const withheld = withheldReferences(question, conflicts, matches, selected);
  const needsFreshReview = withheld.size > 0;
  for (const key of conflicts) separate.add(key);
  for (const key of withheld) {
    selected.delete(key);
    separate.add(key);
  }
  const candidates = {
    byRef,
    ambiguousRows,
    original,
    separate,
    rowKeys,
    needsFreshReview,
  };
  if (!conflicts.size && !needsFreshReview)
    return { question, state, ...candidates };

  const formSelection: ItemRef[] = [];
  const items = question.items.map((row, index) => {
    const key = refKey(row.ref);
    if (!conflicts.has(key)) {
      if (selected.has(key)) formSelection.push(row.ref);
      return row;
    }
    const suffix = `, row ${index + 1}`;
    const ref = { ...row.ref, id: row.ref.id + suffix };
    while (byRef.has(refKey(ref))) ref.id += suffix;
    ambiguousRows.set(refKey(ref), row);
    if (matches[index]) formSelection.push(ref);
    return { ...row, ref };
  });
  return {
    question: { ...question, items },
    state: { ...state, selected: state.selected && formSelection },
    ...candidates,
  };
}

// Match exact definitions first. Among remaining rows, a folder or a
// server's tool names can identify a revision even across a reorder. Only
// pair by reference alone if exactly one candidate remains on each side.
function matchReviewRows(
  previous: SaveQuestion,
  oldKeys: readonly string[],
  refreshed: SaveQuestion,
  nextKeys: readonly string[],
) {
  const oldByKey = new Map(oldKeys.map((key, index) => [key, index]));
  const previousIndex = nextKeys.map((key) => oldByKey.get(key));
  const matched = new Set(previousIndex.filter((index) => index !== undefined));

  function pairUnique(keyFor: (row: SaveQuestionItem) => string) {
    const old = new Map<string, number | null>();
    const next = new Map<string, number | null>();
    previous.items.forEach((row, index) => {
      if (matched.has(index)) return;
      const key = keyFor(row);
      old.set(key, old.has(key) ? null : index);
    });
    refreshed.items.forEach((row, index) => {
      if (previousIndex[index] !== undefined) return;
      const key = keyFor(row);
      next.set(key, next.has(key) ? null : index);
    });
    for (const [key, index] of next) {
      const prior = old.get(key);
      if (index === null || prior == null) continue;
      previousIndex[index] = prior;
      matched.add(prior);
    }
  }
  pairUnique(candidateIdentity);
  pairUnique((row) => refKey(row.ref));
  return { previousIndex, matched };
}

// answerDraft passes the actual ref objects decoded from the shown indexes.
// Keep that row information until we have a definition snapshot. A copied
// reference or a ref object reused by two rows cannot identify a checkbox.
function submittedRows(
  question: SaveQuestion,
  draft: SaveReviewDraft,
  rowKeys: readonly string[],
) {
  const indexes = new Map<string, number[]>();
  question.items.forEach(({ ref }, index) => {
    const key = refKey(ref);
    const group = indexes.get(key) ?? [];
    group.push(index);
    indexes.set(key, group);
  });
  const selected = new Set<string>();
  const resolved = new Set<string>();
  const separate = new Set(draft.separateRefs);
  const withheld = new Map<string, ItemRef>();
  for (const ref of draft.selected) {
    if (!ref || typeof ref.kind !== "string" || typeof ref.id !== "string")
      continue;
    const key = refKey(ref);
    const group = indexes.get(key);
    if (!group || resolved.has(key)) continue;
    const snapshot = draft.selectedCandidates?.[key];
    if (snapshot) {
      resolved.add(key);
      const matches = group.filter((index) =>
        snapshot.includes(rowKeys[index]),
      );
      for (const index of matches) selected.add(rowKeys[index]);
      // The shown question itself may have been changed in place. Do not
      // let a new use default stand in for an unmatched earlier check.
      if (
        matches.length !== snapshot.length ||
        matches.length !== group.length
      ) {
        separate.add(key);
        if (matches.length === 0) withheld.set(key, freezeRef(ref));
      }
    } else if (group.length === 1) {
      selected.add(rowKeys[group[0]]);
    } else {
      separate.add(key);
      const matches = group.filter(
        (index) => question.items[index].ref === ref,
      );
      if (matches.length === 1) selected.add(rowKeys[matches[0]]);
      else withheld.set(key, freezeRef(ref));
    }
  }
  return { indexes, selected, separate, withheld };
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
  const oldKeys = reviewRowKeys(previousQuestion);
  const nextKeys = reviewRowKeys(refreshedQuestion);
  const { previousIndex, matched } = matchReviewRows(
    previousQuestion,
    oldKeys,
    refreshedQuestion,
    nextKeys,
  );
  const {
    indexes,
    selected: oldSelected,
    separate: previouslySeparate,
    withheld,
  } = submittedRows(previousQuestion, previousDraft, oldKeys);
  const { conflicts } = saveReferenceGroups(refreshedQuestion);
  const separate = new Set([...previouslySeparate, ...conflicts]);

  const oldChoices = previousQuestion.items.map((row, index) => {
    const key = refKey(row.ref);
    const wasSelected = !withheld.has(key) && oldSelected.has(oldKeys[index]);
    const wasExplicitlyEdited =
      previouslySeparate.has(key) || wasSelected !== row.checked;
    return { previousItem: row, wasSelected, wasExplicitlyEdited };
  });
  const changed: RebasedChangedItem[] = [];
  const added: RebasedAddedItem[] = [];
  const removed: RebasedRemovedItem[] = [];
  const retained: number[] = [];
  const choices = refreshedQuestion.items.map((nextItem, index) => {
    const ref = freezeRef(nextItem.ref);
    const key = refKey(ref);
    const previous = previousIndex[index];
    if (previous !== undefined && oldKeys[previous] === nextKeys[index]) {
      retained.push(previous);
      const old = oldChoices[previous];
      return {
        ref,
        key,
        old,
        checked: old.wasExplicitlyEdited ? old.wasSelected : nextItem.checked,
      };
    }
    if (previous !== undefined) {
      changed.push(
        Object.freeze({
          ref,
          ...oldChoices[previous],
          nextItem,
          refreshedChecked: nextItem.checked,
        }),
      );
      separate.add(key);
      return { ref, key, checked: false };
    }
    // A use event is keyed by reference. It cannot establish that an
    // additional member of a previously reviewed reference was used.
    const sibling = indexes.has(key);
    const checked = !sibling && nextItem.checked;
    return { ref, key, checked, addedItem: nextItem, sibling };
  });
  for (const [index, old] of oldChoices.entries()) {
    if (!matched.has(index))
      removed.push(
        Object.freeze({ ref: freezeRef(old.previousItem.ref), ...old }),
      );
  }
  const reordered = retained.some(
    (index, i) => i > 0 && index < retained[i - 1],
  );

  // Resolve linked choices before building either the summary or the draft
  // used by the regular form, file preview and Save.
  const withheldKeys = withheldReferences(
    refreshedQuestion,
    conflicts,
    choices.map((choice) => choice.checked),
  );
  const selected: ItemRef[] = [];
  const carriedSelections: ItemRef[] = [];
  const carriedDeselections: ItemRef[] = [];
  const followedDefaults: ItemRef[] = [];
  const checked = choices.map(
    ({ ref, key, old, checked, addedItem, sibling }) => {
      const blocked = withheldKeys.has(key);
      if (blocked || sibling) separate.add(key);
      if (addedItem) {
        added.push(
          Object.freeze({
            ref,
            nextItem: addedItem,
            selected: checked && !blocked,
            ...(sibling || blocked ? { needsFreshReview: true } : {}),
          }),
        );
      }
      if (checked && blocked) {
        withheld.set(key, ref);
        return false;
      }
      if (checked) selected.push(ref);
      if (old?.wasExplicitlyEdited) {
        (checked ? carriedSelections : carriedDeselections).push(ref);
      } else if (old) followedDefaults.push(ref);
      return checked;
    },
  );
  const namePreserved =
    previousDraft.name !== undefined &&
    previousDraft.name !== previousQuestion.suggestedName;
  const name = namePreserved
    ? previousDraft.name!
    : refreshedQuestion.suggestedName;

  const rejectedName =
    previousDraft.message === NAME_TAKEN_MESSAGE
      ? (previousDraft.rejectedName ??
        previousDraft.name ??
        previousQuestion.suggestedName)
      : undefined;
  const message =
    rejectedName === undefined || rejectedName === name
      ? previousDraft.message
      : undefined;

  return Object.freeze({
    question: refreshedQuestion,
    ...(message === NAME_TAKEN_MESSAGE ? { rejectedName } : {}),
    ...selectionSnapshot(refreshedQuestion, nextKeys, separate, checked),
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
    withheld: Object.freeze([...withheld.values()]),
    needsFreshReview:
      changed.length > 0 ||
      withheld.size > 0 ||
      added.some((row) => row.needsFreshReview),
    ...(message !== undefined ? { message } : {}),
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

  if (rebase.withheld.length) {
    children.push(
      el(
        "p",
        {},
        "Some checks could not be matched safely. Review these choices before selecting them again",
        ...rebase.withheld.map(formatRefSuffix),
        ".",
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
            entry.needsFreshReview
              ? " (unchecked for fresh review of a shared reference)"
              : entry.selected
                ? " (checked: used in this session)"
                : " (unchecked: unused in this session)",
          ),
        ),
      ),
    );
  }

  if (
    rebase.withheld.length === 0 &&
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
    ? "Some items were left unchecked for fresh review. Nothing was saved."
    : undefined;
  const draft = reviewDraft(rebase.question, rebase);
  const view = saveQuestionView(draft.question, {
    name: rebase.name,
    selected: draft.state.selected,
    message:
      [rebase.message, defaultMessage].filter(Boolean).join(" ") || undefined,
  });
  return {
    ...view,
    body: [...view.body, saveReviewSelectionRebaseSummary(rebase)],
  };
}
