/**
 * Picker action loop connecting a reviewed import preview to recipient item
 * availability choices, with a route back to the complete item review and
 * automatic availability rechecks when returning or confirming.
 *
 * Returns only a proposed selection or cancellation. Never checks live access,
 * opens connections, downloads, loads, approves, or grants permissions.
 */

import type {
  Belt,
  BeltItem,
  SkillItem,
  ToolServerItem,
} from "../../core/src/belt-reader.ts";
import type {
  RecipientFacts,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import type { ImportReviewSelection } from "./import-review-action-loop.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importReviewView,
  readImportReviewAction,
} from "./import-review-screen.ts";
import type { PickerHandlers } from "./picker-server.ts";
import {
  PICKER_SCRIPT,
  PICKER_STYLE,
  actionForm,
  el,
  renderPage,
  renderUpdate,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  diffRecipientAvailability,
  recipientAvailabilityDiffView,
  recheckRecipientChoiceWithDiff,
  type RecipientAvailabilityDiff,
} from "./recipient-availability-diff.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
  type RecipientChoiceReview,
} from "./recipient-choice-screen.ts";

export const RECIPIENT_REVIEW_BACK_ACTION = "recipient-review-back";

export type RecipientReviewStage = "choices" | "item-review";

export type RecipientUnavailableSummary = {
  readonly label: string;
  readonly reason: UnavailableReason;
  readonly message: string;
  readonly tools: readonly string[];
  readonly item: BeltItem;
};

export type RecipientReviewProposedSelection = {
  readonly status: "selected";
  readonly previewId: string;
  readonly reviewId: string;
  readonly beltName: string;
  readonly beltVersion: string;
  readonly choice: "load-all" | "load-rest";
  readonly items: readonly BeltItem[];
  readonly unavailable: readonly RecipientUnavailableSummary[];
};

export type RecipientReviewCancellation = {
  readonly status: "cancelled";
  readonly reason: "user-cancelled" | "no-usable-items";
  readonly noUsableItems: boolean;
  readonly message: string;
};

export type RecipientReviewLoopOutcome =
  | { readonly status: "pending" }
  | RecipientReviewProposedSelection
  | RecipientReviewCancellation;

export type RecipientReviewLoopOptions = {
  /** Reviewed import preview returned by the picker import review loop. */
  selection: ImportReviewSelection;
  /** Supplied local availability facts used for initial and follow-up checks. */
  facts: RecipientFacts;
  /** Optional supplier returning updated facts when rechecking availability. */
  getFacts?: () => RecipientFacts;
  /** Optional callback invoked at most once when a proposed selection is made. */
  onSelect?: (selection: RecipientReviewProposedSelection) => void;
  /** Optional callback invoked at most once when the review is cancelled. */
  onCancel?: (cancellation: RecipientReviewCancellation) => void;
};

export type RecipientReviewActionLoop = PickerHandlers & {
  getOutcome(): RecipientReviewLoopOutcome;
  getStage(): RecipientReviewStage;
  getReview(): RecipientChoiceReview<BeltItem>;
  getRevision(): number;
  getLastDiff(): RecipientAvailabilityDiff<BeltItem> | null;
  currentView(): PickerView;
};

function cloneSkillItem(item: SkillItem): SkillItem {
  const cloned: SkillItem = {
    kind: "skill",
    name: item.name,
    repo: item.repo,
    path: item.path,
    commit: item.commit,
  };
  if (item.found_on !== undefined) {
    cloned.found_on = [...item.found_on];
  }
  return cloned;
}

function cloneToolItem(item: ToolServerItem): ToolServerItem {
  const cloned: ToolServerItem = {
    kind: "tool",
    server: item.server,
    tools: item.tools.map((tool) => ({
      name: tool.name,
      fingerprint: tool.fingerprint,
    })),
  };
  if (item.package !== undefined) {
    cloned.package = item.package;
  }
  if (item.url !== undefined) {
    cloned.url = item.url;
  }
  return cloned;
}

function cloneBeltItem(item: BeltItem): BeltItem {
  return item.kind === "skill" ? cloneSkillItem(item) : cloneToolItem(item);
}

function cloneBeltSnapshot(
  belt: Pick<Belt, "name" | "version" | "items">,
): Pick<Belt, "name" | "version" | "items"> {
  return {
    name: belt.name,
    version: belt.version,
    items: belt.items.map(cloneBeltItem),
  };
}

function noticeNodes(notice: string | null | undefined): ViewNode[] {
  if (typeof notice !== "string") return [];
  const trimmed = notice.trim();
  return trimmed.length > 0 ? [el("p", {}, trimmed)] : [];
}

function backToItemReviewForm(): ViewNode {
  return actionForm(
    RECIPIENT_REVIEW_BACK_ACTION,
    {},
    el("button", { type: "submit" }, "Back to full item review"),
  );
}

function withBackToItemReview(
  view: PickerView,
  notice?: string | null,
): PickerView {
  const prefix = noticeNodes(notice);
  return {
    title: view.title,
    body: [...prefix, ...view.body, backToItemReviewForm()],
    announcement:
      typeof notice === "string" && notice.trim().length > 0
        ? notice.trim()
        : view.announcement,
  };
}

function completedView(
  outcome: RecipientReviewProposedSelection | RecipientReviewCancellation,
  notice?: string | null,
): PickerView {
  if (outcome.status === "cancelled") {
    const heading = outcome.noUsableItems
      ? "Import cancelled (no usable items)"
      : "Import cancelled";
    return {
      title: "Check item availability",
      body: [
        ...noticeNodes(notice),
        el("h2", {}, heading),
        el("p", {}, outcome.message),
      ],
      announcement: notice ?? outcome.message,
    };
  }

  const count = outcome.items.length;
  const itemWord = count === 1 ? "item" : "items";
  const selectionSummary =
    outcome.choice === "load-all"
      ? `Proposed all ${count} ${itemWord}`
      : `Proposed ${count} remaining ${itemWord}`;

  return {
    title: "Check item availability",
    body: [
      ...noticeNodes(notice),
      el("h2", {}, "Proposed selection ready"),
      el(
        "p",
        {},
        `${selectionSummary} for ${outcome.beltName} ${outcome.beltVersion}. No items were downloaded, loaded, approved, or granted permissions.`,
      ),
    ],
    announcement:
      notice ??
      `${selectionSummary} for ${outcome.beltName} ${outcome.beltVersion}.`,
  };
}

function cancellationForReview(
  review: RecipientChoiceReview<BeltItem>,
): RecipientReviewCancellation {
  if (review.availability.available.length === 0) {
    return {
      status: "cancelled",
      reason: "no-usable-items",
      noUsableItems: true,
      message:
        "Import cancelled because no items from this belt can be used. No items were loaded.",
    };
  }
  return {
    status: "cancelled",
    reason: "user-cancelled",
    noUsableItems: false,
    message: "Import cancelled. No items were loaded.",
  };
}

function changedNotice(review: RecipientChoiceReview<BeltItem>): string {
  if (review.availability.available.length === 0) {
    return "Item availability changed since you last reviewed these choices. No items can currently be loaded; review the changes and cancel.";
  }
  return "Item availability changed since you last reviewed these choices. Review the changes before continuing.";
}

function assertValidSelection(selection: ImportReviewSelection): void {
  if (
    selection === null ||
    typeof selection !== "object" ||
    selection.status !== "selected" ||
    selection.preview === null ||
    typeof selection.preview !== "object" ||
    selection.preview.status !== "preview" ||
    typeof selection.previewId !== "string" ||
    selection.previewId.trim().length === 0
  ) {
    throw new TypeError(
      "createRecipientReviewActionLoop requires a selected import preview.",
    );
  }
}

/**
 * Create a picker action loop for handling recipient item availability after
 * the initial import review screen.
 *
 * The user starts on the recipient choice view with every unavailable item and
 * its reason named, can navigate back to the complete item review before
 * deciding, and triggers an availability recheck when returning from the full
 * review or when confirming a choice. Any availability change is shown before
 * a continue choice can complete.
 */
export function createRecipientReviewActionLoop(
  options: RecipientReviewLoopOptions,
): RecipientReviewActionLoop {
  assertValidSelection(options.selection);

  const selection = options.selection;
  const beltSnapshot = cloneBeltSnapshot(selection.preview.belt);
  const readFacts = (): RecipientFacts =>
    options.getFacts !== undefined ? options.getFacts() : options.facts;

  let revision = 1;
  let stage: RecipientReviewStage = "choices";
  let currentReview: RecipientChoiceReview<BeltItem> =
    reviewRecipientAvailability(beltSnapshot, readFacts());
  let diffPreviousReview: RecipientChoiceReview<BeltItem> | null = null;
  let lastDiff: RecipientAvailabilityDiff<BeltItem> | null = null;
  let diffNotice: string | null = null;
  let outcome: RecipientReviewLoopOutcome = { status: "pending" };

  function buildChoicesView(notice?: string | null): PickerView {
    if (diffPreviousReview !== null) {
      const effectiveNotice = notice ?? diffNotice;
      return withBackToItemReview(
        recipientAvailabilityDiffView(diffPreviousReview, currentReview, {
          notice: effectiveNotice,
        }),
      );
    }
    return withBackToItemReview(recipientChoiceView(currentReview, { notice }));
  }

  function buildCurrentView(notice?: string | null): PickerView {
    if (outcome.status !== "pending") {
      return completedView(outcome, notice);
    }
    if (stage === "item-review") {
      return importReviewView(selection.preview, {
        previewId: selection.previewId,
        notice,
      });
    }
    return buildChoicesView(notice);
  }

  function finishCancelled(): PickerView {
    const cancellation = cancellationForReview(currentReview);
    outcome = cancellation;
    revision += 1;
    options.onCancel?.(cancellation);
    return completedView(cancellation);
  }

  function finishSelected(
    reviewId: string,
    choice: "load-all" | "load-rest",
    items: readonly BeltItem[],
  ): PickerView {
    const proposed: RecipientReviewProposedSelection = {
      status: "selected",
      previewId: selection.previewId,
      reviewId,
      beltName: beltSnapshot.name,
      beltVersion: beltSnapshot.version,
      choice,
      items: items.map(cloneBeltItem),
      unavailable: currentReview.availability.unavailable.map((entry) => ({
        label: entry.label,
        reason: entry.reason,
        message: entry.message,
        tools: [...entry.tools],
        item: cloneBeltItem(entry.item),
      })),
    };
    outcome = proposed;
    revision += 1;
    options.onSelect?.(proposed);
    return completedView(proposed);
  }

  function returnFromItemReview(): PickerView {
    const freshReview = reviewRecipientAvailability(
      cloneBeltSnapshot(beltSnapshot),
      readFacts(),
    );
    const diff = diffRecipientAvailability(currentReview, freshReview);
    revision += 1;
    stage = "choices";

    if (diff.hasChanges) {
      diffPreviousReview = currentReview;
      currentReview = freshReview;
      lastDiff = diff;
      diffNotice = changedNotice(freshReview);
      return buildChoicesView();
    }

    currentReview = freshReview;
    diffPreviousReview = null;
    lastDiff = null;
    diffNotice = null;
    return buildChoicesView();
  }

  function terminalNotice(): string {
    return outcome.status === "cancelled"
      ? "This recipient review has already been cancelled."
      : "This recipient review has already been completed.";
  }

  const actions: PickerHandlers["actions"] = {
    [RECIPIENT_REVIEW_BACK_ACTION]: async () => {
      if (outcome.status !== "pending") {
        return renderUpdate(completedView(outcome, terminalNotice()));
      }
      if (stage === "item-review") {
        return renderUpdate(buildCurrentView());
      }
      revision += 1;
      stage = "item-review";
      return renderUpdate(buildCurrentView());
    },

    [IMPORT_REVIEW_CONTINUE_ACTION]: async (values) => {
      if (outcome.status !== "pending") {
        return renderUpdate(completedView(outcome, terminalNotice()));
      }
      if (stage !== "item-review") {
        return renderUpdate(
          buildChoicesView(
            "Review the available items and choose an option below.",
          ),
        );
      }

      const actionResult = readImportReviewAction(values, selection.preview, {
        previewId: selection.previewId,
      });

      if (actionResult.status === "continue") {
        return renderUpdate(returnFromItemReview());
      }

      if (actionResult.status === "cancelled") {
        return renderUpdate(finishCancelled());
      }

      const notice =
        actionResult.status === "refreshed"
          ? actionResult.message
          : "The submitted action is not valid.";
      return renderUpdate(
        importReviewView(selection.preview, {
          previewId: selection.previewId,
          notice,
        }),
      );
    },

    [IMPORT_REVIEW_CANCEL_ACTION]: async (values) => {
      if (outcome.status !== "pending") {
        return renderUpdate(completedView(outcome, terminalNotice()));
      }
      if (stage !== "item-review") {
        return renderUpdate(
          buildChoicesView("Use the options below to continue or cancel."),
        );
      }

      const actionResult = readImportReviewAction(values, selection.preview, {
        previewId: selection.previewId,
      });
      if (actionResult.status === "cancelled") {
        return renderUpdate(finishCancelled());
      }

      const notice =
        actionResult.status === "refreshed"
          ? actionResult.message
          : "The submitted action is not valid.";
      return renderUpdate(
        importReviewView(selection.preview, {
          previewId: selection.previewId,
          notice,
        }),
      );
    },

    [RECIPIENT_CHOICE_ACTION]: async (values) => {
      if (outcome.status !== "pending") {
        return renderUpdate(completedView(outcome, terminalNotice()));
      }
      if (stage !== "choices") {
        return renderUpdate(
          importReviewView(selection.preview, {
            previewId: selection.previewId,
            notice:
              "Return to the availability choices before selecting items.",
          }),
        );
      }

      // Resolve cancellation against the exact review already on screen. It
      // must remain available even if refreshed local facts cannot be read.
      const shownResult = readRecipientChoice(values, currentReview);
      if (shownResult.status === "cancelled") {
        return renderUpdate(finishCancelled());
      }
      if (shownResult.status !== "continue") {
        return renderUpdate(withBackToItemReview(shownResult.view));
      }

      const result = recheckRecipientChoiceWithDiff(
        values,
        currentReview,
        beltSnapshot,
        readFacts(),
      );

      if (result.status === "continue") {
        return renderUpdate(
          finishSelected(result.reviewId, result.choice, result.items),
        );
      }

      if (result.status === "cancelled") {
        return renderUpdate(finishCancelled());
      }

      if (
        result.status === "refreshed" &&
        result.reason === "availability-changed"
      ) {
        diffPreviousReview = currentReview;
        currentReview = result.review;
        lastDiff = result.diff;
        diffNotice = result.message;
        revision += 1;
        return renderUpdate(withBackToItemReview(result.view));
      }

      return renderUpdate(withBackToItemReview(result.view));
    },
  };

  return {
    page: async () => renderPage(buildCurrentView()),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions,
    getOutcome: () => outcome,
    getStage: () => stage,
    getReview: () => currentReview,
    getRevision: () => revision,
    getLastDiff: () => lastDiff,
    currentView: () => buildCurrentView(),
  };
}
