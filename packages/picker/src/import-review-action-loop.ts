/** Picker action map joining importProblemsView and importReviewView for one belt at a time. */

import type { ImportResult } from "../../core/src/import-preview.ts";
import {
  IMPORT_LOCATION_OPEN_ACTION,
  IMPORT_LOCATION_RETURN_ACTION,
  buildImportLocationIndex,
  findImportLocationEntry,
  importLocationDetailView,
  importLocationIndexSection,
  readImportLocationOpenAction,
  readImportLocationReturnAction,
  type ImportLocationTarget,
} from "./import-location-navigation.ts";
import { importProblemsView } from "./import-problems.ts";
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

export const IMPORT_REVIEW_BACK_ACTION = "import-review-back";
export const IMPORT_REVIEW_CHOOSE_ACTION = "import-review-choose";

export type ImportReviewSelection = {
  readonly status: "selected";
  readonly previewId: string;
  readonly preview: ImportPreviewResult;
};

export type ImportReviewCancellation = {
  readonly status: "cancelled";
  readonly message: string;
};

export type ImportReviewLoopOutcome =
  | { readonly status: "pending" }
  | ImportReviewSelection
  | ImportReviewCancellation;

export type ImportReviewLoopOptions = {
  /** Optional local preview result to display immediately. */
  initialResult?: ImportResult;
  /** Optional injected local loader used when choosing or replacing a fixture. */
  loadFixture?: (fixtureId: string) => ImportResult | Promise<ImportResult>;
  /** Optional callback invoked at most once when a reviewed preview is selected. */
  onSelect?: (selection: ImportReviewSelection) => void;
  /** Optional callback invoked at most once when the import review is cancelled. */
  onCancel?: () => void;
};

export type ImportReviewActionLoop = PickerHandlers & {
  getOutcome(): ImportReviewLoopOutcome;
  getCurrentPreviewId(): string | null;
  getRevision(): number;
  currentView(): PickerView;
};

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

function noticeElement(notice: string | null | undefined): ViewNode[] {
  if (typeof notice !== "string") return [];
  const trimmed = notice.trim();
  return trimmed.length > 0 ? [el("p", {}, trimmed)] : [];
}

function backForm(): ViewNode {
  return actionForm(
    IMPORT_REVIEW_BACK_ACTION,
    {},
    el("button", { type: "submit" }, "Choose another belt"),
  );
}

function cancelForm(): ViewNode {
  return actionForm(
    IMPORT_REVIEW_CANCEL_ACTION,
    {},
    el("button", { type: "submit" }, "Cancel import"),
  );
}

function chooserView(notice?: string | null): PickerView {
  return {
    title: "Import review",
    body: [
      ...noticeElement(notice),
      el("h2", {}, "Choose a belt to review"),
      el(
        "p",
        {},
        "No items are downloaded, saved, approved, or loaded until you review and continue.",
      ),
      actionForm(
        IMPORT_REVIEW_CHOOSE_ACTION,
        {},
        el("label", { for: "fixture-id" }, "Belt fixture"),
        el("input", {
          id: "fixture-id",
          name: "fixtureId",
          type: "text",
          required: true,
        }),
        el("button", { type: "submit" }, "Preview belt"),
      ),
      cancelForm(),
    ],
    announcement:
      typeof notice === "string" && notice.trim().length > 0
        ? notice.trim()
        : "Choose a belt to review.",
  };
}

function completedView(
  outcome: ImportReviewSelection | ImportReviewCancellation,
  notice?: string | null,
): PickerView {
  if (outcome.status === "cancelled") {
    return {
      title: "Import review",
      body: [
        ...noticeElement(notice),
        el("h2", {}, "Import cancelled"),
        el("p", {}, outcome.message),
      ],
      announcement: notice ?? outcome.message,
    };
  }

  const name = outcome.preview.belt.name;
  const version = outcome.preview.belt.version;
  return {
    title: "Import review",
    body: [
      ...noticeElement(notice),
      el("h2", {}, "Review complete"),
      el(
        "p",
        {},
        `Selected preview for ${name} ${version}. No items were downloaded, approved, or granted permissions.`,
      ),
    ],
    announcement: notice ?? `Review complete for ${name} ${version}.`,
  };
}

function withBackAction(view: PickerView, notice?: string | null): PickerView {
  const prefix = noticeElement(notice);
  return {
    title: view.title,
    body: [...prefix, ...view.body, backForm()],
    announcement:
      typeof notice === "string" && notice.trim().length > 0
        ? notice.trim()
        : view.announcement,
  };
}

function makePreviewId(revision: number, preview: ImportPreviewResult): string {
  return `${revision}:${importPreviewBinding(preview)}`;
}

/**
 * Create a picker action map that reviews one supplied local belt at a time.
 *
 * Joining importProblemsView and importReviewView ensures invalid/failed belts
 * offer a path back to choose another fixture while valid previews show every
 * skill origin and tool address before readImportReviewAction returns a
 * reviewed preview (with no trust or permissions) or cancellation.
 */
export function createImportReviewActionLoop(
  options: ImportReviewLoopOptions = {},
): ImportReviewActionLoop {
  let revision = 0;
  let currentResult: ImportResult | null = null;
  let activePreviewId: string | null = null;
  let activeLocationTarget: ImportLocationTarget | null = null;
  let outcome: ImportReviewLoopOutcome = { status: "pending" };

  function setActiveResult(result: ImportResult): void {
    revision += 1;
    currentResult = result;
    activePreviewId =
      result.status === "preview" ? makePreviewId(revision, result) : null;
    activeLocationTarget = null;
  }

  function retireActiveResult(): void {
    revision += 1;
    currentResult = null;
    activePreviewId = null;
    activeLocationTarget = null;
  }

  if (options.initialResult !== undefined) {
    setActiveResult(options.initialResult);
  }

  function buildCurrentView(notice?: string | null): PickerView {
    if (outcome.status !== "pending") {
      return completedView(outcome, notice);
    }
    if (currentResult === null) {
      return chooserView(notice);
    }
    if (currentResult.status === "preview") {
      const previewId = activePreviewId ?? undefined;
      if (activeLocationTarget !== null) {
        const index = buildImportLocationIndex(currentResult, { previewId });
        const entry =
          index === null
            ? null
            : findImportLocationEntry(index, activeLocationTarget);
        if (entry !== null) {
          const detailView = importLocationDetailView(currentResult, entry, {
            previewId,
            notice,
          });
          return {
            title: detailView.title,
            body: [...detailView.body, backForm()],
            announcement: detailView.announcement,
          };
        }
        activeLocationTarget = null;
      }

      const reviewView = importReviewView(currentResult, {
        previewId,
        notice,
      });
      const locationSection = importLocationIndexSection(currentResult, {
        previewId,
      });
      const body = [...reviewView.body];
      if (locationSection !== null) {
        const insertAt = Math.max(0, body.length - 2);
        body.splice(insertAt, 0, locationSection);
      }
      return {
        title: reviewView.title,
        body: [...body, backForm()],
        announcement: reviewView.announcement,
      };
    }
    return withBackAction(importProblemsView(currentResult), notice);
  }

  const actions: PickerHandlers["actions"] = {
    [IMPORT_REVIEW_BACK_ACTION]: async () => {
      if (outcome.status === "selected") {
        return renderUpdate(
          completedView(
            outcome,
            "This import review has already been completed.",
          ),
        );
      }
      if (outcome.status === "cancelled") {
        return renderUpdate(
          completedView(
            outcome,
            "This import review has already been cancelled.",
          ),
        );
      }
      retireActiveResult();
      return renderUpdate(chooserView());
    },

    [IMPORT_REVIEW_CHOOSE_ACTION]: async (values) => {
      if (outcome.status === "selected") {
        return renderUpdate(
          completedView(
            outcome,
            "This import review has already been completed.",
          ),
        );
      }
      if (outcome.status === "cancelled") {
        return renderUpdate(
          completedView(
            outcome,
            "This import review has already been cancelled.",
          ),
        );
      }

      const fixtureId = singleNonblank(values, "fixtureId");
      if (fixtureId === null) {
        return renderUpdate(buildCurrentView("Choose one belt fixture."));
      }

      if (options.loadFixture === undefined) {
        return renderUpdate(
          buildCurrentView("No local fixture loader is configured."),
        );
      }

      // Retire the earlier review before loading a replacement so a late
      // submission for the previous file cannot succeed even if names match.
      retireActiveResult();
      const loadRevision = revision;

      let nextResult: ImportResult;
      try {
        nextResult = await options.loadFixture(fixtureId);
      } catch {
        if (outcome.status !== "pending" || revision !== loadRevision) {
          return renderUpdate(buildCurrentView());
        }
        setActiveResult({
          status: "failed",
          reason: "unreachable",
          message: "The belt could not be read.",
        });
        return renderUpdate(buildCurrentView());
      }

      if (outcome.status !== "pending" || revision !== loadRevision) {
        return renderUpdate(buildCurrentView());
      }
      setActiveResult(nextResult);
      return renderUpdate(buildCurrentView());
    },

    [IMPORT_REVIEW_CONTINUE_ACTION]: async (values) => {
      if (outcome.status === "selected") {
        return renderUpdate(
          completedView(
            outcome,
            "This import review has already been completed.",
          ),
        );
      }
      if (outcome.status === "cancelled") {
        return renderUpdate(
          completedView(
            outcome,
            "This import review has already been cancelled.",
          ),
        );
      }
      if (currentResult === null) {
        return renderUpdate(
          chooserView("Choose a belt to preview before continuing."),
        );
      }

      const actionResult = readImportReviewAction(values, currentResult, {
        previewId: activePreviewId ?? undefined,
      });

      if (actionResult.status === "continue") {
        const selection: ImportReviewSelection = {
          status: "selected",
          previewId: actionResult.previewId,
          preview: actionResult.preview,
        };
        outcome = selection;
        retireActiveResult();
        options.onSelect?.(selection);
        return renderUpdate(completedView(selection));
      }

      if (actionResult.status === "cancelled") {
        const cancellation: ImportReviewCancellation = {
          status: "cancelled",
          message: actionResult.message,
        };
        outcome = cancellation;
        retireActiveResult();
        options.onCancel?.();
        return renderUpdate(completedView(cancellation));
      }

      if (currentResult.status !== "preview") {
        return renderUpdate(
          withBackAction(
            importProblemsView(currentResult),
            actionResult.message,
          ),
        );
      }

      return renderUpdate({
        title: actionResult.view.title,
        body: [...actionResult.view.body, backForm()],
        announcement: actionResult.view.announcement,
      });
    },

    [IMPORT_REVIEW_CANCEL_ACTION]: async (values) => {
      if (outcome.status === "selected") {
        return renderUpdate(
          completedView(
            outcome,
            "This import review has already been completed.",
          ),
        );
      }
      if (outcome.status === "cancelled") {
        return renderUpdate(
          completedView(
            outcome,
            "This import review has already been cancelled.",
          ),
        );
      }

      if (currentResult === null) {
        const cancellation: ImportReviewCancellation = {
          status: "cancelled",
          message:
            "Import cancelled. No items were downloaded, saved, approved, or loaded.",
        };
        outcome = cancellation;
        retireActiveResult();
        options.onCancel?.();
        return renderUpdate(completedView(cancellation));
      }

      const actionResult = readImportReviewAction(values, currentResult, {
        previewId: activePreviewId ?? undefined,
      });
      if (actionResult.status === "cancelled") {
        const cancellation: ImportReviewCancellation = {
          status: "cancelled",
          message: actionResult.message,
        };
        outcome = cancellation;
        retireActiveResult();
        options.onCancel?.();
        return renderUpdate(completedView(cancellation));
      }

      const notice =
        actionResult.status === "refreshed"
          ? actionResult.message
          : "The submitted action is not valid.";
      return renderUpdate(buildCurrentView(notice));
    },

    [IMPORT_LOCATION_OPEN_ACTION]: async (values) => {
      if (outcome.status === "selected") {
        return renderUpdate(
          completedView(
            outcome,
            "This import review has already been completed.",
          ),
        );
      }
      if (outcome.status === "cancelled") {
        return renderUpdate(
          completedView(
            outcome,
            "This import review has already been cancelled.",
          ),
        );
      }
      if (currentResult === null) {
        return renderUpdate(
          chooserView("Choose a belt to preview before inspecting locations."),
        );
      }

      const openResult = readImportLocationOpenAction(values, currentResult, {
        previewId: activePreviewId ?? undefined,
      });
      if (openResult.status === "refused") {
        return renderUpdate(buildCurrentView(openResult.message));
      }

      activeLocationTarget = openResult.target;
      return renderUpdate(buildCurrentView());
    },

    [IMPORT_LOCATION_RETURN_ACTION]: async (values) => {
      if (outcome.status === "selected") {
        return renderUpdate(
          completedView(
            outcome,
            "This import review has already been completed.",
          ),
        );
      }
      if (outcome.status === "cancelled") {
        return renderUpdate(
          completedView(
            outcome,
            "This import review has already been cancelled.",
          ),
        );
      }
      if (currentResult === null) {
        return renderUpdate(
          chooserView("Choose a belt to preview before returning."),
        );
      }

      const returnResult = readImportLocationReturnAction(
        values,
        currentResult,
        {
          previewId: activePreviewId ?? undefined,
        },
      );
      if (returnResult.status === "refused") {
        return renderUpdate(buildCurrentView(returnResult.message));
      }

      activeLocationTarget = null;
      return renderUpdate(buildCurrentView());
    },
  };

  return {
    page: async () => renderPage(buildCurrentView()),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions,
    getOutcome: () => outcome,
    getCurrentPreviewId: () => activePreviewId,
    getRevision: () => revision,
    currentView: () => buildCurrentView(),
  };
}
