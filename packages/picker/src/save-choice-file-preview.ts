/** Read-only preview of the exact local belt document for current SaveQuestion choices. */

import type { PutResult } from "../../core/src/belt-library.ts";
import { readBelt, type BeltItem } from "../../core/src/belt-reader.ts";
import {
  answerSaveQuestion,
  type SaveQuestion,
  type SaveQuestionItem,
} from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionAnswer,
  saveQuestionView,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";

export type SaveChoiceFilePreviewTarget =
  "name" | "selection" | "item" | "document";

export type SaveChoiceFilePreviewProblem = {
  readonly target: SaveChoiceFilePreviewTarget;
  readonly message: string;
  readonly field?: string;
  readonly line?: number;
  readonly fix?: string;
  readonly selectionIndex?: number;
  readonly ref?: ItemRef;
  readonly label?: string;
};

export type SaveChoiceFilePreview = {
  readonly status: "ready" | "invalid";
  readonly name: string;
  readonly version: string | null;
  readonly text: string | null;
  readonly selected: readonly ItemRef[];
  readonly problems: readonly SaveChoiceFilePreviewProblem[];
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function freezeRef(ref: ItemRef): ItemRef {
  return Object.freeze({ kind: ref.kind, id: ref.id });
}

function one(values: ActionValues, key: string): string | null {
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
}

function itemIndexByRef(question: SaveQuestion): Map<string, number> {
  const map = new Map<string, number>();
  question.items.forEach((item, index) => {
    map.set(refKey(item.ref), index);
  });
  return map;
}

function conflictLabelMatches(item: SaveQuestionItem, label: string): boolean {
  if (item.label === label) return true;
  const beltItem = item.item;
  if (beltItem.kind === "skill") {
    return beltItem.name === label;
  }
  if (beltItem.server === label) return true;
  return beltItem.tools.some(
    (tool) => `${beltItem.server}/${tool.name}` === label,
  );
}

function mergedItemMatches(
  candidate: SaveQuestionItem,
  mergedItem: BeltItem | undefined,
): boolean {
  if (!mergedItem || candidate.item.kind !== mergedItem.kind) return false;
  if (candidate.item.kind === "skill" && mergedItem.kind === "skill") {
    return (
      candidate.item.repo === mergedItem.repo &&
      candidate.item.path === mergedItem.path
    );
  }
  if (candidate.item.kind === "tool" && mergedItem.kind === "tool") {
    return candidate.item.server === mergedItem.server;
  }
  return false;
}

function parseCapturedItems(text: string | null): BeltItem[] {
  if (text === null) return [];
  try {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
    const items = (raw as Record<string, unknown>).items;
    return Array.isArray(items) ? (items as BeltItem[]) : [];
  } catch {
    return [];
  }
}

function problemFromUnknown(
  raw: unknown,
  question: SaveQuestion,
  selectedIndices: readonly number[],
  mergedItems: readonly BeltItem[],
): SaveChoiceFilePreviewProblem[] {
  if (typeof raw === "string") {
    if (raw === "Invalid belt name.") {
      return [Object.freeze({ target: "name", field: "name", message: raw })];
    }
    if (
      raw === "Select at least one item to save." ||
      raw === "Invalid selected item reference." ||
      raw.startsWith("Unknown selected item:")
    ) {
      return [
        Object.freeze({ target: "selection", field: "selected", message: raw }),
      ];
    }
    if (raw.startsWith("Conflict: ")) {
      const label = raw.slice("Conflict: ".length);
      const matches = selectedIndices.filter((index) => {
        const item = question.items[index];
        return item !== undefined && conflictLabelMatches(item, label);
      });
      if (matches.length > 0) {
        return matches.map((selectionIndex) => {
          const item = question.items[selectionIndex]!;
          return Object.freeze({
            target: "item",
            field: "selected",
            message: raw,
            selectionIndex,
            ref: freezeRef(item.ref),
            label: item.label,
          });
        });
      }
      return [
        Object.freeze({ target: "selection", field: "selected", message: raw }),
      ];
    }
    return [Object.freeze({ target: "document", message: raw })];
  }

  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    const message =
      typeof record.message === "string"
        ? record.message
        : "The belt preview could not be validated.";
    const field = typeof record.field === "string" ? record.field : undefined;
    const line =
      typeof record.line === "number" && Number.isFinite(record.line)
        ? record.line
        : undefined;
    const fix = typeof record.fix === "string" ? record.fix : undefined;

    if (field === "name") {
      return [
        Object.freeze({
          target: "name",
          message,
          field,
          ...(line !== undefined ? { line } : {}),
          ...(fix !== undefined ? { fix } : {}),
        }),
      ];
    }

    if (field === "items") {
      return [
        Object.freeze({
          target: "selection",
          message,
          field,
          ...(line !== undefined ? { line } : {}),
          ...(fix !== undefined ? { fix } : {}),
        }),
      ];
    }

    const itemMatch = field?.match(/^items\[(\d+)\](?:\.|$)/);
    if (itemMatch) {
      const mergedItem = mergedItems[Number(itemMatch[1])];
      const matches = selectedIndices.filter((index) => {
        const candidate = question.items[index];
        return (
          candidate !== undefined && mergedItemMatches(candidate, mergedItem)
        );
      });
      if (matches.length > 0) {
        return matches.map((selectionIndex) => {
          const item = question.items[selectionIndex]!;
          return Object.freeze({
            target: "item",
            message,
            field,
            ...(line !== undefined ? { line } : {}),
            ...(fix !== undefined ? { fix } : {}),
            selectionIndex,
            ref: freezeRef(item.ref),
            label: item.label,
          });
        });
      }
      return [
        Object.freeze({
          target: "selection",
          message,
          field,
          ...(line !== undefined ? { line } : {}),
          ...(fix !== undefined ? { fix } : {}),
        }),
      ];
    }

    return [
      Object.freeze({
        target: "document",
        message,
        ...(field !== undefined ? { field } : {}),
        ...(line !== undefined ? { line } : {}),
        ...(fix !== undefined ? { fix } : {}),
      }),
    ];
  }

  return [Object.freeze({ target: "document", message: String(raw) })];
}

async function runIsolatedPreview(
  question: SaveQuestion,
  name: string,
  selectedEntries: readonly string[],
  extraProblems: readonly SaveChoiceFilePreviewProblem[],
): Promise<SaveChoiceFilePreview> {
  const answer = saveQuestionAnswer(question, {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    name: [name],
    selected: [...selectedEntries],
  }) as { choice: string; name: string; selected: readonly ItemRef[] };

  const indexMap = itemIndexByRef(question);
  const selectedIndices: number[] = [];
  const seenIndices = new Set<number>();
  for (const ref of answer.selected) {
    const index = indexMap.get(refKey(ref));
    if (index !== undefined && !seenIndices.has(index)) {
      seenIndices.add(index);
      selectedIndices.push(index);
    }
  }

  let capturedText: string | null = null;
  let capturedVersion: string | null = null;
  const capturePut = async (
    text: string,
    origin: "saved",
  ): Promise<PutResult> => {
    capturedText = text;
    const parsed = readBelt(text, "local");
    if (!parsed.ok) {
      return { status: "invalid", problems: parsed.problems };
    }
    capturedVersion = parsed.belt.version;
    return {
      status: "stored",
      entry: {
        id: "preview",
        origin,
        storedAt: "",
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      },
    };
  };

  const result = await answerSaveQuestion(question, answer, capturePut);
  const mergedItems = parseCapturedItems(capturedText);
  const problems: SaveChoiceFilePreviewProblem[] = [...extraProblems];

  if (result.status === "invalid") {
    for (const raw of result.problems) {
      problems.push(
        ...problemFromUnknown(raw, question, selectedIndices, mergedItems),
      );
    }
  }

  const isReady =
    result.status === "saved" &&
    problems.length === 0 &&
    capturedText !== null &&
    capturedVersion !== null;

  return Object.freeze({
    status: isReady ? "ready" : "invalid",
    name: answer.name,
    version: isReady ? capturedVersion : null,
    text: capturedText,
    selected: Object.freeze(answer.selected.map(freezeRef)),
    problems: Object.freeze(problems),
  });
}

/**
 * Preview the exact local belt JSON document that `state` would write without
 * touching any real library, opt-out state, or question-memory callback.
 */
export async function previewSaveChoiceFile(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
): Promise<SaveChoiceFilePreview> {
  const name = state.name ?? question.suggestedName;
  const selectedRefs =
    state.selected ??
    question.items.filter((item) => item.checked).map((item) => item.ref);
  const indexMap = itemIndexByRef(question);
  const selectedIndices = new Set<number>();
  const extraProblems: SaveChoiceFilePreviewProblem[] = [];

  for (const ref of selectedRefs) {
    if (
      !ref ||
      typeof ref !== "object" ||
      typeof ref.kind !== "string" ||
      typeof ref.id !== "string"
    ) {
      extraProblems.push(
        Object.freeze({
          target: "selection",
          field: "selected",
          message: "Invalid selected item reference.",
        }),
      );
      continue;
    }
    const index = indexMap.get(refKey(ref));
    if (index === undefined) {
      extraProblems.push(
        Object.freeze({
          target: "selection",
          field: "selected",
          message: `Unknown selected item: ${ref.kind}:${ref.id}`,
          ref: freezeRef(ref),
        }),
      );
      continue;
    }
    selectedIndices.add(index);
  }

  const renderedOrderEntries = [...selectedIndices]
    .sort((left, right) => left - right)
    .map(String);
  return runIsolatedPreview(
    question,
    name,
    renderedOrderEntries,
    extraProblems,
  );
}

/**
 * Preview the exact local belt JSON document from raw picker form values
 * without invoking any real storage, opt-out, or question-memory callback.
 */
export async function previewSaveChoiceFileFromValues(
  question: SaveQuestion,
  values: ActionValues,
): Promise<SaveChoiceFilePreview> {
  const name = one(values, "name") ?? question.suggestedName;
  const selectedEntries = [...(values.selected ?? [])];
  return runIsolatedPreview(question, name, selectedEntries, []);
}

function problemItemText(problem: SaveChoiceFilePreviewProblem): string {
  const prefix =
    problem.target === "name"
      ? "Belt name: "
      : problem.target === "item" && problem.label
        ? `${problem.label}: `
        : problem.target === "selection"
          ? "Selection: "
          : "";
  const location =
    problem.field !== undefined && problem.line !== undefined
      ? ` (${problem.field}, line ${problem.line})`
      : problem.field !== undefined
        ? ` (${problem.field})`
        : "";
  const fix = problem.fix ? ` ${problem.fix}` : "";
  return `${prefix}${problem.message}${location}${fix}`;
}

/**
 * Render a read-only picker fragment displaying the proposed belt name,
 * version, plain document text, and any validation problems.
 */
export function saveChoiceFilePreviewFragment(
  preview: SaveChoiceFilePreview,
): ViewElement {
  const children: ViewNode[] = [
    el("h3", {}, "Local belt file preview"),
    el(
      "dl",
      {},
      el("dt", {}, "Proposed name"),
      el("dd", {}, el("code", {}, preview.name)),
      el("dt", {}, "Proposed version"),
      el("dd", {}, el("code", {}, preview.version ?? "Unavailable")),
    ),
  ];

  if (preview.problems.length > 0) {
    children.push(
      el(
        "p",
        { class: "error", role: "status", id: "save-preview-errors" },
        "Preview has errors. Fix the highlighted choices before saving.",
      ),
      el(
        "ul",
        { class: "error" },
        ...preview.problems.map((problem) =>
          el("li", {}, problemItemText(problem)),
        ),
      ),
    );
  }

  if (preview.text !== null) {
    children.push(el("pre", {}, el("code", {}, preview.text)));
  } else {
    children.push(
      el("p", {}, "No belt file text could be produced for these choices."),
    );
  }

  return el(
    "section",
    { "aria-label": "Local belt file preview" },
    ...children,
  );
}

function appendDescribedBy(
  attrs: Readonly<Record<string, string | true>>,
  id: string,
): Readonly<Record<string, string | true>> {
  const existing =
    typeof attrs["aria-describedby"] === "string"
      ? attrs["aria-describedby"]
      : "";
  const parts = existing.split(/\s+/).filter(Boolean);
  if (!parts.includes(id)) parts.push(id);
  return {
    ...attrs,
    "aria-invalid": "true",
    "aria-describedby": parts.join(" "),
  };
}

function annotateSaveFormErrors(
  node: ViewNode,
  preview: SaveChoiceFilePreview,
): ViewNode {
  if (typeof node === "string") return node;

  const hasNameError = preview.problems.some((p) => p.target === "name");
  const hasSelectionError = preview.problems.some(
    (p) => p.target === "selection",
  );
  const badItems = new Set<string>();
  for (const problem of preview.problems) {
    if (problem.target === "item" && problem.selectionIndex !== undefined) {
      badItems.add(String(problem.selectionIndex));
    }
  }

  let attrs = node.attrs;
  if (
    hasNameError &&
    node.tag === "input" &&
    node.attrs.name === "name" &&
    node.attrs.type === "text"
  ) {
    attrs = appendDescribedBy(attrs, "save-preview-errors");
  } else if (hasSelectionError && node.tag === "fieldset") {
    attrs = appendDescribedBy(attrs, "save-preview-errors");
  } else if (
    node.tag === "input" &&
    node.attrs.type === "checkbox" &&
    node.attrs.name === "selected" &&
    typeof node.attrs.value === "string" &&
    badItems.has(node.attrs.value)
  ) {
    attrs = appendDescribedBy(attrs, "save-preview-errors");
  }

  return {
    tag: node.tag,
    attrs,
    children: node.children.map((child) =>
      annotateSaveFormErrors(child, preview),
    ),
  };
}

/**
 * Compose the read-only local belt file preview alongside the normal save
 * question form, keeping the save/not-now/never-in-project choices intact.
 */
export async function saveChoiceFilePreviewView(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
): Promise<PickerView> {
  const preview = await previewSaveChoiceFile(question, state);
  const baseView = saveQuestionView(question, state);
  const body =
    preview.problems.length > 0
      ? baseView.body.map((node) => annotateSaveFormErrors(node, preview))
      : [...baseView.body];

  return {
    ...baseView,
    body: [...body, saveChoiceFilePreviewFragment(preview)],
  };
}
