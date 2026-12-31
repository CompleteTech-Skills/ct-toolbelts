/** Picker screen helpers for reviewing an ImportResult before any download or approval. */

import { createHash } from "node:crypto";
import type { BeltProblem } from "../../core/src/belt-reader.ts";
import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { importDiscoveryReview } from "./import-discovery-review.ts";

export const IMPORT_REVIEW_CONTINUE_ACTION = "import-review-continue";
export const IMPORT_REVIEW_CANCEL_ACTION = "import-review-cancel";

export type ImportPreviewResult = Extract<ImportResult, { status: "preview" }>;

export type ImportReviewScreenOptions = {
  /** Optional explicit token binding the continue action to this preview. */
  previewId?: string;
  /** Optional notice shown above the screen body. */
  notice?: string | null;
};

export type ImportReviewActionResult =
  | {
      status: "continue";
      previewId: string;
      preview: ImportPreviewResult;
    }
  | {
      status: "cancelled";
      message: string;
      view: PickerView;
    }
  | {
      status: "refreshed";
      reason: "invalid-action" | "invalid-preview-binding" | "not-previewable";
      message: string;
      view: PickerView;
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

/** Deterministic token binding the continue action to one specific import preview. */
export function importPreviewBinding(preview: ImportPreviewResult): string {
  return createHash("sha256")
    .update(preview.belt.name)
    .update("\0")
    .update(preview.belt.version)
    .update("\0")
    .update(preview.text)
    .digest("hex");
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

type ImportInventoryCounts = {
  skills: number;
  servers: number;
  tools: number;
};

function countImportInventory(
  belt: ImportPreviewResult["belt"],
): ImportInventoryCounts {
  let skills = 0;
  let servers = 0;
  let tools = 0;
  for (const item of belt.items) {
    if (item.kind === "skill") {
      skills += 1;
    } else {
      servers += 1;
      tools += item.tools.length;
    }
  }
  return { skills, servers, tools };
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatAddress(address: string | null): string {
  if (address === null || address.trim().length === 0) {
    return "Address not provided";
  }
  return cleanText(address);
}

function descriptionNode(description: string): ViewNode {
  const lines = description.split(/\r\n|\r|\n/u);
  const children: ViewNode[] = [];
  for (const [index, line] of lines.entries()) {
    if (index > 0) children.push(el("br", {}));
    children.push(cleanText(line));
  }
  return el("dd", {}, ...children);
}

function metadataValue(value: string | undefined): string {
  return value === undefined || value.trim().length === 0
    ? "Not provided."
    : cleanText(value);
}

function renderBeltDetails(result: ImportPreviewResult): ViewNode {
  const tasks = result.belt.tasks;
  return el(
    "section",
    {},
    el("h3", {}, "Belt details"),
    el(
      "dl",
      {},
      el("dt", {}, "Belt license"),
      el("dd", {}, metadataValue(result.belt.license)),
      el("dt", {}, "Tasks"),
      tasks === undefined || tasks.length === 0
        ? el("dd", {}, "Not provided.")
        : el(
            "dd",
            {},
            el("ul", {}, ...tasks.map((task) => el("li", {}, cleanText(task)))),
          ),
      el("dt", {}, "Category"),
      el("dd", {}, metadataValue(result.belt.category)),
    ),
  );
}

function renderRow(row: ImportRow): ViewNode {
  if (row.kind === "skill") {
    return el(
      "tr",
      {},
      el("td", {}, "skill"),
      el("td", {}, cleanText(row.name)),
      el(
        "td",
        {},
        el(
          "dl",
          {},
          el("dt", {}, "Provider"),
          el("dd", {}, cleanText(row.provider)),
          el("dt", {}, "Repository"),
          el("dd", {}, cleanText(row.repo)),
          el("dt", {}, "Path"),
          el("dd", {}, cleanText(row.path)),
          el("dt", {}, "Commit"),
          el("dd", {}, el("code", {}, cleanText(row.commit))),
        ),
      ),
    );
  }

  return el(
    "tr",
    {},
    el("td", {}, "tool"),
    el("td", {}, cleanText(row.tool)),
    el(
      "td",
      {},
      el(
        "dl",
        {},
        el("dt", {}, "Server"),
        el("dd", {}, cleanText(row.server)),
        el("dt", {}, "Address"),
        el("dd", {}, formatAddress(row.address)),
        el("dt", {}, "Fingerprint"),
        el("dd", {}, el("code", {}, cleanText(row.fingerprint))),
      ),
    ),
  );
}

function renderProblem(problem: BeltProblem): ViewNode {
  return el(
    "li",
    {},
    el(
      "dl",
      {},
      el("dt", {}, "Line"),
      el("dd", {}, String(problem.line)),
      el("dt", {}, "Field"),
      el("dd", {}, el("code", {}, cleanText(problem.field))),
      el("dt", {}, "Message"),
      el("dd", {}, cleanText(problem.message)),
      el("dt", {}, "Fix"),
      el("dd", {}, cleanText(problem.fix)),
    ),
  );
}

function cancelForm(): ViewNode {
  return actionForm(
    IMPORT_REVIEW_CANCEL_ACTION,
    {},
    el("button", { type: "submit" }, "Cancel import"),
  );
}

function noticeNode(notice: string | null | undefined): ViewNode | null {
  if (typeof notice !== "string") return null;
  const cleaned = cleanText(notice.trim());
  return cleaned.length > 0 ? el("p", {}, cleaned) : null;
}

/** Build a PickerView for a file or link ImportResult without fetching, saving, approving, or loading items. */
export function importReviewView(
  result: ImportResult,
  options?: ImportReviewScreenOptions,
): PickerView {
  const body: ViewNode[] = [];
  const notice = noticeNode(options?.notice);
  if (notice !== null) {
    body.push(notice);
  }

  if (result.status === "failed") {
    const message = cleanText(result.message);
    body.push(
      el("h2", {}, "Import failed"),
      el("p", { class: "error" }, message),
      el("p", {}, "No items were downloaded, saved, approved, or loaded."),
      cancelForm(),
    );
    return {
      title: "Import review",
      body,
      announcement: `Import failed: ${message}`,
    };
  }

  if (result.status === "invalid") {
    const count = result.problems.length;
    body.push(
      el("h2", {}, "Belt is invalid"),
      el(
        "p",
        { class: "error" },
        count === 0
          ? "The belt could not be validated."
          : `${count} ${count === 1 ? "problem" : "problems"} found in this belt.`,
      ),
    );
    if (count > 0) {
      body.push(el("ul", {}, ...result.problems.map(renderProblem)));
    }
    body.push(
      el("p", {}, "No items were downloaded, saved, approved, or loaded."),
      cancelForm(),
    );
    return {
      title: "Import review",
      body,
      announcement:
        count === 0
          ? "Belt is invalid."
          : `Belt is invalid: ${count} ${count === 1 ? "problem" : "problems"} found.`,
    };
  }

  const name = cleanText(result.belt.name);
  const version = cleanText(result.belt.version);
  const description =
    result.belt.description !== undefined &&
    result.belt.description.trim().length > 0
      ? result.belt.description
      : null;
  const previewId = resolvePreviewId(result, options);
  const rowCount = result.rows.length;
  const inventory = countImportInventory(result.belt);
  const inventorySummary = `${pluralize(inventory.skills, "skill", "skills")}, ${pluralize(inventory.servers, "server", "servers")}, and ${pluralize(inventory.tools, "named tool", "named tools")}`;

  body.push(
    el("h2", {}, name),
    el(
      "dl",
      {},
      el("dt", {}, "Version"),
      el("dd", {}, version),
      el("dt", {}, "Description"),
      description === null
        ? el("dd", {}, "No description provided.")
        : descriptionNode(description),
    ),
    renderBeltDetails(result),
    el(
      "section",
      { "aria-label": "Preview summary" },
      el("h3", {}, "Review summary"),
      el(
        "dl",
        {},
        el("dt", {}, "Skills"),
        el("dd", {}, String(inventory.skills)),
        el("dt", {}, "Servers"),
        el("dd", {}, String(inventory.servers)),
        el("dt", {}, "Named tools"),
        el("dd", {}, String(inventory.tools)),
      ),
      el("p", {}, `You are reviewing ${inventorySummary}.`),
    ),
    el(
      "p",
      {},
      "Nothing has been downloaded, saved, approved, or loaded. Continuing opens review for this preview only.",
    ),
  );

  if (rowCount === 0) {
    body.push(el("p", {}, "No items listed in this belt."));
  } else {
    body.push(
      el("h3", {}, `Preview items (${rowCount})`),
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", {}, "Kind"),
            el("th", {}, "Name"),
            el("th", {}, "Details"),
          ),
        ),
        el("tbody", {}, ...result.rows.map(renderRow)),
      ),
    );
  }

  body.push(importDiscoveryReview(result));

  body.push(
    actionForm(
      IMPORT_REVIEW_CONTINUE_ACTION,
      { previewId },
      el("button", { type: "submit" }, "Continue to review"),
    ),
    cancelForm(),
  );

  return {
    title: "Import review",
    body,
    announcement: `Preview ready for ${name} ${version}: ${pluralize(rowCount, "item", "items")} (${inventorySummary}).`,
  };
}

/** Validate a cancel or continue submission against the current ImportResult. */
export function readImportReviewAction(
  values: ActionValues,
  result: ImportResult,
  options?: ImportReviewScreenOptions,
): ImportReviewActionResult {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message = "The submitted action is not valid.";
    return {
      status: "refreshed",
      reason: "invalid-action",
      message,
      view: importReviewView(result, { ...options, notice: message }),
    };
  }

  const action = nonblankSingleValue(values, "action");
  if (action === IMPORT_REVIEW_CANCEL_ACTION) {
    const message =
      "Import cancelled. No items were downloaded, saved, approved, or loaded.";
    return {
      status: "cancelled",
      message,
      view: importReviewView(result, { ...options, notice: message }),
    };
  }

  if (action !== IMPORT_REVIEW_CONTINUE_ACTION) {
    const message = "The submitted action is not valid.";
    return {
      status: "refreshed",
      reason: "invalid-action",
      message,
      view: importReviewView(result, { ...options, notice: message }),
    };
  }

  if (result.status !== "preview") {
    const message = "Only a valid import preview can continue to review.";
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
      view: importReviewView(result, { ...options, notice: message }),
    };
  }

  return {
    status: "continue",
    previewId: expectedId,
    preview: result,
  };
}
