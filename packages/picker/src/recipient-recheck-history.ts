/**
 * Compose pairwise recipient availability diffs across repeated checks of the
 * same belt revision so a recipient can compare the initial and latest review
 * while deciding whether to keep remaining items. Never checks real access,
 * never loads items, never applies a prior continue choice, and resets when
 * the belt revision changes.
 */

import type { BeltItem } from "../../core/src/belt-reader.ts";
import type {
  LoadableItem,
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
  diffRecipientAvailability,
  type ChangedReasonChange,
  type RecipientAvailabilityDiff,
  type RecipientAvailabilityIdentity,
} from "./recipient-availability-diff.ts";
import {
  readRecipientChoice,
  recipientChoiceView,
  type RecipientChoiceActionResult,
  type RecipientChoiceReview,
  type RecipientChoiceScreenOptions,
} from "./recipient-choice-screen.ts";

export type RecipientRecheckHistory<T extends LoadableItem = BeltItem> = {
  beltName: string;
  beltVersion: string;
  reviews: RecipientChoiceReview<T>[];
};

export type UnavailableHistoryItem<T extends LoadableItem = BeltItem> = {
  item: T;
  label: string;
  identity: RecipientAvailabilityIdentity;
  tools: string[];
  currentReason: UnavailableReason;
  currentReasonLabel: string;
  currentMessage: string;
  initialReason: UnavailableReason | null;
  initialReasonLabel: string | null;
  initialMessage: string | null;
  reasonChanged: boolean;
  returnedCount: number;
  failedCount: number;
  returnedAtReviews: number[];
  failedAtReviews: number[];
};

export type ReturnedHistoryItem<T extends LoadableItem = BeltItem> = {
  item: T;
  label: string;
  identity: RecipientAvailabilityIdentity;
  tools: string[];
  initialReason: UnavailableReason;
  initialReasonLabel: string;
  initialMessage: string;
};

export type RecipientRecheckHistorySummary<T extends LoadableItem = BeltItem> =
  {
    beltName: string;
    beltVersion: string;
    reviewCount: number;
    initialReviewId: string;
    latestReviewId: string;
    reset: boolean;
    overallDiff: RecipientAvailabilityDiff<T>;
    stepDiffs: RecipientAvailabilityDiff<T>[];
    hasChanges: boolean;
    allUnavailable: boolean;
    recoveredAndFailedAgain: UnavailableHistoryItem<T>[];
    stayedUnavailable: UnavailableHistoryItem<T>[];
    newlyUnavailable: UnavailableHistoryItem<T>[];
    recovered: ReturnedHistoryItem<T>[];
    changedReasonsSinceInitial: ChangedReasonChange<T>[];
  };

export type RecordRecipientRecheckResult<T extends LoadableItem = BeltItem> = {
  history: RecipientRecheckHistory<T>;
  summary: RecipientRecheckHistorySummary<T>;
  reset: boolean;
};

export type RecipientRecheckHistoryViewOptions =
  RecipientChoiceScreenOptions & {
    reset?: boolean;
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

function indexFingerprints<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  label: string,
): Map<string, string> {
  const index = new Map<string, string>();
  const add = (item: T): void => {
    const key = itemIdentityKey(item);
    if (index.has(key)) {
      throw new RangeError(
        `Duplicate item identity in ${label} availability review: ${key}`,
      );
    }
    index.set(key, itemFingerprint(item));
  };

  for (const item of review.availability.available) {
    add(item);
  }
  for (const entry of review.availability.unavailable) {
    add(entry.item);
  }
  return index;
}

function isSameBeltRevision<T extends LoadableItem>(
  existing: RecipientChoiceReview<T>,
  candidate: RecipientChoiceReview<T>,
): boolean {
  if (
    existing.beltName !== candidate.beltName ||
    existing.beltVersion !== candidate.beltVersion
  ) {
    return false;
  }

  const existingIndex = indexFingerprints(existing, "previous");
  const candidateIndex = indexFingerprints(candidate, "current");
  if (existingIndex.size !== candidateIndex.size) {
    return false;
  }
  for (const [key, fingerprint] of existingIndex) {
    if (candidateIndex.get(key) !== fingerprint) {
      return false;
    }
  }
  return true;
}

function indexUnavailable<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
): Map<string, UnavailableItem<T>> {
  const map = new Map<string, UnavailableItem<T>>();
  for (const entry of review.availability.unavailable) {
    map.set(itemIdentityKey(entry.item), entry);
  }
  return map;
}

function countPhrase(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * Start a new recheck history anchored at the initial availability review.
 */
export function createRecipientRecheckHistory<
  T extends LoadableItem = BeltItem,
>(initial: RecipientChoiceReview<T>): RecipientRecheckHistory<T> {
  indexFingerprints(initial, "initial");
  return {
    beltName: initial.beltName,
    beltVersion: initial.beltVersion,
    reviews: [initial],
  };
}

/**
 * Summarize a recheck history by composing pairwise diffs from
 * diffRecipientAvailability across consecutive checks and between the initial
 * and latest review of the same belt revision.
 */
export function summarizeRecipientRecheckHistory<
  T extends LoadableItem = BeltItem,
>(
  history: RecipientRecheckHistory<T>,
  options?: { reset?: boolean },
): RecipientRecheckHistorySummary<T> {
  if (history.reviews.length === 0) {
    throw new RangeError("Recheck history must contain at least one review.");
  }

  const initial = history.reviews[0];
  const latest = history.reviews[history.reviews.length - 1];
  const overallDiff = diffRecipientAvailability(initial, latest);

  const stepDiffs: RecipientAvailabilityDiff<T>[] = [];
  const returnedAtReviews = new Map<string, number[]>();
  const failedAtReviews = new Map<string, number[]>();

  for (let i = 1; i < history.reviews.length; i += 1) {
    const step = diffRecipientAvailability(
      history.reviews[i - 1],
      history.reviews[i],
    );
    stepDiffs.push(step);
    const reviewNumber = i + 1;

    for (const change of step.returned) {
      const key = itemIdentityKey(change.item);
      const list = returnedAtReviews.get(key) ?? [];
      list.push(reviewNumber);
      returnedAtReviews.set(key, list);
    }
    for (const change of step.newlyUnavailable) {
      const key = itemIdentityKey(change.item);
      const list = failedAtReviews.get(key) ?? [];
      list.push(reviewNumber);
      failedAtReviews.set(key, list);
    }
  }

  const initialUnavailable = indexUnavailable(initial);
  const recoveredAndFailedAgain: UnavailableHistoryItem<T>[] = [];
  const stayedUnavailable: UnavailableHistoryItem<T>[] = [];
  const newlyUnavailable: UnavailableHistoryItem<T>[] = [];

  for (const entry of latest.availability.unavailable) {
    const key = itemIdentityKey(entry.item);
    const initialEntry = initialUnavailable.get(key);
    const returns = returnedAtReviews.get(key) ?? [];
    const failures = failedAtReviews.get(key) ?? [];
    const lastReturn = returns.length > 0 ? returns[returns.length - 1] : 0;
    const lastFailure = failures.length > 0 ? failures[failures.length - 1] : 0;

    const record: UnavailableHistoryItem<T> = {
      item: entry.item,
      label: entry.label,
      identity: buildIdentity(entry.item),
      tools: [...entry.tools],
      currentReason: entry.reason,
      currentReasonLabel: reasonLabel(entry.reason),
      currentMessage: entry.message,
      initialReason: initialEntry ? initialEntry.reason : null,
      initialReasonLabel: initialEntry
        ? reasonLabel(initialEntry.reason)
        : null,
      initialMessage: initialEntry ? initialEntry.message : null,
      reasonChanged:
        initialEntry !== undefined &&
        (initialEntry.reason !== entry.reason ||
          initialEntry.message !== entry.message),
      returnedCount: returns.length,
      failedCount: failures.length,
      returnedAtReviews: [...returns],
      failedAtReviews: [...failures],
    };

    if (returns.length > 0 && lastFailure > lastReturn) {
      recoveredAndFailedAgain.push(record);
    } else if (initialEntry !== undefined) {
      stayedUnavailable.push(record);
    } else {
      newlyUnavailable.push(record);
    }
  }

  const recovered: ReturnedHistoryItem<T>[] = overallDiff.returned.map(
    (change) => ({
      item: change.item,
      label: change.label,
      identity: change.identity,
      tools: [...change.tools],
      initialReason: change.previousReason,
      initialReasonLabel: change.previousReasonLabel,
      initialMessage: change.previousMessage,
    }),
  );

  const hasChanges =
    overallDiff.hasChanges ||
    recoveredAndFailedAgain.length > 0 ||
    stepDiffs.some((step) => step.hasChanges);

  return {
    beltName: latest.beltName,
    beltVersion: latest.beltVersion,
    reviewCount: history.reviews.length,
    initialReviewId: initial.reviewId,
    latestReviewId: latest.reviewId,
    reset: options?.reset === true,
    overallDiff,
    stepDiffs,
    hasChanges,
    allUnavailable: latest.availability.available.length === 0,
    recoveredAndFailedAgain,
    stayedUnavailable,
    newlyUnavailable,
    recovered,
    changedReasonsSinceInitial: overallDiff.changedReasons,
  };
}

/**
 * Append a new review to an existing history for the same belt revision, or
 * reset the comparison when the belt name, version, item set, or any item
 * fingerprint changes.
 */
export function recordRecipientRecheck<T extends LoadableItem = BeltItem>(
  history: RecipientRecheckHistory<T> | null | undefined,
  latest: RecipientChoiceReview<T>,
): RecordRecipientRecheckResult<T> {
  indexFingerprints(latest, "latest");

  if (
    history === null ||
    history === undefined ||
    history.reviews.length === 0 ||
    !isSameBeltRevision(history.reviews[0], latest)
  ) {
    const nextHistory = createRecipientRecheckHistory(latest);
    const reset =
      history !== null && history !== undefined && history.reviews.length > 0;
    return {
      history: nextHistory,
      summary: summarizeRecipientRecheckHistory(nextHistory, { reset }),
      reset,
    };
  }

  const nextHistory: RecipientRecheckHistory<T> = {
    beltName: latest.beltName,
    beltVersion: latest.beltVersion,
    reviews: [...history.reviews, latest],
  };

  return {
    history: nextHistory,
    summary: summarizeRecipientRecheckHistory(nextHistory, { reset: false }),
    reset: false,
  };
}

function renderIdentityDetails(
  identity: RecipientAvailabilityIdentity,
  tools: readonly string[],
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
  const affectedTools = tools.length > 0 ? tools : identity.tools;
  const nodes: ViewNode[] = [
    el("dt", {}, "Kind"),
    el("dd", {}, "tool"),
    el("dt", {}, "Server"),
    el("dd", {}, cleanText(identity.server)),
  ];
  if (affectedTools.length > 0) {
    nodes.push(
      el("dt", {}, "Affected tools"),
      el(
        "dd",
        {},
        el(
          "ul",
          {},
          ...affectedTools.map((tool) => el("li", {}, cleanText(tool))),
        ),
      ),
    );
  }
  return nodes;
}

function renderUnavailableItem<T extends LoadableItem>(
  entry: UnavailableHistoryItem<T>,
  options: { includeTransitionHistory: boolean },
): ViewNode {
  const details: ViewNode[] = [
    ...renderIdentityDetails(entry.identity, entry.tools),
    el("dt", {}, "Current reason"),
    el("dd", {}, entry.currentReasonLabel),
    el("dt", {}, "Current explanation"),
    el("dd", {}, cleanText(entry.currentMessage)),
  ];

  if (entry.reasonChanged && entry.initialReasonLabel !== null) {
    details.push(
      el("dt", {}, "Initial reason"),
      el("dd", {}, entry.initialReasonLabel),
    );
    if (entry.initialMessage !== null) {
      details.push(
        el("dt", {}, "Initial explanation"),
        el("dd", {}, cleanText(entry.initialMessage)),
      );
    }
  }

  if (options.includeTransitionHistory) {
    const parts: string[] = [];
    if (entry.returnedAtReviews.length > 0) {
      parts.push(`returned at check ${entry.returnedAtReviews.join(", ")}`);
    }
    if (entry.failedAtReviews.length > 0) {
      parts.push(`failed again at check ${entry.failedAtReviews.join(", ")}`);
    }
    if (parts.length > 0) {
      details.push(el("dt", {}, "History"), el("dd", {}, parts.join("; ")));
    }
  }

  return el(
    "li",
    {},
    el("strong", {}, cleanText(entry.label)),
    el("dl", {}, ...details),
  );
}

function renderRecoveredItem<T extends LoadableItem>(
  entry: ReturnedHistoryItem<T>,
): ViewNode {
  return el(
    "li",
    {},
    el("strong", {}, cleanText(entry.label)),
    el(
      "dl",
      {},
      ...renderIdentityDetails(entry.identity, entry.tools),
      el("dt", {}, "Initial reason"),
      el("dd", {}, entry.initialReasonLabel),
      el("dt", {}, "Initial explanation"),
      el("dd", {}, cleanText(entry.initialMessage)),
    ),
  );
}

function summarizeAnnouncement<T extends LoadableItem>(
  summary: RecipientRecheckHistorySummary<T>,
): string {
  const parts: string[] = [];
  if (summary.reset) {
    parts.push(
      "Belt revision changed; comparison was reset to the latest review.",
    );
  }
  if (summary.recoveredAndFailedAgain.length > 0) {
    parts.push(
      `${countPhrase(summary.recoveredAndFailedAgain.length, "item", "items")} came back and failed again`,
    );
  }
  if (summary.stayedUnavailable.length > 0) {
    parts.push(
      `${countPhrase(summary.stayedUnavailable.length, "item", "items")} stayed unavailable throughout`,
    );
  }
  if (summary.newlyUnavailable.length > 0) {
    parts.push(
      `${countPhrase(summary.newlyUnavailable.length, "item", "items")} became unavailable`,
    );
  }
  if (summary.recovered.length > 0) {
    parts.push(
      `${countPhrase(summary.recovered.length, "item", "items")} recovered`,
    );
  }
  if (summary.changedReasonsSinceInitial.length > 0) {
    parts.push(
      `${countPhrase(summary.changedReasonsSinceInitial.length, "unavailable item", "unavailable items")} changed reason`,
    );
  }

  if (parts.length === 0) {
    return `Availability history (${countPhrase(summary.reviewCount, "check", "checks")}): no changes since the initial review.`;
  }
  return `Availability history (${countPhrase(summary.reviewCount, "check", "checks")}): ${parts.join("; ")}.`;
}

function renderHistorySection<T extends LoadableItem>(
  summary: RecipientRecheckHistorySummary<T>,
): ViewNode {
  const children: ViewNode[] = [
    el("h3", {}, "Availability history (initial to latest)"),
  ];

  if (summary.reset) {
    children.push(
      el(
        "p",
        {},
        "The belt revision changed. Comparison was reset to start from this review.",
      ),
    );
  }

  children.push(
    el(
      "p",
      {},
      `Comparing initial review to latest review (${countPhrase(summary.reviewCount, "check", "checks")} of ${cleanText(summary.beltName)} ${cleanText(summary.beltVersion)}).`,
    ),
  );

  if (
    !summary.hasChanges &&
    summary.recoveredAndFailedAgain.length === 0 &&
    summary.stayedUnavailable.length === 0 &&
    summary.newlyUnavailable.length === 0 &&
    summary.recovered.length === 0
  ) {
    children.push(
      el(
        "p",
        {},
        "No items changed availability or reason across these checks.",
      ),
    );
    return el("section", {}, ...children);
  }

  if (summary.recoveredAndFailedAgain.length > 0) {
    children.push(
      el(
        "section",
        {},
        el(
          "h4",
          {},
          `Came back and failed again (${summary.recoveredAndFailedAgain.length})`,
        ),
        el(
          "ul",
          {},
          ...summary.recoveredAndFailedAgain.map((entry) =>
            renderUnavailableItem(entry, { includeTransitionHistory: true }),
          ),
        ),
      ),
    );
  }

  if (summary.stayedUnavailable.length > 0) {
    children.push(
      el(
        "section",
        {},
        el(
          "h4",
          {},
          `Stayed unavailable throughout (${summary.stayedUnavailable.length})`,
        ),
        el(
          "ul",
          {},
          ...summary.stayedUnavailable.map((entry) =>
            renderUnavailableItem(entry, { includeTransitionHistory: false }),
          ),
        ),
      ),
    );
  }

  if (summary.newlyUnavailable.length > 0) {
    children.push(
      el(
        "section",
        {},
        el(
          "h4",
          {},
          `Newly unavailable since initial review (${summary.newlyUnavailable.length})`,
        ),
        el(
          "ul",
          {},
          ...summary.newlyUnavailable.map((entry) =>
            renderUnavailableItem(entry, { includeTransitionHistory: false }),
          ),
        ),
      ),
    );
  }

  if (summary.recovered.length > 0) {
    children.push(
      el(
        "section",
        {},
        el(
          "h4",
          {},
          `Recovered since initial review (${summary.recovered.length})`,
        ),
        el("ul", {}, ...summary.recovered.map(renderRecoveredItem)),
      ),
    );
  }

  return el("section", {}, ...children);
}

/**
 * Render a PickerView composing the initial-to-latest availability history
 * above the latest review's authoritative choice screen so a fresh decision is
 * always required against the latest reviewId.
 */
export function recipientRecheckHistoryView<T extends LoadableItem = BeltItem>(
  history: RecipientRecheckHistory<T>,
  options?: RecipientRecheckHistoryViewOptions,
): PickerView {
  const summary = summarizeRecipientRecheckHistory(history, {
    reset: options?.reset,
  });
  const latest = history.reviews[history.reviews.length - 1];
  const latestView = recipientChoiceView(latest, options);
  const historyAnnouncement = summarizeAnnouncement(summary);
  const announcement =
    latestView.announcement === null
      ? historyAnnouncement
      : `${historyAnnouncement} ${latestView.announcement}`;

  return {
    title: latestView.title,
    body: [renderHistorySection(summary), ...latestView.body],
    announcement,
  };
}

/**
 * Validate a submitted recipient decision strictly against the latest review
 * in the history. Stale review IDs from earlier checks are rejected with no
 * items returned.
 */
export function submitRecipientRecheckHistoryChoice<
  T extends LoadableItem = BeltItem,
>(
  values: ActionValues,
  history: RecipientRecheckHistory<T>,
  options?: RecipientRecheckHistoryViewOptions,
): RecipientChoiceActionResult<T> {
  if (history.reviews.length === 0) {
    throw new RangeError("Recheck history must contain at least one review.");
  }

  const latest = history.reviews[history.reviews.length - 1];
  const result = readRecipientChoice(values, latest, options);
  if (result.status === "continue") {
    return result;
  }

  return {
    ...result,
    view: recipientRecheckHistoryView(history, {
      ...options,
      notice: result.message,
    }),
  };
}
