/** Summarize unavailable recipient items that share one exact access blocker. */

import type { BeltItem } from "../../core/src/belt-reader.ts";
import type {
  LoadableItem,
  UnavailableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import {
  diffRecipientAvailability,
  type RecipientAvailabilityDiff,
} from "./recipient-availability-diff.ts";
import {
  recipientChoiceView,
  type RecipientChoiceReview,
} from "./recipient-choice-screen.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type RecipientSharedBlocker = {
  kind: "repository" | "server";
  key: string;
  reason: UnavailableReason;
  certainty: "confirmed" | "incomplete";
  items: UnavailableItem<LoadableItem>[];
  potentialCount: number;
};

export type RecipientSharedBlockerRecovery<T extends LoadableItem = BeltItem> =
  {
    review: RecipientChoiceReview<T>;
    groups: RecipientSharedBlocker[];
    diff: RecipientAvailabilityDiff<T> | null;
    view: PickerView;
  };

const reasonNames: Record<UnavailableReason, string> = {
  "repo-no-access": "Repository access unavailable",
  "repo-not-checked": "Repository access could not be checked",
  "server-without-address": "Local server not present and has no address",
  "server-presence-not-checked": "Local server presence could not be checked",
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function getBlocker(entry: UnavailableItem<LoadableItem>): {
  kind: "repository" | "server";
  key: string;
  certainty: "confirmed" | "incomplete";
} {
  if (entry.item.kind === "skill") {
    return {
      kind: "repository",
      key: entry.item.repo,
      certainty: entry.reason === "repo-no-access" ? "confirmed" : "incomplete",
    };
  }
  return {
    kind: "server",
    key: entry.item.server,
    certainty:
      entry.reason === "server-without-address" ? "confirmed" : "incomplete",
  };
}

function countPotential(
  items: readonly UnavailableItem<LoadableItem>[],
): number {
  return items.reduce(
    (count, entry) =>
      count + (entry.item.kind === "skill" ? 1 : entry.tools.length),
    0,
  );
}

function groupBlockers<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
): RecipientSharedBlocker[] {
  const groups = new Map<string, RecipientSharedBlocker>();
  for (const entry of review.availability.unavailable) {
    const blocker = getBlocker(entry as UnavailableItem<LoadableItem>);
    const id = JSON.stringify([blocker.kind, blocker.key, entry.reason]);
    let group = groups.get(id);
    if (group === undefined) {
      group = {
        ...blocker,
        reason: entry.reason,
        items: [],
        potentialCount: 0,
      };
      groups.set(id, group);
    }
    group.items.push(entry as UnavailableItem<LoadableItem>);
    group.potentialCount = countPotential(group.items);
  }
  return [...groups.values()];
}

function renderBlocker(group: RecipientSharedBlocker): ViewNode {
  const items = group.items.map((entry) => {
    if (entry.item.kind === "skill") {
      return el(
        "li",
        {},
        el("strong", {}, cleanText(entry.item.name)),
        el(
          "p",
          {},
          `Folder: ${cleanText(entry.item.repo)}/${cleanText(entry.item.path)}`,
        ),
        el("p", {}, `Reason: ${reasonNames[entry.reason]}`),
        el("p", {}, cleanText(entry.message)),
      );
    }
    return el(
      "li",
      {},
      el("strong", {}, cleanText(entry.item.server)),
      el(
        "p",
        {},
        `Tools: ${entry.tools.map(cleanText).join(", ") || "None listed"}`,
      ),
      el("p", {}, `Reason: ${reasonNames[entry.reason]}`),
      el("p", {}, cleanText(entry.message)),
    );
  });
  const noun = group.kind === "repository" ? "skill" : "tool";
  return el(
    "li",
    {},
    el("h4", {}, cleanText(group.key)),
    el(
      "p",
      {},
      `${group.potentialCount} potential ${group.potentialCount === 1 ? noun : `${noun}s`} recovered`,
    ),
    el(
      "p",
      {},
      group.certainty === "confirmed"
        ? "Confirmed unavailable"
        : "Check incomplete",
    ),
    el("p", {}, `Shared reason: ${reasonNames[group.reason]}`),
    el("ul", {}, ...items),
  );
}

function buildView<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  groups: RecipientSharedBlocker[],
  announcement?: string,
): PickerView {
  const base = recipientChoiceView(review, { notice: announcement });
  const body = [...base.body];
  body.splice(
    2,
    0,
    el(
      "section",
      {},
      el("h3", {}, `Shared blockers (${groups.length})`),
      groups.length
        ? el("ul", {}, ...groups.map(renderBlocker))
        : el("p", {}, "No shared blockers remain."),
    ),
  );
  return {
    ...base,
    body,
    announcement:
      announcement ??
      `${groups.length} shared blocker groups. Availability and choices reflect the current review.`,
  };
}

/** Build a read-only grouped summary over the supplied current review. */
export function recipientSharedBlockerRecoveryView<
  T extends LoadableItem = BeltItem,
>(review: RecipientChoiceReview<T>): RecipientSharedBlockerRecovery<T> {
  const groups = groupBlockers(review);
  return { review, groups, diff: null, view: buildView(review, groups) };
}

/** Rebuild blocker groups and availability reconciliation from the latest review. */
export function refreshRecipientSharedBlockerRecovery<
  T extends LoadableItem = BeltItem,
>(
  previous: RecipientSharedBlockerRecovery<T>,
  current: RecipientChoiceReview<T>,
): RecipientSharedBlockerRecovery<T> {
  const diff = diffRecipientAvailability(previous.review, current);
  const groups = groupBlockers(current);
  const returned = diff.returned.map((item) => item.label);
  const announcement = returned.length
    ? `Returned items: ${returned.join(", ")}. ${groups.length} shared blocker groups remain in the current review.`
    : `No unavailable items returned. ${groups.length} shared blocker groups remain in the current review.`;
  return {
    review: current,
    groups,
    diff,
    view: buildView(current, groups, announcement),
  };
}
