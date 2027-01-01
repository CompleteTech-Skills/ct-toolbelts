/**
 * Read-only clarification for save-question candidates whose labels match while
 * pointing to different revisions. It composes the existing save question view
 * without modifying submission, naming, conflict handling, or library writes.
 */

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
  saveQuestionView,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";

export type SaveReviewPinCollisionTool = {
  readonly name: string;
  readonly fingerprint: string;
};

export type SaveReviewPinCollisionSkillEntry = {
  readonly kind: "skill";
  readonly ref: ItemRef;
  readonly label: string;
  readonly repo: string;
  readonly folder: string;
  readonly commit: string;
  readonly initiallyChecked: boolean;
  readonly currentlySelected: boolean;
};

export type SaveReviewPinCollisionToolEntry = {
  readonly kind: "tool";
  readonly ref: ItemRef;
  readonly label: string;
  readonly server: string;
  readonly tools: readonly SaveReviewPinCollisionTool[];
  readonly initiallyChecked: boolean;
  readonly currentlySelected: boolean;
};

export type SaveReviewPinCollisionEntry =
  SaveReviewPinCollisionSkillEntry | SaveReviewPinCollisionToolEntry;

export type SaveReviewPinCollisionGroup = {
  readonly label: string;
  readonly entries: readonly SaveReviewPinCollisionEntry[];
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function freezeRef(ref: ItemRef): ItemRef {
  return Object.freeze({ kind: ref.kind, id: ref.id });
}

function pinKey(item: SaveQuestionItem["item"]): string {
  if (item.kind === "skill") {
    return JSON.stringify(["skill", item.repo, item.path, item.commit]);
  }
  return JSON.stringify([
    "tool",
    item.server,
    item.tools.map((tool) => [tool.name, tool.fingerprint]),
  ]);
}

function selectedKeysFor(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): Set<string> {
  const knownKeys = new Set(question.items.map((entry) => refKey(entry.ref)));
  const source =
    selected ??
    question.items.filter((entry) => entry.checked).map((entry) => entry.ref);
  const selectedKeys = new Set<string>();
  for (const ref of source) {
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
  return selectedKeys;
}

function toEntry(
  entry: SaveQuestionItem,
  selectedKeys: ReadonlySet<string>,
): SaveReviewPinCollisionEntry {
  const ref = freezeRef(entry.ref);
  const initiallyChecked = entry.checked;
  const currentlySelected = selectedKeys.has(refKey(entry.ref));
  if (entry.item.kind === "skill") {
    return Object.freeze({
      kind: "skill",
      ref,
      label: entry.label,
      repo: entry.item.repo,
      folder: entry.item.path,
      commit: entry.item.commit,
      initiallyChecked,
      currentlySelected,
    });
  }
  return Object.freeze({
    kind: "tool",
    ref,
    label: entry.label,
    server: entry.item.server,
    tools: Object.freeze(
      entry.item.tools.map((tool) =>
        Object.freeze({
          name: tool.name,
          fingerprint: tool.fingerprint,
        }),
      ),
    ),
    initiallyChecked,
    currentlySelected,
  });
}

/**
 * Find label groups whose candidates point to at least two distinct revisions.
 * Preserves each candidate's typed reference and compares the original used
 * checkmark against `selected` (defaulting to the question's checked items).
 */
export function findSaveReviewPinCollisions(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): readonly SaveReviewPinCollisionGroup[] {
  const selectedKeys = selectedKeysFor(question, selected);
  const groups = new Map<
    string,
    { label: string; entries: SaveQuestionItem[] }
  >();

  for (const entry of question.items) {
    const label = entry.item.kind === "skill" ? entry.item.name : entry.label;
    const key = label;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, { label, entries: [entry] });
    } else {
      existing.entries.push(entry);
    }
  }

  const collisions: SaveReviewPinCollisionGroup[] = [];
  for (const { label, entries } of groups.values()) {
    const distinctPins = new Set(entries.map((entry) => pinKey(entry.item)));
    if (distinctPins.size < 2) continue;
    collisions.push(
      Object.freeze({
        label,
        entries: Object.freeze(
          entries.map((entry) => toEntry(entry, selectedKeys)),
        ),
      }),
    );
  }

  return Object.freeze(collisions);
}

function renderEntryDetails(entry: SaveReviewPinCollisionEntry): ViewNode[] {
  if (entry.kind === "skill") {
    return [
      el("dt", {}, "Repository"),
      el("dd", {}, el("code", {}, entry.repo)),
      el("dt", {}, "Folder"),
      el("dd", {}, el("code", {}, entry.folder)),
      el("dt", {}, "Commit"),
      el("dd", {}, el("code", {}, entry.commit)),
    ];
  }

  const toolNodes: ViewNode[] =
    entry.tools.length === 1
      ? [
          el("dt", {}, "Tool"),
          el("dd", {}, el("code", {}, entry.tools[0]!.name)),
          el("dt", {}, "Fingerprint"),
          el("dd", {}, el("code", {}, entry.tools[0]!.fingerprint)),
        ]
      : [
          el("dt", {}, "Tools"),
          el(
            "dd",
            {},
            entry.tools.length === 0
              ? "None"
              : el(
                  "ul",
                  {},
                  ...entry.tools.map((tool) =>
                    el(
                      "li",
                      {},
                      el("code", {}, tool.name),
                      " — ",
                      el("code", {}, tool.fingerprint),
                    ),
                  ),
                ),
          ),
        ];

  return [
    el("dt", {}, "Server"),
    el("dd", {}, el("code", {}, entry.server)),
    ...toolNodes,
  ];
}

function renderEntry(entry: SaveReviewPinCollisionEntry): ViewNode {
  const originalStatus = entry.initiallyChecked
    ? "Checked (used in this session)"
    : "Unchecked (unused in this session)";
  const currentStatus = entry.currentlySelected ? "Selected" : "Not selected";

  return el(
    "li",
    {},
    el("strong", {}, entry.label),
    el("small", {}, ` (${entry.ref.kind}: ${entry.ref.id})`),
    el(
      "dl",
      {},
      ...renderEntryDetails(entry),
      el("dt", {}, "Original session check"),
      el("dd", {}, originalStatus),
      el("dt", {}, "Current selection"),
      el("dd", {}, currentStatus),
    ),
  );
}

/**
 * Render a read-only section grouping ambiguous labels and showing exact pins,
 * candidate references, original used checkmarks, and current selections.
 * Returns null when the question has no ambiguous label groups.
 */
export function saveReviewPinCollisionsSection(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): ViewElement | null {
  const groups = findSaveReviewPinCollisions(question, selected);
  if (groups.length === 0) return null;

  return el(
    "section",
    { "aria-label": "Ambiguous save candidates" },
    el("h2", {}, "Ambiguous save candidates"),
    el(
      "p",
      {},
      "These labels refer to candidates pointing to different revisions. Check the exact repository, folder and commit for skills, or server and fingerprint for tools, before choosing Save.",
    ),
    ...groups.map((group) =>
      el(
        "section",
        { "aria-label": `Ambiguous label ${group.label}` },
        el("h3", {}, group.label),
        el("ul", {}, ...group.entries.map(renderEntry)),
      ),
    ),
  );
}

/**
 * Compose the read-only pin collision section with the existing save question
 * view. Returns the base view unchanged when no labels are ambiguous.
 */
export function saveReviewPinCollisionsView(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
): PickerView {
  const view = saveQuestionView(question, state);
  const section = saveReviewPinCollisionsSection(question, state.selected);
  if (section === null) return view;
  return {
    ...view,
    body: [...view.body, section],
  };
}
