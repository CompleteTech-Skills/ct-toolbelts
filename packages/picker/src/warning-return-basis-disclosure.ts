/**
 * Compose the unconfirmed return view with confirmation basis comparison so a
 * person returning to a strong warning can see why confirmation requirements
 * changed even when the displayed score stayed the same.
 *
 * Presentation and inert response reading only: never confirms or loads items.
 */

import type { LoadScore } from "../../core/src/load-score.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { compareWarningConfirmationBasis } from "./warning-confirmation-basis-comparison.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  RETURN_TO_SELECTION_ACTION,
  createWarningConfirmationReview,
  readWarningConfirmationResponse,
  type WarningReviewInput,
  type WarningReviewItem,
  type WarningReviewResult,
} from "./warning-confirmation-review.ts";
import {
  createWarningUnconfirmedReturn,
  type ChangedWarningItem,
} from "./warning-unconfirmed-return.ts";
import type { DescribeScoreOptions, ScoreWarning } from "./score-warning.ts";

export type WarningThresholdRule = {
  readonly label?: string;
  readonly goodBelow?: number;
  readonly warningAt?: number;
  readonly slowDownAt?: number;
  readonly strongWarningAt?: number;
};

export type WarningReturnBasisSide = WarningReviewInput & {
  /** Threshold rule active when this snapshot was produced, when known. */
  readonly threshold?: WarningThresholdRule;
  /** Evidence label describing how capacity was obtained, when known. */
  readonly capacityEvidence?: string;
};

export type WarningReturnBasisDisclosureInput = {
  readonly prior: WarningReturnBasisSide;
  /** A fresh proposal and score are required every time the person returns. */
  readonly current: WarningReturnBasisSide;
};

export type ThresholdFieldChange = {
  readonly field: keyof WarningThresholdRule;
  readonly before: string | number | null;
  readonly after: string | number | null;
};

export type ThresholdDisclosure = {
  readonly available: boolean;
  readonly partial: boolean;
  readonly changed: boolean;
  readonly changes: readonly ThresholdFieldChange[];
  readonly summary: string;
};

export type CapacityEvidenceDisclosure = {
  readonly changed: boolean;
  readonly capacityChanged: boolean;
  readonly tokensChanged: boolean;
  readonly itemCountChanged: boolean;
  readonly estimateChanged: boolean;
  readonly contextBasisChanged: boolean;
  readonly usageBasisChanged: boolean;
  readonly evidenceLabelChanged: boolean;
  readonly estimateBecameMeasured: boolean;
  readonly measuredBecameEstimate: boolean;
  readonly beforeEstimated: boolean;
  readonly afterEstimated: boolean;
  readonly beforeEvidence: string | null;
  readonly afterEvidence: string | null;
  readonly details: readonly string[];
};

export type PresenceTransition =
  "stayed-present" | "stayed-absent" | "became-absent" | "returned";

export type PresenceDisclosure = {
  readonly beforePresent: boolean;
  readonly afterPresent: boolean;
  readonly changed: boolean;
  readonly transition: PresenceTransition;
  readonly summary: string;
};

export type WarningReturnBasisDisclosure = {
  readonly earlierWarning: ScoreWarning;
  readonly currentWarning: ScoreWarning;
  readonly currentProposalId: string;
  readonly currentProposalToken: string;
  readonly displayedScoreSame: boolean;
  readonly displayedTie: boolean;
  readonly confirmationChanged: boolean;
  readonly confirmationBefore: ScoreWarning["confirm"];
  readonly confirmationAfter: ScoreWarning["confirm"];
  readonly changedItems: readonly ChangedWarningItem[];
  readonly thresholds: ThresholdDisclosure;
  readonly capacityEvidence: CapacityEvidenceDisclosure;
  readonly presence: PresenceDisclosure;
  readonly view: PickerView;
};

export type WarningReturnBasisDisclosureResponse = {
  /** Always "inert": this helper reads responses as test data and never confirms or loads. */
  readonly status: "inert";
  readonly interpretedStatus: WarningReviewResult["status"];
  readonly reason:
    | "person-absent"
    | "invalid-submission"
    | "unanswered"
    | "stale-proposal"
    | "confirmation-not-required"
    | null;
  readonly confirmed: false;
  readonly loaded: false;
  readonly proposalId: string;
  readonly proposalToken: string;
  readonly warning: ScoreWarning;
  readonly message: string;
  readonly view: PickerView;
};

const thresholdFields: readonly (keyof WarningThresholdRule)[] = [
  "label",
  "goodBelow",
  "warningAt",
  "slowDownAt",
  "strongWarningAt",
];

const thresholdLabels: Record<keyof WarningThresholdRule, string> = {
  label: "Rule label",
  goodBelow: "Good below",
  warningAt: "Warning at",
  slowDownAt: "Slow down at",
  strongWarningAt: "Strong warning at",
};

function formatNumber(value: number | null): string {
  return value === null
    ? "Unavailable"
    : new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(
        value,
      );
}

function formatThresholdValue(value: string | number | null): string {
  if (value === null) return "unavailable";
  return typeof value === "number" ? formatNumber(value) : value;
}

function isEstimatedCapacity(
  score: LoadScore,
  options: DescribeScoreOptions,
): boolean {
  if (options.contextEstimate !== undefined) return options.contextEstimate;
  if (score.contextCapacity === null) return true;
  if (
    options.contextBasis === "user-setting" ||
    options.contextBasis === "unknown"
  ) {
    return true;
  }
  if (
    options.contextBasis === "free-space" ||
    options.contextBasis === "total-window"
  ) {
    return false;
  }
  return options.estimate === true;
}

function deriveEvidenceLabel(
  side: WarningReturnBasisSide,
  estimated: boolean,
): string | null {
  if (
    typeof side.capacityEvidence === "string" &&
    side.capacityEvidence.trim().length > 0
  ) {
    return side.capacityEvidence.trim();
  }
  if (side.score.contextCapacity === null) return "unavailable";
  if (side.options.contextBasis !== undefined) return side.options.contextBasis;
  return estimated ? "estimated" : "measured";
}

function compareThresholds(
  before: WarningThresholdRule | undefined,
  after: WarningThresholdRule | undefined,
): ThresholdDisclosure {
  if (before === undefined && after === undefined) {
    return Object.freeze({
      available: false,
      partial: false,
      changed: false,
      changes: Object.freeze([]),
      summary: "Threshold rule details were not supplied for this comparison.",
    });
  }

  if (before === undefined || after === undefined) {
    const changes: ThresholdFieldChange[] = [];
    for (const field of thresholdFields) {
      const prev = before?.[field] ?? null;
      const next = after?.[field] ?? null;
      if (prev !== next) {
        changes.push(Object.freeze({ field, before: prev, after: next }));
      }
    }
    return Object.freeze({
      available: true,
      partial: true,
      changed: true,
      changes: Object.freeze(changes),
      summary:
        before === undefined
          ? "Threshold rule details are only available for the current review."
          : "Threshold rule details are only available for the earlier review.",
    });
  }

  const changes: ThresholdFieldChange[] = [];
  for (const field of thresholdFields) {
    const prev = before[field] ?? null;
    const next = after[field] ?? null;
    if (prev !== next) {
      changes.push(Object.freeze({ field, before: prev, after: next }));
    }
  }

  return Object.freeze({
    available: true,
    partial: false,
    changed: changes.length > 0,
    changes: Object.freeze(changes),
    summary:
      changes.length === 0
        ? "Threshold rules did not change."
        : "Threshold rules changed between the earlier and current review.",
  });
}

function compareCapacityEvidence(
  prior: WarningReturnBasisSide,
  current: WarningReturnBasisSide,
): CapacityEvidenceDisclosure {
  const beforeEstimated = isEstimatedCapacity(prior.score, prior.options);
  const afterEstimated = isEstimatedCapacity(current.score, current.options);
  const beforeEvidence = deriveEvidenceLabel(prior, beforeEstimated);
  const afterEvidence = deriveEvidenceLabel(current, afterEstimated);

  const capacityChanged =
    prior.score.contextCapacity !== current.score.contextCapacity;
  const tokensChanged = prior.score.tokensUsed !== current.score.tokensUsed;
  const itemCountChanged = prior.score.itemCount !== current.score.itemCount;
  const estimateChanged = beforeEstimated !== afterEstimated;
  const contextBasisChanged =
    prior.options.contextBasis !== current.options.contextBasis;
  const usageBasisChanged =
    prior.options.usageBasis !== current.options.usageBasis;
  const evidenceLabelChanged = beforeEvidence !== afterEvidence;
  const estimateBecameMeasured =
    beforeEstimated &&
    !afterEstimated &&
    current.score.contextCapacity !== null;
  const measuredBecameEstimate = !beforeEstimated && afterEstimated;

  const details: string[] = [];
  if (estimateBecameMeasured) {
    details.push(
      `Capacity evidence changed from estimated (${beforeEvidence ?? "estimated"}) to measured (${afterEvidence ?? "measured"}).`,
    );
  } else if (measuredBecameEstimate) {
    details.push(
      `Capacity evidence changed from measured (${beforeEvidence ?? "measured"}) to estimated (${afterEvidence ?? "estimated"}).`,
    );
  } else if (evidenceLabelChanged || contextBasisChanged) {
    details.push(
      `Capacity evidence changed: ${beforeEvidence ?? "unavailable"} → ${afterEvidence ?? "unavailable"}.`,
    );
  }

  if (capacityChanged) {
    details.push(
      `Capacity changed: ${formatNumber(prior.score.contextCapacity)} → ${formatNumber(current.score.contextCapacity)}.`,
    );
  }
  if (tokensChanged) {
    details.push(
      `Occupied tokens changed: ${formatNumber(prior.score.tokensUsed)} → ${formatNumber(current.score.tokensUsed)}.`,
    );
  }
  if (itemCountChanged) {
    details.push(
      `Items counted changed: ${formatNumber(prior.score.itemCount)} → ${formatNumber(current.score.itemCount)}.`,
    );
  }
  if (usageBasisChanged) {
    details.push(
      `Usage basis changed: ${prior.options.usageBasis ?? "unspecified"} → ${current.options.usageBasis ?? "unspecified"}.`,
    );
  }

  const changed =
    capacityChanged ||
    tokensChanged ||
    itemCountChanged ||
    estimateChanged ||
    contextBasisChanged ||
    usageBasisChanged ||
    evidenceLabelChanged;

  return Object.freeze({
    changed,
    capacityChanged,
    tokensChanged,
    itemCountChanged,
    estimateChanged,
    contextBasisChanged,
    usageBasisChanged,
    evidenceLabelChanged,
    estimateBecameMeasured,
    measuredBecameEstimate,
    beforeEstimated,
    afterEstimated,
    beforeEvidence,
    afterEvidence,
    details: Object.freeze(details),
  });
}

function comparePresence(
  beforePresent: boolean,
  afterPresent: boolean,
): PresenceDisclosure {
  let transition: PresenceTransition;
  let summary: string;

  if (beforePresent && afterPresent) {
    transition = "stayed-present";
    summary = "A person remained present for both reviews.";
  } else if (!beforePresent && !afterPresent) {
    transition = "stayed-absent";
    summary = "No person was present for either review; loading stayed paused.";
  } else if (beforePresent && !afterPresent) {
    transition = "became-absent";
    summary =
      "Person presence changed: present before, absent now. Confirmation is paused until a person returns.";
  } else {
    transition = "returned";
    summary =
      "Person presence changed: absent before, present now. A fresh confirmation is required.";
  }

  return Object.freeze({
    beforePresent,
    afterPresent,
    changed: beforePresent !== afterPresent,
    transition,
    summary,
  });
}

function confirmationLabel(confirm: ScoreWarning["confirm"]): string {
  switch (confirm) {
    case "none":
      return "No confirmation required";
    case "click":
      return "Click confirmation required (person present)";
    case "waiting":
      return "Waiting for a person; load paused";
  }
}

function itemChangeDescription(change: ChangedWarningItem): string {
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

function currentItemLabel(item: WarningReviewItem): string {
  const kind = item.kind === "skill" ? "Skill" : "Tool";
  const label = item.name ? `${item.name} (${item.id})` : item.id;
  return `${kind}: ${label}${item.version ? ` ${item.version}` : ""}`;
}

function currentWarningSection(
  warning: ScoreWarning,
  items: readonly WarningReviewItem[],
): ViewNode {
  const children: ViewNode[] = [
    el("h2", {}, "Current warning"),
    el(
      "dl",
      {},
      el("dt", {}, "Score"),
      el("dd", {}, warning.score),
      el("dt", {}, "Level"),
      el("dd", {}, `${warning.symbol} ${warning.label}`),
      el("dt", {}, "Confirmation"),
      el("dd", {}, confirmationLabel(warning.confirm)),
    ),
  ];

  if (warning.message !== null) {
    children.push(
      el("p", { class: "error" }, el("strong", {}, warning.message)),
    );
  }
  if (warning.note !== null) {
    children.push(el("p", {}, warning.note));
  }

  children.push(el("h3", {}, `Proposed items (${items.length})`));
  if (items.length === 0) {
    children.push(el("p", {}, "No items are in this proposed load."));
  } else {
    children.push(
      el(
        "ul",
        {},
        ...items.map((item) => el("li", {}, currentItemLabel(item))),
      ),
    );
  }

  return el("section", { "aria-label": "Current warning" }, ...children);
}

function singleResponseFormSection(
  proposalId: string,
  proposalToken: string,
  warning: ScoreWarning,
): ViewNode {
  if (warning.confirm === "waiting") {
    return el(
      "section",
      { "aria-label": "Current response" },
      el("h2", {}, "Current response"),
      el(
        "p",
        {},
        "Waiting for a person to be present. No confirmation form is available while nobody is present.",
      ),
    );
  }

  if (warning.confirm === "click") {
    return el(
      "section",
      { "aria-label": "Current response" },
      el("h2", {}, "Current response"),
      el(
        "p",
        {},
        "Submit one response for the current proposal. Earlier forms cannot confirm the replacement.",
      ),
      el(
        "form",
        {},
        el("input", { type: "hidden", name: "proposalId", value: proposalId }),
        el("input", {
          type: "hidden",
          name: "proposalToken",
          value: proposalToken,
        }),
        el(
          "button",
          {
            type: "submit",
            name: "action",
            value: CONFIRM_LOAD_WARNING_ACTION,
          },
          "Confirm proposed load",
        ),
        el(
          "button",
          {
            type: "submit",
            name: "action",
            value: RETURN_TO_SELECTION_ACTION,
          },
          "Return to item selection",
        ),
      ),
    );
  }

  return el(
    "section",
    { "aria-label": "Current response" },
    el("h2", {}, "Current response"),
    el(
      "form",
      {},
      el("input", {
        type: "hidden",
        name: "action",
        value: RETURN_TO_SELECTION_ACTION,
      }),
      el("input", { type: "hidden", name: "proposalId", value: proposalId }),
      el("input", {
        type: "hidden",
        name: "proposalToken",
        value: proposalToken,
      }),
      el("button", { type: "submit" }, "Return to item selection"),
    ),
  );
}

/**
 * Create a read-only disclosure composing the unconfirmed return comparison
 * with the confirmation basis comparison, separating changed items, threshold
 * rules, capacity evidence, and presence while keeping the current warning text
 * and a single current response form.
 */
export function createWarningReturnBasisDisclosure(
  input: WarningReturnBasisDisclosureInput,
): WarningReturnBasisDisclosure {
  const returned = createWarningUnconfirmedReturn({
    prior: input.prior,
    current: input.current,
  });
  const basis = compareWarningConfirmationBasis({
    before: { score: input.prior.score, options: input.prior.options },
    after: { score: input.current.score, options: input.current.options },
  });
  const earlierReview = createWarningConfirmationReview(input.prior);
  const currentReview = createWarningConfirmationReview(input.current);

  const displayedScoreSame =
    returned.earlierWarning.score === returned.currentWarning.score;
  const thresholds = compareThresholds(
    input.prior.threshold,
    input.current.threshold,
  );
  const capacityEvidence = compareCapacityEvidence(input.prior, input.current);
  const presence = comparePresence(
    earlierReview.personPresent,
    currentReview.personPresent,
  );
  const displayedTie =
    displayedScoreSame &&
    (input.prior.score.rawScore !== input.current.score.rawScore ||
      returned.changedItems.length > 0 ||
      thresholds.changed ||
      capacityEvidence.changed ||
      presence.changed);

  const confirmationBefore = returned.earlierWarning.confirm;
  const confirmationAfter = returned.currentWarning.confirm;
  const confirmationChanged = confirmationBefore !== confirmationAfter;

  const introSummary = displayedScoreSame
    ? confirmationChanged
      ? `The displayed score stayed ${returned.currentWarning.score}, but the confirmation requirement changed from "${confirmationLabel(confirmationBefore)}" to "${confirmationLabel(confirmationAfter)}".`
      : displayedTie
        ? `The displayed score stayed ${returned.currentWarning.score} (rounded tie), while underlying review factors changed.`
        : `The displayed score stayed ${returned.currentWarning.score} and the confirmation requirement did not change.`
    : `The displayed score changed from ${returned.earlierWarning.score} to ${returned.currentWarning.score}.`;

  const itemsSection = el(
    "section",
    { "aria-label": "Changed items" },
    el("h2", {}, "Changed items"),
    returned.changedItems.length === 0
      ? el("p", {}, "No displayed items changed.")
      : el(
          "ul",
          {},
          ...returned.changedItems.map((change) =>
            el("li", {}, itemChangeDescription(change)),
          ),
        ),
  );

  const thresholdsSection = el(
    "section",
    { "aria-label": "Threshold changes" },
    el("h2", {}, "Threshold changes"),
    el("p", {}, thresholds.summary),
    ...(thresholds.changes.length === 0
      ? []
      : [
          el(
            "ul",
            {},
            ...thresholds.changes.map((change) =>
              el(
                "li",
                {},
                `${thresholdLabels[change.field]}: ${formatThresholdValue(change.before)} → ${formatThresholdValue(change.after)}`,
              ),
            ),
          ),
        ]),
  );

  const capacitySection = el(
    "section",
    { "aria-label": "Capacity and evidence changes" },
    el("h2", {}, "Capacity and evidence changes"),
    capacityEvidence.details.length === 0
      ? el("p", {}, "No capacity or evidence changes were recorded.")
      : el(
          "ul",
          {},
          ...capacityEvidence.details.map((detail) => el("li", {}, detail)),
        ),
  );

  const presenceSection = el(
    "section",
    { "aria-label": "Presence changes" },
    el("h2", {}, "Presence changes"),
    el("p", {}, presence.summary),
  );

  const body: ViewNode[] = [
    el("p", {}, introSummary),
    currentWarningSection(returned.currentWarning, currentReview.items),
    itemsSection,
    thresholdsSection,
    capacitySection,
    presenceSection,
    ...basis.view.body,
    singleResponseFormSection(
      currentReview.proposalId,
      currentReview.proposalToken,
      returned.currentWarning,
    ),
  ];

  const announcementParts = [
    introSummary,
    returned.currentWarning.message,
    thresholds.changed ? thresholds.summary : null,
    capacityEvidence.estimateBecameMeasured
      ? "Capacity evidence changed from estimated to measured."
      : null,
    presence.changed ? presence.summary : null,
  ].filter((part): part is string => part !== null);

  return Object.freeze({
    earlierWarning: returned.earlierWarning,
    currentWarning: returned.currentWarning,
    currentProposalId: currentReview.proposalId,
    currentProposalToken: currentReview.proposalToken,
    displayedScoreSame,
    displayedTie,
    confirmationChanged,
    confirmationBefore,
    confirmationAfter,
    changedItems: returned.changedItems,
    thresholds,
    capacityEvidence,
    presence,
    view: {
      title: "Returned warning basis disclosure",
      body,
      announcement: announcementParts.join(" "),
    },
  });
}

/**
 * Read a submitted response as inert test data against the current proposal.
 * Always returns confirmed: false and loaded: false; never confirms or loads.
 */
export function readWarningReturnBasisDisclosureResponse(
  values: ActionValues,
  input: WarningReturnBasisDisclosureInput,
): WarningReturnBasisDisclosureResponse {
  const result = readWarningConfirmationResponse(values, input.current);
  const reason = "reason" in result ? result.reason : null;
  const message =
    result.status === "confirmed"
      ? "Response read as inert test data only. No confirmation was recorded and no items were loaded."
      : result.status === "return-to-selection"
        ? "Return choice read as inert test data only. No items were loaded."
        : result.status === "waiting"
          ? "Waiting for a person to be present. No confirmation was recorded and no items were loaded."
          : result.message;

  const disclosure = createWarningReturnBasisDisclosure(input);

  return Object.freeze({
    status: "inert" as const,
    interpretedStatus: result.status,
    reason,
    confirmed: false as const,
    loaded: false as const,
    proposalId: result.proposalId,
    proposalToken: result.proposalToken,
    warning: result.warning,
    message,
    view: {
      ...disclosure.view,
      body: [el("p", { class: "error" }, message), ...disclosure.view.body],
      announcement: `${message} ${disclosure.view.announcement ?? ""}`.trim(),
    },
  });
}
