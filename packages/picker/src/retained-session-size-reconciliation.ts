import { el } from "./picker-view.ts";
import type { ViewElement } from "./picker-view.ts";
import { findRetained } from "./retained-items.ts";
import type { ItemInSession, RetainedItem } from "./retained-items.ts";
import { reconcileRetainedSessionClearance } from "./retained-session-clearance.ts";
import type {
  RetainedSessionClearanceOptions,
  RetainedSessionClearanceResult,
} from "./retained-session-clearance.ts";

export type RetainedSizeOutcome =
  | "absent"
  | "still-retained"
  | "active-again"
  | "new-retained"
  | "previous-only"
  | "unconfirmed";

export type AbsentReason =
  "missing" | "outside-context" | "hidden-tool" | "kind-changed";

export type RetainedSessionItemSize = {
  readonly id: string;
  readonly kind: RetainedItem["kind"];
  readonly previousKind: RetainedItem["kind"] | null;
  readonly previouslyRetained: boolean;
  readonly name: string;
  readonly outcome: RetainedSizeOutcome;
  readonly previousTokens: number | null;
  readonly observedTokens: number | null;
  readonly tokenDelta: number | null;
  readonly absentReason: AbsentReason | null;
};

export type RetainedSessionSizeTotals = {
  readonly previousRetainedTokens: number;
  readonly confirmedAbsentPreviousTokens: number | null;
  readonly stillRetainedPreviousTokens: number | null;
  readonly stillRetainedObservedTokens: number | null;
  readonly activeAgainPreviousTokens: number | null;
  readonly activeAgainObservedTokens: number | null;
  readonly newRetainedObservedTokens: number | null;
  readonly observedRetainedAndActiveTokens: number | null;
};

export type RetainedSessionSizeReconciliation = {
  readonly state: RetainedSessionClearanceResult["state"];
  readonly clearance: RetainedSessionClearanceResult;
  readonly items: readonly RetainedSessionItemSize[];
  readonly absent: readonly RetainedSessionItemSize[];
  readonly stillRetained: readonly RetainedSessionItemSize[];
  readonly activeAgain: readonly RetainedSessionItemSize[];
  readonly newRetained: readonly RetainedSessionItemSize[];
  readonly unconfirmed: readonly RetainedSessionItemSize[];
  readonly totals: RetainedSessionSizeTotals;
  readonly sizeSection: ViewElement | null;
  readonly body: readonly ViewElement[];
  readonly announcement: string | null;
};

function sum(values: readonly number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

function formatEstimate(tokens: number): string {
  return `about ${tokens} ${tokens === 1 ? "token" : "tokens"} (estimate)`;
}

function formatDelta(delta: number): string {
  if (delta === 0) return "no change in size";
  if (delta > 0) return `+${delta} tokens, larger than before`;
  return `${delta} tokens, smaller than before`;
}

function classifyAbsentReason(
  oldItem: RetainedItem,
  current: ItemInSession | undefined,
): AbsentReason {
  if (current === undefined) return "missing";
  if (current.kind !== oldItem.kind) return "kind-changed";
  if (current.kind === "tool" && current.definitionInContext === false) {
    return "hidden-tool";
  }
  return "outside-context";
}

function absentReasonText(reason: AbsentReason): string {
  switch (reason) {
    case "missing":
      return "not present in observed session";
    case "hidden-tool":
      return "tool definition is hidden from context";
    case "outside-context":
      return "loaded outside context";
    case "kind-changed":
      return "item kind changed in observed session";
  }
}

function duplicateNames(
  items: readonly RetainedSessionItemSize[],
): Set<string> {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
  }
  const duplicates = new Set<string>();
  for (const [name, count] of counts) {
    if (count > 1) duplicates.add(name);
  }
  return duplicates;
}

function formatItemLabel(
  item: RetainedSessionItemSize,
  disambiguate: ReadonlySet<string>,
): string {
  return disambiguate.has(item.name)
    ? `${item.kind} ${item.name} (${item.id})`
    : `${item.kind} ${item.name}`;
}

function describeEntry(
  item: RetainedSessionItemSize,
  disambiguate: ReadonlySet<string>,
): string {
  const label = formatItemLabel(item, disambiguate);
  switch (item.outcome) {
    case "unconfirmed":
      return `${label}: previous ${formatEstimate(item.previousTokens!)}; clearance unconfirmed (not counted as cleared)`;
    case "absent":
      return `${label}: previous ${formatEstimate(item.previousTokens!)}; confirmed absent (${absentReasonText(item.absentReason!)})`;
    case "still-retained":
      return `${label}: previous ${formatEstimate(item.previousTokens!)}, newly observed ${formatEstimate(item.observedTokens!)} (${formatDelta(item.tokenDelta!)}; still retained in context, not freed)`;
    case "active-again":
      if (item.previousTokens === null || item.tokenDelta === null) {
        return `${label}: newly observed ${formatEstimate(item.observedTokens!)} (prior item kind changed; active again in context, not freed)`;
      }
      return `${label}: previous ${formatEstimate(item.previousTokens!)}, newly observed ${formatEstimate(item.observedTokens!)} (${formatDelta(item.tokenDelta!)}; active again in context, not freed)`;
    case "new-retained":
      if (item.previousKind === null) {
        return `${label}: newly observed ${formatEstimate(item.observedTokens!)} (not previously present; unrelated; retained in context)`;
      }
      if (item.previousKind !== item.kind && item.previouslyRetained) {
        return `${label}: newly observed ${formatEstimate(item.observedTokens!)} (previously retained as ${item.previousKind}; kind changed; retained in context)`;
      }
      return `${label}: newly observed ${formatEstimate(item.observedTokens!)} (previously observed as ${item.previousKind}; retained in context)`;
    case "previous-only":
      return `${label}: previous ${formatEstimate(item.previousTokens!)}; prior item kind changed (previous size only)`;
  }
}

function buildSizeSection(
  state: RetainedSessionClearanceResult["state"],
  items: readonly RetainedSessionItemSize[],
  totals: RetainedSessionSizeTotals,
): ViewElement | null {
  if (items.length === 0) return null;

  const disambiguate = duplicateNames(items);
  const rows = items.map((item) =>
    el("li", {}, describeEntry(item, disambiguate)),
  );

  const summaryLines: string[] = [];
  const changedKindRetained = items.filter(
    (item) =>
      item.outcome === "new-retained" &&
      item.previousKind !== null &&
      item.previouslyRetained &&
      item.previousKind !== item.kind,
  );
  const unrelatedRetained = items.filter(
    (item) => item.outcome === "new-retained" && item.previousKind === null,
  );
  const previouslyObservedRetained = items.filter(
    (item) =>
      item.outcome === "new-retained" &&
      item.previousKind !== null &&
      !(item.previousKind !== item.kind && item.previouslyRetained),
  );
  if (state === "declined") {
    summaryLines.push(
      `Previous retained size: ${formatEstimate(totals.previousRetainedTokens)}. Nothing was confirmed cleared because the new-session request was declined.`,
    );
  } else if (state === "unavailable") {
    summaryLines.push(
      `Previous retained size: ${formatEstimate(totals.previousRetainedTokens)}. Nothing was confirmed cleared because session observation is unavailable.`,
    );
  } else if (state === "stale") {
    summaryLines.push(
      `Previous retained size: ${formatEstimate(totals.previousRetainedTokens)}. Nothing was confirmed cleared because the observation is from the previous session.`,
    );
  } else {
    summaryLines.push(
      `Previous retained size: ${formatEstimate(totals.previousRetainedTokens)}.`,
    );
    summaryLines.push(
      `Confirmed absent (previous size only): ${formatEstimate(totals.confirmedAbsentPreviousTokens!)}.`,
    );
    if (
      totals.stillRetainedPreviousTokens! > 0 ||
      items.some((i) => i.outcome === "still-retained")
    ) {
      summaryLines.push(
        `Still retained: previous ${formatEstimate(totals.stillRetainedPreviousTokens!)}, newly observed ${formatEstimate(totals.stillRetainedObservedTokens!)} (not freed).`,
      );
    }
    if (
      totals.activeAgainPreviousTokens! > 0 ||
      items.some((i) => i.outcome === "active-again")
    ) {
      summaryLines.push(
        totals.activeAgainPreviousTokens === null
          ? `Active again: newly observed ${formatEstimate(totals.activeAgainObservedTokens!)}; previous size is unavailable for items whose kind changed (not freed).`
          : `Active again: previous ${formatEstimate(totals.activeAgainPreviousTokens)}, newly observed ${formatEstimate(totals.activeAgainObservedTokens!)} (not freed).`,
      );
    }
    if (changedKindRetained.length > 0) {
      summaryLines.push(
        `Retained after kind change: ${formatEstimate(sum(changedKindRetained.map((item) => item.observedTokens!)))}.`,
      );
    }
    if (previouslyObservedRetained.length > 0) {
      summaryLines.push(
        `Previously observed items now retained: ${formatEstimate(sum(previouslyObservedRetained.map((item) => item.observedTokens!)))}.`,
      );
    }
    if (unrelatedRetained.length > 0) {
      summaryLines.push(
        `Newly observed unrelated retained items: ${formatEstimate(sum(unrelatedRetained.map((item) => item.observedTokens!)))}.`,
      );
    }
  }

  return el(
    "section",
    { id: "retained-size-reconciliation" },
    el("h3", {}, "Size reconciliation"),
    el(
      "p",
      {},
      "Previous sizes and newly observed sizes are reported separately. Reloaded or still-retained items are never counted as freed space.",
    ),
    ...summaryLines.map((line) => el("p", {}, line)),
    el("ul", {}, ...rows),
  );
}

/**
 * Reconcile sizes of previously retained items after a requested new session
 * by delegating state classification, retained markers, and session offers to
 * reconcileRetainedSessionClearance. Keeps previous and newly observed sizes
 * separate so a larger reloaded skill is never reported as freed space.
 * Read-only: never starts a session, unloads items, or changes scores.
 */
export function reconcileRetainedSessionSizes(
  options: RetainedSessionClearanceOptions,
): RetainedSessionSizeReconciliation {
  const clearance = reconcileRetainedSessionClearance(options);
  const previousRetained = findRetained(options.previousItems);
  const previousById = new Map(previousRetained.map((item) => [item.id, item]));
  const previousObservedById = new Map(
    options.previousItems.map((item) => [item.id, item]),
  );

  const items: RetainedSessionItemSize[] = [];
  const absent: RetainedSessionItemSize[] = [];
  const stillRetained: RetainedSessionItemSize[] = [];
  const activeAgain: RetainedSessionItemSize[] = [];
  const newRetained: RetainedSessionItemSize[] = [];
  const unconfirmed: RetainedSessionItemSize[] = [];

  if (clearance.state !== "reconciled") {
    for (const oldItem of previousRetained) {
      const entry: RetainedSessionItemSize = {
        id: oldItem.id,
        kind: oldItem.kind,
        previousKind: null,
        previouslyRetained: false,
        name: oldItem.name,
        outcome: "unconfirmed",
        previousTokens: oldItem.tokens,
        observedTokens: null,
        tokenDelta: null,
        absentReason: null,
      };
      items.push(entry);
      unconfirmed.push(entry);
    }
  } else {
    const observedItems = options.observation!.items;
    const observedById = new Map(observedItems.map((item) => [item.id, item]));

    for (const oldItem of clearance.active) {
      const current = observedById.get(oldItem.id)!;
      const previous = previousById.get(oldItem.id)!;
      const sameKind = previous.kind === current.kind;
      if (!sameKind) {
        items.push({
          id: previous.id,
          kind: previous.kind,
          previousKind: null,
          previouslyRetained: false,
          name: previous.name,
          outcome: "previous-only",
          previousTokens: previous.tokens,
          observedTokens: null,
          tokenDelta: null,
          absentReason: null,
        });
      }
      const entry: RetainedSessionItemSize = {
        id: current.id,
        kind: current.kind,
        previousKind: null,
        previouslyRetained: false,
        name: current.name,
        outcome: "active-again",
        previousTokens: sameKind ? previous.tokens : null,
        observedTokens: current.tokens,
        tokenDelta: sameKind ? current.tokens - previous.tokens : null,
        absentReason: null,
      };
      items.push(entry);
      activeAgain.push(entry);
    }

    for (const current of clearance.remaining) {
      const oldItem = previousById.get(current.id);
      if (oldItem !== undefined && oldItem.kind === current.kind) {
        const entry: RetainedSessionItemSize = {
          id: current.id,
          kind: current.kind,
          previousKind: null,
          previouslyRetained: false,
          name: current.name,
          outcome: "still-retained",
          previousTokens: oldItem.tokens,
          observedTokens: current.tokens,
          tokenDelta: current.tokens - oldItem.tokens,
          absentReason: null,
        };
        items.push(entry);
        stillRetained.push(entry);
      } else {
        if (oldItem !== undefined) {
          items.push({
            id: oldItem.id,
            kind: oldItem.kind,
            previousKind: null,
            previouslyRetained: false,
            name: oldItem.name,
            outcome: "previous-only",
            previousTokens: oldItem.tokens,
            observedTokens: null,
            tokenDelta: null,
            absentReason: null,
          });
        }
        const entry: RetainedSessionItemSize = {
          id: current.id,
          kind: current.kind,
          previousKind: previousObservedById.get(current.id)?.kind ?? null,
          previouslyRetained: oldItem !== undefined,
          name: current.name,
          outcome: "new-retained",
          previousTokens: null,
          observedTokens: current.tokens,
          tokenDelta: null,
          absentReason: null,
        };
        items.push(entry);
        newRetained.push(entry);
      }
    }

    for (const oldItem of clearance.absent) {
      const current = observedById.get(oldItem.id);
      const entry: RetainedSessionItemSize = {
        id: oldItem.id,
        kind: oldItem.kind,
        previousKind: null,
        previouslyRetained: false,
        name: oldItem.name,
        outcome: "absent",
        previousTokens: oldItem.tokens,
        observedTokens: null,
        tokenDelta: null,
        absentReason: classifyAbsentReason(oldItem, current),
      };
      items.push(entry);
      absent.push(entry);
    }
  }

  const previousRetainedTokens = sum(
    previousRetained.map((item) => item.tokens),
  );
  const totals: RetainedSessionSizeTotals =
    clearance.state !== "reconciled"
      ? {
          previousRetainedTokens,
          confirmedAbsentPreviousTokens: null,
          stillRetainedPreviousTokens: null,
          stillRetainedObservedTokens: null,
          activeAgainPreviousTokens: null,
          activeAgainObservedTokens: null,
          newRetainedObservedTokens: null,
          observedRetainedAndActiveTokens: null,
        }
      : {
          previousRetainedTokens,
          confirmedAbsentPreviousTokens: sum(
            absent.map((item) => item.previousTokens!),
          ),
          stillRetainedPreviousTokens: sum(
            stillRetained.map((item) => item.previousTokens!),
          ),
          stillRetainedObservedTokens: sum(
            stillRetained.map((item) => item.observedTokens!),
          ),
          activeAgainPreviousTokens: activeAgain.some(
            (item) => item.previousTokens === null,
          )
            ? null
            : sum(activeAgain.map((item) => item.previousTokens!)),
          activeAgainObservedTokens: sum(
            activeAgain.map((item) => item.observedTokens!),
          ),
          newRetainedObservedTokens: sum(
            newRetained.map((item) => item.observedTokens!),
          ),
          observedRetainedAndActiveTokens:
            sum(stillRetained.map((item) => item.observedTokens!)) +
            sum(activeAgain.map((item) => item.observedTokens!)) +
            sum(newRetained.map((item) => item.observedTokens!)),
        };

  const changedKindRetained = items.filter(
    (item) =>
      item.outcome === "new-retained" &&
      item.previousKind !== null &&
      item.previouslyRetained &&
      item.previousKind !== item.kind,
  );
  const unrelatedRetained = items.filter(
    (item) => item.outcome === "new-retained" && item.previousKind === null,
  );
  const previouslyObservedRetained = items.filter(
    (item) =>
      item.outcome === "new-retained" &&
      item.previousKind !== null &&
      !(item.previousKind !== item.kind && item.previouslyRetained),
  );
  const sizeSection = buildSizeSection(clearance.state, items, totals);
  const body: ViewElement[] =
    sizeSection === null
      ? [...clearance.body]
      : [...clearance.body, sizeSection];

  const sizeAnnouncement =
    clearance.state !== "reconciled"
      ? previousRetained.length > 0
        ? `Previous retained size: ${formatEstimate(totals.previousRetainedTokens)}. Nothing was confirmed cleared.`
        : null
      : [
          absent.length > 0
            ? `Confirmed absent previous size: ${formatEstimate(totals.confirmedAbsentPreviousTokens!)}.`
            : null,
          stillRetained.length > 0
            ? `Still retained: previous ${formatEstimate(totals.stillRetainedPreviousTokens!)}, newly observed ${formatEstimate(totals.stillRetainedObservedTokens!)}.`
            : null,
          activeAgain.length > 0
            ? totals.activeAgainPreviousTokens === null
              ? `Active again: newly observed ${formatEstimate(totals.activeAgainObservedTokens!)}, with previous size unavailable for items whose kind changed.`
              : `Active again: previous ${formatEstimate(totals.activeAgainPreviousTokens)}, newly observed ${formatEstimate(totals.activeAgainObservedTokens!)}.`
            : null,
          changedKindRetained.length > 0
            ? `Retained after kind change: ${formatEstimate(sum(changedKindRetained.map((item) => item.observedTokens!)))}.`
            : null,
          previouslyObservedRetained.length > 0
            ? `Previously observed items now retained: ${formatEstimate(sum(previouslyObservedRetained.map((item) => item.observedTokens!)))}.`
            : null,
          unrelatedRetained.length > 0
            ? `Newly observed unrelated retained: ${formatEstimate(sum(unrelatedRetained.map((item) => item.observedTokens!)))}.`
            : null,
        ]
          .filter((part): part is string => part !== null)
          .join(" ") || null;

  const announcement =
    [clearance.announcement, sizeAnnouncement]
      .filter((part): part is string => part !== null && part !== "")
      .join(" ") || null;

  return {
    state: clearance.state,
    clearance,
    items,
    absent,
    stillRetained,
    activeAgain,
    newRetained,
    unconfirmed,
    totals,
    sizeSection,
    body,
    announcement,
  };
}
