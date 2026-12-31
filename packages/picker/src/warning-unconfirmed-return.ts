/** Read-only comparison shown when a person returns to an unconfirmed warning. */

import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  createWarningConfirmationReview,
  readWarningConfirmationResponse,
  type WarningReviewInput,
  type WarningReviewItem,
  type WarningReviewResult,
} from "./warning-confirmation-review.ts";
import type { ScoreWarning } from "./score-warning.ts";

export type WarningUnconfirmedReturnInput = {
  readonly prior: WarningReviewInput;
  /** A fresh proposal and score are required every time the person returns. */
  readonly current: WarningReviewInput;
};

export type ChangedWarningItem = {
  readonly kind: "added" | "removed" | "version-changed" | "name-changed";
  readonly item: WarningReviewItem;
  readonly previous: WarningReviewItem | null;
};

export type WarningUnconfirmedReturn = {
  readonly earlierWarning: ScoreWarning;
  readonly currentWarning: ScoreWarning;
  readonly changedItems: readonly ChangedWarningItem[];
  readonly presenceChanged: boolean;
  readonly currentProposalToken: string;
  readonly view: PickerView;
};

function itemKey(item: WarningReviewItem): string {
  return `${item.kind}\u0000${item.id}`;
}

function itemChanges(
  priorItems: readonly WarningReviewItem[],
  currentItems: readonly WarningReviewItem[],
): readonly ChangedWarningItem[] {
  const prior = new Map(priorItems.map((item) => [itemKey(item), item]));
  const current = new Map(currentItems.map((item) => [itemKey(item), item]));
  const changes: ChangedWarningItem[] = [];

  for (const item of priorItems) {
    const replacement = current.get(itemKey(item));
    if (replacement === undefined) {
      changes.push({ kind: "removed", item, previous: item });
      continue;
    }
    if (item.version !== replacement.version) {
      changes.push({
        kind: "version-changed",
        item: replacement,
        previous: item,
      });
    }
    if (item.name !== replacement.name) {
      changes.push({ kind: "name-changed", item: replacement, previous: item });
    }
  }
  for (const item of currentItems) {
    if (!prior.has(itemKey(item)))
      changes.push({ kind: "added", item, previous: null });
  }
  return Object.freeze(changes.map((change) => Object.freeze(change)));
}

function itemDescription(change: ChangedWarningItem): string {
  const label = `${change.item.kind === "skill" ? "Skill" : "Tool"}: ${change.item.name ?? change.item.id}`;
  switch (change.kind) {
    case "added":
      return `Added: ${label}${change.item.version ? ` (${change.item.version})` : ""}`;
    case "removed":
      return `Removed: ${label}${change.item.version ? ` (${change.item.version})` : ""}`;
    case "version-changed":
      return `Version changed: ${change.previous?.version ?? "unknown"} → ${change.item.version ?? "unknown"} (${label})`;
    case "name-changed":
      return `Name changed: ${change.previous?.name ?? change.item.id} → ${change.item.name ?? change.item.id} (${label})`;
  }
}

function scoreSection(title: string, warning: ScoreWarning): ViewNode {
  const contents: ViewNode[] = [
    el("p", {}, `${warning.symbol} ${warning.label}: ${warning.score}`),
  ];
  if (warning.message !== null) contents.push(el("p", {}, warning.message));
  if (warning.note !== null) contents.push(el("p", {}, warning.note));
  return el(
    "section",
    { "aria-label": title },
    el("h2", {}, title),
    ...contents,
  );
}

export function createWarningUnconfirmedReturn(
  input: WarningUnconfirmedReturnInput,
): WarningUnconfirmedReturn {
  const earlier = createWarningConfirmationReview(input.prior);
  const current = createWarningConfirmationReview(input.current);
  const changedItems = itemChanges(earlier.items, current.items);
  const presenceChanged = earlier.personPresent !== current.personPresent;
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "You returned to review the proposed load. Compare the earlier warning with the current proposal before choosing.",
    ),
    scoreSection("Earlier displayed warning", earlier.warning),
    scoreSection("Current proposed warning", current.warning),
    el("h2", {}, "Changed items"),
  ];

  if (changedItems.length === 0) {
    body.push(el("p", {}, "No displayed items changed."));
  } else {
    body.push(
      el(
        "ul",
        {},
        ...changedItems.map((change) => el("li", {}, itemDescription(change))),
      ),
    );
  }
  body.push(
    el(
      "p",
      {},
      presenceChanged
        ? `Person presence changed: ${earlier.personPresent ? "present" : "not present"} before, ${current.personPresent ? "present" : "not present"} now.`
        : `Person presence is ${current.personPresent ? "present" : "not present"} in the current review.`,
    ),
  );
  body.push(el("h2", {}, "Current confirmation review"), ...current.view.body);

  return Object.freeze({
    earlierWarning: earlier.warning,
    currentWarning: current.warning,
    changedItems,
    presenceChanged,
    currentProposalToken: current.proposalToken,
    view: {
      title: "Returned load warning review",
      body,
      announcement: `Earlier score ${earlier.warning.score}, ${earlier.warning.label}. Current score ${current.warning.score}, ${current.warning.label}.${presenceChanged ? " Person presence changed." : ""}`,
    },
  });
}

/** Check every submitted action against the fresh proposal supplied on return. */
export function readWarningUnconfirmedReturnResponse(
  values: Parameters<typeof readWarningConfirmationResponse>[0],
  input: WarningUnconfirmedReturnInput,
): WarningReviewResult {
  return readWarningConfirmationResponse(values, input.current);
}
