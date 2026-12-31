/**
 * Recheck recipient item availability against fresh local facts before
 * accepting a continue choice. Never loads items, adds servers, touches the
 * network, or implies approval.
 */

import type {
  Belt,
  BeltItem,
  SkillItem,
  ToolServerItem,
} from "../../core/src/belt-reader.ts";
import type { RecipientFacts } from "../../core/src/unavailable-items.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";
import {
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
  type RecipientChoiceActionResult,
  type RecipientChoiceReview,
  type RecipientChoiceScreenOptions,
} from "./recipient-choice-screen.ts";

/** Read-only view of a reviewed belt preview used for availability rechecks. */
export type RecipientBeltPreview = {
  readonly name: string;
  readonly version: string;
  readonly items: readonly BeltItem[];
};

export type RecipientRecheckResult =
  | RecipientChoiceActionResult<BeltItem>
  | {
      status: "refreshed";
      reason: "availability-changed";
      items: [];
      message: string;
      review: RecipientChoiceReview<BeltItem>;
      view: PickerView;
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

function cloneBeltPreview(
  belt: RecipientBeltPreview,
): Pick<Belt, "name" | "version" | "items"> {
  const items: BeltItem[] = belt.items.map((item) =>
    item.kind === "skill" ? cloneSkillItem(item) : cloneToolItem(item),
  );
  return {
    name: belt.name,
    version: belt.version,
    items,
  };
}

function changedAvailabilityMessage(
  review: RecipientChoiceReview<BeltItem>,
): string {
  if (review.availability.available.length === 0) {
    return "Item availability changed since these choices were shown. No items can currently be loaded; review the updated list and cancel.";
  }
  return "Item availability changed since these choices were shown. Review the updated items, affected tools, and reasons, then choose again.";
}

/**
 * Validate a submitted recipient choice against the shown review, preserving
 * cancellation (and invalid, missing, or stale submissions) without running a
 * second availability check. For a continue choice, re-run
 * reviewRecipientAvailability on an immutable copy of the belt preview with the
 * fresh supplied local facts. If the availability review changed in any way,
 * return the refreshed view with revised names, affected tools, reasons, and
 * choices so a new selection is required even when the same button exists.
 */
export function recheckRecipientChoice(
  values: ActionValues,
  shownReview: RecipientChoiceReview<BeltItem>,
  belt: RecipientBeltPreview,
  freshFacts: RecipientFacts,
  options?: RecipientChoiceScreenOptions,
): RecipientRecheckResult {
  const initial = readRecipientChoice(values, shownReview, options);
  if (initial.status !== "continue") {
    return initial;
  }

  const preview = cloneBeltPreview(belt);
  const freshReview = reviewRecipientAvailability(preview, freshFacts);
  if (freshReview.reviewId !== shownReview.reviewId) {
    const message = changedAvailabilityMessage(freshReview);
    return {
      status: "refreshed",
      reason: "availability-changed",
      items: [],
      message,
      review: freshReview,
      view: recipientChoiceView(freshReview, {
        notice: message,
        announcement: message,
      }),
    };
  }

  return readRecipientChoice(values, freshReview, options);
}
