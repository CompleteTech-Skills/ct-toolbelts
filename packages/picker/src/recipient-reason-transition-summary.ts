import type { BeltItem } from "../../core/src/belt-reader.ts";
import type {
  LoadableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  diffRecipientAvailability,
  type ChangedReasonChange,
  type RecipientAvailabilityDiff,
  type RecipientAvailabilityIdentity,
} from "./recipient-availability-diff.ts";
import {
  recipientChoiceView,
  type RecipientChoiceReview,
} from "./recipient-choice-screen.ts";
import {
  groupRecipientUnavailableReasons,
  type RecipientGroupedReasons,
} from "./recipient-grouped-reasons.ts";

export type RecipientReasonTransition<T extends LoadableItem = BeltItem> = {
  previousReason: UnavailableReason;
  currentReason: UnavailableReason;
  items: ChangedReasonChange<T>[];
};

export type RecipientReasonTransitionSummary<
  T extends LoadableItem = BeltItem,
> = {
  previousGroups: RecipientGroupedReasons;
  currentGroups: RecipientGroupedReasons;
  diff: RecipientAvailabilityDiff<T>;
  transitions: RecipientReasonTransition<T>[];
  view: PickerView;
};

function cleanText(text: string): string {
  return text.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function renderItem(
  {
    label,
    identity,
  }: { label: string; identity: RecipientAvailabilityIdentity },
  reason?: string,
): ViewNode {
  const detail =
    identity.kind === "skill"
      ? `${identity.repo}/${identity.path}`
      : identity.tools.join(", ");
  return el(
    "li",
    {},
    el("strong", {}, cleanText(label)),
    ` (${cleanText(detail)})`,
    reason ? ` — ${reason}` : "",
  );
}

function describeItems(count: number, status: string): string {
  return `${count} ${count === 1 ? "item is" : "items are"} ${status}.`;
}

function renderChanges<T extends LoadableItem>(
  latest: PickerView,
  transitions: RecipientReasonTransition<T>[],
  { returned, newlyUnavailable }: RecipientAvailabilityDiff<T>,
): PickerView {
  const sections: ViewNode[] = [];
  const announcement: string[] = [];
  if (transitions.length > 0) {
    const count = transitions.reduce(
      (sum, group) => sum + group.items.length,
      0,
    );
    announcement.push(
      describeItems(count, "still unavailable for a different reason"),
    );
    sections.push(
      el("h3", {}, "Still unavailable for a different reason"),
      ...transitions.map(({ items }) => {
        const { previousReasonLabel, currentReasonLabel } = items[0];
        return el(
          "section",
          {},
          el(
            "h4",
            {},
            `From “${previousReasonLabel}” to “${currentReasonLabel}” (${items.length})`,
          ),
          el("ul", {}, ...items.map((item) => renderItem(item))),
        );
      }),
    );
  }
  if (returned.length > 0) {
    announcement.push(describeItems(returned.length, "available again"));
    sections.push(
      el("h3", {}, `Available again (${returned.length})`),
      el(
        "ul",
        {},
        ...returned.map((item) =>
          renderItem(item, `Previously “${item.previousReasonLabel}”`),
        ),
      ),
    );
  }
  if (newlyUnavailable.length > 0) {
    announcement.push(
      describeItems(newlyUnavailable.length, "newly unavailable"),
    );
    sections.push(
      el("h3", {}, `Newly unavailable (${newlyUnavailable.length})`),
      el(
        "ul",
        {},
        ...newlyUnavailable.map((item) => renderItem(item, item.reasonLabel)),
      ),
    );
  }
  if (sections.length === 0) {
    const unchanged = "No changes to item availability or reasons.";
    sections.push(el("p", {}, unchanged));
    announcement.push(unchanged);
  }
  if (latest.announcement) announcement.push(latest.announcement);
  return {
    ...latest,
    body: [
      el(
        "section",
        {},
        el("h2", {}, "Changes since the previous check"),
        ...sections,
      ),
      ...latest.body,
    ],
    announcement: announcement.join(" "),
  };
}

/**
 * Compare supplied reviews of one belt revision. The diff rejects mismatched
 * identities and pins before we group changes in the existing reason order.
 * Only the current review supplies actionable choices.
 */
export function recipientReasonTransitionSummary<
  T extends LoadableItem = BeltItem,
>(
  previous: RecipientChoiceReview<T>,
  current: RecipientChoiceReview<T>,
): RecipientReasonTransitionSummary<T> {
  const diff = diffRecipientAvailability(previous, current);
  const previousGroups = groupRecipientUnavailableReasons(
    previous.availability,
  );
  const currentGroups = groupRecipientUnavailableReasons(current.availability);
  const transitions: RecipientReasonTransition<T>[] = [];
  for (const { reason: previousReason } of previousGroups.unavailable) {
    for (const { reason: currentReason } of currentGroups.unavailable) {
      // The diff also reports revised explanations under the same reason.
      if (previousReason === currentReason) continue;
      const items = diff.changedReasons.filter(
        (change) =>
          change.previousReason === previousReason &&
          change.currentReason === currentReason,
      );
      if (items.length > 0) {
        transitions.push({ previousReason, currentReason, items });
      }
    }
  }
  return {
    previousGroups,
    currentGroups,
    diff,
    transitions,
    view: renderChanges(recipientChoiceView(current), transitions, diff),
  };
}
