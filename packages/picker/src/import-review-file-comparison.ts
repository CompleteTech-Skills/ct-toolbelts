/**
 * Side-by-side comparison of two independently opened local import previews.
 * Reuses existing import preview bindings and review actions without saving,
 * downloading, or contacting any server.
 */

import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  readImportReviewAction,
  type ImportPreviewResult,
  type ImportReviewActionResult,
} from "./import-review-screen.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export { IMPORT_REVIEW_CANCEL_ACTION, IMPORT_REVIEW_CONTINUE_ACTION };

export const IMPORT_REVIEW_COMPARE_SELECT_ACTION =
  "import-review-compare-select";

export type ComparisonSide = "left" | "right";

export type ImportPreviewFileEntry = {
  readonly label: string;
  readonly result: ImportResult;
};

export type FolderPinEntry = {
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
};

export type ToolAddressEntry = {
  readonly server: string;
  readonly tool: string;
  readonly address: string | null;
  readonly fingerprint: string;
};

export type SideSummary =
  | {
      readonly side: ComparisonSide;
      readonly label: string;
      readonly status: "preview";
      readonly beltName: string;
      readonly beltVersion: string;
      readonly previewId: string;
      readonly itemCount: number;
      readonly repositories: readonly string[];
      readonly folderPins: readonly FolderPinEntry[];
      readonly toolAddresses: readonly ToolAddressEntry[];
      readonly errorMessage: null;
      readonly problemCount: 0;
    }
  | {
      readonly side: ComparisonSide;
      readonly label: string;
      readonly status: "invalid";
      readonly beltName: null;
      readonly beltVersion: null;
      readonly previewId: null;
      readonly itemCount: 0;
      readonly repositories: readonly [];
      readonly folderPins: readonly [];
      readonly toolAddresses: readonly [];
      readonly errorMessage: string;
      readonly problemCount: number;
    }
  | {
      readonly side: ComparisonSide;
      readonly label: string;
      readonly status: "failed";
      readonly beltName: null;
      readonly beltVersion: null;
      readonly previewId: null;
      readonly itemCount: 0;
      readonly repositories: readonly [];
      readonly folderPins: readonly [];
      readonly toolAddresses: readonly [];
      readonly errorMessage: string;
      readonly problemCount: 0;
    };

export type SetDifference<T> = {
  readonly onlyLeft: readonly T[];
  readonly onlyRight: readonly T[];
  readonly shared: readonly T[];
};

export type ImportPreviewFileComparison = {
  readonly status: "compared" | "unavailable";
  readonly readOnly: true;
  readonly equalLabels: boolean;
  readonly sameBeltNameAndVersion: boolean;
  readonly sameContentBinding: boolean;
  readonly itemsEquivalent: boolean;
  readonly orderChanged: boolean;
  readonly left: SideSummary;
  readonly right: SideSummary;
  readonly repositories: SetDifference<string>;
  readonly folderPins: SetDifference<FolderPinEntry>;
  readonly toolAddresses: SetDifference<ToolAddressEntry>;
};

export type ImportReviewFileComparisonOptions = {
  /** Explicitly selected preview side, or null when none is selected yet. */
  readonly selectedSide?: ComparisonSide | null;
  /** Optional notice shown above the comparison view. */
  readonly notice?: string | null;
};

export type ImportReviewFileSelectionResult =
  | { readonly ok: true; readonly side: ComparisonSide }
  | {
      readonly ok: false;
      readonly reason: "invalid-action" | "invalid-side" | "not-previewable";
      readonly message: string;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sideDisplayName(side: ComparisonSide): string {
  return side === "left" ? "File A" : "File B";
}

function formatLabel(side: ComparisonSide, label: string): string {
  const cleaned = cleanText(label.trim());
  return cleaned.length > 0 ? cleaned : sideDisplayName(side);
}

function formatAddress(address: string | null): string {
  if (address === null || address.trim().length === 0) {
    return "Address not provided";
  }
  return cleanText(address);
}

function rowKey(row: ImportRow): string {
  if (row.kind === "skill") {
    return JSON.stringify([
      "skill",
      row.name,
      row.provider,
      row.repo,
      row.path,
      row.commit,
    ]);
  }
  return JSON.stringify([
    "tool",
    row.server,
    row.tool,
    row.address ?? "",
    row.fingerprint,
  ]);
}

function folderPinKey(pin: FolderPinEntry): string {
  return JSON.stringify([pin.repo, pin.path, pin.commit, pin.name]);
}

function toolAddressKey(entry: ToolAddressEntry): string {
  return JSON.stringify([
    entry.server,
    entry.tool,
    entry.address ?? "",
    entry.fingerprint,
  ]);
}

function compareFolderPins(a: FolderPinEntry, b: FolderPinEntry): number {
  return (
    compareCodeUnits(a.repo, b.repo) ||
    compareCodeUnits(a.path, b.path) ||
    compareCodeUnits(a.commit, b.commit) ||
    compareCodeUnits(a.name, b.name)
  );
}

function compareToolAddresses(
  a: ToolAddressEntry,
  b: ToolAddressEntry,
): number {
  return (
    compareCodeUnits(a.server, b.server) ||
    compareCodeUnits(a.tool, b.tool) ||
    compareCodeUnits(a.address ?? "", b.address ?? "") ||
    compareCodeUnits(a.fingerprint, b.fingerprint)
  );
}

/**
 * Multiset difference that preserves duplicate counts so two entries in one
 * file never silently collapse to match one entry in the other file.
 */
function diffMultiset<T>(
  leftItems: readonly T[],
  rightItems: readonly T[],
  keyOf: (item: T) => string,
  sortFn: (a: T, b: T) => number,
): SetDifference<T> {
  const leftBuckets = new Map<string, T[]>();
  const rightBuckets = new Map<string, T[]>();

  for (const item of leftItems) {
    const key = keyOf(item);
    const list = leftBuckets.get(key);
    if (list) list.push(item);
    else leftBuckets.set(key, [item]);
  }
  for (const item of rightItems) {
    const key = keyOf(item);
    const list = rightBuckets.get(key);
    if (list) list.push(item);
    else rightBuckets.set(key, [item]);
  }

  const allKeys = new Set([...leftBuckets.keys(), ...rightBuckets.keys()]);
  const onlyLeft: T[] = [];
  const onlyRight: T[] = [];
  const shared: T[] = [];

  for (const key of allKeys) {
    const l = leftBuckets.get(key) ?? [];
    const r = rightBuckets.get(key) ?? [];
    const commonCount = Math.min(l.length, r.length);
    for (let i = 0; i < commonCount; i++) {
      shared.push(l[i]!);
    }
    for (let i = commonCount; i < l.length; i++) {
      onlyLeft.push(l[i]!);
    }
    for (let i = commonCount; i < r.length; i++) {
      onlyRight.push(r[i]!);
    }
  }

  onlyLeft.sort(sortFn);
  onlyRight.sort(sortFn);
  shared.sort(sortFn);

  return { onlyLeft, onlyRight, shared };
}

function summarizeSide(
  side: ComparisonSide,
  entry: ImportPreviewFileEntry,
): SideSummary {
  const label = formatLabel(side, entry.label);
  const { result } = entry;

  if (result.status === "failed") {
    return {
      side,
      label,
      status: "failed",
      beltName: null,
      beltVersion: null,
      previewId: null,
      itemCount: 0,
      repositories: [],
      folderPins: [],
      toolAddresses: [],
      errorMessage: cleanText(result.message),
      problemCount: 0,
    };
  }

  if (result.status === "invalid") {
    const count = result.problems.length;
    return {
      side,
      label,
      status: "invalid",
      beltName: null,
      beltVersion: null,
      previewId: null,
      itemCount: 0,
      repositories: [],
      folderPins: [],
      toolAddresses: [],
      errorMessage:
        count === 0
          ? "The belt could not be validated."
          : `${count} ${count === 1 ? "problem" : "problems"} found in this belt.`,
      problemCount: count,
    };
  }

  const repoSet = new Set<string>();
  const folderPins: FolderPinEntry[] = [];
  const toolAddresses: ToolAddressEntry[] = [];

  for (const row of result.rows) {
    if (row.kind === "skill") {
      repoSet.add(row.repo);
      folderPins.push({
        name: row.name,
        repo: row.repo,
        path: row.path,
        commit: row.commit,
      });
    } else {
      toolAddresses.push({
        server: row.server,
        tool: row.tool,
        address: row.address,
        fingerprint: row.fingerprint,
      });
    }
  }

  const repositories = [...repoSet].sort(compareCodeUnits);
  folderPins.sort(compareFolderPins);
  toolAddresses.sort(compareToolAddresses);

  return {
    side,
    label,
    status: "preview",
    beltName: cleanText(result.belt.name),
    beltVersion: cleanText(result.belt.version),
    previewId: importPreviewBinding(result),
    itemCount: result.rows.length,
    repositories,
    folderPins,
    toolAddresses,
    errorMessage: null,
    problemCount: 0,
  };
}

function emptyDiff<T>(): SetDifference<T> {
  return { onlyLeft: [], onlyRight: [], shared: [] };
}

function diffUniqueStrings(
  leftItems: readonly string[],
  rightItems: readonly string[],
): SetDifference<string> {
  const leftSet = new Set(leftItems);
  const rightSet = new Set(rightItems);
  const onlyLeft: string[] = [];
  const onlyRight: string[] = [];
  const shared: string[] = [];

  for (const item of leftSet) {
    if (rightSet.has(item)) shared.push(item);
    else onlyLeft.push(item);
  }
  for (const item of rightSet) {
    if (!leftSet.has(item)) onlyRight.push(item);
  }

  onlyLeft.sort(compareCodeUnits);
  onlyRight.sort(compareCodeUnits);
  shared.sort(compareCodeUnits);

  return { onlyLeft, onlyRight, shared };
}

/**
 * Compare two independently opened local import previews without side effects.
 * Never mutates either entry, never saves, and never contacts a server.
 */
export function compareImportPreviewFiles(
  left: ImportPreviewFileEntry,
  right: ImportPreviewFileEntry,
): ImportPreviewFileComparison {
  const leftSummary = summarizeSide("left", left);
  const rightSummary = summarizeSide("right", right);
  const equalLabels = leftSummary.label === rightSummary.label;

  if (left.result.status !== "preview" || right.result.status !== "preview") {
    return {
      status: "unavailable",
      readOnly: true,
      equalLabels,
      sameBeltNameAndVersion: false,
      sameContentBinding: false,
      itemsEquivalent: false,
      orderChanged: false,
      left: leftSummary,
      right: rightSummary,
      repositories: emptyDiff<string>(),
      folderPins: emptyDiff<FolderPinEntry>(),
      toolAddresses: emptyDiff<ToolAddressEntry>(),
    };
  }

  const sameBeltNameAndVersion =
    left.result.belt.name === right.result.belt.name &&
    left.result.belt.version === right.result.belt.version;
  const sameContentBinding = leftSummary.previewId === rightSummary.previewId;

  const repositories = diffUniqueStrings(
    leftSummary.repositories,
    rightSummary.repositories,
  );
  const folderPins = diffMultiset(
    leftSummary.folderPins,
    rightSummary.folderPins,
    folderPinKey,
    compareFolderPins,
  );
  const toolAddresses = diffMultiset(
    leftSummary.toolAddresses,
    rightSummary.toolAddresses,
    toolAddressKey,
    compareToolAddresses,
  );

  const leftOrderKeys = left.result.rows.map(rowKey);
  const rightOrderKeys = right.result.rows.map(rowKey);
  const leftSortedKeys = [...leftOrderKeys].sort(compareCodeUnits);
  const rightSortedKeys = [...rightOrderKeys].sort(compareCodeUnits);

  const itemsEquivalent =
    leftSortedKeys.length === rightSortedKeys.length &&
    leftSortedKeys.every((key, idx) => key === rightSortedKeys[idx]);
  const orderChanged =
    itemsEquivalent &&
    leftOrderKeys.some((key, idx) => key !== rightOrderKeys[idx]);

  return {
    status: "compared",
    readOnly: true,
    equalLabels,
    sameBeltNameAndVersion,
    sameContentBinding,
    itemsEquivalent,
    orderChanged,
    left: leftSummary,
    right: rightSummary,
    repositories,
    folderPins,
    toolAddresses,
  };
}

function singleNonblank(values: ActionValues, key: string): string | null {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return null;
  }
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
}

function entryForSide(
  side: ComparisonSide,
  left: ImportPreviewFileEntry,
  right: ImportPreviewFileEntry,
): ImportPreviewFileEntry {
  return side === "left" ? left : right;
}

function isPreviewEntry(
  entry: ImportPreviewFileEntry,
): entry is { readonly label: string; readonly result: ImportPreviewResult } {
  return entry.result.status === "preview";
}

function formatPinText(pin: FolderPinEntry): string {
  return `${cleanText(pin.name)} — ${cleanText(pin.repo)}/${cleanText(pin.path)} @ ${cleanText(pin.commit)}`;
}

function formatToolText(entry: ToolAddressEntry): string {
  return `${cleanText(entry.server)} / ${cleanText(entry.tool)} — ${formatAddress(entry.address)} (${cleanText(entry.fingerprint)})`;
}

function renderListCell(items: readonly string[], emptyText: string): ViewNode {
  if (items.length === 0) return emptyText;
  return el("ul", {}, ...items.map((item) => el("li", {}, item)));
}

function renderDiffList(
  heading: string,
  onlyLeft: readonly string[],
  onlyRight: readonly string[],
  leftLabel: string,
  rightLabel: string,
): ViewNode[] {
  if (onlyLeft.length === 0 && onlyRight.length === 0) {
    return [];
  }
  const nodes: ViewNode[] = [el("h4", {}, heading)];
  if (onlyLeft.length > 0) {
    nodes.push(
      el("p", {}, `Only in File A (${leftLabel}):`),
      el("ul", {}, ...onlyLeft.map((item) => el("li", {}, item))),
    );
  }
  if (onlyRight.length > 0) {
    nodes.push(
      el("p", {}, `Only in File B (${rightLabel}):`),
      el("ul", {}, ...onlyRight.map((item) => el("li", {}, item))),
    );
  }
  return nodes;
}

function renderSelectionForm(
  summary: SideSummary,
  selectedSide: ComparisonSide | null,
): ViewNode {
  if (summary.status !== "preview") {
    return el(
      "p",
      { class: "error" },
      `${sideDisplayName(summary.side)} (${summary.label}) cannot be selected: ${summary.errorMessage}`,
    );
  }

  const isSelected = selectedSide === summary.side;
  return actionForm(
    IMPORT_REVIEW_COMPARE_SELECT_ACTION,
    { side: summary.side },
    el(
      "button",
      { type: "submit" },
      isSelected
        ? `Selected: ${sideDisplayName(summary.side)} (${summary.label})`
        : `Select ${sideDisplayName(summary.side)} (${summary.label})`,
    ),
  );
}

/**
 * Render a side-by-side comparison view of two independently opened local
 * previews. Offers explicit selection controls and binds the single continue
 * action only to the currently selected previewable file.
 */
export function importReviewFileComparisonView(
  left: ImportPreviewFileEntry,
  right: ImportPreviewFileEntry,
  options?: ImportReviewFileComparisonOptions,
): PickerView {
  const comparison = compareImportPreviewFiles(left, right);
  const selectedSide: ComparisonSide | null = options?.selectedSide ?? null;
  const body: ViewNode[] = [];

  if (typeof options?.notice === "string" && options.notice.trim().length > 0) {
    body.push(el("p", {}, cleanText(options.notice.trim())));
  }

  body.push(
    el("h2", {}, "Compare local belt previews"),
    el(
      "p",
      {},
      "Nothing has been downloaded, saved, approved, or loaded. Select one file to bind the continue action.",
    ),
  );

  if (comparison.equalLabels) {
    body.push(
      el(
        "p",
        {},
        `Both files share the same filename or label (${comparison.left.label}). Use File A and File B below to tell them apart.`,
      ),
    );
  }

  if (
    comparison.status === "compared" &&
    comparison.sameBeltNameAndVersion &&
    !comparison.itemsEquivalent
  ) {
    body.push(
      el(
        "p",
        { class: "error" },
        `Both files declare the same belt name and version (${comparison.left.beltName} ${comparison.left.beltVersion}), but their repositories, folder pins, or tool addresses differ.`,
      ),
    );
  }

  if (comparison.status === "compared" && comparison.itemsEquivalent) {
    body.push(
      el(
        "p",
        {},
        comparison.orderChanged
          ? "Both files list the same items in a different order."
          : "Both files list the same items in the same order.",
      ),
    );
  }

  if (comparison.status === "unavailable") {
    body.push(
      el(
        "p",
        { class: "error" },
        "Side-by-side item comparison is unavailable because at least one file could not be previewed.",
      ),
    );
  }

  const leftHeader = `File A: ${comparison.left.label}`;
  const rightHeader = `File B: ${comparison.right.label}`;

  body.push(
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", {}, "Detail"),
          el("th", {}, leftHeader),
          el("th", {}, rightHeader),
        ),
      ),
      el(
        "tbody",
        {},
        el(
          "tr",
          {},
          el("th", {}, "Status"),
          el("td", {}, comparison.left.status),
          el("td", {}, comparison.right.status),
        ),
        el(
          "tr",
          {},
          el("th", {}, "Belt name"),
          el("td", {}, comparison.left.beltName ?? "Unavailable"),
          el("td", {}, comparison.right.beltName ?? "Unavailable"),
        ),
        el(
          "tr",
          {},
          el("th", {}, "Belt version"),
          el("td", {}, comparison.left.beltVersion ?? "Unavailable"),
          el("td", {}, comparison.right.beltVersion ?? "Unavailable"),
        ),
        el(
          "tr",
          {},
          el("th", {}, "Preview binding"),
          el(
            "td",
            {},
            comparison.left.previewId !== null
              ? el("code", {}, comparison.left.previewId)
              : "Unavailable",
          ),
          el(
            "td",
            {},
            comparison.right.previewId !== null
              ? el("code", {}, comparison.right.previewId)
              : "Unavailable",
          ),
        ),
        el(
          "tr",
          {},
          el("th", {}, "Items"),
          el(
            "td",
            {},
            comparison.left.status === "preview"
              ? String(comparison.left.itemCount)
              : (comparison.left.errorMessage ?? "Unavailable"),
          ),
          el(
            "td",
            {},
            comparison.right.status === "preview"
              ? String(comparison.right.itemCount)
              : (comparison.right.errorMessage ?? "Unavailable"),
          ),
        ),
        el(
          "tr",
          {},
          el("th", {}, "Repositories"),
          el("td", {}, renderListCell(comparison.left.repositories, "None")),
          el("td", {}, renderListCell(comparison.right.repositories, "None")),
        ),
        el(
          "tr",
          {},
          el("th", {}, "Folder pins"),
          el(
            "td",
            {},
            renderListCell(
              comparison.left.folderPins.map(formatPinText),
              "None",
            ),
          ),
          el(
            "td",
            {},
            renderListCell(
              comparison.right.folderPins.map(formatPinText),
              "None",
            ),
          ),
        ),
        el(
          "tr",
          {},
          el("th", {}, "Tool addresses"),
          el(
            "td",
            {},
            renderListCell(
              comparison.left.toolAddresses.map(formatToolText),
              "None",
            ),
          ),
          el(
            "td",
            {},
            renderListCell(
              comparison.right.toolAddresses.map(formatToolText),
              "None",
            ),
          ),
        ),
      ),
    ),
  );

  if (
    comparison.status === "compared" &&
    (comparison.repositories.onlyLeft.length > 0 ||
      comparison.repositories.onlyRight.length > 0 ||
      comparison.folderPins.onlyLeft.length > 0 ||
      comparison.folderPins.onlyRight.length > 0 ||
      comparison.toolAddresses.onlyLeft.length > 0 ||
      comparison.toolAddresses.onlyRight.length > 0)
  ) {
    body.push(
      el("h3", {}, "Differences"),
      ...renderDiffList(
        "Repositories",
        comparison.repositories.onlyLeft,
        comparison.repositories.onlyRight,
        comparison.left.label,
        comparison.right.label,
      ),
      ...renderDiffList(
        "Folder pins",
        comparison.folderPins.onlyLeft.map(formatPinText),
        comparison.folderPins.onlyRight.map(formatPinText),
        comparison.left.label,
        comparison.right.label,
      ),
      ...renderDiffList(
        "Tool addresses",
        comparison.toolAddresses.onlyLeft.map(formatToolText),
        comparison.toolAddresses.onlyRight.map(formatToolText),
        comparison.left.label,
        comparison.right.label,
      ),
    );
  }

  body.push(
    el("h3", {}, "Choose one file to review"),
    renderSelectionForm(comparison.left, selectedSide),
    renderSelectionForm(comparison.right, selectedSide),
  );

  if (selectedSide !== null) {
    const selectedEntry = entryForSide(selectedSide, left, right);
    if (isPreviewEntry(selectedEntry)) {
      const previewId = importPreviewBinding(selectedEntry.result);
      body.push(
        actionForm(
          IMPORT_REVIEW_CONTINUE_ACTION,
          { side: selectedSide, previewId },
          el(
            "button",
            { type: "submit" },
            `Continue reviewing ${sideDisplayName(selectedSide)} (${formatLabel(selectedSide, selectedEntry.label)})`,
          ),
        ),
      );
    }
  }

  body.push(
    actionForm(
      IMPORT_REVIEW_CANCEL_ACTION,
      {},
      el("button", { type: "submit" }, "Cancel import"),
    ),
  );

  return {
    title: "Compare import previews",
    body,
    announcement: `Comparing ${comparison.left.label} and ${comparison.right.label}.`,
  };
}

/**
 * Validate a switch/select action between the two opened local previews.
 * Refuses selecting a file whose preview failed or is invalid.
 */
export function readImportReviewFileSelection(
  values: ActionValues,
  left: ImportPreviewFileEntry,
  right: ImportPreviewFileEntry,
): ImportReviewFileSelectionResult {
  const action = singleNonblank(values, "action");
  if (action !== IMPORT_REVIEW_COMPARE_SELECT_ACTION) {
    return {
      ok: false,
      reason: "invalid-action",
      message: "The submitted selection action is not valid.",
    };
  }

  const side = singleNonblank(values, "side");
  if (side !== "left" && side !== "right") {
    return {
      ok: false,
      reason: "invalid-side",
      message: "Choose either File A or File B to preview.",
    };
  }

  const selectedEntry = entryForSide(side, left, right);
  if (!isPreviewEntry(selectedEntry)) {
    return {
      ok: false,
      reason: "not-previewable",
      message: "Only a valid import preview can be selected for review.",
    };
  }

  return { ok: true, side };
}

/**
 * Validate a cancel or continue action against the explicitly selected preview.
 * Delegates to readImportReviewAction and returns the existing
 * ImportReviewActionResult only.
 */
export function readImportReviewFileComparisonAction(
  values: ActionValues,
  left: ImportPreviewFileEntry,
  right: ImportPreviewFileEntry,
  options?: ImportReviewFileComparisonOptions,
): ImportReviewActionResult {
  const selectedSide: ComparisonSide | null = options?.selectedSide ?? null;
  const action = singleNonblank(values, "action");

  if (action === IMPORT_REVIEW_CANCEL_ACTION) {
    const cancelled = readImportReviewAction(
      values,
      selectedSide !== null
        ? entryForSide(selectedSide, left, right).result
        : left.result,
    );
    if (cancelled.status === "cancelled") {
      return {
        status: "cancelled",
        message: cancelled.message,
        view: importReviewFileComparisonView(left, right, {
          selectedSide,
          notice: cancelled.message,
        }),
      };
    }
    return cancelled;
  }

  if (action !== IMPORT_REVIEW_CONTINUE_ACTION) {
    const message = "The submitted action is not valid.";
    return {
      status: "refreshed",
      reason: "invalid-action",
      message,
      view: importReviewFileComparisonView(left, right, {
        selectedSide,
        notice: message,
      }),
    };
  }

  if (selectedSide === null) {
    const message =
      "Select one preview explicitly before continuing to review.";
    return {
      status: "refreshed",
      reason: "invalid-preview-binding",
      message,
      view: importReviewFileComparisonView(left, right, {
        selectedSide: null,
        notice: message,
      }),
    };
  }

  const selectedEntry = entryForSide(selectedSide, left, right);
  if (!isPreviewEntry(selectedEntry)) {
    const message = "Only a valid import preview can continue to review.";
    return {
      status: "refreshed",
      reason: "not-previewable",
      message,
      view: importReviewFileComparisonView(left, right, {
        selectedSide,
        notice: message,
      }),
    };
  }

  const submittedSide = singleNonblank(values, "side");
  if (submittedSide !== selectedSide) {
    const message =
      "This action does not match the selected preview. Review the comparison again before continuing.";
    return {
      status: "refreshed",
      reason: "invalid-preview-binding",
      message,
      view: importReviewFileComparisonView(left, right, {
        selectedSide,
        notice: message,
      }),
    };
  }

  const expectedId = importPreviewBinding(selectedEntry.result);
  const actionResult = readImportReviewAction(values, selectedEntry.result, {
    previewId: expectedId,
  });

  if (actionResult.status === "refreshed") {
    return {
      status: "refreshed",
      reason: actionResult.reason,
      message: actionResult.message,
      view: importReviewFileComparisonView(left, right, {
        selectedSide,
        notice: actionResult.message,
      }),
    };
  }

  return actionResult;
}
