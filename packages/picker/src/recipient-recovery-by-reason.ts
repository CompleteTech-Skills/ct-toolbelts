/** Navigate a current recipient availability review one unavailable reason at a time. */

import type { BeltItem } from "../../core/src/belt-reader.ts";
import type {
  LoadableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import {
  diffRecipientAvailability,
  type RecipientAvailabilityDiff,
} from "./recipient-availability-diff.ts";
import {
  groupRecipientUnavailableReasons,
  type RecipientUnavailableGroup,
} from "./recipient-grouped-reasons.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  recipientChoiceView,
  type RecipientChoiceReview,
} from "./recipient-choice-screen.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type RecipientRecoveryByReason<T extends LoadableItem = BeltItem> = {
  review: RecipientChoiceReview<T>;
  selectedReason: UnavailableReason | null;
  groups: RecipientUnavailableGroup[];
  diff: RecipientAvailabilityDiff<T> | null;
  view: PickerView;
};

const reasonNames: Record<UnavailableReason, string> = {
  "repo-no-access": "Repository access unavailable",
  "repo-not-checked": "Repository access could not be checked",
  "server-without-address": "Local server not present and has no address",
  "server-presence-not-checked": "Local server presence could not be checked",
};

const reasonOrder: UnavailableReason[] = [
  "repo-no-access",
  "repo-not-checked",
  "server-without-address",
  "server-presence-not-checked",
];

function renderGroup(group: RecipientUnavailableGroup): ViewNode {
  if (group.kind === "repository") {
    return el(
      "ul",
      {},
      ...group.repositories.flatMap((repository) =>
        repository.folders.map((folder) =>
          el(
            "li",
            {},
            el("strong", {}, folder.name),
            el("p", {}, `Folder: ${repository.repo}/${folder.path}`),
          ),
        ),
      ),
    );
  }
  return el(
    "ul",
    {},
    ...group.servers.map((server) =>
      el(
        "li",
        {},
        el("strong", {}, server.server),
        el("ul", {}, ...server.tools.map((tool) => el("li", {}, tool))),
      ),
    ),
  );
}

function choices<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
): ViewNode[] {
  return review.availability.choices.map((choice) =>
    actionForm(
      RECIPIENT_CHOICE_ACTION,
      { reviewId: review.reviewId, choice },
      el(
        "button",
        { type: "submit" },
        choice === "load-all"
          ? "Load all items"
          : choice === "load-rest"
            ? "Load remaining items"
            : "Cancel import",
      ),
    ),
  );
}

function buildView<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  groups: RecipientUnavailableGroup[],
  selectedReason: UnavailableReason | null,
  announcement?: string,
): PickerView {
  if (selectedReason === null) {
    const full = recipientChoiceView(review, { notice: announcement });
    return announcement === undefined ? full : { ...full, announcement };
  }
  const group = groups.find((candidate) => candidate.reason === selectedReason);
  if (group === undefined) {
    return buildView(review, groups, groups[0]?.reason ?? null, announcement);
  }
  const currentIndex = reasonOrder.indexOf(selectedReason);
  const later = groups.find(
    (candidate) => reasonOrder.indexOf(candidate.reason) > currentIndex,
  );
  const earlier = [...groups]
    .reverse()
    .find((candidate) => reasonOrder.indexOf(candidate.reason) < currentIndex);
  const body: ViewNode[] = [
    el("h2", {}, `${review.beltName} (${review.beltVersion})`),
    el(
      "p",
      {},
      announcement ??
        "Review unavailable items by reason. No items have been loaded.",
    ),
    el("p", {}, `Current availability review: ${review.reviewId}`),
    el(
      "section",
      {},
      el("h3", {}, reasonNames[group.reason]),
      renderGroup(group),
    ),
  ];
  if (earlier !== undefined) {
    body.push(
      actionForm(
        "recipient-recovery-by-reason",
        { reviewId: review.reviewId, reason: earlier.reason },
        el(
          "button",
          { type: "submit" },
          `Previous: ${reasonNames[earlier.reason]}`,
        ),
      ),
    );
  }
  if (later !== undefined) {
    body.push(
      actionForm(
        "recipient-recovery-by-reason",
        { reviewId: review.reviewId, reason: later.reason },
        el("button", { type: "submit" }, `Next: ${reasonNames[later.reason]}`),
      ),
    );
  }
  body.push(
    actionForm(
      "recipient-recovery-by-reason",
      { reviewId: review.reviewId, reason: "full-review" },
      el("button", { type: "submit" }, "Full availability review"),
    ),
  );
  body.push(...choices(review));
  return {
    title: "Review unavailable items by reason",
    body,
    announcement:
      announcement ??
      `${groups.length} unavailable reason groups. Reviewing ${reasonNames[group.reason]}.`,
  };
}

/** Start at a selected reason, or the first currently unavailable reason. */
export function recipientRecoveryByReasonView<
  T extends LoadableItem = BeltItem,
>(
  review: RecipientChoiceReview<T>,
  selectedReason?: UnavailableReason,
): RecipientRecoveryByReason<T> {
  const groups = groupRecipientUnavailableReasons(
    review.availability,
  ).unavailable;
  const selected = groups.some((group) => group.reason === selectedReason)
    ? selectedReason!
    : (groups[0]?.reason ?? null);
  return {
    review,
    selectedReason: selected,
    groups,
    diff: null,
    view: buildView(review, groups, selected),
  };
}

/** Move navigation to a refreshed review and announce recovered items. */
export function refreshRecipientRecoveryByReason<
  T extends LoadableItem = BeltItem,
>(
  previous: RecipientRecoveryByReason<T>,
  current: RecipientChoiceReview<T>,
): RecipientRecoveryByReason<T> {
  const diff = diffRecipientAvailability(previous.review, current);
  const groups = groupRecipientUnavailableReasons(
    current.availability,
  ).unavailable;
  const remains = groups.some(
    (group) => group.reason === previous.selectedReason,
  );
  const selectedReason = remains
    ? previous.selectedReason
    : (groups[0]?.reason ?? null);
  const returned = diff.returned.map((item) => item.label);
  const recoveryText =
    returned.length === 0
      ? "No unavailable items returned."
      : `Returned items: ${returned.join(", ")}.`;
  const nextText =
    selectedReason === null
      ? "All remaining groups cleared; showing the full availability review."
      : remains
        ? `Continue reviewing ${reasonNames[selectedReason]}.`
        : `Moving to ${reasonNames[selectedReason]}.`;
  const announcement = `${recoveryText} ${nextText}`;
  return {
    review: current,
    selectedReason,
    groups,
    diff,
    view: buildView(current, groups, selectedReason, announcement),
  };
}

/** Select another reason only when the submitted review is still current. */
export function selectRecipientRecoveryReason<T extends LoadableItem>(
  navigation: RecipientRecoveryByReason<T>,
  reviewId: string,
  reason: UnavailableReason | "full-review",
): RecipientRecoveryByReason<T> {
  if (reviewId !== navigation.review.reviewId) return navigation;
  const selectedReason =
    reason === "full-review" ||
    !navigation.groups.some((group) => group.reason === reason)
      ? null
      : reason;
  return {
    ...navigation,
    selectedReason,
    view: buildView(navigation.review, navigation.groups, selectedReason),
  };
}
