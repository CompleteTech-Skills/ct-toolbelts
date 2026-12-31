/** Read-only library context for one supplied import preview. */
import { isDeepStrictEqual } from "node:util";
import { readBelt } from "../../core/src/belt-reader.ts";
import {
  projectImportRows,
  type ImportResult,
} from "../../core/src/import-preview.ts";
import {
  compareLibraryOriginCopies,
  type LibraryCopyComparisonHandle,
  type LibraryOriginCopyState,
} from "../../core/src/library-origin-copy-comparison.ts";
import type { ImportReviewLoopOutcome } from "./import-review-action-loop.ts";
import {
  compareImportPreviewWithLibraryBelt,
  importLibraryPinDiffSection,
  type ImportLibraryPinDiffResult,
} from "./import-review-library-pin-diff.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
  type ImportPreviewResult,
} from "./import-review-screen.ts";
import type { PickerHandlers } from "./picker-server.ts";
import {
  PICKER_SCRIPT,
  PICKER_STYLE,
  actionForm,
  el,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const IMPORT_LIBRARY_NAME_DETAILS_ACTION = "import-library-name-details";
export const IMPORT_LIBRARY_NAME_BACK_ACTION = "import-library-name-back";
export const IMPORT_LIBRARY_NAME_RETRY_ACTION = "import-library-name-retry";

type Compared = Extract<ImportLibraryPinDiffResult, { status: "compared" }>;
type Copy = {
  origin: LibraryOriginCopyState["origin"];
  message: string;
} & (
  | { status: "missing" | "unavailable" }
  | { status: "present"; comparison: Compared }
);

export type ImportLibraryNameReview = PickerHandlers & {
  currentView(): PickerView;
  getOutcome(): ImportReviewLoopOutcome;
};

// Bind the list and eventual selection to the same validated data. Do not
// forward extra properties from a supplied preview or from a library record.
function snapshot(result: ImportResult): ImportResult {
  if (result.status !== "preview") return result;
  const { text } = result;
  const parsed = readBelt(text, "local");
  if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
  const rows = projectImportRows(parsed.belt);
  if (
    !isDeepStrictEqual(parsed.belt, result.belt) ||
    !isDeepStrictEqual(rows, result.rows)
  ) {
    return {
      status: "failed",
      reason: "not-text",
      message: "The preview does not match the belt file.",
    };
  }
  // Match previewImport's single-line description, including empty results.
  const description = parsed.belt.description?.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
  return {
    status: "preview",
    belt: parsed.belt,
    rows,
    text,
    description: description || null,
  };
}

function comparisonNote(
  preview: ImportPreviewResult,
  copy: Extract<LibraryOriginCopyState, { status: "present" }>,
  comparison: Compared,
): string {
  if (preview.text === copy.text) return "The files are identical.";
  if (preview.belt.version !== copy.version)
    return "This copy has a different version.";
  if (isDeepStrictEqual(preview.belt, copy.belt))
    return "The belt contents are identical, but the files differ.";
  // A server can keep its name while replacing every tool in the row diff.
  const servers = new Map(
    copy.belt.items
      .filter((item) => item.kind === "tool")
      .map((item) => [item.server, item]),
  );
  const changedAddress = preview.belt.items.some((item) => {
    if (item.kind !== "tool") return false;
    const server = servers.get(item.server);
    return (
      server && (server.package !== item.package || server.url !== item.url)
    );
  });
  const changedPins = comparison.changed.some((change) =>
    change.kind === "skill" ? change.commitChanged : change.fingerprintChanged,
  );
  if (changedAddress || changedPins)
    return "The same version has different pins.";
  if (comparison.libraryOnly.length || comparison.previewOnly.length)
    return "The same version lists different items.";
  return "The same version has other changes. The pins match.";
}

function copyLabel(origin: Copy["origin"]) {
  return origin === "saved" ? "Saved copy" : "Imported copy";
}

function describeCopy(
  preview: ImportPreviewResult,
  copy: LibraryOriginCopyState,
  comparison: ImportLibraryPinDiffResult | undefined,
  listed: boolean,
): Copy {
  const { origin } = copy;
  const label = copyLabel(origin);
  if (copy.status === "missing" && !listed) {
    return {
      origin,
      status: "missing",
      message: `No ${origin} copy has this name.`,
    };
  }
  const unavailable: Copy = {
    origin,
    status: "unavailable",
    message: `${label} information is unavailable. The library entry could not be read.`,
  };
  if (copy.status !== "present" || comparison?.status !== "compared")
    return unavailable;

  const note = comparisonNote(preview, copy, comparison);
  const separate =
    origin === "saved" ? " This saved belt belongs to a separate origin." : "";
  return {
    origin,
    status: "present",
    comparison,
    message: `${label} of ${copy.name}, version ${copy.version}. ${note}${separate}`,
  };
}

function comparisonSection(comparison: Compared) {
  const section = importLibraryPinDiffSection(comparison);
  // The shared section groups rows by exact equality, including skill labels.
  // A rename moves an entry between groups even when every pin still matches.
  const { sharedExactCount, changedCount } = comparison.summary;
  const children = section.children.map((node) => {
    if (typeof node === "string" || node.tag !== "h4") return node;
    const [heading] = node.children;
    if (heading === `Shared exact pins (${sharedExactCount})`)
      return el("h4", node.attrs, `Unchanged entries (${sharedExactCount})`);
    if (heading === `Changed pins (${changedCount})`)
      return el("h4", node.attrs, `Changed entries (${changedCount})`);
    return node;
  });
  return { ...section, children };
}

function one(values: ActionValues, key: string): string | undefined {
  if (!values || !Object.hasOwn(values, key)) return;
  const field = values[key];
  if (
    Array.isArray(field) &&
    field.length === 1 &&
    typeof field[0] === "string"
  )
    return field[0];
}

function button(
  action: string,
  label: string,
  fields: Record<string, string> = {},
) {
  return actionForm(action, fields, el("button", { type: "submit" }, label));
}

/** Only the ordinary full preview can yield a selection for further review. */
export async function createImportLibraryNameReview(
  result: ImportResult,
  library: LibraryCopyComparisonHandle,
): Promise<ImportLibraryNameReview> {
  const preview = snapshot(result);
  let outcome: ImportReviewLoopOutcome = { status: "pending" };
  let copies: Copy[] = [];
  let detail: Compared | undefined;
  let reading: Promise<void> | undefined;
  let revision = 0;
  let previewId = "";

  async function refresh() {
    if (preview.status !== "preview") return;
    // Retire the previous details immediately. Only cancellation is available
    // while the two origins are being checked again.
    detail = undefined;
    copies = [];
    // Check the original name and version before the origin reader derives
    // those fields from text. Keep each comparison tied to its requested ID.
    const comparisons = new Map<string, ImportLibraryPinDiffResult>();
    // A record can become readable between get and the shared listing.
    // Its ID rules out absence, but only a successful get can support Compare.
    const listedIds = new Set<string>();
    const listDetailed = library.listDetailed?.bind(library);
    const { imported, saved } = await compareLibraryOriginCopies(
      {
        async get(requestedId) {
          const record = await library.get(requestedId);
          if (!record) return undefined;
          // The library may reuse the record before the origin reader resumes.
          const { id, origin, storedAt, name, version, text } = record;
          const entry = { id, origin, storedAt, name, version, text };
          comparisons.set(
            requestedId,
            compareImportPreviewWithLibraryBelt(preview, entry),
          );
          return entry;
        },
        listDetailed: listDetailed
          ? async () => {
              const listing = await listDetailed();
              for (const entry of listing.entries) listedIds.add(entry.id);
              return listing;
            }
          : undefined,
      },
      preview.belt.name,
    );
    if (outcome.status !== "pending") return;
    copies = [imported, saved].map((copy) =>
      describeCopy(
        preview,
        copy,
        comparisons.get(copy.id),
        listedIds.has(copy.id),
      ),
    );
    previewId = `${++revision}:${importPreviewBinding(preview)}`;
  }
  await refresh();

  function currentView(): PickerView {
    const title = "Import review";
    if (outcome.status !== "pending") {
      const message =
        outcome.status === "cancelled"
          ? outcome.message
          : "Preview selected for further review. Nothing was replaced, downloaded or approved.";
      return { title, body: [el("p", {}, message)], announcement: message };
    }
    if (preview.status !== "preview") return importReviewView(preview);
    const cancel = button(IMPORT_REVIEW_CANCEL_ACTION, "Cancel import");
    if (reading) {
      const message = "Checking the library again…";
      return {
        title,
        body: [el("p", {}, message), cancel],
        announcement: message,
      };
    }
    if (detail) {
      const { libraryOrigin, libraryBeltName } = detail.sides;
      return {
        title: "Library copy details",
        body: [
          el("h2", {}, `${copyLabel(libraryOrigin)} of ${libraryBeltName}`),
          comparisonSection(detail),
          button(IMPORT_LIBRARY_NAME_BACK_ACTION, "Back to import preview", {
            previewId,
          }),
          cancel,
        ],
        announcement: `Comparing the ${libraryOrigin} copy with the import preview.`,
      };
    }
    const review = importReviewView(preview, { previewId });
    const context: ViewNode[] = [
      el("h2", {}, `Library copies named ${preview.belt.name}`),
    ];
    for (const copy of copies) {
      context.push(el("p", {}, copy.message));
      if (copy.status === "present") {
        context.push(
          button(
            IMPORT_LIBRARY_NAME_DETAILS_ACTION,
            `Compare ${copy.origin} copy`,
            { previewId, origin: copy.origin },
          ),
        );
      }
    }
    if (copies.some((copy) => copy.status === "unavailable")) {
      context.push(
        button(IMPORT_LIBRARY_NAME_RETRY_ACTION, "Check library again", {
          previewId,
        }),
      );
    }
    context.push(
      el(
        "p",
        {},
        "Continuing leaves your library unchanged. No approvals, trust or permissions carry over.",
      ),
    );
    return {
      ...review,
      body: [
        el("section", { "aria-label": "Library copies" }, ...context),
        ...review.body,
      ],
      announcement: [
        review.announcement,
        ...copies.map((copy) => copy.message),
      ].join(" "),
    };
  }

  function handle(action: string, values: ActionValues) {
    if (outcome.status !== "pending" || one(values, "action") !== action)
      return;
    if (action === IMPORT_REVIEW_CANCEL_ACTION) {
      const cancelled = readImportReviewAction(values, preview);
      if (cancelled.status === "cancelled")
        outcome = { status: "cancelled", message: cancelled.message };
      return;
    }
    // Discard stale actions before waiting so they cannot act on the new preview.
    if (
      reading ||
      preview.status !== "preview" ||
      one(values, "previewId") !== previewId
    )
      return;
    if (detail && action !== IMPORT_LIBRARY_NAME_BACK_ACTION) return;
    if (
      (detail && action === IMPORT_LIBRARY_NAME_BACK_ACTION) ||
      (action === IMPORT_LIBRARY_NAME_RETRY_ACTION &&
        copies.some((copy) => copy.status === "unavailable"))
    ) {
      reading = refresh().finally(() => {
        reading = undefined;
      });
      return;
    }
    if (action === IMPORT_LIBRARY_NAME_DETAILS_ACTION) {
      const copy = copies.find((copy) => copy.origin === one(values, "origin"));
      if (copy?.status === "present") detail = copy.comparison;
    } else if (action === IMPORT_REVIEW_CONTINUE_ACTION) {
      const selection = readImportReviewAction(values, preview, { previewId });
      if (selection.status === "continue")
        outcome = { status: "selected", previewId, preview: selection.preview };
    }
  }

  // Each tab displays only its own responses. Even a rejected form needs the
  // refreshed view, unless the review has already ended.
  async function responseView(): Promise<PickerView> {
    while (outcome.status === "pending" && reading) await reading;
    return currentView();
  }

  const actions: Record<string, PickerHandlers["actions"][string]> = {};
  for (const action of [
    IMPORT_LIBRARY_NAME_DETAILS_ACTION,
    IMPORT_LIBRARY_NAME_BACK_ACTION,
    IMPORT_LIBRARY_NAME_RETRY_ACTION,
    IMPORT_REVIEW_CONTINUE_ACTION,
    IMPORT_REVIEW_CANCEL_ACTION,
  ]) {
    actions[action] = async (values) => {
      handle(action, values);
      return renderUpdate(await responseView());
    };
  }

  return {
    page: async () => renderPage(await responseView()),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions,
    currentView,
    getOutcome: () => outcome,
  };
}
