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
  /** Detached from live candidates so posted indexes keep their meaning. */
  readonly shownQuestion?: SaveQuestion;
  /** The exact selection described by selectedCandidates, including duplicate IDs. */
  readonly snapshotFor?: readonly ItemRef[];
  /** Snapshot even unique references, since a refresh can give them siblings. */
  readonly selectedCandidates?: Readonly<Record<string, readonly string[]>>;
  /** References whose choices must survive independently of use defaults. */
  readonly separateRefs?: readonly string[];
};

export type SaveReviewDraft = SaveReviewContext & {
  /** A group action explicitly sets even rows that already match its choice. */
  readonly editedRefs?: ReadonlySet<ItemRef>;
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
  selected: readonly ItemRef[],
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
    shownQuestion: structuredClone(question),
    snapshotFor: Object.freeze([...selected]),
    selectedCandidates: Object.freeze(definitions),
    separateRefs: Object.freeze(
      [...separate].filter((key) => Object.hasOwn(definitions, key)),
    ),
  };
}

/** Preserve the exact rows represented by a posted checkbox answer. */
export function snapshotSaveReviewAnswer(
  question: SaveQuestion,
  indexes: readonly string[],
) {
  const checked = question.items.map((_, index) =>
    indexes.includes(String(index)),
  );
  const selected = question.items
    .filter((_, index) => checked[index])
    .map((row) => row.ref);
  return selectionSnapshot(
    question,
    reviewRowKeys(question),
    new Set(),
    checked,
    selected,
  );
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
  const groups = saveReferenceGroups(question);
  const { byRef, conflicts } = groups;
  const ambiguousRows = new Map<string, SaveQuestionItem>();
  const original = (ref: ItemRef) => ambiguousRows.get(refKey(ref))?.ref ?? ref;
  const rowKeys = reviewRowKeys(question);
  const rows = submittedRows(question, state, rowKeys, groups, true);
  const { separate } = rows;
  const selected = new Set(state.selected?.map(refKey));
  const matches = rowKeys.map((key) => rows.selected.has(key));
  const withheld = withheldReferences(question, conflicts, matches, selected);
  const needsFreshReview = withheld.size > 0 || rows.withheld.size > 0;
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

// Save expands compatible choices by reference. Only conflicting rows need
// the exact ref objects decoded from the form, or a matching row snapshot.
function submittedRows(
  question: SaveQuestion,
  draft: SaveQuestionViewState & SaveReviewContext,
  rowKeys: readonly string[],
  { indexes, conflicts, exact }: ReturnType<typeof saveReferenceGroups>,
  live = false,
) {
  const selected = new Set<string>();
  const separate = new Set(draft.separateRefs);
  const withheld = new Map<string, ItemRef>();
  const choices = new Set(draft.selected);
  const prior = new Set(draft.snapshotFor);
  // A manual edit can swap two rows with identical IDs. Invalidate only the
  // affected references so other choices keep their definition history.
  const edited = new Set<string>();
  for (const ref of prior) if (!choices.has(ref)) edited.add(refKey(ref));
  const requested = new Map<string, ItemRef[]>();
  for (const ref of choices) {
    if (!ref || typeof ref.kind !== "string" || typeof ref.id !== "string")
      continue;
    const key = refKey(ref);
    if (!prior.has(ref)) edited.add(key);
    const refs = requested.get(key) ?? [];
    refs.push(ref);
    requested.set(key, refs);
  }

  for (const [key, refs] of requested) {
    const group = indexes.get(key);
    if (!group) continue;
    const snapshot = edited.has(key)
      ? undefined
      : draft.selectedCandidates?.[key];
    if (snapshot) {
      const matches = group.filter((index) => {
        if (snapshot.includes(rowKeys[index])) return true;
        // A live view can update the origin or revision of an ordinary
        // choice. Explicit rebases always require an exact definition.
        if (
          !live ||
          separate.has(key) ||
          snapshot.length !== group.length ||
          (group.length > 1 && !conflicts.has(key))
        )
          return false;
        const identity = candidateIdentity(question.items[index]);
        return (
          snapshot.filter((entry) => entry.startsWith(identity)).length ===
          group.filter((i) => rowKeys[i].startsWith(identity)).length
        );
      });
      for (const index of matches) selected.add(rowKeys[index]);
      if (
        matches.length !== snapshot.length ||
        matches.length !== group.length
      ) {
        separate.add(key);
        if (!matches.length) withheld.set(key, freezeRef(refs[0]));
      }
    } else if (!conflicts.has(key) || group.length === 1) {
      for (const index of group) selected.add(rowKeys[index]);
    } else {
      separate.add(key);
      for (const ref of refs) {
        const index = exact.get(ref);
        if (index != null) selected.add(rowKeys[index]);
        else withheld.set(key, freezeRef(ref));
      }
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
  } = submittedRows(
    previousQuestion,
    previousDraft,
    oldKeys,
    saveReferenceGroups(previousQuestion),
  );
  const { conflicts } = saveReferenceGroups(refreshedQuestion);
  const separate = new Set([...previouslySeparate, ...conflicts]);

  const oldChoices = previousQuestion.items.map((row, index) => {
    const wasSelected = oldSelected.has(oldKeys[index]);
    // A check we could not identify is not evidence of a deselection.
    const wasExplicitlyEdited =
      previousDraft.editedRefs?.has(row.ref) === true ||
      (wasSelected !== row.checked &&
        (wasSelected || !withheld.has(refKey(row.ref))));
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
      // A new use on an ambiguous reference cannot identify an unchecked
      // sibling. Losing a use can still clear an untouched default.
      let checked = old.wasExplicitlyEdited
        ? old.wasSelected
        : nextItem.checked;
      if (checked && !old.wasSelected && previouslySeparate.has(key)) {
        withheld.set(key, ref);
        checked = false;
      }
      return { ref, key, old, checked };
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
    ({ ref, key, old, checked, addedItem, sibling }, index) => {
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
      } else if (old && checked === refreshedQuestion.items[index].checked)
        followedDefaults.push(ref);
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
    ...selectionSnapshot(
      refreshedQuestion,
      nextKeys,
      separate,
      checked,
      selected,
    ),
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
