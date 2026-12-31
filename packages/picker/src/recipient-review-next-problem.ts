/**
 * Step-through navigation for unavailable belt items during recipient review.
 * Composes recipientChoiceView and recipientAvailabilityDiffView so recipients
 * can move between unavailable items by actual skill pin or server and tool
 * identity without losing their place after an availability recheck.
 *
 * Uses only supplied availability reviews and emits no load or setup action.
 */

import type { BeltItem } from "../../core/src/belt-reader.ts";
import type {
  LoadableItem,
  UnavailableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  recipientChoiceView,
  type RecipientChoice,
  type RecipientChoiceReview,
  type RecipientChoiceScreenOptions,
} from "./recipient-choice-screen.ts";
import {
  diffRecipientAvailability,
  recipientAvailabilityDiffView,
  type RecipientAvailabilityDiff,
} from "./recipient-availability-diff.ts";

export const RECIPIENT_PREVIOUS_PROBLEM_ACTION =
  "recipient-review-previous-problem";
export const RECIPIENT_NEXT_PROBLEM_ACTION = "recipient-review-next-problem";

export type RecipientProblemToolPin = {
  readonly name: string;
  readonly fingerprint: string;
};

export type RecipientProblemIdentity =
  | {
      readonly kind: "skill";
      readonly name: string;
      readonly repo: string;
      readonly path: string;
      readonly commit: string;
    }
  | {
      readonly kind: "tool";
      readonly server: string;
      readonly tools: readonly RecipientProblemToolPin[];
    };

export type RecipientProblemEntry<T extends LoadableItem = BeltItem> = {
  readonly key: string;
  readonly index: number;
  readonly identity: RecipientProblemIdentity;
  readonly entry: UnavailableItem<T>;
};

export type RecipientReviewNextProblemStatus =
  | "initial"
  | "navigated"
  | "unchanged"
  | "stayed"
  | "reordered"
  | "reason-changed"
  | "cleared-next"
  | "cleared-all"
  | "newly-unavailable"
  | "stale-review"
  | "invalid-action"
  | "at-start"
  | "at-end";

export type RecipientReviewNextProblemState<T extends LoadableItem = BeltItem> =
  {
    readonly reviewId: string;
    readonly previousReviewId: string | null;
    readonly totalProblems: number;
    readonly currentIndex: number;
    readonly currentProblem: RecipientProblemEntry<T> | null;
    readonly clearedProblem: RecipientProblemIdentity | null;
    readonly hasPrevious: boolean;
    readonly hasNext: boolean;
    readonly choices: readonly RecipientChoice[];
    readonly status: RecipientReviewNextProblemStatus;
    readonly message: string;
    readonly diff: RecipientAvailabilityDiff<T> | null;
  };

export type RecipientReviewNextProblemResult<
  T extends LoadableItem = BeltItem,
> = {
  readonly status: RecipientReviewNextProblemStatus;
  readonly items: readonly [];
  readonly message: string;
  readonly state: RecipientReviewNextProblemState<T>;
  readonly view: PickerView;
};

export type RecipientReviewNextProblemController<
  T extends LoadableItem = BeltItem,
> = {
  state(): RecipientReviewNextProblemState<T>;
  view(options?: RecipientChoiceScreenOptions): PickerView;
  handle(
    values: ActionValues,
    options?: RecipientChoiceScreenOptions,
  ): RecipientReviewNextProblemResult<T>;
  recheck(
    nextReview: RecipientChoiceReview<T>,
    options?: RecipientChoiceScreenOptions,
  ): RecipientReviewNextProblemResult<T>;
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

function normalizedToolPins(
  tools: readonly RecipientProblemToolPin[],
): RecipientProblemToolPin[] {
  return tools
    .map((tool) => ({ name: tool.name, fingerprint: tool.fingerprint }))
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name) ||
        a.fingerprint.localeCompare(b.fingerprint),
    );
}

/**
 * Derive a stable identity key for an unavailable item using its actual skill
 * pin (repo, path, commit) or server and sorted tool pins (name, fingerprint).
 */
export function recipientProblemIdentityKey(item: LoadableItem): string {
  if (item.kind === "skill") {
    return JSON.stringify(["skill", item.repo, item.path, item.commit]);
  }
  const tools = normalizedToolPins(item.tools);
  return JSON.stringify([
    "tool",
    item.server,
    tools.map((tool) => [tool.name, tool.fingerprint]),
  ]);
}

function buildIdentity(item: LoadableItem): RecipientProblemIdentity {
  if (item.kind === "skill") {
    return {
      kind: "skill",
      name: item.name,
      repo: item.repo,
      path: item.path,
      commit: item.commit,
    };
  }
  return {
    kind: "tool",
    server: item.server,
    tools: normalizedToolPins(item.tools),
  };
}

function formatIdentitySummary(identity: RecipientProblemIdentity): string {
  if (identity.kind === "skill") {
    return `${cleanText(identity.name)} (${cleanText(identity.repo)}/${cleanText(identity.path)}@${cleanText(identity.commit)})`;
  }
  const toolNames = identity.tools.map((tool) => cleanText(tool.name));
  if (toolNames.length === 0) {
    return `server ${cleanText(identity.server)}`;
  }
  return `server ${cleanText(identity.server)} [tools: ${toolNames.join(", ")}]`;
}

function indexProblems<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
): RecipientProblemEntry<T>[] {
  return review.availability.unavailable.map((entry, index) => ({
    key: recipientProblemIdentityKey(entry.item),
    index,
    identity: buildIdentity(entry.item),
    entry,
  }));
}

function findNextRemainingProblem<T extends LoadableItem>(
  previousProblems: readonly RecipientProblemEntry<T>[],
  nextProblems: readonly RecipientProblemEntry<T>[],
  previousIndex: number,
): RecipientProblemEntry<T> | null {
  if (nextProblems.length === 0) return null;

  const nextByKey = new Map<string, RecipientProblemEntry<T>>();
  for (const problem of nextProblems) {
    nextByKey.set(problem.key, problem);
  }

  for (let i = previousIndex + 1; i < previousProblems.length; i += 1) {
    const candidate = previousProblems[i];
    if (candidate === undefined) continue;
    const match = nextByKey.get(candidate.key);
    if (match !== undefined) return match;
  }

  return nextProblems[0] ?? null;
}

function renderIdentityDetails(identity: RecipientProblemIdentity): ViewNode[] {
  if (identity.kind === "skill") {
    const pin = `${cleanText(identity.repo)}/${cleanText(identity.path)}@${cleanText(identity.commit)}`;
    return [
      el("dt", {}, "Kind"),
      el("dd", {}, "skill"),
      el("dt", {}, "Display name"),
      el("dd", {}, cleanText(identity.name)),
      el("dt", {}, "Repository"),
      el("dd", {}, cleanText(identity.repo)),
      el("dt", {}, "Path"),
      el("dd", {}, cleanText(identity.path)),
      el("dt", {}, "Commit"),
      el("dd", {}, el("code", {}, cleanText(identity.commit))),
      el("dt", {}, "Pin"),
      el("dd", {}, el("code", {}, pin)),
    ];
  }

  const nodes: ViewNode[] = [
    el("dt", {}, "Kind"),
    el("dd", {}, "tool"),
    el("dt", {}, "Server"),
    el("dd", {}, cleanText(identity.server)),
    el("dt", {}, "Tools"),
    el(
      "dd",
      {},
      identity.tools.length === 0
        ? "None listed."
        : el(
            "ul",
            {},
            ...identity.tools.map((tool) =>
              el(
                "li",
                {},
                el("strong", {}, cleanText(tool.name)),
                " ",
                el("code", {}, cleanText(tool.fingerprint)),
              ),
            ),
          ),
    ),
  ];
  return nodes;
}

function renderCurrentProblemSection<T extends LoadableItem>(
  state: RecipientReviewNextProblemState<T>,
): ViewNode {
  const children: ViewNode[] = [];
  const { currentProblem, totalProblems, currentIndex, reviewId } = state;

  if (currentProblem === null || totalProblems === 0) {
    children.push(
      el("h3", {}, "Current problem (0 remaining)"),
      el("p", {}, cleanText(state.message)),
    );
    return el(
      "section",
      { "aria-label": "Unavailable item step-through" },
      ...children,
    );
  }

  const positionText = `Problem ${currentIndex + 1} of ${totalProblems}`;
  children.push(
    el("h3", {}, `Current problem (${currentIndex + 1} of ${totalProblems})`),
    el("p", {}, positionText),
    el("p", {}, cleanText(state.message)),
    el(
      "dl",
      {},
      ...renderIdentityDetails(currentProblem.identity),
      el("dt", {}, "Reason"),
      el("dd", {}, reasonLabel(currentProblem.entry.reason)),
      el("dt", {}, "Explanation"),
      el("dd", {}, cleanText(currentProblem.entry.message)),
    ),
  );

  const navControls: ViewNode[] = [];
  if (state.hasPrevious) {
    navControls.push(
      actionForm(
        RECIPIENT_PREVIOUS_PROBLEM_ACTION,
        { reviewId },
        el("button", { type: "submit" }, "Previous problem"),
      ),
    );
  }
  if (state.hasNext) {
    navControls.push(
      actionForm(
        RECIPIENT_NEXT_PROBLEM_ACTION,
        { reviewId },
        el("button", { type: "submit" }, "Next problem"),
      ),
    );
  }
  if (navControls.length > 0) {
    children.push(
      el("div", { "aria-label": "Problem navigation" }, ...navControls),
    );
  }

  return el(
    "section",
    { "aria-label": "Unavailable item step-through" },
    ...children,
  );
}

/**
 * Create a local step-through controller over unavailable items from an
 * injected recipient availability review.
 */
export function createRecipientReviewNextProblem<
  T extends LoadableItem = BeltItem,
>(
  initialReview: RecipientChoiceReview<T>,
): RecipientReviewNextProblemController<T> {
  let previousReview: RecipientChoiceReview<T> | null = null;
  let currentReview: RecipientChoiceReview<T> = initialReview;
  let problems = indexProblems(currentReview);
  let currentIndex = 0;
  let currentKey: string | null = problems[0]?.key ?? null;
  let clearedProblem: RecipientProblemIdentity | null = null;
  let lastDiff: RecipientAvailabilityDiff<T> | null = null;
  let status: RecipientReviewNextProblemStatus = "initial";
  let message =
    problems.length === 0
      ? "No unavailable items to review."
      : `Problem 1 of ${problems.length}: ${formatIdentitySummary(problems[0].identity)}. Reason: ${reasonLabel(problems[0].entry.reason)}.`;

  function buildState(): RecipientReviewNextProblemState<T> {
    const currentProblem =
      problems.length === 0 ? null : (problems[currentIndex] ?? null);
    return {
      reviewId: currentReview.reviewId,
      previousReviewId: previousReview?.reviewId ?? null,
      totalProblems: problems.length,
      currentIndex: currentProblem === null ? 0 : currentIndex,
      currentProblem,
      clearedProblem,
      hasPrevious: currentProblem !== null && currentIndex > 0,
      hasNext: currentProblem !== null && currentIndex + 1 < problems.length,
      choices: [...currentReview.availability.choices],
      status,
      message,
      diff: lastDiff,
    };
  }

  function renderView(options?: RecipientChoiceScreenOptions): PickerView {
    const state = buildState();
    const baseView =
      previousReview !== null
        ? recipientAvailabilityDiffView(previousReview, currentReview, options)
        : recipientChoiceView(currentReview, options);

    const announcement =
      baseView.announcement === null
        ? state.message
        : `${state.message} ${baseView.announcement}`;

    return {
      title: baseView.title,
      body: [renderCurrentProblemSection(state), ...baseView.body],
      announcement,
    };
  }

  function makeResult(
    options?: RecipientChoiceScreenOptions,
  ): RecipientReviewNextProblemResult<T> {
    const state = buildState();
    return {
      status,
      items: [],
      message,
      state,
      view: renderView(options),
    };
  }

  function describeCurrent(prefix?: string): string {
    const problem = problems[currentIndex];
    if (problem === undefined) {
      return prefix ?? "No unavailable items to review.";
    }
    const base = `Problem ${currentIndex + 1} of ${problems.length}: ${formatIdentitySummary(problem.identity)}. Reason: ${reasonLabel(problem.entry.reason)}.`;
    return prefix !== undefined ? `${prefix} ${base}` : base;
  }

  return {
    state: buildState,
    view: renderView,

    handle(values, options) {
      if (
        values === null ||
        typeof values !== "object" ||
        Array.isArray(values)
      ) {
        status = "invalid-action";
        message = "The submitted navigation action is not valid.";
        return makeResult({ ...options, notice: message });
      }

      const action = nonblankSingleValue(values, "action");
      if (
        action !== RECIPIENT_PREVIOUS_PROBLEM_ACTION &&
        action !== RECIPIENT_NEXT_PROBLEM_ACTION
      ) {
        status = "invalid-action";
        message = "The submitted navigation action is not valid.";
        return makeResult({ ...options, notice: message });
      }

      const submittedReviewId = nonblankSingleValue(values, "reviewId");
      if (
        submittedReviewId === null ||
        submittedReviewId !== currentReview.reviewId
      ) {
        status = "stale-review";
        message =
          "This navigation control does not match the current availability review. Review the updated problem list.";
        return makeResult({ ...options, notice: message });
      }

      if (problems.length === 0) {
        status = "unchanged";
        message = "No unavailable items remain to review.";
        return makeResult(options);
      }

      if (action === RECIPIENT_PREVIOUS_PROBLEM_ACTION) {
        if (currentIndex === 0) {
          status = "at-start";
          message = describeCurrent("Already at the first problem.");
          return makeResult(options);
        }
        currentIndex -= 1;
        currentKey = problems[currentIndex]?.key ?? null;
        clearedProblem = null;
        status = "navigated";
        message = describeCurrent();
        return makeResult(options);
      }

      if (currentIndex + 1 >= problems.length) {
        status = "at-end";
        message = describeCurrent("Already at the last problem.");
        return makeResult(options);
      }
      currentIndex += 1;
      currentKey = problems[currentIndex]?.key ?? null;
      clearedProblem = null;
      status = "navigated";
      message = describeCurrent();
      return makeResult(options);
    },

    recheck(nextReview, options) {
      const diff = diffRecipientAvailability(currentReview, nextReview);
      const oldProblems = problems;
      const oldIndex = currentIndex;
      const oldKey = currentKey;
      const oldProblem =
        oldKey === null
          ? null
          : (oldProblems.find((entry) => entry.key === oldKey) ?? null);

      const nextProblems = indexProblems(nextReview);
      previousReview = currentReview;
      currentReview = nextReview;
      problems = nextProblems;
      lastDiff = diff;
      clearedProblem = null;

      if (oldProblem === null) {
        if (nextProblems.length === 0) {
          currentIndex = 0;
          currentKey = null;
          status = "unchanged";
          message = "No unavailable items remain to review.";
        } else {
          currentIndex = 0;
          currentKey = nextProblems[0]?.key ?? null;
          status = "newly-unavailable";
          const count = nextProblems.length;
          const noun = count === 1 ? "item became" : "items became";
          message = describeCurrent(`${count} ${noun} unavailable.`);
        }
        return makeResult(options);
      }

      const match = nextProblems.find((entry) => entry.key === oldProblem.key);
      if (match !== undefined) {
        currentIndex = match.index;
        currentKey = match.key;

        const reasonChanged =
          oldProblem.entry.reason !== match.entry.reason ||
          oldProblem.entry.message !== match.entry.message;

        if (reasonChanged) {
          status = "reason-changed";
          const previousReason = reasonLabel(oldProblem.entry.reason);
          const currentReason = reasonLabel(match.entry.reason);
          const positionNote =
            match.index !== oldIndex
              ? ` Moved to position ${match.index + 1} of ${nextProblems.length}.`
              : "";
          message = `Reason changed for ${formatIdentitySummary(match.identity)}: ${previousReason} to ${currentReason}.${positionNote}`;
        } else if (match.index !== oldIndex) {
          status = "reordered";
          message = describeCurrent(
            `Review order changed; stayed on ${formatIdentitySummary(match.identity)} (now ${match.index + 1} of ${nextProblems.length}).`,
          );
        } else if (diff.hasChanges) {
          status = "stayed";
          const notes: string[] = [];
          if (diff.newlyUnavailable.length > 0) {
            notes.push(`${diff.newlyUnavailable.length} newly unavailable`);
          }
          if (diff.returned.length > 0) {
            notes.push(`${diff.returned.length} returned`);
          }
          if (diff.changedReasons.length > 0) {
            notes.push(`${diff.changedReasons.length} reason changed`);
          }
          message = describeCurrent(
            `Availability updated (${notes.join(", ")}); stayed on your current problem.`,
          );
        } else {
          status = "unchanged";
          message = describeCurrent(
            "No availability changes since the previous review.",
          );
        }
        return makeResult(options);
      }

      // The previously focused problem cleared.
      clearedProblem = oldProblem.identity;
      const clearedText = `${formatIdentitySummary(oldProblem.identity)} cleared and is now available.`;

      if (nextProblems.length === 0) {
        currentIndex = 0;
        currentKey = null;
        status = "cleared-all";
        message = `${clearedText} No unavailable items remain.`;
        return makeResult(options);
      }

      const nextRemaining = findNextRemainingProblem(
        oldProblems,
        nextProblems,
        oldIndex,
      );
      if (nextRemaining === null) {
        currentIndex = 0;
        currentKey = null;
        status = "cleared-all";
        message = `${clearedText} No unavailable items remain.`;
        return makeResult(options);
      }

      currentIndex = nextRemaining.index;
      currentKey = nextRemaining.key;
      status = "cleared-next";
      message = `${clearedText} Next remaining problem (${currentIndex + 1} of ${nextProblems.length}): ${formatIdentitySummary(nextRemaining.identity)}. Reason: ${reasonLabel(nextRemaining.entry.reason)}.`;
      return makeResult(options);
    },
  };
}
