/**
 * Explain what changed when recheckRecipientChoice returns a refreshed
 * recipient availability review. Compares exact skill folder and server
 * identities from the same belt, never loads items, never applies a prior
 * continue choice after a refresh, and preserves the latest complete choice
 * screen and its cancel option.
 */

import type { BeltItem } from "../../core/src/belt-reader.ts";
import type {
  LoadableItem,
  RecipientFacts,
  UnavailableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  recipientChoiceView,
  type RecipientChoiceActionResult,
  type RecipientChoiceReview,
  type RecipientChoiceScreenOptions,
} from "./recipient-choice-screen.ts";
import {
  recheckRecipientChoice,
  type RecipientBeltPreview,
} from "./recipient-recheck.ts";

export type RecipientAvailabilityIdentity =
  | {
      kind: "skill";
      name: string;
      repo: string;
      path: string;
    }
  | {
      kind: "tool";
      server: string;
      tools: string[];
    };

export type NewlyUnavailableChange<T extends LoadableItem = BeltItem> = {
  item: T;
  label: string;
  identity: RecipientAvailabilityIdentity;
  tools: string[];
  reason: UnavailableReason;
  reasonLabel: string;
  message: string;
};

export type ReturnedItemChange<T extends LoadableItem = BeltItem> = {
  item: T;
  label: string;
  identity: RecipientAvailabilityIdentity;
  tools: string[];
  previousReason: UnavailableReason;
  previousReasonLabel: string;
  previousMessage: string;
};

export type ChangedReasonChange<T extends LoadableItem = BeltItem> = {
  item: T;
  label: string;
  identity: RecipientAvailabilityIdentity;
  tools: string[];
  previousReason: UnavailableReason;
  previousReasonLabel: string;
  previousMessage: string;
  currentReason: UnavailableReason;
  currentReasonLabel: string;
  currentMessage: string;
};

export type RecipientAvailabilityDiff<T extends LoadableItem = BeltItem> = {
  beltName: string;
  beltVersion: string;
  previousReviewId: string;
  currentReviewId: string;
  hasChanges: boolean;
  allUnavailable: boolean;
  newlyUnavailable: NewlyUnavailableChange<T>[];
  returned: ReturnedItemChange<T>[];
  changedReasons: ChangedReasonChange<T>[];
};

export type RecipientAvailabilityDiffRecheckResult =
  | RecipientChoiceActionResult<BeltItem>
  | {
      status: "refreshed";
      reason: "availability-changed";
      items: [];
      message: string;
      review: RecipientChoiceReview<BeltItem>;
      diff: RecipientAvailabilityDiff<BeltItem>;
      view: PickerView;
    };

type IndexedItem<T extends LoadableItem> =
  | {
      status: "available";
      item: T;
      fingerprint: string;
    }
  | {
      status: "unavailable";
      item: T;
      entry: UnavailableItem<T>;
      fingerprint: string;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function reasonLabel(reason: UnavailableReason): string {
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

function itemIdentityKey(item: LoadableItem): string {
  if (item.kind === "skill") {
    return JSON.stringify(["skill", item.repo, item.path]);
  }
  return JSON.stringify(["tool", item.server]);
}

function itemFingerprint(item: LoadableItem): string {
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

function buildIdentity(item: LoadableItem): RecipientAvailabilityIdentity {
  if (item.kind === "skill") {
    return {
      kind: "skill",
      name: item.name,
      repo: item.repo,
      path: item.path,
    };
  }
  return {
    kind: "tool",
    server: item.server,
    tools: item.tools.map((tool) => tool.name),
  };
}

function itemLabel(item: LoadableItem): string {
  return item.kind === "skill" ? item.name : item.server;
}

function indexReview<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  side: "previous" | "current",
): Map<string, IndexedItem<T>> {
  const index = new Map<string, IndexedItem<T>>();
  const add = (key: string, entry: IndexedItem<T>): void => {
    if (index.has(key)) {
      throw new RangeError(
        `Duplicate item identity in ${side} availability review: ${key}`,
      );
    }
    index.set(key, entry);
  };

  for (const item of review.availability.available) {
    add(itemIdentityKey(item), {
      status: "available",
      item,
      fingerprint: itemFingerprint(item),
    });
  }
  for (const entry of review.availability.unavailable) {
    add(itemIdentityKey(entry.item), {
      status: "unavailable",
      item: entry.item,
      entry,
      fingerprint: itemFingerprint(entry.item),
    });
  }

  return index;
}

function countPhrase(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * Compare two recipient availability reviews from the same belt using exact
 * skill folder (repo + path) and server identities. Throws if the reviews come
 * from different belts or contain mismatched or duplicate item identities.
 */
export function diffRecipientAvailability<T extends LoadableItem = BeltItem>(
  previous: RecipientChoiceReview<T>,
  current: RecipientChoiceReview<T>,
): RecipientAvailabilityDiff<T> {
  if (
    previous.beltName !== current.beltName ||
    previous.beltVersion !== current.beltVersion
  ) {
    throw new RangeError(
      "Cannot compare availability reviews from different belts.",
    );
  }

  const previousIndex = indexReview(previous, "previous");
  const currentIndex = indexReview(current, "current");

  if (previousIndex.size !== currentIndex.size) {
    throw new RangeError(
      "Cannot compare availability reviews with different item sets.",
    );
  }
  for (const [key, prev] of previousIndex) {
    const curr = currentIndex.get(key);
    if (curr === undefined || curr.fingerprint !== prev.fingerprint) {
      throw new RangeError(
        `Cannot compare availability reviews with mismatched item identity: ${key}`,
      );
    }
  }

  const newlyUnavailable: NewlyUnavailableChange<T>[] = [];
  const returned: ReturnedItemChange<T>[] = [];
  const changedReasons: ChangedReasonChange<T>[] = [];

  for (const entry of current.availability.unavailable) {
    const key = itemIdentityKey(entry.item);
    const prev = previousIndex.get(key);
    if (prev === undefined) continue;

    if (prev.status === "available") {
      newlyUnavailable.push({
        item: entry.item,
        label: entry.label,
        identity: buildIdentity(entry.item),
        tools: [...entry.tools],
        reason: entry.reason,
        reasonLabel: reasonLabel(entry.reason),
        message: entry.message,
      });
    } else if (
      prev.entry.reason !== entry.reason ||
      prev.entry.message !== entry.message
    ) {
      changedReasons.push({
        item: entry.item,
        label: entry.label,
        identity: buildIdentity(entry.item),
        tools: [...entry.tools],
        previousReason: prev.entry.reason,
        previousReasonLabel: reasonLabel(prev.entry.reason),
        previousMessage: prev.entry.message,
        currentReason: entry.reason,
        currentReasonLabel: reasonLabel(entry.reason),
        currentMessage: entry.message,
      });
    }
  }

  for (const item of current.availability.available) {
    const key = itemIdentityKey(item);
    const prev = previousIndex.get(key);
    if (prev === undefined || prev.status !== "unavailable") continue;

    returned.push({
      item,
      label: itemLabel(item),
      identity: buildIdentity(item),
      tools:
        prev.entry.tools.length > 0
          ? [...prev.entry.tools]
          : item.kind === "tool"
            ? item.tools.map((tool) => tool.name)
            : [],
      previousReason: prev.entry.reason,
      previousReasonLabel: reasonLabel(prev.entry.reason),
      previousMessage: prev.entry.message,
    });
  }

  return {
    beltName: current.beltName,
    beltVersion: current.beltVersion,
    previousReviewId: previous.reviewId,
    currentReviewId: current.reviewId,
    hasChanges:
      newlyUnavailable.length > 0 ||
      returned.length > 0 ||
      changedReasons.length > 0,
    allUnavailable: current.availability.available.length === 0,
    newlyUnavailable,
    returned,
    changedReasons,
  };
}

function renderIdentityDetails(
  identity: RecipientAvailabilityIdentity,
): ViewNode[] {
  if (identity.kind === "skill") {
    return [
      el("dt", {}, "Kind"),
      el("dd", {}, "skill"),
      el("dt", {}, "Repository"),
      el("dd", {}, cleanText(identity.repo)),
      el("dt", {}, "Path"),
      el("dd", {}, cleanText(identity.path)),
    ];
  }
  const nodes: ViewNode[] = [
    el("dt", {}, "Kind"),
    el("dd", {}, "tool"),
    el("dt", {}, "Server"),
    el("dd", {}, cleanText(identity.server)),
  ];
  if (identity.tools.length > 0) {
    nodes.push(
      el("dt", {}, "Affected tools"),
      el(
        "dd",
        {},
        el(
          "ul",
          {},
          ...identity.tools.map((tool) => el("li", {}, cleanText(tool))),
        ),
      ),
    );
  }
  return nodes;
}

function renderNewlyUnavailable<T extends LoadableItem>(
  change: NewlyUnavailableChange<T>,
): ViewNode {
  return el(
    "li",
    {},
    el("strong", {}, cleanText(change.label)),
    el(
      "dl",
      {},
      ...renderIdentityDetails(change.identity),
      el("dt", {}, "Current reason"),
      el("dd", {}, change.reasonLabel),
      el("dt", {}, "Explanation"),
      el("dd", {}, cleanText(change.message)),
    ),
  );
}

function renderReturned<T extends LoadableItem>(
  change: ReturnedItemChange<T>,
): ViewNode {
  return el(
    "li",
    {},
    el("strong", {}, cleanText(change.label)),
    el(
      "dl",
      {},
      ...renderIdentityDetails(change.identity),
      el("dt", {}, "Previous reason"),
      el("dd", {}, change.previousReasonLabel),
    ),
  );
}

function renderChangedReason<T extends LoadableItem>(
  change: ChangedReasonChange<T>,
): ViewNode {
  return el(
    "li",
    {},
    el("strong", {}, cleanText(change.label)),
    el(
      "dl",
      {},
      ...renderIdentityDetails(change.identity),
      el("dt", {}, "Previous reason"),
      el("dd", {}, change.previousReasonLabel),
      el("dt", {}, "Previous explanation"),
      el("dd", {}, cleanText(change.previousMessage)),
      el("dt", {}, "Current reason"),
      el("dd", {}, change.currentReasonLabel),
      el("dt", {}, "Current explanation"),
      el("dd", {}, cleanText(change.currentMessage)),
    ),
  );
}

function summarizeDiff<T extends LoadableItem>(
  diff: RecipientAvailabilityDiff<T>,
): string {
  const parts: string[] = [];
  if (diff.newlyUnavailable.length > 0) {
    parts.push(
      `${countPhrase(diff.newlyUnavailable.length, "item", "items")} became unavailable`,
    );
  }
  if (diff.returned.length > 0) {
    parts.push(
      `${countPhrase(diff.returned.length, "item", "items")} returned`,
    );
  }
  if (diff.changedReasons.length > 0) {
    parts.push(
      `${countPhrase(diff.changedReasons.length, "unavailable item", "unavailable items")} changed reason`,
    );
  }
  if (parts.length === 0) {
    return "No item availability changes since the previous review.";
  }
  return `Availability changes: ${parts.join("; ")}.`;
}

function renderDiffSection<T extends LoadableItem>(
  diff: RecipientAvailabilityDiff<T>,
): ViewNode {
  const children: ViewNode[] = [
    el("h3", {}, "Changes since the previous review"),
  ];

  if (!diff.hasChanges) {
    children.push(
      el(
        "p",
        {},
        "No items changed availability or reason since the previous review.",
      ),
    );
    return el("section", {}, ...children);
  }

  if (diff.newlyUnavailable.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h4", {}, `Newly unavailable (${diff.newlyUnavailable.length})`),
        el("ul", {}, ...diff.newlyUnavailable.map(renderNewlyUnavailable)),
      ),
    );
  }

  if (diff.returned.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h4", {}, `Returned (${diff.returned.length})`),
        el("ul", {}, ...diff.returned.map(renderReturned)),
      ),
    );
  }

  if (diff.changedReasons.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h4", {}, `Reason changed (${diff.changedReasons.length})`),
        el("ul", {}, ...diff.changedReasons.map(renderChangedReason)),
      ),
    );
  }

  return el("section", {}, ...children);
}

/**
 * Render a PickerView that explains what changed between two availability
 * reviews from the same belt, then preserves the latest complete choice screen
 * (including all current items, current reviewId binding, and cancel option).
 */
export function recipientAvailabilityDiffView<
  T extends LoadableItem = BeltItem,
>(
  previous: RecipientChoiceReview<T>,
  current: RecipientChoiceReview<T>,
  options?: RecipientChoiceScreenOptions,
): PickerView {
  const diff = diffRecipientAvailability(previous, current);
  const latestView = recipientChoiceView(current, options);
  const diffSummary = summarizeDiff(diff);
  const announcement =
    latestView.announcement === null
      ? diffSummary
      : `${diffSummary} ${latestView.announcement}`;

  return {
    title: latestView.title,
    body: [renderDiffSection(diff), ...latestView.body],
    announcement,
  };
}

/**
 * Run recheckRecipientChoice and, when availability changed, attach the exact
 * availability diff and refreshed view explaining what changed while keeping
 * items empty so no prior continue choice is applied after a refresh.
 */
export function recheckRecipientChoiceWithDiff(
  values: ActionValues,
  shownReview: RecipientChoiceReview<BeltItem>,
  belt: RecipientBeltPreview,
  freshFacts: RecipientFacts,
  options?: RecipientChoiceScreenOptions,
): RecipientAvailabilityDiffRecheckResult {
  const result = recheckRecipientChoice(
    values,
    shownReview,
    belt,
    freshFacts,
    options,
  );
  if (
    result.status !== "refreshed" ||
    result.reason !== "availability-changed"
  ) {
    return result;
  }

  const diff = diffRecipientAvailability(shownReview, result.review);
  const view = recipientAvailabilityDiffView(shownReview, result.review, {
    notice: result.message,
  });

  return {
    status: "refreshed",
    reason: "availability-changed",
    items: [],
    message: result.message,
    review: result.review,
    diff,
    view,
  };
}
