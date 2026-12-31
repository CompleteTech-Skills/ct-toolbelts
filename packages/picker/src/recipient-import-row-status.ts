/**
 * Connects an import preview to recipient item availability at the level of
 * individual displayed rows (skills and named tools) in exact import order.
 * Uses only supplied fixture facts and never loads, downloads, approves, or
 * modifies items.
 */

import type { BeltItem } from "../../core/src/belt-reader.ts";
import type { ImportResult } from "../../core/src/import-preview.ts";
import {
  checkAvailability,
  type Availability,
  type RecipientFacts,
  type UnavailableItem,
  type UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import {
  importPreviewBinding,
  importReviewView,
  type ImportPreviewResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  readRecipientChoice,
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
  type RecipientChoice,
  type RecipientChoiceActionResult,
  type RecipientChoiceReview,
  type RecipientChoiceScreenOptions,
} from "./recipient-choice-screen.ts";
import { recheckRecipientChoice } from "./recipient-recheck.ts";

export type RecipientImportRowStatus = "available" | "unavailable";

export type RecipientImportSkillRow = {
  readonly kind: "skill";
  readonly rowPosition: number;
  readonly itemIndex: number;
  readonly name: string;
  readonly provider: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly status: RecipientImportRowStatus;
  readonly statusLabel: string;
  readonly reason: UnavailableReason | null;
  readonly reasonLabel: string | null;
  readonly message: string | null;
};

export type RecipientImportToolRow = {
  readonly kind: "tool";
  readonly rowPosition: number;
  readonly itemIndex: number;
  readonly toolPositionInServer: number;
  readonly server: string;
  readonly tool: string;
  readonly address: string | null;
  readonly fingerprint: string;
  readonly serverToolCount: number;
  readonly serverTools: readonly string[];
  readonly sharedServerExplanation: string | null;
  readonly status: RecipientImportRowStatus;
  readonly statusLabel: string;
  readonly reason: UnavailableReason | null;
  readonly reasonLabel: string | null;
  readonly message: string | null;
};

export type RecipientImportRow =
  RecipientImportSkillRow | RecipientImportToolRow;

export type RecipientImportRowCounts = {
  readonly totalRows: number;
  readonly availableRows: number;
  readonly unavailableRows: number;
  readonly totalBeltEntries: number;
  readonly remainingBeltEntries: number;
  readonly omittedBeltEntries: number;
  readonly omittedSkills: number;
  readonly omittedServers: number;
  readonly affectedTools: number;
  readonly remainingTools: number;
};

export type RecipientImportRowStatusReview = {
  readonly previewId: string;
  readonly beltName: string;
  readonly beltVersion: string;
  readonly description: string | null;
  readonly choiceReview: RecipientChoiceReview<BeltItem>;
  readonly availability: Availability<BeltItem>;
  readonly rows: readonly RecipientImportRow[];
  readonly counts: RecipientImportRowCounts;
};

export type RecipientImportRowStatusOptions = ImportReviewScreenOptions &
  RecipientChoiceScreenOptions;

export type RecipientImportRowStatusActionResult =
  RecipientChoiceActionResult<BeltItem>;

export type RecipientImportRowStatusRecheckResult =
  | RecipientChoiceActionResult<BeltItem>
  | {
      readonly status: "refreshed";
      readonly reason: "availability-changed";
      readonly items: [];
      readonly message: string;
      readonly review: RecipientImportRowStatusReview;
      readonly view: PickerView;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function countWord(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function reasonLabelFor(reason: UnavailableReason): string {
  switch (reason) {
    case "repo-no-access":
      return "Repository not accessible";
    case "repo-not-checked":
      return "Repository access could not be checked";
    case "server-without-address":
      return "Local server not present and has no address";
    case "server-presence-not-checked":
      return "Local server presence could not be checked";
  }
}

function choiceButtonLabel(choice: RecipientChoice): string {
  switch (choice) {
    case "load-all":
      return "Load all items";
    case "load-rest":
      return "Load remaining items";
    case "cancel":
      return "Cancel import";
  }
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

function resolveReviewId(
  review: RecipientChoiceReview<BeltItem>,
  options?: RecipientChoiceScreenOptions,
): string {
  if (options?.reviewId !== undefined && options.reviewId.trim().length > 0) {
    return options.reviewId;
  }
  return review.reviewId;
}

function noticeNode(notice: string | null | undefined): ViewNode | null {
  if (typeof notice !== "string") return null;
  const cleaned = cleanText(notice.trim());
  return cleaned.length > 0 ? el("p", {}, cleaned) : null;
}

function buildSharedServerExplanation(
  server: string,
  reason: UnavailableReason,
  toolNames: readonly string[],
): string | null {
  if (toolNames.length <= 1) {
    return null;
  }
  const state =
    reason === "server-presence-not-checked" ? "unchecked" : "missing";
  const listed = toolNames.map(cleanText).join(", ");
  return `Shares ${state} server "${cleanText(server)}" (${countWord(toolNames.length, "tool", "tools")} from one belt entry: ${listed}).`;
}

function itemKey(item: BeltItem): string {
  if (item.kind === "skill") {
    return JSON.stringify([
      "skill",
      item.name,
      item.repo,
      item.path,
      item.commit,
    ]);
  }
  return JSON.stringify([
    "tool",
    item.server,
    item.package ?? null,
    item.url ?? null,
    item.tools.map((tool) => [tool.name, tool.fingerprint]),
  ]);
}

function buildRowsAndCounts(
  items: readonly BeltItem[],
  availability: Availability<BeltItem>,
): {
  rows: readonly RecipientImportRow[];
  counts: RecipientImportRowCounts;
} {
  const unavailableByItem = new Map<BeltItem, UnavailableItem<BeltItem>>();
  const unavailableByKey = new Map<string, UnavailableItem<BeltItem>[]>();
  for (const entry of availability.unavailable) {
    unavailableByItem.set(entry.item, entry);
    const key = itemKey(entry.item);
    const bucket = unavailableByKey.get(key);
    if (bucket === undefined) {
      unavailableByKey.set(key, [entry]);
    } else {
      bucket.push(entry);
    }
  }

  const rows: RecipientImportRow[] = [];
  let rowPosition = 0;
  let availableRows = 0;
  let unavailableRows = 0;
  let omittedSkills = 0;
  let omittedServers = 0;
  let affectedTools = 0;
  let remainingTools = 0;

  for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
    const item = items[itemIndex]!;
    let unavailable = unavailableByItem.get(item);
    if (unavailable === undefined) {
      const bucket = unavailableByKey.get(itemKey(item));
      if (bucket !== undefined && bucket.length > 0) {
        unavailable = bucket.shift();
      }
    }

    if (item.kind === "skill") {
      rowPosition += 1;
      if (unavailable === undefined) {
        availableRows += 1;
        rows.push(
          Object.freeze({
            kind: "skill" as const,
            rowPosition,
            itemIndex,
            name: cleanText(item.name),
            provider: cleanText(item.repo.split("/")[1] ?? ""),
            repo: cleanText(item.repo),
            path: cleanText(item.path),
            commit: cleanText(item.commit),
            status: "available" as const,
            statusLabel: "Available",
            reason: null,
            reasonLabel: null,
            message: null,
          }),
        );
      } else {
        unavailableRows += 1;
        omittedSkills += 1;
        rows.push(
          Object.freeze({
            kind: "skill" as const,
            rowPosition,
            itemIndex,
            name: cleanText(item.name),
            provider: cleanText(item.repo.split("/")[1] ?? ""),
            repo: cleanText(item.repo),
            path: cleanText(item.path),
            commit: cleanText(item.commit),
            status: "unavailable" as const,
            statusLabel: "Unavailable",
            reason: unavailable.reason,
            reasonLabel: reasonLabelFor(unavailable.reason),
            message: cleanText(unavailable.message),
          }),
        );
      }
      continue;
    }

    const address = item.package ?? item.url ?? null;
    const toolNames = Object.freeze(item.tools.map((tool) => tool.name));
    if (unavailable === undefined) {
      remainingTools += item.tools.length;
    } else {
      omittedServers += 1;
      affectedTools += item.tools.length;
    }

    const sharedServerExplanation =
      unavailable === undefined
        ? null
        : buildSharedServerExplanation(
            item.server,
            unavailable.reason,
            toolNames,
          );

    for (let toolIndex = 0; toolIndex < item.tools.length; toolIndex += 1) {
      const tool = item.tools[toolIndex]!;
      rowPosition += 1;
      if (unavailable === undefined) {
        availableRows += 1;
        rows.push(
          Object.freeze({
            kind: "tool" as const,
            rowPosition,
            itemIndex,
            toolPositionInServer: toolIndex + 1,
            server: cleanText(item.server),
            tool: cleanText(tool.name),
            address: address === null ? null : cleanText(address),
            fingerprint: cleanText(tool.fingerprint),
            serverToolCount: item.tools.length,
            serverTools: toolNames,
            sharedServerExplanation: null,
            status: "available" as const,
            statusLabel: "Available",
            reason: null,
            reasonLabel: null,
            message: null,
          }),
        );
      } else {
        unavailableRows += 1;
        rows.push(
          Object.freeze({
            kind: "tool" as const,
            rowPosition,
            itemIndex,
            toolPositionInServer: toolIndex + 1,
            server: cleanText(item.server),
            tool: cleanText(tool.name),
            address: address === null ? null : cleanText(address),
            fingerprint: cleanText(tool.fingerprint),
            serverToolCount: item.tools.length,
            serverTools: toolNames,
            sharedServerExplanation,
            status: "unavailable" as const,
            statusLabel: "Unavailable",
            reason: unavailable.reason,
            reasonLabel: reasonLabelFor(unavailable.reason),
            message: cleanText(unavailable.message),
          }),
        );
      }
    }
  }

  return {
    rows: Object.freeze(rows),
    counts: Object.freeze({
      totalRows: rows.length,
      availableRows,
      unavailableRows,
      totalBeltEntries: items.length,
      remainingBeltEntries: availability.available.length,
      omittedBeltEntries: availability.unavailable.length,
      omittedSkills,
      omittedServers,
      affectedTools,
      remainingTools,
    }),
  };
}

function buildReviewFromChoice(
  preview: ImportPreviewResult,
  choiceReview: RecipientChoiceReview<BeltItem>,
  options?: ImportReviewScreenOptions,
): RecipientImportRowStatusReview {
  const { rows, counts } = buildRowsAndCounts(
    preview.belt.items,
    choiceReview.availability,
  );
  return Object.freeze({
    previewId: resolvePreviewId(preview, options),
    beltName: cleanText(preview.belt.name),
    beltVersion: cleanText(preview.belt.version),
    description:
      preview.description !== null && preview.description.trim().length > 0
        ? cleanText(preview.description)
        : null,
    choiceReview,
    availability: choiceReview.availability,
    rows,
    counts,
  });
}

/**
 * Connect an import preview to checkAvailability via reviewRecipientAvailability,
 * keeping every displayed skill and named tool row in exact import order.
 */
export function buildRecipientImportRowStatus(
  preview: ImportPreviewResult,
  facts: RecipientFacts,
  options?: RecipientImportRowStatusOptions,
): RecipientImportRowStatusReview {
  const choiceReview = reviewRecipientAvailability(preview.belt, facts);
  // Also preserve explicit contract that checkAvailability classifies items without mutating them.
  const { rows, counts } = buildRowsAndCounts(
    preview.belt.items,
    choiceReview.availability,
  );
  return Object.freeze({
    previewId: resolvePreviewId(preview, options),
    beltName: cleanText(preview.belt.name),
    beltVersion: cleanText(preview.belt.version),
    description:
      preview.description !== null && preview.description.trim().length > 0
        ? cleanText(preview.description)
        : null,
    choiceReview,
    availability: choiceReview.availability,
    rows,
    counts,
  });
}

function formatSummaryLine(counts: RecipientImportRowCounts): string {
  if (counts.omittedBeltEntries === 0) {
    return `All ${countWord(counts.totalBeltEntries, "belt entry", "belt entries")} (${countWord(counts.totalRows, "displayed row", "displayed rows")}) are available to check and load.`;
  }
  return `Omitted ${countWord(counts.omittedBeltEntries, "belt entry", "belt entries")} (${countWord(counts.omittedSkills, "skill", "skills")}, ${countWord(counts.omittedServers, "server", "servers")}) affecting ${countWord(counts.affectedTools, "tool", "tools")}; ${countWord(counts.remainingBeltEntries, "belt entry", "belt entries")} (${countWord(counts.availableRows, "displayed row", "displayed rows")}) remain available.`;
}

function renderStatusRow(row: RecipientImportRow): ViewNode {
  const details: ViewNode[] = [];
  if (row.kind === "skill") {
    details.push(
      el("dt", {}, "Provider"),
      el("dd", {}, row.provider),
      el("dt", {}, "Repository"),
      el("dd", {}, row.repo),
      el("dt", {}, "Path"),
      el("dd", {}, row.path),
      el("dt", {}, "Commit"),
      el("dd", {}, el("code", {}, row.commit)),
    );
  } else {
    details.push(
      el("dt", {}, "Server"),
      el("dd", {}, row.server),
      el("dt", {}, "Address"),
      el("dd", {}, row.address ?? "Address not provided"),
      el("dt", {}, "Fingerprint"),
      el("dd", {}, el("code", {}, row.fingerprint)),
    );
  }

  const statusCell: ViewNode[] = [
    el(
      "strong",
      row.status === "unavailable" ? { class: "error" } : {},
      row.statusLabel,
    ),
  ];

  if (row.status === "unavailable") {
    if (row.reasonLabel !== null) {
      statusCell.push(el("p", {}, `Reason: ${row.reasonLabel}`));
    }
    if (row.message !== null) {
      statusCell.push(el("p", {}, row.message));
    }
    if (row.kind === "tool" && row.sharedServerExplanation !== null) {
      statusCell.push(el("p", {}, row.sharedServerExplanation));
    }
  }

  return el(
    "tr",
    {},
    el("td", {}, String(row.rowPosition)),
    el("td", {}, row.kind),
    el("td", {}, row.kind === "skill" ? row.name : row.tool),
    el("td", {}, el("dl", {}, ...details)),
    el("td", {}, ...statusCell),
  );
}

/**
 * Render the combined import review and per-row availability view with both
 * omitted belt entries and affected tools counts, plus only offered choices.
 */
export function recipientImportRowStatusView(
  review: RecipientImportRowStatusReview,
  options?: RecipientImportRowStatusOptions,
): PickerView {
  const { counts, availability } = review;
  const body: ViewNode[] = [];
  const notice = noticeNode(options?.notice);
  if (notice !== null) {
    body.push(notice);
  }

  const reviewId = resolveReviewId(review.choiceReview, options);
  const summaryLine = formatSummaryLine(counts);

  body.push(
    el("h2", {}, `${review.beltName} (${review.beltVersion})`),
    el("p", {}, review.description ?? "No description provided."),
    el(
      "section",
      { "aria-label": "Availability summary" },
      el("h3", {}, "Availability summary"),
      el(
        "dl",
        {},
        el("dt", {}, "Displayed rows"),
        el("dd", {}, String(counts.totalRows)),
        el("dt", {}, "Available rows"),
        el("dd", {}, String(counts.availableRows)),
        el("dt", {}, "Unavailable rows"),
        el("dd", {}, String(counts.unavailableRows)),
        el("dt", {}, "Omitted belt entries"),
        el("dd", {}, String(counts.omittedBeltEntries)),
        el("dt", {}, "Affected tools"),
        el("dd", {}, String(counts.affectedTools)),
        el("dt", {}, "Remaining belt entries"),
        el("dd", {}, String(counts.remainingBeltEntries)),
      ),
      el("p", {}, summaryLine),
      el(
        "p",
        {},
        "No items have been downloaded, saved, approved, or loaded. Continuing passes only the selected items to normal approval and safety checks.",
      ),
    ),
  );

  if (review.rows.length === 0) {
    body.push(el("p", {}, "No items listed in this belt."));
  } else {
    body.push(
      el("h3", {}, `Import rows (${review.rows.length})`),
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", {}, "Row"),
            el("th", {}, "Kind"),
            el("th", {}, "Name"),
            el("th", {}, "Details"),
            el("th", {}, "Availability"),
          ),
        ),
        el("tbody", {}, ...review.rows.map(renderStatusRow)),
      ),
    );
  }

  body.push(
    ...availability.choices.map((choice) =>
      actionForm(
        RECIPIENT_CHOICE_ACTION,
        { reviewId, choice },
        el("button", { type: "submit" }, choiceButtonLabel(choice)),
      ),
    ),
  );

  return {
    title: "Import review and availability",
    body,
    announcement: `${review.beltName} ${review.beltVersion}: ${summaryLine}`,
  };
}

/**
 * Render an ImportResult with per-row availability when it is a preview, or
 * fall back to importReviewView for invalid and failed imports.
 */
export function renderRecipientImportRowStatusView(
  result: ImportResult,
  facts: RecipientFacts,
  options?: RecipientImportRowStatusOptions,
): PickerView {
  if (result.status !== "preview") {
    return importReviewView(result, options);
  }
  const review = buildRecipientImportRowStatus(result, facts, options);
  return recipientImportRowStatusView(review, options);
}

/**
 * Resolve a submitted recipient choice against the shown row-status review by
 * delegating directly to readRecipientChoice.
 */
export function readRecipientImportRowStatusAction(
  values: ActionValues,
  review: RecipientImportRowStatusReview,
  options?: RecipientImportRowStatusOptions,
): RecipientImportRowStatusActionResult {
  const result = readRecipientChoice(values, review.choiceReview, options);
  if (result.status === "continue") {
    return result;
  }
  return {
    ...result,
    view: recipientImportRowStatusView(review, {
      ...options,
      notice: result.message,
    }),
  };
}

/**
 * Recheck a submitted choice against fresh supplied facts via
 * recheckRecipientChoice. Returns a refreshed row-status review if any
 * availability fact changed, or delegates cancellation and unchanged continues.
 */
export function recheckRecipientImportRowStatusAction(
  values: ActionValues,
  shownReview: RecipientImportRowStatusReview,
  preview: ImportPreviewResult,
  freshFacts: RecipientFacts,
  options?: RecipientImportRowStatusOptions,
): RecipientImportRowStatusRecheckResult {
  const result = recheckRecipientChoice(
    values,
    shownReview.choiceReview,
    preview.belt,
    freshFacts,
    options,
  );
  if (result.status === "continue") {
    return result;
  }
  if (
    result.status === "refreshed" &&
    result.reason === "availability-changed"
  ) {
    const freshRowReview = buildReviewFromChoice(
      preview,
      result.review,
      options,
    );
    return {
      status: "refreshed",
      reason: "availability-changed",
      items: [],
      message: result.message,
      review: freshRowReview,
      view: recipientImportRowStatusView(freshRowReview, {
        ...options,
        notice: result.message,
      }),
    };
  }
  return {
    ...result,
    view: recipientImportRowStatusView(shownReview, {
      ...options,
      notice: result.message,
    }),
  };
}

/** Re-export checkAvailability for callers constructing facts against the same contract. */
export { checkAvailability };
