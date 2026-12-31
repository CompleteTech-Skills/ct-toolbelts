/** Keyboard-accessible folder navigation for existing import review previews. */

import { createHash } from "node:crypto";
import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
  type ImportPreviewResult,
  type ImportReviewActionResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const IMPORT_REVIEW_JUMP_ACTION = "import-review-folder-jump";
export const IMPORT_REVIEW_OVERVIEW_ACTION = "import-review-folder-overview";

export type ImportFolderDestination = {
  /** Deterministic identifier tied to this ImportRow identity and position. */
  readonly id: string;
  /** One-based position in the original ImportRow array, including tool rows. */
  readonly rowPosition: number;
  readonly name: string;
  readonly provider: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
};

export type ImportRepositoryFolderGroup = {
  readonly repository: string;
  readonly destinations: readonly ImportFolderDestination[];
};

export type ImportReviewFolderNavigationOptions = ImportReviewScreenOptions & {
  /** Currently selected folder destination ID from this preview, if any. */
  selectedDestinationId?: string | null;
};

export type ImportReviewFolderActionResult =
  | ImportReviewActionResult
  | {
      readonly status: "selected";
      readonly previewId: string;
      readonly destination: ImportFolderDestination;
      readonly destinations: readonly ImportFolderDestination[];
      readonly view: PickerView;
    }
  | {
      readonly status: "overview";
      readonly previewId: string;
      readonly destinations: readonly ImportFolderDestination[];
      readonly view: PickerView;
    }
  | {
      readonly status: "refreshed";
      readonly reason: "invalid-destination";
      readonly message: string;
      readonly view: PickerView;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function nonblankSingleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
}

function resolvePreviewId(
  preview: ImportPreviewResult,
  options?: ImportReviewScreenOptions,
): string {
  if (options?.previewId !== undefined && options.previewId.trim().length > 0) {
    return options.previewId;
  }
  return importPreviewBinding(preview);
}

function destinationId(
  rowPosition: number,
  row: Extract<ImportRow, { kind: "skill" }>,
): string {
  return createHash("sha256")
    .update(String(rowPosition))
    .update("\0")
    .update(row.repo)
    .update("\0")
    .update(row.path)
    .update("\0")
    .update(row.commit)
    .update("\0")
    .update(row.name)
    .update("\0")
    .update(row.provider)
    .digest("hex");
}

/** Build ordered folder destinations from skill ImportRows without dropping tool offsets. */
export function buildImportFolderDestinations(
  rows: readonly ImportRow[],
): readonly ImportFolderDestination[] {
  const destinations: ImportFolderDestination[] = [];
  for (const [index, row] of rows.entries()) {
    if (row.kind !== "skill") continue;
    const rowPosition = index + 1;
    destinations.push(
      Object.freeze({
        id: destinationId(rowPosition, row),
        rowPosition,
        name: row.name,
        provider: row.provider,
        repo: row.repo,
        path: row.path,
        commit: row.commit,
      }),
    );
  }
  return Object.freeze(destinations);
}

/** Group folder destinations by repository while preserving preview order. */
export function buildImportFolderGroups(
  rows: readonly ImportRow[],
): readonly ImportRepositoryFolderGroup[] {
  const byRepo = new Map<string, ImportFolderDestination[]>();
  for (const destination of buildImportFolderDestinations(rows)) {
    let list = byRepo.get(destination.repo);
    if (list === undefined) {
      list = [];
      byRepo.set(destination.repo, list);
    }
    list.push(destination);
  }

  return Object.freeze(
    [...byRepo].map(([repository, destinations]) =>
      Object.freeze({
        repository,
        destinations: Object.freeze([...destinations]),
      }),
    ),
  );
}

function renderSelectedPosition(
  destination: ImportFolderDestination,
  totalRows: number,
  previewId: string,
): ViewElement {
  return el(
    "div",
    { "aria-label": "Selected folder position" },
    el(
      "h4",
      { id: "selected-folder-position", tabindex: "-1" },
      `Preview row ${destination.rowPosition} of ${totalRows}: ${cleanText(destination.name)} (${cleanText(destination.path)})`,
    ),
    el(
      "dl",
      {},
      el("dt", {}, "Repository"),
      el("dd", {}, el("code", {}, cleanText(destination.repo))),
      el("dt", {}, "Folder"),
      el("dd", {}, el("code", {}, cleanText(destination.path))),
      el("dt", {}, "Skill"),
      el("dd", {}, cleanText(destination.name)),
      el("dt", {}, "Provider"),
      el("dd", {}, cleanText(destination.provider)),
      el("dt", {}, "Commit"),
      el("dd", {}, el("code", {}, cleanText(destination.commit))),
      el("dt", {}, "Review position"),
      el("dd", {}, `Preview row ${destination.rowPosition} of ${totalRows}`),
    ),
    actionForm(
      IMPORT_REVIEW_OVERVIEW_ACTION,
      { previewId },
      el(
        "button",
        { type: "submit", id: "folder-overview-button" },
        "Return to overview",
      ),
    ),
  );
}

function renderDestinationItem(
  destination: ImportFolderDestination,
  previewId: string,
  selectedId: string | null,
): ViewNode {
  const isSelected = selectedId === destination.id;
  const buttonId = `folder-jump-${destination.rowPosition}`;
  const label = isSelected
    ? `Viewing row ${destination.rowPosition}: ${cleanText(destination.path)}`
    : `Go to row ${destination.rowPosition}: ${cleanText(destination.path)}`;

  const buttonAttrs: Record<string, string | true> = {
    type: "submit",
    id: buttonId,
  };
  if (isSelected) {
    buttonAttrs["aria-current"] = "true";
  }

  return el(
    "li",
    {},
    el(
      "span",
      {},
      `Row ${destination.rowPosition}: ${cleanText(destination.name)} (`,
      el("code", {}, cleanText(destination.path)),
      ", commit ",
      el("code", {}, cleanText(destination.commit)),
      ") ",
    ),
    actionForm(
      IMPORT_REVIEW_JUMP_ACTION,
      { previewId, destinationId: destination.id },
      el("button", buttonAttrs, label),
    ),
  );
}

function renderContentsSection(
  groups: readonly ImportRepositoryFolderGroup[],
  totalRows: number,
  previewId: string,
  selected: ImportFolderDestination | null,
): ViewElement {
  const children: ViewNode[] = [
    el("h3", { id: "folder-contents" }, "Folder contents"),
    el(
      "p",
      {},
      "Move between folders from the same repository. The complete ordered item list, tool details, and continue or cancel controls remain available.",
    ),
  ];

  if (selected !== null) {
    children.push(renderSelectedPosition(selected, totalRows, previewId));
  }

  for (const group of groups) {
    children.push(
      el("h4", {}, el("code", {}, cleanText(group.repository))),
      el(
        "ul",
        {},
        ...group.destinations.map((destination) =>
          renderDestinationItem(destination, previewId, selected?.id ?? null),
        ),
      ),
    );
  }

  return el("section", { "aria-labelledby": "folder-contents" }, ...children);
}

function isPreviewItemsHeading(node: ViewNode): boolean {
  if (typeof node === "string") return false;
  if (node.tag !== "h3") return false;
  const first = node.children[0];
  return typeof first === "string" && first.startsWith("Preview items (");
}

function isFormNode(node: ViewNode): boolean {
  return typeof node !== "string" && node.tag === "form";
}

/**
 * Render an ImportResult with a keyboard-accessible folder contents section
 * when skill rows exist. Keeps the complete ordered list, tool details, and
 * continue/cancel forms intact.
 */
export function importReviewFolderNavigationView(
  result: ImportResult,
  options?: ImportReviewFolderNavigationOptions,
): PickerView {
  const baseView = importReviewView(result, options);
  if (result.status !== "preview") {
    return baseView;
  }

  const groups = buildImportFolderGroups(result.rows);
  if (groups.length === 0) {
    return baseView;
  }

  const destinations = buildImportFolderDestinations(result.rows);
  const selected =
    typeof options?.selectedDestinationId === "string" &&
    options.selectedDestinationId.trim().length > 0
      ? (destinations.find((d) => d.id === options.selectedDestinationId) ??
        null)
      : null;

  const previewId = resolvePreviewId(result, options);
  const section = renderContentsSection(
    groups,
    result.rows.length,
    previewId,
    selected,
  );

  const body = [...baseView.body];
  let insertAt = body.findIndex(isPreviewItemsHeading);
  if (insertAt < 0) {
    insertAt = body.findIndex(isFormNode);
  }
  if (insertAt < 0) {
    insertAt = body.length;
  }
  body.splice(insertAt, 0, section);

  const announcement =
    selected !== null
      ? `Showing folder ${cleanText(selected.path)} (${cleanText(selected.name)}) at preview row ${selected.rowPosition} of ${result.rows.length}.`
      : baseView.announcement;

  return {
    title: baseView.title,
    body,
    announcement,
  };
}

/**
 * Handle local folder navigation actions while delegating continue and cancel
 * decisions to readImportReviewAction so importPreviewBinding checks stay intact.
 */
export function readImportReviewFolderAction(
  values: ActionValues,
  result: ImportResult,
  options?: ImportReviewFolderNavigationOptions,
): ImportReviewFolderActionResult {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const delegated = readImportReviewAction(values, result, options);
    if (delegated.status === "refreshed") {
      return {
        ...delegated,
        view: importReviewFolderNavigationView(result, {
          ...options,
          selectedDestinationId: null,
          notice: delegated.message,
        }),
      };
    }
    return delegated;
  }

  const action = nonblankSingleValue(values, "action");
  if (
    action === IMPORT_REVIEW_CONTINUE_ACTION ||
    action === IMPORT_REVIEW_CANCEL_ACTION
  ) {
    const delegated = readImportReviewAction(values, result, options);
    if (delegated.status === "continue") {
      return delegated;
    }
    return {
      ...delegated,
      view: importReviewFolderNavigationView(result, {
        ...options,
        selectedDestinationId: null,
        notice: delegated.message,
      }),
    };
  }

  if (
    action !== IMPORT_REVIEW_JUMP_ACTION &&
    action !== IMPORT_REVIEW_OVERVIEW_ACTION
  ) {
    const message = "The submitted action is not valid.";
    return {
      status: "refreshed",
      reason: "invalid-action",
      message,
      view: importReviewFolderNavigationView(result, {
        ...options,
        selectedDestinationId: null,
        notice: message,
      }),
    };
  }

  if (result.status !== "preview") {
    const message = "Only a valid import preview can navigate folders.";
    return {
      status: "refreshed",
      reason: "not-previewable",
      message,
      view: importReviewView(result, { ...options, notice: message }),
    };
  }

  const expectedId = resolvePreviewId(result, options);
  const submittedId = nonblankSingleValue(values, "previewId");
  if (submittedId === null || submittedId !== expectedId) {
    const message =
      "This action does not match the current preview. Review the list again before continuing.";
    return {
      status: "refreshed",
      reason: "invalid-preview-binding",
      message,
      view: importReviewFolderNavigationView(result, {
        ...options,
        selectedDestinationId: null,
        notice: message,
      }),
    };
  }

  const destinations = buildImportFolderDestinations(result.rows);
  if (action === IMPORT_REVIEW_OVERVIEW_ACTION) {
    const notice = "Returned to import review overview.";
    return {
      status: "overview",
      previewId: expectedId,
      destinations,
      view: importReviewFolderNavigationView(result, {
        ...options,
        selectedDestinationId: null,
        notice,
      }),
    };
  }

  const requestedId = nonblankSingleValue(values, "destinationId");
  const destination =
    requestedId !== null
      ? (destinations.find((d) => d.id === requestedId) ?? null)
      : null;

  if (destination === null) {
    const message =
      "The selected folder is not in the current preview. Choose a folder from the updated list.";
    return {
      status: "refreshed",
      reason: "invalid-destination",
      message,
      view: importReviewFolderNavigationView(result, {
        ...options,
        selectedDestinationId: null,
        notice: message,
      }),
    };
  }

  return {
    status: "selected",
    previewId: expectedId,
    destination,
    destinations,
    view: importReviewFolderNavigationView(result, {
      ...options,
      selectedDestinationId: destination.id,
    }),
  };
}

export { importPreviewBinding };
