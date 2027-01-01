/** Portability feedback for keyboard edits to an unsaved belt. */

import { createHash } from "node:crypto";
import {
  readBelt,
  type BeltItem,
  type BeltProblem,
} from "../../core/src/belt-reader.ts";
import { mergeBeltItems } from "../../core/src/merge-belt-items.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import type { SaveQuestion } from "../../core/src/save-question.ts";
import { el, type ActionValues, type PickerView } from "./picker-view.ts";
import {
  INVALID_SELECTION_MESSAGE,
  MULTIPLE_NAMES_MESSAGE,
  NAME_TAKEN_MESSAGE,
  SAVE_QUESTION_ACTION,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";
import {
  rebaseSaveReviewSelection,
  reviewDraft,
  selectionSnapshot,
  type SaveReviewContext,
} from "./save-review-selection-rebase.ts";
import { saveReferenceGroups } from "./save-belt-screen.ts";
import type { SaveSelectionGroupChange } from "./save-selection-keyboard-groups.ts";
import {
  applySaveSelectionMixedGroupState,
  saveSelectionMixedGroupStateView,
  summarizeSaveSelectionMixedGroups,
} from "./save-selection-mixed-group-state.ts";
import {
  saveSelectionPortabilityImpact,
  summarizeSaveSelectionPortabilityImpact,
  type SaveSelectionPortabilityImpact,
} from "./save-selection-portability-impact.ts";
import { summarizeSaveSelectionServerOrigins } from "./save-selection-server-conflict-origin.ts";

export type SaveGroupPortabilityState = SaveQuestionViewState &
  SaveReviewContext & {
    readonly needsFreshReview?: boolean;
    /** A refreshed question may give the same selection different server origins. */
    readonly feedbackFor?: {
      readonly question: SaveQuestion;
      readonly selected: SaveQuestionViewState["selected"];
      readonly snapshot: string;
      readonly announcement: string;
    };
    /** Checkbox state in the most recently rendered form, by displayed row. */
    readonly shownChecks?: readonly boolean[];
  };

export type SaveGroupPortabilityChange = SaveSelectionGroupChange & {
  readonly state: SaveGroupPortabilityState;
  readonly impact: SaveSelectionPortabilityImpact;
  readonly portabilityRestored: boolean;
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

type GroupDraft = ReturnType<typeof reviewDraft>;

function formatProblem(
  { field, message, fix }: BeltProblem,
  items: readonly BeltItem[],
): string {
  if (field === "$") return `${message} ${fix}`;
  if (field === "items") return "The belt can contain at most 50 entries.";
  const match = /^items\[(\d+)\](?:\.(\w+))?$/.exec(field);
  const item = match ? items[Number(match[1])] : undefined;
  if (match && item?.kind === "tool") {
    const { server } = item;
    switch (match[2]) {
      case "url":
        return `Invalid URL for ${server}. Use a valid HTTPS URL.`;
      case "package":
        return `Invalid package for ${server}. Use an exact package version.`;
      case "tools":
        return `${server} must have between 1 and 50 tools.`;
      case undefined:
        return `Invalid origin for ${server}. Choose either a package or a URL.`;
    }
  }
  return `Invalid belt field ${field}. ${fix}`;
}

function explainConflicts(
  question: SaveQuestion,
  selected: SaveQuestionViewState["selected"],
  chosen: readonly BeltItem[],
  conflicts: readonly string[],
): string[] {
  const servers = summarizeSaveSelectionServerOrigins(question, selected);
  const origins = servers
    .filter((group) => group.hasOriginConflict)
    .map((group) => group.server);
  const problems: string[] = [];
  const revisions = new Set(origins.length ? [] : conflicts);
  if (origins.length) {
    problems.push(
      `Origin conflict for ${origins.join(", ")}. Choose one origin per server.`,
    );
    // Cross-origin merges also report tool labels. Check revisions within each origin.
    const checkRevisions = (items: BeltItem[]) => {
      for (const label of mergeBeltItems([], items).conflicts)
        revisions.add(label);
    };
    checkRevisions(chosen.filter((item) => item.kind === "skill"));
    for (const server of servers) {
      for (const origin of server.origins) {
        checkRevisions(
          origin.selections.map(({ index }) => question.items[index].item),
        );
      }
    }
  }
  if (revisions.size)
    problems.push(
      `Revision conflict for ${[...revisions].join(", ")}. Choose one revision per item.`,
    );
  return problems;
}

function selectionProblems(
  { question, byRef }: GroupDraft,
  state: SaveQuestionViewState,
  impact: SaveSelectionPortabilityImpact,
  selected: ReadonlySet<string>,
): string[] {
  // Save expands each checked reference to all matching rows in form order.
  const chosen: BeltItem[] = [];
  for (const [key, items] of byRef) {
    if (selected.has(key)) chosen.push(...items);
  }
  if (!chosen.length) return ["Select at least one item to save."];
  const merged = mergeBeltItems([], chosen);
  if (merged.conflicts.length) {
    return explainConflicts(question, state.selected, chosen, merged.conflicts);
  }

  const problems = validationProblems(
    merged.items,
    state.name ?? question.suggestedName,
    impact.hasAddresslessTools,
  );
  return [
    ...new Set(problems.map((problem) => formatProblem(problem, merged.items))),
  ];
}

function beltText(items: readonly BeltItem[], name: string) {
  return JSON.stringify(
    { format_version: 1, name, version: "1.0.0", items },
    null,
    2,
  );
}

// Match Save's serialized size and validate independently of name errors.
function validationProblems(
  items: readonly BeltItem[],
  name: string,
  local: boolean,
) {
  const result = readBelt(beltText(items, name), local ? "local" : "portable");
  return result.ok
    ? []
    : result.problems.filter((problem) => problem.field !== "name");
}

function ambiguityMessage(draft: GroupDraft, ref: ItemRef) {
  const problem =
    draft.byRef.get(refKey(ref))?.length === 1
      ? "contains conflicting revisions"
      : "matches conflicting candidates";
  return `Selected item ${ref.kind}:${ref.id} ${problem}. Refresh the list.`;
}

function summarizeDraft(
  draft: GroupDraft,
  state: SaveQuestionViewState = draft.state,
) {
  const { question, ambiguousRows } = draft;
  const counts = summarizeSaveSelectionMixedGroups(question, state);
  const impact = summarizeSaveSelectionPortabilityImpact(
    question,
    state.selected,
  );
  const refs =
    state.selected ??
    question.items.filter((row) => row.checked).map((row) => row.ref);
  const selected = new Set(refs.map(refKey));
  const selectedRows = [...ambiguousRows]
    .filter(([key]) => selected.has(key))
    .map(([, row]) => row);
  const ambiguous = selectedRows[0]?.ref;
  const problems = ambiguous
    ? [ambiguityMessage(draft, ambiguous)]
    : selectionProblems(draft, state, impact, selected);
  // The detailed impact view promises the selection can be saved locally.
  const hasCompatibleSelection = problems.length === 0;
  const names = impact.addresslessServers.map(({ server }) => server);
  const missing = names.length ? ` No address for ${names.join(", ")}.` : "";
  const status = problems.length
    ? problems.join(" ") + missing
    : impact.hasAddresslessTools
      ? `Local only.${missing}`
      : "The selection is portable.";
  // Capture group counts too. The question can change in place without changing the total.
  const snapshot = JSON.stringify([counts, status]);
  return {
    counts,
    impact,
    status,
    snapshot,
    hasCompatibleSelection,
    selectedRows,
  };
}

const VALID_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const INVALID_NAME_MESSAGE = "Invalid belt name.";

// Save joins submission errors into one string. Revalidate the current draft
// separately: a discarded form index cannot be inferred from its remaining rows.
function currentFormMessage(
  question: SaveQuestion,
  state: SaveGroupPortabilityState,
  next?: SaveQuestionViewState,
) {
  const { message } = state;
  if (!message || message.startsWith("The belt could not be saved"))
    return message;
  const name = (next ?? state).name ?? question.suggestedName;
  const rejectedName =
    state.rejectedName ?? state.name ?? question.suggestedName;
  if (message === NAME_TAKEN_MESSAGE)
    return name === rejectedName ? message : undefined;

  const errors: string[] = [];
  let remainder = message;
  if (message.startsWith(INVALID_NAME_MESSAGE) && !VALID_NAME.test(name))
    errors.push(INVALID_NAME_MESSAGE);
  if (message.startsWith(INVALID_NAME_MESSAGE))
    remainder = remainder.slice(INVALID_NAME_MESSAGE.length).trim();
  if (remainder.startsWith(MULTIPLE_NAMES_MESSAGE) && name === rejectedName)
    errors.push(MULTIPLE_NAMES_MESSAGE);
  if (remainder.startsWith(MULTIPLE_NAMES_MESSAGE))
    remainder = remainder.slice(MULTIPLE_NAMES_MESSAGE.length).trim();
  if (!next && message.endsWith(INVALID_SELECTION_MESSAGE))
    errors.push(INVALID_SELECTION_MESSAGE);
  if (remainder.endsWith(INVALID_SELECTION_MESSAGE))
    remainder = remainder.slice(0, -INVALID_SELECTION_MESSAGE.length).trim();
  remainder = remainder.replace("Select at least one item to save.", "").trim();
  if (
    /^(?:Conflict:|Selected item |Origin conflict |Revision conflict |Invalid URL |Invalid package |Invalid origin |Invalid belt field |Conflicting origins\.|Text does not match the belt format|The belt can contain at most|[A-Za-z0-9_-]+ must have between)/.test(
      remainder,
    )
  )
    remainder = "";
  // Preserve errors returned by the library. The review only replaces the
  // name and submitted-selection diagnostics it can recompute itself.
  return [errors.join(" "), remainder].filter(Boolean).join(" ") || undefined;
}

/** A posted name with no checkboxes means the user unchecked every item. */
function selectionBeforeEdit(
  question: SaveQuestion,
  values: ActionValues,
  state: SaveQuestionViewState,
) {
  if (!Object.hasOwn(values, "selected") && !Object.hasOwn(values, "name")) {
    return state.selected;
  }
  const indexes = new Set(values.selected);
  return question.items
    .filter((_, index) => indexes.has(String(index)))
    .map(({ ref }) => ref);
}

function displayedChecks(
  question: SaveQuestion,
  state: SaveQuestionViewState,
): boolean[] {
  const selected = new Set(
    (
      state.selected ??
      question.items.filter((row) => row.checked).map((row) => row.ref)
    ).map(refKey),
  );
  const { byRef, conflicts, exact } = saveReferenceGroups(question);
  return question.items.map(({ ref, checked }, index) => {
    const key = refKey(ref);
    if (!conflicts.has(key) || byRef.get(key)?.length === 1)
      return selected.has(key);
    if (!state.selected) return checked;
    return exact.get(ref) === index && new Set(state.selected).has(ref);
  });
}

const FORM_VERSION = "save-review-version";

// A live render can be newer than the last edit. Distinguish the two forms
// without sending the candidate definitions to the browser.
function formVersion(question: SaveQuestion) {
  return createHash("sha256")
    .update(JSON.stringify(question.items))
    .digest("hex");
}

function postedQuestion(
  question: SaveQuestion,
  values: ActionValues,
  state: SaveGroupPortabilityState,
) {
  if (!Object.hasOwn(values, "name") && !Object.hasOwn(values, "selected"))
    return question;
  const version = values[FORM_VERSION];
  if (version && version.length !== 1) return null;
  const shown = state.shownQuestion;
  const current = formVersion(question);
  if (version?.[0] === current) return question;
  if (!shown) return version ? null : question;
  const previous = formVersion(shown);
  if (version && version[0] !== previous) return null;
  return previous === current ? question : shown;
}

const REVIEW_NOTICE = " Some items were left unchecked for fresh review.";

/** Apply only a group control. Save, cancellation and opt-out belong to the answer handler. */
export function applySaveGroupPortabilityFeedback(
  question: SaveQuestion,
  values: ActionValues,
  state: SaveGroupPortabilityState = {},
): SaveGroupPortabilityChange | null {
  if (
    values.choice !== undefined ||
    (values.action !== undefined &&
      (values.action.length !== 1 || values.action[0] !== SAVE_QUESTION_ACTION))
  )
    return null;
  const shown = postedQuestion(question, values, state);
  if (!shown) return null;
  const draft = reviewDraft(shown, state);
  const beforeChecks = state.shownChecks ?? displayedChecks(shown, draft.state);
  const change = applySaveSelectionMixedGroupState(
    draft.question,
    values,
    draft.state,
  );
  if (!change) return null;

  const selected = Object.freeze(
    (change.state.selected ?? []).map((ref) =>
      Object.freeze({ ...draft.original(ref) }),
    ),
  );
  const checked = new Set(change.state.selected?.map(refKey));
  const edited = {
    selected,
    ...selectionSnapshot(
      shown,
      draft.rowKeys,
      draft.separate,
      draft.question.items.map((row) => checked.has(refKey(row.ref))),
      selected,
    ),
  };
  const manuallyEdited = new Set<ItemRef>();
  const posted = new Set(values.selected ?? []);
  shown.items.forEach((row, index) => {
    if (beforeChecks[index] !== posted.has(String(index)))
      manuallyEdited.add(draft.original(row.ref));
  });
  const rebased =
    shown === question
      ? undefined
      : rebaseSaveReviewSelection(
          shown,
          {
            ...edited,
            editedRefs: new Set([
              ...change.group.refs.map(draft.original),
              ...manuallyEdited,
            ]),
          },
          question,
        );
  const current = rebased ? reviewDraft(question, rebased) : draft;
  const reviewState = {
    ...(rebased ? current.state : change.state),
    name: change.state.name,
  };
  const { counts, impact, status, snapshot, hasCompatibleSelection } =
    summarizeDraft(current, reviewState);
  const portabilityRestored =
    hasCompatibleSelection &&
    !impact.hasAddresslessTools &&
    summarizeSaveSelectionPortabilityImpact(
      draft.question,
      selectionBeforeEdit(draft.question, values, draft.state),
    ).hasAddresslessTools &&
    (!rebased ||
      !summarizeSaveSelectionPortabilityImpact(
        draft.question,
        change.state.selected,
      ).hasAddresslessTools);

  // The button applied only to shown rows. Report the group as it now stands,
  // even if members were removed or the refreshed group is only partly checked.
  const group = counts.groups.find(({ id }) => id === change.group.id);
  const refs = question.items
    .filter(
      ({ item }) =>
        (item.kind === "skill" ? "skills" : "server:" + item.server) ===
        change.group.id,
    )
    .map(({ ref }) => ref);
  const selectedCount = group?.selectedCount ?? 0;
  const used = group?.usedUncheckedCount ?? 0;
  const summary = rebased
    ? `${change.group.label}: ${selectedCount} of ${refs.length} selected. ${used} used ${used === 1 ? "member is" : "members are"} unchecked. ${counts.selectedCount} of ${counts.totalCount} items selected overall.`
    : change.announcement;
  const announcement = `${summary} ${portabilityRestored ? "Portability restored." : status}`;
  const message = currentFormMessage(shown, state, change.state);
  const announceLibraryError =
    message !== undefined &&
    message !== NAME_TAKEN_MESSAGE &&
    !message.startsWith(INVALID_NAME_MESSAGE) &&
    !message.startsWith(MULTIPLE_NAMES_MESSAGE) &&
    !message.endsWith(INVALID_SELECTION_MESSAGE);
  const completeAnnouncement = announceLibraryError
    ? `${message} ${announcement}`
    : announcement;
  const choices = rebased ?? edited;
  return {
    group: { ...change.group, refs },
    selectedCount,
    totalCount: refs.length,
    impact,
    portabilityRestored,
    announcement:
      completeAnnouncement + (rebased?.needsFreshReview ? REVIEW_NOTICE : ""),
    state: {
      ...choices,
      name: change.state.name,
      message,
      rejectedName:
        message === NAME_TAKEN_MESSAGE
          ? (change.state.name ?? shown.suggestedName)
          : undefined,
      shownChecks: displayedChecks(question, reviewState),
      feedbackFor: {
        question,
        selected: choices.selected,
        snapshot,
        announcement,
      },
    },
  };
}

// Give the change listener validation results and opaque equality keys. It
// needs neither the server addresses nor the underlying revisions to compare them.
function checkboxReview(draft: GroupDraft, message?: string) {
  const ids = new Map<string, number>();
  const id = (...parts: string[]) => {
    const key = JSON.stringify(parts);
    if (!ids.has(key)) ids.set(key, ids.size);
    return ids.get(key);
  };
  // Each extra entry or tool adds its indented JSON and a comma and newline.
  const bytes = (value: unknown, indent: number) =>
    new TextEncoder().encode(
      JSON.stringify(value, null, 2).replace(/^/gm, " ".repeat(indent)),
    ).length + 2;
  const rows = draft.question.items.map(({ ref, item, checked }) => {
    const ambiguous = draft.ambiguousRows.get(refKey(ref));
    const common = {
      used: checked,
      group: item.kind === "skill" ? "Skills" : item.server + " tools",
      ref: id(refKey(ref)),
      ambiguous: ambiguous && ambiguityMessage(draft, ambiguous.ref),
    };
    const merged = mergeBeltItems([], [item]).items[0];
    const local =
      merged.kind === "tool" &&
      merged.package === undefined &&
      merged.url === undefined;
    // Keep diagnostics with the fields that can survive a merge. The browser
    // computes list lengths and locations only after combining checked rows.
    const problems: string[] = [];
    const toolProblems = new Map<number, string[]>();
    for (const problem of validationProblems([merged], "draft", local)) {
      if (problem.field === "items[0].tools" || problem.field === "$") continue;
      const match = /^items\[0\]\.tools\[(\d+)\]\.(\w+)$/.exec(problem.field);
      if (match) {
        const index = Number(match[1]);
        const messages = toolProblems.get(index) ?? [];
        messages.push(match[2] + ". " + problem.fix);
        toolProblems.set(index, messages);
      } else {
        problems.push(formatProblem(problem, [merged]));
      }
    }
    if (merged.kind === "skill")
      return {
        ...common,
        problems,
        bytes: bytes(merged, 4),
        key: id("skill", merged.repo, merged.path),
        version: id(merged.commit),
        label: merged.name,
      };
    const tools = merged.tools.map((tool, index) => ({
      name: tool.name,
      problems: toolProblems.get(index),
      pin: id(tool.fingerprint),
      bytes: bytes(tool, 8),
    }));
    return {
      ...common,
      problems,
      key: id("tool", merged.server),
      version: id(JSON.stringify([merged.package, merged.url])),
      server: merged.server,
      local,
      tools,
      // A nonempty tools array adds six spaces before its closing bracket.
      bytes: bytes({ ...merged, tools: [] }, 4),
    };
  });
  const notice = message?.endsWith(INVALID_SELECTION_MESSAGE)
    ? INVALID_SELECTION_MESSAGE
    : undefined;
  const error = notice ? message?.slice(0, -notice.length).trim() : message;
  return JSON.stringify({
    rows,
    notice,
    error,
    namePattern: error === INVALID_NAME_MESSAGE ? VALID_NAME.source : undefined,
    rejectedName:
      error === NAME_TAKEN_MESSAGE || error === MULTIPLE_NAMES_MESSAGE
        ? (draft.state.name ?? draft.question.suggestedName)
        : undefined,
    // Replacing [] with a nonempty indented array adds two more spaces.
    baseBytes: beltText([], "").length + 2,
  });
}

/** Pass the returned state with group submissions, including the first form. */
export function saveGroupPortabilityFeedbackView(
  question: SaveQuestion,
  state: SaveGroupPortabilityState = {},
): PickerView & { state: SaveGroupPortabilityState } {
  const { feedbackFor } = state;
  const draft = reviewDraft(question, state);
  const { counts, status, snapshot, hasCompatibleSelection, selectedRows } =
    summarizeDraft(draft);
  const groupMessage =
    feedbackFor?.question === question &&
    feedbackFor.selected === state.selected &&
    feedbackFor.snapshot === snapshot
      ? feedbackFor.announcement
      : undefined;
  const reviewNotice =
    draft.needsFreshReview || state.needsFreshReview ? REVIEW_NOTICE : "";
  const feedback =
    (groupMessage ??
      `${counts.selectedCount} of ${counts.totalCount} items selected overall. ${status}`) +
    reviewNotice;
  const view = saveSelectionMixedGroupStateView(draft.question, {
    ...draft.state,
    message: currentFormMessage(question, state),
  });
  const announcement = [view.announcement, feedback].filter(Boolean).join(" ");
  // The standard form's origin hint assumes each choice has a distinct
  // reference. Keep the origin labels, but show only the refresh instruction
  // when Save cannot distinguish the checked candidates.
  const impact = hasCompatibleSelection
    ? saveSelectionPortabilityImpact(draft.question, draft.state.selected)
    : el("section", { "aria-label": "Portability impact", hidden: true });
  const body = view.body.map((node) => {
    if (typeof node === "string" || node.tag !== "form") return node;
    const children = node.children.flatMap((child) => {
      if (
        typeof child === "string" ||
        child.tag !== "p" ||
        child.children[0] !==
          "For each server, select tools from only one origin."
      )
        return [child];
      return selectedRows.length
        ? []
        : [el("p", { "data-save-origin-hint": "" }, ...child.children)];
    });
    return {
      ...node,
      attrs: {
        ...node.attrs,
        "data-save-review": checkboxReview(
          draft,
          view.announcement ?? undefined,
        ),
      },
      children: [
        el("input", {
          type: "hidden",
          name: FORM_VERSION,
          value: formVersion(question),
        }),
        el("p", { "data-save-feedback": "" }, feedback),
        ...children,
        impact,
      ],
    };
  });
  return {
    ...view,
    body,
    announcement,
    state: {
      ...state,
      shownQuestion: structuredClone(question),
      shownChecks: displayedChecks(question, draft.state),
    },
  };
}
