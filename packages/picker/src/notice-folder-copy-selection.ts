/** Selectable plain-text note for chosen folder-bound update comparisons. */

import type { ApprovalDecision } from "../../core/src/approval-decisions.ts";
import {
  createUpdateNotice,
  type ChangedItem,
  type UpdateNotice,
} from "../../core/src/update-notice.ts";
import {
  bindNoticeReviewChanges,
  type NoticeReviewBinding,
  type NoticeReviewIdentity,
} from "./notice-review-binding.ts";
import { formatNoticeVersionCopyList } from "./notice-version-copy.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function identityKey(identity: NoticeReviewIdentity): string {
  return identity.kind === "skill"
    ? JSON.stringify(["skill", identity.repo, identity.path])
    : JSON.stringify(["tool", identity.server, identity.name]);
}

export type NoticeCopySelectionRow = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly version: string;
  readonly decision: ApprovalDecision;
};

export type RejectedSelectionReason =
  | "empty-id"
  | "duplicate-selection"
  | "ambiguous-row"
  | "ambiguous-evidence"
  | "missing-row"
  | "not-soft-warning"
  | "unbound-evidence";

export type RejectedCopySelection = {
  readonly id: string;
  readonly reason: RejectedSelectionReason;
  readonly message: string;
};

export type SelectedFolderCopyItem = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly version: string;
  readonly repository: string | null;
  readonly folder: string | null;
  readonly server: string | null;
  readonly notice: UpdateNotice;
};

export type NoticeFolderCopySelectionResult = {
  readonly status: "empty" | "ready" | "rejected";
  readonly selectedIds: readonly string[];
  readonly items: readonly SelectedFolderCopyItem[];
  readonly rejected: readonly RejectedCopySelection[];
  readonly text: string;
};

function reject(
  id: string,
  reason: RejectedSelectionReason,
  message: string,
): RejectedCopySelection {
  return Object.freeze({ id: safeText(id), reason, message });
}

function buildTextWithBindings(
  items: readonly SelectedFolderCopyItem[],
): string {
  const base = formatNoticeVersionCopyList(items.map((item) => item.notice));
  if (base.length === 0) {
    return "";
  }

  const blocks = base.split("\n\n");
  if (blocks.length !== items.length) {
    throw new Error("Comparison block count does not match selected items.");
  }

  return blocks
    .map((block, index) => {
      const item = items[index];
      if (
        item.kind !== "skill" ||
        item.repository === null ||
        item.folder === null
      ) {
        return block;
      }
      const lines = block.split("\n");
      const insertAt = Math.min(2, lines.length);
      lines.splice(
        insertAt,
        0,
        `Repository: ${item.repository}`,
        `Folder: ${item.folder}`,
      );
      return lines.join("\n");
    })
    .join("\n\n");
}

/**
 * Build a plain-text local note containing only the selected comparisons bound
 * through `notice-review-binding`. Reuses `formatNoticeVersionCopyList` and
 * adds the bound repository and folder for each skill while retaining full
 * tool fingerprints and server names. Fails closed when any selected entry is
 * duplicate, missing, replaced, or ambiguous.
 */
export function buildNoticeFolderCopySelection(
  rows: readonly NoticeCopySelectionRow[] | null | undefined,
  binding: NoticeReviewBinding | null | undefined,
  selectedIds: readonly string[] | null | undefined,
): NoticeFolderCopySelectionResult {
  if (
    selectedIds === undefined ||
    selectedIds === null ||
    selectedIds.length === 0
  ) {
    return Object.freeze({
      status: "empty",
      selectedIds: Object.freeze([]),
      items: Object.freeze([]),
      rejected: Object.freeze([]),
      text: "",
    });
  }

  const safeRows = rows ?? [];
  const rowsById = new Map<string, NoticeCopySelectionRow[]>();
  for (const row of safeRows) {
    const matches = rowsById.get(row.id) ?? [];
    matches.push(row);
    rowsById.set(row.id, matches);
  }

  const evidenceCounts = new Map<string, number>();
  const evidenceIdentities = new Map<string, NoticeReviewIdentity>();
  if (binding !== undefined && binding !== null) {
    for (const entry of binding.evidence) {
      const key = identityKey(entry.identity);
      evidenceCounts.set(key, (evidenceCounts.get(key) ?? 0) + 1);
      evidenceIdentities.set(key, entry.identity);
    }
  }

  const bound: ReadonlyMap<string, ChangedItem> =
    binding === undefined || binding === null
      ? new Map<string, ChangedItem>()
      : bindNoticeReviewChanges(safeRows, binding);

  const seenSelected = new Set<string>();
  const rejected: RejectedCopySelection[] = [];
  const items: SelectedFolderCopyItem[] = [];

  for (const id of selectedIds) {
    if (typeof id !== "string" || id.trim().length === 0) {
      rejected.push(
        reject(
          String(id ?? ""),
          "empty-id",
          "Selection contains an empty identifier.",
        ),
      );
      continue;
    }

    if (seenSelected.has(id)) {
      rejected.push(
        reject(
          id,
          "duplicate-selection",
          "The same comparison identifier was selected more than once.",
        ),
      );
      continue;
    }
    seenSelected.add(id);

    const matchingRows = rowsById.get(id) ?? [];
    if (matchingRows.length === 0) {
      rejected.push(
        reject(
          id,
          "missing-row",
          "Selected comparison was not found in the review.",
        ),
      );
      continue;
    }
    if (matchingRows.length > 1) {
      rejected.push(
        reject(
          id,
          "ambiguous-row",
          "Selected comparison matches more than one review row.",
        ),
      );
      continue;
    }

    const row = matchingRows[0];
    if (row.decision.outcome !== "soft-warning") {
      rejected.push(
        reject(
          id,
          "not-soft-warning",
          "Selected row is not a soft-warning update comparison.",
        ),
      );
      continue;
    }

    const evidenceCount = evidenceCounts.get(id) ?? 0;
    if (evidenceCount > 1) {
      rejected.push(
        reject(
          id,
          "ambiguous-evidence",
          "Selected comparison matches more than one evidence entry.",
        ),
      );
      continue;
    }

    const changed = bound.get(id);
    if (changed === undefined) {
      rejected.push(
        reject(
          id,
          "unbound-evidence",
          "Selected comparison lacks matching current review evidence.",
        ),
      );
      continue;
    }

    const notice = createUpdateNotice(row.decision, changed);
    if (notice === null) {
      rejected.push(
        reject(
          id,
          "unbound-evidence",
          "Selected comparison could not produce an update notice.",
        ),
      );
      continue;
    }

    const identity = evidenceIdentities.get(id);
    const repository =
      changed.kind === "skill" ? safeText(changed.repository) : null;
    const folder =
      identity !== undefined && identity.kind === "skill"
        ? safeText(identity.path)
        : null;
    const server =
      changed.kind === "tool" ? safeText(changed.server) : notice.server;

    items.push(
      Object.freeze({
        id,
        kind: row.kind,
        name: safeText(notice.name),
        version: row.version,
        repository,
        folder,
        server,
        notice,
      }),
    );
  }

  if (rejected.length > 0) {
    return Object.freeze({
      status: "rejected",
      selectedIds: Object.freeze([...selectedIds]),
      items: Object.freeze([]),
      rejected: Object.freeze(rejected),
      text: "",
    });
  }

  const frozenItems = Object.freeze(items);
  return Object.freeze({
    status: "ready",
    selectedIds: Object.freeze([...selectedIds]),
    items: frozenItems,
    rejected: Object.freeze([]),
    text: buildTextWithBindings(frozenItems),
  });
}

/**
 * Render selectable plain text for the selected folder-bound comparisons.
 * Contains no links, forms, clipboard hooks, file writes, or approval actions.
 */
export function noticeFolderCopySelectionView(
  rows: readonly NoticeCopySelectionRow[] | null | undefined,
  binding: NoticeReviewBinding | null | undefined,
  selectedIds: readonly string[] | null | undefined,
): ViewElement {
  const result = buildNoticeFolderCopySelection(rows, binding, selectedIds);

  if (result.status === "empty") {
    return el(
      "section",
      {},
      el("h2", {}, "Selected comparison note"),
      el(
        "p",
        {},
        "No comparisons are selected for inclusion in a local text note.",
      ),
    );
  }

  if (result.status === "rejected") {
    const details: ViewNode[] = result.rejected.map((entry) =>
      el("li", {}, el("code", {}, entry.id), `: ${entry.message}`),
    );
    return el(
      "section",
      {},
      el("h2", {}, "Selected comparison note unavailable"),
      el(
        "p",
        { class: "error" },
        "The selection could not be included because one or more items are missing, replaced, or ambiguous.",
      ),
      el("ul", {}, ...details),
    );
  }

  return el(
    "section",
    {},
    el("h2", {}, "Selected comparison note"),
    el(
      "p",
      {},
      "Selectable plain-text details for the chosen comparisons. No external links are opened and nothing is written automatically.",
    ),
    el("pre", {}, result.text),
  );
}
