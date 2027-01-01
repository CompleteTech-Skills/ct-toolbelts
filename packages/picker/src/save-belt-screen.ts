/** Picker form for the core SaveQuestion model. */

import {
  answerSaveQuestion,
  type SaveAnswerResult,
  type SaveQuestion,
} from "../../core/src/save-question.ts";
import type { PutResult } from "../../core/src/belt-library.ts";
import { mergeBeltItems } from "../../core/src/merge-belt-items.ts";
import type { BeltItem, ToolServerItem } from "../../core/src/belt-reader.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import { saveQuestionSiteAttributionView } from "./save-question-site-attribution.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const SAVE_QUESTION_ACTION = "save-question-answer";

export type SaveQuestionViewState = {
  name?: string;
  selected?: readonly ItemRef[];
  message?: string;
};

export type SaveQuestionSubmission = {
  result: SaveAnswerResult;
  view: PickerView;
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function one(values: ActionValues, key: string): string | null {
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
}

function decodeSelectedIndexes(
  question: SaveQuestion,
  entries: readonly string[],
): { selected: ItemRef[]; hasInvalid: boolean } {
  const selected: ItemRef[] = [];
  let hasInvalid = false;
  for (const entry of entries) {
    if (!/^(0|[1-9][0-9]*)$/.test(entry)) {
      hasInvalid = true;
      continue;
    }
    const item = question.items[Number(entry)];
    if (item === undefined) {
      hasInvalid = true;
      continue;
    }
    // Keep the shown row's own reference through answerDraft. Equal IDs
    // can belong to different checkboxes in a version review.
    selected.push(item.ref);
  }
  return { selected, hasInvalid };
}

/** Translate the visible form indexes back to the question's distinct references. */
export function saveQuestionAnswer(
  question: SaveQuestion,
  values: ActionValues,
): unknown {
  if (one(values, "action") !== SAVE_QUESTION_ACTION) {
    return { choice: "invalid-action" };
  }

  const choice = one(values, "choice");
  if (
    choice !== "save" &&
    choice !== "not-now" &&
    choice !== "never-in-project"
  ) {
    return { choice: "invalid-action" };
  }

  const { selected } = decodeSelectedIndexes(question, values.selected ?? []);
  const nameEntries = values.name ?? [];
  const name =
    nameEntries.length === 0
      ? question.suggestedName
      : nameEntries.length === 1
        ? (nameEntries[0] ?? question.suggestedName)
        : null;
  return {
    choice,
    name: choice === "save" ? name : (name ?? question.suggestedName),
    selected,
  };
}

export const NAME_TAKEN_MESSAGE = "That belt name is already taken.";

function messageFor(result: SaveAnswerResult): string {
  if (result.status === "name-taken") return NAME_TAKEN_MESSAGE;
  if (result.status === "invalid") {
    return (
      result.problems.map(problemText).join(" ") ||
      "The belt could not be saved."
    );
  }
  if (result.status === "saved") return "Belt saved.";
  if (result.status === "opt-out")
    return "I won’t ask to save a belt again in this project.";
  return "Nothing was saved.";
}

function problemText(problem: unknown): string {
  if (typeof problem === "string") return problem;
  if (problem && typeof problem === "object") {
    const record = problem as Record<string, unknown>;
    const message = typeof record.message === "string" ? record.message : "";
    const fix = typeof record.fix === "string" ? record.fix : "";
    return [message, fix].filter(Boolean).join(" ");
  }
  return String(problem);
}

// Like Save, check the candidates for one reference before merging references.
// A single reference must identify one folder or server with compatible pins.
// The merger keys skills by folder, so also check the skill name.
function conflictingRows(items: readonly BeltItem[]): boolean {
  const first = items[0];
  if (first.kind === "skill") {
    return items.some(
      (item) =>
        item.kind !== "skill" ||
        item.name !== first.name ||
        item.repo !== first.repo ||
        item.path !== first.path ||
        item.commit !== first.commit,
    );
  }
  if (items.length === 1 && first.tools.length < 2) return false;
  const merged = mergeBeltItems([], items);
  return merged.items.length !== 1 || merged.conflicts.length > 0;
}

export function saveReferenceGroups(question: SaveQuestion) {
  const byRef = new Map<string, BeltItem[]>();
  const indexes = new Map<string, number[]>();
  // An answer decoded from checkbox indexes retains these exact objects.
  // If one object is reused, it cannot distinguish the individual rows.
  const exact = new Map<ItemRef, number | null>();
  for (const [index, { ref, item }] of question.items.entries()) {
    const key = refKey(ref);
    exact.set(ref, exact.has(ref) ? null : index);
    const group = indexes.get(key) ?? [];
    group.push(index);
    indexes.set(key, group);
    const items = byRef.get(key) ?? [];
    items.push(item);
    byRef.set(key, items);
  }
  const conflicts = new Set<string>();
  for (const [key, items] of byRef) {
    if (conflictingRows(items)) conflicts.add(key);
  }

  return { byRef, conflicts, indexes, exact };
}

function serversWithMultipleOrigins(question: SaveQuestion): Set<string> {
  const firstByServer = new Map<string, ToolServerItem>();
  const servers = new Set<string>();
  for (const { item } of question.items) {
    if (item.kind !== "tool") continue;
    const first = firstByServer.get(item.server);
    if (!first) firstByServer.set(item.server, item);
    else if (first.package !== item.package || first.url !== item.url) {
      servers.add(item.server);
    }
  }
  return servers;
}

// The attribution view uses one index per displayed row. Tools contribute
// independently, but only the first checked skill for a folder survives Save.
// Give each site in that folder one row, even if several choices share it.
function saveAttribution(question: SaveQuestion, checked: readonly boolean[]) {
  const items: SaveQuestion["items"] = [];
  const visible: ItemRef[] = [];
  const folders = new Map<
    string,
    { id: number; sites: Map<string | undefined, number> }
  >();
  const included = new Map<string, string>();
  const controls = question.items.map((row, position) => {
    const { item, ref } = row;
    const add = (item: BeltItem) => {
      const index = items.length;
      items.push({
        ...row,
        item,
        ref: { kind: ref.kind, id: String(index) },
      });
      return index;
    };
    if (item.kind === "tool") {
      const index = add(item);
      if (checked[position]) visible.push(items[index].ref);
      return { indexes: [index] };
    }
    const key = JSON.stringify([item.repo, item.path]);
    const folder = folders.get(key) ?? {
      id: folders.size,
      sites: new Map<string | undefined, number>(),
    };
    folders.set(key, folder);
    const indexes = (item.found_on?.length ? item.found_on : [undefined]).map(
      (site) => {
        let index = folder.sites.get(site);
        if (index === undefined) {
          index = add(
            site === undefined ? item : { ...item, found_on: [site] },
          );
          folder.sites.set(site, index);
        }
        return index;
      },
    );
    if (checked[position] && !included.has(key)) {
      included.set(key, item.name);
      for (const index of indexes) visible.push(items[index].ref);
    }
    return { folder: folder.id, indexes, name: item.name };
  });

  // A shared site has one list entry. Keep its name independently updatable
  // when another revision of this folder becomes the first checked skill.
  function labelSkills(node: ViewNode): ViewNode {
    if (typeof node === "string") return node;
    const index = node.attrs["data-save-attribution-item"];
    const item =
      typeof index === "string" ? items[Number(index)].item : undefined;
    if (item?.kind === "skill") {
      const name =
        included.get(JSON.stringify([item.repo, item.path])) ?? item.name;
      return {
        ...node,
        children: [
          el("span", { "data-save-attribution-name": "", dir: "auto" }, name),
          ...node.children.slice(1),
        ],
      };
    }
    return { ...node, children: node.children.map(labelSkills) };
  }

  return {
    controls,
    view: labelSkills(
      saveQuestionSiteAttributionView({ ...question, items }, visible),
    ),
  };
}

/** Render the suggested name and each candidate as a separately labelled checkbox. */
export function saveQuestionView(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
): PickerView {
  return renderSaveForm(question, state);
}

const SAVE_NAME_ERROR_ID = "save-belt-name-error";
const SAVE_ITEMS_ERROR_ID = "save-belt-items-error";
const VALID_BELT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

type SaveFieldErrors = {
  name?: string;
  items?: string;
};

function problemPath(problem: unknown): string | null {
  if (!problem || typeof problem !== "object") return null;
  const record = problem as Record<string, unknown>;
  if (typeof record.field === "string") return record.field;
  return typeof record.path === "string" ? record.path : null;
}

function classifySaveProblems(result: SaveAnswerResult): SaveFieldErrors {
  if (result.status === "name-taken") {
    return { name: NAME_TAKEN_MESSAGE };
  }
  if (result.status !== "invalid") return {};
  const nameErrors: string[] = [];
  const itemErrors: string[] = [];
  for (const problem of result.problems) {
    const text = problemText(problem);
    if (!text) continue;
    const path = problemPath(problem);
    if (
      text === "Invalid belt name." ||
      text === MULTIPLE_NAMES_MESSAGE ||
      text === NAME_TAKEN_MESSAGE ||
      path === "name" ||
      path?.startsWith("name.") ||
      path?.startsWith("name[")
    ) {
      nameErrors.push(text);
    } else if (
      text === INVALID_SELECTION_MESSAGE ||
      text === "Select at least one item to save." ||
      text === "Invalid selected item reference." ||
      text.startsWith("Unknown selected item:") ||
      (text.startsWith("Selected item ") &&
        text.includes("matches conflicting candidates")) ||
      text.startsWith("Conflict:") ||
      path === "items" ||
      path?.startsWith("items.") ||
      path?.startsWith("items[")
    ) {
      itemErrors.push(text);
    }
  }
  return {
    ...(nameErrors.length > 0 ? { name: nameErrors.join(" ") } : {}),
    ...(itemErrors.length > 0 ? { items: itemErrors.join(" ") } : {}),
  };
}

function renderSaveForm(
  question: SaveQuestion,
  state: SaveQuestionViewState,
  posted?: ReadonlySet<string>,
  fieldErrors?: SaveFieldErrors,
): PickerView {
  const name = state.name ?? question.suggestedName;
  const selected = new Set(
    (
      state.selected ??
      question.items.filter((item) => item.checked).map((item) => item.ref)
    ).map(refKey),
  );
  const { byRef, conflicts, exact } = saveReferenceGroups(question);
  const linked = new Map<string, string>();
  for (const [key, items] of byRef) {
    if (items.length > 1 && !conflicts.has(key))
      linked.set(key, String(linked.size));
  }
  // Save expands compatible references. Conflicting checkboxes remain
  // individual choices on a rejected submission, just as on a rebase.
  const selectedRows = new Set(state.selected);
  const checkedRows = question.items.map(({ ref, checked }, index) => {
    const key = refKey(ref);
    if (!conflicts.has(key) || byRef.get(key)?.length === 1)
      return selected.has(key);
    if (posted) return posted.has(String(index));
    if (!state.selected) return checked;
    return exact.get(ref) === index && selectedRows.has(ref);
  });
  const attribution = saveAttribution(question, checkedRows);
  const multipleOrigins = serversWithMultipleOrigins(question);
  const children: ViewNode[] = [el("h2", {}, "Save a belt?")];
  if (state.message !== undefined && state.message.length > 0) {
    children.push(el("p", { class: "error", role: "status" }, state.message));
  }
  if (multipleOrigins.size > 0) {
    children.push(
      el("p", {}, "For each server, select tools from only one origin."),
    );
  }
  children.push(
    el(
      "label",
      {},
      "Belt name",
      el("input", {
        type: "text",
        name: "name",
        value: name,
        maxlength: "64",
        required: true,
        ...(fieldErrors?.name
          ? {
              "aria-invalid": "true",
              "aria-describedby": SAVE_NAME_ERROR_ID,
            }
          : {}),
      }),
    ),
    ...(fieldErrors?.name
      ? [el("p", { id: SAVE_NAME_ERROR_ID, class: "error" }, fieldErrors.name)]
      : []),
    el(
      "fieldset",
      fieldErrors?.items
        ? {
            "aria-invalid": "true",
            "aria-describedby": SAVE_ITEMS_ERROR_ID,
          }
        : {},
      el("legend", {}, "Items to include"),
      ...(fieldErrors?.items
        ? [
            el(
              "p",
              { id: SAVE_ITEMS_ERROR_ID, class: "error" },
              fieldErrors.items,
            ),
          ]
        : []),
      ...question.items.map(({ item, label, ref, checked }, index) => {
        const displayLabel =
          item.kind === "tool" && multipleOrigins.has(item.server)
            ? `${label} — ${item.package ?? item.url ?? "Local only"}`
            : label;
        const link = linked.get(refKey(ref));
        const statusId = `save-item-status-${index}`;
        const originalStatus = checked
          ? "Used in this session"
          : "Unused in this session";
        return el(
          "div",
          {},
          el(
            "label",
            {},
            el("input", {
              type: "checkbox",
              name: "selected",
              value: String(index),
              ...(checkedRows[index] ? { checked: true } : {}),
              "aria-describedby": statusId,
              ...(link === undefined ? {} : { "data-save-linked": link }),
            }),
            displayLabel,
            el("small", {}, ` (${ref.kind}: ${ref.id})`),
          ),
          " ",
          el(
            "small",
            { id: statusId },
            link === undefined
              ? originalStatus
              : originalStatus +
                  ". Items with this reference are selected and saved together.",
          ),
        );
      }),
    ),
    attribution.view,
    el("button", { type: "submit", name: "choice", value: "save" }, "Save"),
    el(
      "button",
      {
        type: "submit",
        name: "choice",
        value: "not-now",
        formnovalidate: true,
      },
      "Not now",
    ),
    el(
      "button",
      {
        type: "submit",
        name: "choice",
        value: "never-in-project",
        formnovalidate: true,
      },
      "Don’t ask in this project",
    ),
  );

  const form = actionForm(SAVE_QUESTION_ACTION, {}, ...children);
  return {
    title: "Save a belt",
    body: [
      {
        ...form,
        attrs: {
          ...form.attrs,
          "data-save-attribution": JSON.stringify(attribution.controls),
        },
      },
    ],
    announcement: state.message ?? null,
  };
}

const SAVE_WRITE_FAILURE_MESSAGE =
  "The belt could not be saved because writing to the library failed. Nothing was saved. Please try again.";
export const MULTIPLE_NAMES_MESSAGE = "Only one belt name may be submitted.";
export const INVALID_SELECTION_MESSAGE =
  "One or more selected items were invalid or unavailable, so nothing was saved. Review your selection and try again.";

/** Submit a picker action through the existing core answer handler. */
export async function submitSaveQuestion(
  question: SaveQuestion,
  values: ActionValues,
  put: (text: string, origin: "saved") => Promise<PutResult>,
): Promise<SaveQuestionSubmission> {
  // The request may yield while the live candidate list changes. Keep both the
  // answer and its retry form bound to the rows that were on screen at submit.
  const shownQuestion = structuredClone(question);
  const action = [...(values.action ?? [])];
  const choice = one(values, "choice");
  const nameEntries = [...(values.name ?? [])];
  const isValidAction = one({ action }, "action") === SAVE_QUESTION_ACTION;
  const hasMultipleNames =
    isValidAction && choice === "save" && nameEntries.length > 1;
  const submittedName =
    nameEntries.length === 1 ? (nameEntries[0] ?? null) : null;
  const name = hasMultipleNames
    ? ""
    : (submittedName ?? question.suggestedName);
  const selectedEntries = [...(values.selected ?? [])];
  const { selected, hasInvalid: hasInvalidSelection } = decodeSelectedIndexes(
    shownQuestion,
    selectedEntries,
  );
  const rejectInvalidSelection =
    isValidAction && choice === "save" && hasInvalidSelection;
  const answer = saveQuestionAnswer(shownQuestion, {
    action,
    choice: choice === null ? [] : [choice],
    name: nameEntries,
    selected: selectedEntries,
  });
  let result: SaveAnswerResult;
  if (rejectInvalidSelection) {
    const problems: string[] = [];
    if (hasMultipleNames) {
      problems.push(MULTIPLE_NAMES_MESSAGE);
    } else if (
      typeof (answer as Record<string, unknown>).name !== "string" ||
      !VALID_BELT_NAME.test((answer as Record<string, unknown>).name as string)
    ) {
      problems.push("Invalid belt name.");
    }
    problems.push(INVALID_SELECTION_MESSAGE);
    result = { status: "invalid", problems };
  } else {
    try {
      result = await answerSaveQuestion(shownQuestion, answer, put);
    } catch {
      result = {
        status: "invalid",
        problems: [SAVE_WRITE_FAILURE_MESSAGE],
      };
    }
    if (hasMultipleNames && result.status === "invalid") {
      result = {
        status: "invalid",
        problems: [
          MULTIPLE_NAMES_MESSAGE,
          ...result.problems.filter(
            (problem) => problem !== "Invalid belt name.",
          ),
        ],
      };
    }
  }
  const shouldKeepForm = choice === "save" && result.status !== "saved";
  const fieldErrors = shouldKeepForm ? classifySaveProblems(result) : undefined;
  return {
    result,
    view: renderSaveForm(
      shownQuestion,
      {
        name,
        selected: shouldKeepForm ? selected : undefined,
        message: messageFor(result),
      },
      shouldKeepForm ? new Set(selectedEntries) : undefined,
      fieldErrors,
    ),
  };
}
